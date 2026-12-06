// Faz 7: Scheduler — 15 dakikada bir yerel logları GitHub'a push eder.
//
// - node-cron `*/15 * * * *` (varsayılan), noOverlap ile çakışma önleme
// - pushPendingLogs: chatlogs/ altındaki tüm messages.json + messages.md
//   dosyalarını GitHub Contents API ile push eder
// - cleanup (opsiyonel): push sonrası yalnızca bugünün gününden ESKİ
//   tamamlanmış günlerin yerel dosyalarını siler (bugünün verisi asla
//   silinmez — GitHub'daki dosya gün içinde büyümeye devam eder)

import cron from "node-cron";
import { readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { DEFAULT_BASE_DIR } from "../storage/writer.js";
import { buildRepoPath, buildCommitMessage } from "../github/pusher.js";

const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Dakika aralığından cron ifadesi üretir.
 * Örnek: 15 dakika → her 15 dakikada bir çalışan ifade
 * (dönen değer: yıldız- bölü N, ardından saat alanları).
 *
 * @param {number} minutes - 1-59 arası tam sayı dakika
 * @returns {string} cron ifadesi
 * @throws {Error} 1-59 arası tam sayı değilse
 */
export function intervalToCron(minutes) {
  const n = Number(minutes);
  if (!Number.isInteger(n) || n < 1 || n > 59) {
    throw new Error(`Aralık 1-59 arası tam sayı dakika olmalı (alan: ${JSON.stringify(minutes)})`);
  }
  return `*/${n} * * * *`;
}

/**
 * baseDir altındaki bekleyen log dosyalarını toplar.
 *
 * Beklenen yapı: <baseDir>/<channel>/<yyyy>/<mm>/<dd>/messages.{json,md}
 * Eksik/yapıya uymayan yollar yok sayılır.
 *
 * @param {string} [baseDir]
 * @returns {Promise<Array<{abs: string, repoPath: string, channel: string, date: string, fileName: string}>>}
 */
export async function collectPendingLogs(baseDir = DEFAULT_BASE_DIR) {
  let dirents;
  try {
    dirents = await readdir(baseDir, { recursive: true, withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return []; // henüz hiç log yok
    throw err;
  }

  const files = [];
  for (const dirent of dirents) {
    if (!dirent.isFile()) continue;
    const isHourlyJsonl = /^\d{2}\.jsonl$/.test(dirent.name);
    if (
      !isHourlyJsonl &&
      dirent.name !== "deletions.jsonl" &&
      dirent.name !== "viewers.jsonl" &&
      dirent.name !== "messages.json" &&
      dirent.name !== "messages.md" &&
      dirent.name !== "moderation.json"
    ) {
      continue;
    }

    const abs = join(dirent.parentPath, dirent.name);
    const segments = relative(baseDir, dirent.parentPath).split(sep);
    // <channel>/<yyyy>/<mm>/<dd> olmalı
    if (segments.length !== 4) continue;
    const [channel, year, month, day] = segments;
    if (![channel, year, month, day].every((s) => SEGMENT_RE.test(s))) continue;
    if (!/^\d{4}$/.test(year) || !/^\d{2}$/.test(month) || !/^\d{2}$/.test(day)) continue;

    const date = `${year}-${month}-${day}`;
    files.push({
      abs,
      repoPath: buildRepoPath(channel, `${date}T00:00:00Z`, dirent.name),
      channel,
      date,
      fileName: dirent.name,
    });
  }

  return files.sort((a, b) => a.repoPath.localeCompare(b.repoPath));
}

/**
 * Bekleyen yerel logları GitHub'a push eder.
 *
 * Her dosya ayrı bir Contents API çağrısı ile push edilir; bir dosya
 * başarısız olsa bile diğerleriyle devam edilir.
 *
 * @param {object} options
 * @param {object} options.pusher - createPusher() çıktısı
 * @param {string} [options.baseDir] - yerel staging kökü
 * @param {boolean} [options.cleanup] - push sonrası eski gün dosyalarını sil
 * @param {object} [options.logger]
 * @returns {Promise<{pushed: number, skipped: number, failed: number, errors: Array<{path: string, error: string}>, files: Array<{repoPath: string, sha: string, commitSha: string}>}>}
 *   `skipped`: uzak içerik zaten güncel olduğu için yazımı atlanan dosyalar
 *   (pushed'a dahildir — başarı sayılırlar)
 * @throws {Error} pusher yoksa
 */
export async function pushPendingLogs({ pusher, baseDir = DEFAULT_BASE_DIR, cleanup = false, logger = console } = {}) {
  if (!pusher || typeof pusher.pushFile !== "function") {
    throw new Error("pusher gerekli (createPusher çıktısı)");
  }

  const files = await collectPendingLogs(baseDir);
  const results = { pushed: 0, skipped: 0, failed: 0, errors: [], files: [] };
  if (files.length === 0) return results;

  // Grup durumu: kanal + gün (cleanup için tam grup başarısı gerekli)
  const groups = new Map();
  for (const f of files) {
    const key = `${f.channel}|${f.date}`;
    if (!groups.has(key)) {
      groups.set(key, {
        channel: f.channel,
        date: f.date,
        dir: join(baseDir, f.channel, f.date.substring(0, 4), f.date.substring(5, 7), f.date.substring(8, 10)),
        ok: true,
        count: 0,
      });
    }
    groups.get(key).count++;
  }

  const todayStr = new Date().toISOString().substring(0, 10);

  if (typeof pusher.pushBatch === "function") {
    const batch = [];
    for (const f of files) {
      try {
        const content = await readFile(f.abs, "utf-8");
        batch.push({ path: f.repoPath, content, file: f });
      } catch (err) {
        const key = `${f.channel}|${f.date}`;
        results.failed++;
        results.errors.push({ path: f.repoPath, error: err.message });
        groups.get(key).ok = false;
        logger.error?.(`✖ Dosya okuma hatası (${f.repoPath}): ${err.message}`);
      }
    }

    if (batch.length > 0) {
      try {
        const commitMsg = `chatlogs: toplu guncelleme (${todayStr})`;
        const res = await pusher.pushBatch(
          batch.map(({ path, content }) => ({ path, content })),
          commitMsg
        );
        for (const item of res?.files ?? []) {
          const matched = batch.find((b) => b.path === item.path);
          if (matched) {
            const key = `${matched.file.channel}|${matched.file.date}`;
            groups.get(key).pushedCount = (groups.get(key).pushedCount ?? 0) + 1;
          }
          results.pushed++;
          if (item.skipped) {
            results.skipped++;
            logger.log?.(`⏭ Güncel, atlandı: ${item.path}`);
          } else {
            results.files.push({ repoPath: item.path, sha: item.sha, commitSha: res.commitSha });
            logger.log?.(`📤 Push (toplu commit): ${item.path}`);
          }
        }
      } catch (err) {
        for (const b of batch) {
          const key = `${b.file.channel}|${b.file.date}`;
          results.failed++;
          results.errors.push({ path: b.path, error: err.message });
          groups.get(key).ok = false;
        }
        logger.error?.(`✖ Toplu push hatası: ${err.message}`);
      }
    }
  } else {
    for (const f of files) {
      const key = `${f.channel}|${f.date}`;
      try {
        const content = await readFile(f.abs, "utf-8");
        const message = buildCommitMessage(f.channel, `${f.date}T00:00:00Z`);
        const res = await pusher.pushFile(f.repoPath, content, message);
        results.pushed++;
        if (res?.skipped) {
          results.skipped++;
          logger.log?.(`⏭ Güncel, atlandı: ${f.repoPath}`);
        } else {
          results.files.push({ repoPath: f.repoPath, sha: res.sha, commitSha: res.commitSha });
          logger.log?.(`📤 Push: ${f.repoPath}`);
        }
        groups.get(key).pushedCount = (groups.get(key).pushedCount ?? 0) + 1;
      } catch (err) {
        results.failed++;
        results.errors.push({ path: f.repoPath, error: err.message });
        groups.get(key).ok = false;
        logger.error?.(`✖ Push hatası (${f.repoPath}): ${err.message}`);
      }
    }
  }

  // Cleanup: yalnızca tamamen push edilmiş ve bugünün gününden eski gruplar
  if (cleanup) {
    for (const group of groups.values()) {
      const complete = group.ok && (group.pushedCount ?? 0) === group.count;
      if (complete && group.date < todayStr) {
        await rm(group.dir, { recursive: true, force: true });
        logger.log?.(`🗑  Temizlendi: ${group.channel}/${group.date}`);
      }
    }
  }

  return results;
}

/**
 * Zamanlayıcı oluşturur.
 *
 * Job hataları loglanır ve yutulur (cron tetiklemeleri devam eder).
 * Ek olarak process-içi in-flight kilidi: manuel runNow() ile cron
 * tetiklemesi aynı anda koşamaz.
 *
 * @param {object} options
 * @param {Function} options.job - async () => result
 * @param {string} [options.expression] - cron ifadesi (varsayılan: her 15 dakikada bir — "0,15,30,45 * * * *")
 * @param {string} [options.name] - cron task adı
 * @param {object} [options.logger]
 * @param {object} [options.cron] - test için mock ({ schedule })
 * @returns {{ task: object, runNow: () => Promise<any>, stop: () => void, start: () => void, destroy: () => void }}
 * @throws {Error} job/expression geçersizse
 */
export function createScheduler({
  job,
  expression = "*/15 * * * *",
  name = "chatlog-push",
  logger = console,
  cron: cronImpl = cron,
} = {}) {
  if (typeof job !== "function") {
    throw new Error("job bir function olmalı");
  }
  if (typeof expression !== "string" || expression.trim().length === 0) {
    throw new Error("expression bir string olmalı");
  }

  let inFlight = false;

  async function wrapped() {
    if (inFlight) {
      logger.log?.("⏳ Önceki push hâlâ çalışıyor, bu tetikleme atlanıyor");
      return { skipped: true };
    }
    inFlight = true;
    try {
      return await job();
    } catch (err) {
      // Cron tetiklemeleri çökmesin; hata loglanır
      logger.error?.("❌ Zamanlanmış push hatası:", err.message);
      return { error: err.message };
    } finally {
      inFlight = false;
    }
  }

  const task = cronImpl.schedule(expression, wrapped, { name, noOverlap: true });

  return {
    task,
    /** Manuel tetikleme (test ve acil push için). */
    runNow: () => wrapped(),
    stop: () => task.stop(),
    start: () => task.start(),
    destroy: () => task.destroy(),
  };
}
