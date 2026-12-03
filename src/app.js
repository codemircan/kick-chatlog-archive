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

import { createListener } from "./kick/listener.js";
import { createPusher } from "./github/pusher.js";
import { createScheduler, pushPendingLogs, intervalToCron } from "./scheduler/index.js";
import { appendMessages, DEFAULT_BASE_DIR } from "./storage/writer.js";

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
 * @returns {{ start: Function, stop: Function, handleMessage: Function,
 *            runPush: Function, flush: Function, stats: object,
 *            started: boolean, expression: string }}
 * @throws {Error} config geçersizse veya fabrikalar hata fırlatırsa
 */
export function createApp({
  config,
  listenerFactory = createListener,
  pusherFactory = createPusher,
  schedulerFactory = createScheduler,
  writeMessages = appendMessages,
  pushLogs = pushPendingLogs,
  baseDir = DEFAULT_BASE_DIR,
  logger = console,
  flushIntervalMs = 30_000,
  messageLimit = 200,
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
  let listener = null;
  let scheduler = null;
  let flushTimer = null;
  let lastPush = null;
  let started = false;

  // Flush'leri sıralar: timer + pushJob + stop aynı anda koşamaz
  // (appendMessages read-modify-write → eşzamanlı yazım kaybı olmasın)
  let flushChain = Promise.resolve();

  /**
   * Buffer'daki mesajları diske yazar.
   * Hata durumunda batch buffer başına GERİ KOYULUR (sıra korunur).
   * @returns {Promise<{total: number, files: Array}>}
   */
  async function doFlush() {
    if (buffer.length === 0) {
      return { total: 0, files: [] };
    }
    const batch = buffer;
    buffer = [];
    try {
      const res = await writeMessages(batch, { baseDir });
      stats.flushes++;
      stats.flushedMessages += res?.total ?? batch.length;
      logger.log?.(`💾 ${res?.total ?? batch.length} mesaj diske yazıldı (${res?.files?.length ?? "?"} dosya)`);
      return res;
    } catch (err) {
      buffer = batch.concat(buffer); // sıra korunarak geri al
      stats.writeErrors++;
      logger.error?.(`✖ Yazım hatası (${batch.length} mesaj buffer'a geri alındı): ${err.message}`);
      throw err;
    }
  }

  /** Serialize edilmiş flush. */
  function flush() {
    const run = flushChain.then(doFlush, doFlush);
    flushChain = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  /**
   * Push çevrimi: önce buffer'ı diske yazar, sonra GitHub'a push eder.
   * Hatalar scheduler tarafından loglanır (job sarmalayıcısı yutar).
   */
  async function pushJob() {
    const run = (async () => {
      await flush();
      const res = await pushLogs({ pusher, baseDir, cleanup: true, logger });
      stats.pushes++;
      stats.pushedFiles += res?.pushed ?? 0;
      stats.pushErrors += res?.failed ?? 0;
      logger.log?.(
        `📤 Push tamamlandı: ${res?.pushed ?? 0} dosya${res?.failed ? `, ${res.failed} başarısız` : ""}`
      );
      return res;
    })();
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
    stats.messages++;
    buffer.push(msg);
    logger.log?.(`[${msg.channel}] ${msg.user}: ${msg.message}`);
    if (buffer.length >= messageLimit) {
      flush().catch(() => {}); // hata doFlush içinde loglandı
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
    listener = listenerFactory(config.streamers, handleMessage, { logger: true });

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

    listener?.disconnect();
    listener = null;
    started = false;
    logger.log?.("👋 Uygulama durduruldu");
  }

  const api = {
    start,
    stop,
    handleMessage,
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
