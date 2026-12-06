// Faz 8: Uygulama entegrasyonu — tüm modülleri bağlar.
//
// Akış:
//   Kick WS → listener (normalize eder) → handleMessage → bellek buffer'ı
//     → flush (30 sn arayla / 200 mesajda / push öncesi / kapanışta)
//         → storage (yerel chatlogs/ staging)
//     → scheduler (config.pushIntervalMinutes dakikada bir)
//         → pushPendingLogs → GitHub (cleanup: eski gün dosyaları yerelden silinir)
//
// Test edilebilirlik: tüm fabrikalar (listener/pusher/scheduler) ve
// fonksiyonlar (writeMessages/pushLogs) bağımlılık olarak enjekte edilir.

import { createListener, createViewerSampler } from "./kick/listener.js";
import { createPusher } from "./github/pusher.js";
import { createScheduler, pushPendingLogs, intervalToCron } from "./scheduler/index.js";
import {
  appendMessages,
  appendModerationEvents,
  appendViewerSamples,
  buildMessageIndex,
  DEFAULT_BASE_DIR,
  isStarredOnly,
  markMessagesDeleted,
} from "./storage/writer.js";

/**
 * Config'i doğrular (erken ve açıklayıcı hata için).
 * @param {object} config
 * @throws {Error}
 */
function assertConfig(config) {
  if (!config || typeof config !== "object") {
    throw new Error("config gerekli");
  }
  for (const key of ["githubToken", "repoOwner", "repoName"]) {
    if (!config[key] || typeof config[key] !== "string") {
      throw new Error(`config.${key} gerekli`);
    }
  }
  if (!Array.isArray(config.streamers) || config.streamers.length === 0) {
    throw new Error("config.streamers bir array ve boş olmamalı");
  }
}

/**
 * Uygulamayı oluşturur (yan etki yok; start() ile başlar).
 *
 * @param {object} options
 * @param {object} options.config - loadConfig() çıktısı
 * @param {Function} [options.listenerFactory] - test için mock
 * @param {Function} [options.pusherFactory] - test için mock
 * @param {Function} [options.schedulerFactory] - test için mock
 * @param {Function} [options.writeMessages] - storage.appendMessages
 * @param {Function} [options.pushLogs] - scheduler.pushPendingLogs
 * @param {string} [options.baseDir] - yerel staging kökü
 * @param {object} [options.logger]
 * @param {number} [options.flushIntervalMs] - buffer flush aralığı (varsayılan 30 sn)
 * @param {number} [options.messageLimit] - otomatik flush eşiği (varsayılan 200)
 * @param {boolean} [options.logMessages] - gelen her mesajı logla (varsayılan true)
 * @returns {{ start: Function, stop: Function, handleMessage: Function,
 *            runPush: Function, flush: Function, stats: object,
 *            started: boolean, expression: string }}
 * @throws {Error} config geçersizse veya fabrikalar hata fırlatırsa
 */
export function createApp({
  config,
  listenerFactory = createListener,
  viewerSamplerFactory = createViewerSampler,
  pusherFactory = createPusher,
  schedulerFactory = createScheduler,
  writeMessages = appendMessages,
  markDeleted = markMessagesDeleted,
  writeModeration = appendModerationEvents,
  writeViewers = appendViewerSamples,
  buildIndex = buildMessageIndex,
  pushLogs = pushPendingLogs,
  baseDir = DEFAULT_BASE_DIR,
  logger = console,
  flushIntervalMs = 30_000,
  messageLimit = 200,
  logMessages = true,
} = {}) {
  assertConfig(config);

  const expression = intervalToCron(config.pushIntervalMinutes ?? 15);

  // Eksik token/owner/repo burada fırlar (fail-fast)
  const pusher = pusherFactory({
    token: config.githubToken,
    owner: config.repoOwner,
    repo: config.repoName,
  });

  const stats = {
    messages: 0, // dinleyiciden gelen toplam mesaj
    flushes: 0, // başarılı disk yazımları
    flushedMessages: 0, // diske yazılan toplam mesaj
    writeErrors: 0, // başarısız disk yazımı (buffer geri alındı)
    pushes: 0, // başarılı push çevrimleri
    pushedFiles: 0, // GitHub'a push edilen dosya sayısı
    pushErrors: 0, // push'da başarısız dosya sayısı
  };

  let buffer = [];
  let pendingDeletions = [];
  let pendingModeration = [];
  let pendingViewers = [];
  const messageIndex = new Map();
  let indexPromise = null;
  let listener = null;
  let viewerSampler = null;
  let scheduler = null;
  let flushTimer = null;
  let lastPush = null;
  let started = false;

  /** Bugün ve dünün loglarından id -> kayıt indeksini bir kez kurar. */
  function ensureIndex() {
    if (!indexPromise) {
      indexPromise = Promise.resolve()
        .then(() => buildIndex(baseDir, { logger }))
        .then((diskIndex) => {
          if (diskIndex instanceof Map) {
            for (const [id, entry] of diskIndex) {
              if (!messageIndex.has(id)) {
                messageIndex.set(id, entry);
              }
            }
          }
        })
        .catch((err) => {
          logger.error?.(`⚠️ Mesaj indeksi kurulamadı: ${err.message}`);
        });
    }
    return indexPromise;
  }

  // Flush ve push TEK kuyrukta sıralanır: timer + pushJob + stop aynı anda
  // koşamaz (appendMessages read-modify-write → eşzamanlı yazım kaybı olmasın;
  // push da staging okurken flush'ın dosyaları yeniden yazması önlenir).
  let flushChain = Promise.resolve();

  /** Görevi sıraya alır; sıradaki görev öncekiler bitince koşar. */
  function enqueue(task) {
    const run = flushChain.then(task, task);
    flushChain = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  /**
   * Buffer'daki mesajları diske yazar.
   *
   * Hata durumunda: hata `pendingMessages` taşıyorsa (kısmi başarı —
   * writer hangi grupların yazıldığını bildirir) yalnızca YAZILMAYAN
   * mesajlar buffer'a geri alınır (yazılanlar tekrar yazılmaz → çoğalma yok).
   * Taşıyorsa tüm batch geri alınır.
   * @returns {Promise<{total: number, files: Array}>}
   */
  async function doFlush() {
    if (
      buffer.length === 0 &&
      pendingDeletions.length === 0 &&
      pendingModeration.length === 0 &&
      pendingViewers.length === 0
    ) {
      return { total: 0, files: [] };
    }

    let res = { total: 0, files: [] };
    if (buffer.length > 0) {
      const batch = buffer;
      buffer = [];
      try {
        res = await writeMessages(batch, {
          baseDir,
          logger,
          writeMarkdown: config.enableMarkdown ?? false,
        });
        stats.flushes++;
        stats.flushedMessages += res?.total ?? batch.length;
        logger.log?.(`💾 ${res?.total ?? batch.length} mesaj diske yazıldı (${res?.files?.length ?? "?"} dosya)`);
      } catch (err) {
        const pending = Array.isArray(err.pendingMessages) ? err.pendingMessages : batch;
        const writtenCount = batch.length - pending.length;
        buffer = pending.concat(buffer); // sıra korunarak geri al
        stats.writeErrors++;
        if (writtenCount > 0) {
          stats.flushedMessages += writtenCount;
          logger.error?.(
            `✖ Kısmi yazım: ${writtenCount} mesaj yazıldı, ${pending.length} mesaj buffer'a geri alındı: ${err.message}`
          );
        } else {
          logger.error?.(`✖ Yazım hatası (${batch.length} mesaj buffer'a geri alındı): ${err.message}`);
        }
        throw err;
      }
    }

    if (pendingDeletions.length > 0) {
      await ensureIndex();
      const delBatch = pendingDeletions;
      pendingDeletions = [];
      try {
        const resolved = delBatch.map((d) => {
          const indexed = messageIndex.get(d.messageId);
          if (indexed) {
            indexed.record.deleted = true;
            indexed.record.deletedAt = d.deletedAt;
            if (d.deletedBy) indexed.record.deletedBy = d.deletedBy;
          }
          return {
            ...d,
            channel: indexed?.channel ?? d.channel,
            dateStr: indexed?.dateStr ?? d.deletedAt.substring(0, 10),
          };
        });
        await markDeleted(resolved, { baseDir, logger });
      } catch (err) {
        pendingDeletions = delBatch.concat(pendingDeletions);
        logger.error?.(`✖ Silme işaretleme hatası: ${err.message}`);
      }
    }

    if (pendingModeration.length > 0) {
      const modBatch = pendingModeration;
      pendingModeration = [];
      try {
        await writeModeration(modBatch, { baseDir, logger });
      } catch (err) {
        pendingModeration = modBatch.concat(pendingModeration);
        logger.error?.(`✖ Moderasyon logu yazım hatası: ${err.message}`);
      }
    }

    if (pendingViewers.length > 0) {
      const viewerBatch = pendingViewers;
      pendingViewers = [];
      try {
        await writeViewers(viewerBatch, { baseDir });
      } catch (err) {
        pendingViewers = viewerBatch.concat(pendingViewers);
        logger.error?.(`✖ İzleyici örneklemi yazım hatası: ${err.message}`);
      }
    }

    return res;
  }

  /** Serialize edilmiş flush. */
  function flush() {
    return enqueue(doFlush);
  }

  /**
   * Push çevrimi: kuyruğa girer, sıra gelince önce buffer'ı diske yazar,
   * sonra GitHub'a push eder — flush ile asla üst üste koşmaz (I6).
   *
   * Not: runPush de aynı kuyruğa girer; scheduler'ın in-flight kilidiyle
   * çakışan bir paralellik kalmaz.
   *
   * Hatalar scheduler tarafından loglanır (job sarmalayıcısı yutar).
   */
  async function pushJob() {
    const run = enqueue(async () => {
      await doFlush();
      const res = await pushLogs({ pusher, baseDir, cleanup: true, logger });
      stats.pushes++;
      stats.pushedFiles += res?.pushed ?? 0;
      stats.pushErrors += res?.failed ?? 0;
      logger.log?.(
        `📤 Push tamamlandı: ${res?.pushed ?? 0} dosya${res?.failed ? `, ${res.failed} başarısız` : ""}`
      );
      return res;
    });
    lastPush = run;
    try {
      return await run;
    } finally {
      if (lastPush === run) lastPush = null;
    }
  }

  /**
   * Dinleyiciden gelen normalize edilmiş mesajı işler.
   * @param {object} msg - KickMessage
   */
  function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const id = typeof msg.id === "string" && msg.id.length > 0 ? msg.id : null;
    if (id) {
      if (messageIndex.has(id)) {
        // Aynı ID zaten varsa (yıldızlı sansür veya duplicate) üzerine yazma
        if (isStarredOnly(msg.message)) return;
        return;
      }
      const dateStr =
        typeof msg.timestamp === "string" && msg.timestamp.length >= 10
          ? msg.timestamp.substring(0, 10)
          : new Date().toISOString().substring(0, 10);
      messageIndex.set(id, { channel: msg.channel, dateStr, record: msg });
    }
    stats.messages++;
    buffer.push(msg);
    if (logMessages) {
      logger.log?.(`[${msg.channel}] ${msg.user}: ${msg.message}`);
    }
    if (buffer.length >= messageLimit) {
      flush().catch(() => {}); // hata doFlush içinde loglandı
    }
  }

  /**
   * Dinleyiciden gelen moderasyon event'ini işler (silme, ban, timeout, unban).
   * @param {object} event
   */
  function handleModeration(event) {
    if (!event || typeof event !== "object") return;
    if (event.type === "delete" && event.messageId) {
      const buffered = buffer.find((m) => m.id === event.messageId);
      if (buffered) {
        buffered.deleted = true;
        buffered.deletedAt = event.deletedAt;
        if (event.deletedBy) buffered.deletedBy = event.deletedBy;
        return;
      }
      pendingDeletions.push({
        channel: event.channel,
        messageId: event.messageId,
        deletedAt: event.deletedAt,
        deletedBy: event.deletedBy ?? null,
      });
      return;
    }
    if (
      event.type === "ban" ||
      event.type === "timeout" ||
      event.type === "unban" ||
      event.type === "raid" ||
      event.type === "room_mode"
    ) {
      pendingModeration.push(event);
    }
  }

  /** Uygulamayı başlatır. Tekrar çağrıda no-op. */
  function start() {
    if (started) return api;
    started = true;

    logger.log?.("✅ Config yüklendi:");
    logger.log?.(`   Repo: ${config.repoOwner}/${config.repoName}`);
    logger.log?.(`   Streamerlar: ${config.streamers.join(", ")}`);
    logger.log?.(`   Push aralığı: ${config.pushIntervalMinutes} dk (${expression})`);
    logger.log?.(`   Staging: ${baseDir}`);

    logger.log?.(`\n🔌 Kick'e bağlanılıyor (${config.streamers.length} kanal)...`);
    ensureIndex();
    listener = listenerFactory(config.streamers, handleMessage, {
      logger: true,
      onModeration: handleModeration,
    });
    viewerSampler = viewerSamplerFactory(config.streamers, (sample) => {
      if (sample) pendingViewers.push(sample);
    });

    scheduler = schedulerFactory({
      job: pushJob,
      expression,
      name: "chatlog-push",
      logger,
    });
    let nextRun = null;
    try {
      nextRun = scheduler?.task?.getNextRun?.() ?? null;
    } catch {
      // mock task'ta olmayabilir
    }
    logger.log?.(`📤 İlk push: ${nextRun ? nextRun.toISOString() : `~${config.pushIntervalMinutes} dk içinde`}`);

    flushTimer = setInterval(() => {
      flush().catch(() => {});
    }, flushIntervalMs);
    flushTimer.unref?.(); // flush timer process'i ayakta tutmasın

    logger.log?.(`\n${config.streamers.length} kanal dinleniyor. Durdurmak için Ctrl+C veya "q"+Enter`);
    return api;
  }

  /**
   * Uygulamayı durdurur: timer'ı kapatır, scheduler'ı yok eder,
   * devam eden push'u bekler, kalan buffer'ı yazar, bağlantıyı keser.
   * Tekrar çağrıda güvenli (idempotent).
   */
  async function stop() {
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    scheduler?.destroy();
    scheduler = null;

    if (lastPush) {
      try {
        await lastPush; // devam eden push tamamlansın
      } catch {
        // pushJob hatası zaten loglandı
      }
    }
    try {
      await flush(); // kalan mesajlar diske
    } catch {
      // doFlush logladı; veri buffer'da duruyor
    }

    viewerSampler?.stop();
    viewerSampler = null;
    listener?.disconnect();
    listener = null;
    started = false;
    logger.log?.("👋 Uygulama durduruldu");
  }

  const api = {
    start,
    stop,
    handleMessage,
    handleModeration,
    /** Test/acil: bir sonraki push çevrimini hemen çalıştırır. */
    runPush: () => pushJob(),
    /** Test: bekleyen buffer'ı hemen diske yazar. */
    flush: () => flush(),
    get stats() {
      return { ...stats, buffered: buffer.length, started };
    },
    get started() {
      return started;
    },
    expression,
    pusher,
  };
  return api;
}
