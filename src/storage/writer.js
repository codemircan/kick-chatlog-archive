// Faz 5: Storage — normalize edilmiş mesajları yerel diske yazar.
//
// Yol yapısı: <baseDir>/chatlogs/<username>/<year>/<month>/<day>/
//   <hh>.jsonl      → saatlik NDJSON (satır başına kompakt tuple) — O(1) append
//   deletions.jsonl → silinen mesaj ID yamaları (NDJSON) — O(1) append
//   moderation.json → ban / timeout / unban event dizisi
//   messages.json   → eski günlük JSON dizisi (geriye dönük okuma uyumlu)
//   messages.md     → isteğe bağlı human-readable markdown günlüğü (writeMarkdown: true)
//
// Tarih mesajın timestamp'inden (UTC) türetilir.

import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Varsayılan yerel staging dizini (proje kökü altında, git'e commit edilmez). */
export const DEFAULT_BASE_DIR = join(ROOT, "chatlogs");

// Kick kullanıcı adları: harf, rakam, _, -, . (path traversal'a izin verilmez)
const CHANNEL_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Kanal adını doğrular (path traversal koruması).
 * @param {string} channel
 * @throws {Error}
 */
function assertValidChannel(channel) {
  if (typeof channel !== "string" || channel.length === 0) {
    throw new Error("channel bir string olmalı");
  }
  if (channel === "." || channel === ".." || !CHANNEL_RE.test(channel)) {
    throw new Error(`Geçersiz kanal adı: ${JSON.stringify(channel)}`);
  }
}

/**
 * Mesajın log dizinini üretir: <baseDir>/<channel>/<yyyy>/<mm>/<dd>
 * Tarih UTC alınır (deterministik).
 *
 * @param {string} channel - streamer kullanıcı adı
 * @param {string|Date|number} timestamp - mesaj zaman damgası
 * @param {string} [baseDir]
 * @returns {string}
 * @throws {Error} geçersiz channel veya timestamp
 */
export function buildLogDir(channel, timestamp, baseDir = DEFAULT_BASE_DIR) {
  assertValidChannel(channel);
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Geçersiz timestamp: ${JSON.stringify(timestamp)}`);
  }
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return join(baseDir, channel, year, month, day);
}

/**
 * Metin yalnızca '*' karakterlerinden oluşuyorsa true döner (sansür/maskeleme koruması).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isStarredOnly(text) {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();
  return trimmed.length > 0 && /^\*+$/.test(trimmed);
}

/**
 * Mesaj üzerindeki opsiyonel kimlik/moderasyon alanlarını çıkarır.
 * @param {object} msg
 * @returns {object|null}
 */
function extractMeta(msg) {
  const meta = {};
  if (typeof msg.id === "string" && msg.id.length > 0) meta.id = msg.id;
  if (msg.deleted === true) meta.deleted = true;
  if (typeof msg.deletedAt === "string" && msg.deletedAt.length > 0) meta.deletedAt = msg.deletedAt;
  if (typeof msg.deletedBy === "string" && msg.deletedBy.length > 0) meta.deletedBy = msg.deletedBy;
  if (msg.banned !== undefined && msg.banned !== null && msg.banned !== false) meta.banned = msg.banned;
  return Object.keys(meta).length > 0 ? meta : null;
}

/**
 * Tek bir mesajı kompakt tuple'a çevirir:
 * - [HH:MM:SS, user, message]
 * - [HH:MM:SS, user, message, reply]
 * - [HH:MM:SS, user, message, reply|null, meta] (id/deleted/deletedAt/deletedBy/banned varsa)
 *
 * @param {object} msg - KickMessage
 * @returns {Array}
 */
function toCompactTuple(msg) {
  const date = new Date(msg.timestamp);
  const time = date.toISOString().substring(11, 19);
  const meta = extractMeta(msg);
  const hasReply = typeof msg.reply === "string" && msg.reply.length > 0;
  if (meta) {
    return [time, msg.user, msg.message, hasReply ? msg.reply : null, meta];
  }
  if (hasReply) {
    return [time, msg.user, msg.message, msg.reply];
  }
  return [time, msg.user, msg.message];
}

/**
 * Kayıtlı girdiden opsiyonel alanları hedef objeye kopyalar.
 * @param {object} target
 * @param {object|null|undefined} src
 */
function attachOptionalFields(target, src) {
  if (!src || typeof src !== "object") return target;
  if (typeof src.id === "string" && src.id.length > 0) target.id = src.id;
  if (src.deleted === true) target.deleted = true;
  if (typeof src.deletedAt === "string" && src.deletedAt.length > 0) target.deletedAt = src.deletedAt;
  if (typeof src.deletedBy === "string" && src.deletedBy.length > 0) target.deletedBy = src.deletedBy;
  if (src.banned !== undefined && src.banned !== null && src.banned !== false) target.banned = src.banned;
  return target;
}

/**
 * Kayıtlı girdiyi (kompakt tuple veya eski obje formatı) tam KickMessage objesine çevirir.
 *
 * @param {Array|object} entry
 * @param {{ channel: string, dateStr: string }} ctx
 * @returns {object}
 */
function fromStoredEntry(entry, { channel, dateStr }) {
  if (Array.isArray(entry)) {
    const [time, user, message, reply, meta] = entry;
    const timestamp =
      typeof time === "string" && /^\d{2}:\d{2}:\d{2}$/.test(time)
        ? `${dateStr}T${time}.000Z`
        : String(time ?? "");
    const out = {
      channel,
      user: String(user ?? "unknown"),
      message: String(message ?? ""),
      timestamp,
      reply: typeof reply === "string" && reply.length > 0 ? reply : null,
    };
    return attachOptionalFields(out, meta);
  }
  const out = {
    channel: entry.channel ?? channel,
    user: entry.user,
    message: entry.message,
    timestamp: entry.timestamp,
    reply: entry.reply ?? null,
  };
  return attachOptionalFields(out, entry);
}

/**
 * Kayıtlı girdiden (tuple veya obje) mesaj ID'sini döndürür.
 * @param {Array|object} entry
 * @returns {string|null}
 */
function getEntryId(entry) {
  if (Array.isArray(entry)) {
    const id = entry[4]?.id;
    return typeof id === "string" && id.length > 0 ? id : null;
  }
  if (entry && typeof entry === "object") {
    return typeof entry.id === "string" && entry.id.length > 0 ? entry.id : null;
  }
  return null;
}

/**
 * Tek bir mesajı markdown satırına çevirir.
 * Örnek: - `17:23:01` **KnockedOx**: LINK A SOURCE
 *
 * @param {object} msg - KickMessage
 * @returns {string}
 */
function toMarkdownLine(msg) {
  const date = new Date(msg.timestamp);
  const time = Number.isNaN(date.getTime()) ? "--:--:--" : date.toISOString().substring(11, 19);
  const text = String(msg.message ?? "").replace(/\s+/g, " ").trim();
  const reply = msg.reply
    ? ` (yanıt: ${String(msg.reply).replace(/\s+/g, " ").trim()})`
    : "";
  return `- \`${time}\` **${msg.user}**: ${text}${reply}`;
}

/**
 * Mesajı şemaya göre doğrular.
 * @param {object} msg
 * @param {number} index - hata mesajı için
 * @throws {Error}
 */
function assertValidMessage(msg, index) {
  if (msg == null || typeof msg !== "object" || Array.isArray(msg)) {
    throw new Error(`Mesaj #${index} bir obje olmalı`);
  }
  assertValidChannel(msg.channel);
  if (typeof msg.user !== "string" || msg.user.length === 0) {
    throw new Error(`Mesaj #${index} geçerli user içermiyor`);
  }
  if (typeof msg.message !== "string") {
    throw new Error(`Mesaj #${index} geçerli message içermiyor`);
  }
  const date = new Date(msg.timestamp);
  if (typeof msg.timestamp !== "string" || Number.isNaN(date.getTime())) {
    throw new Error(`Mesaj #${index} geçerli timestamp içermiyor`);
  }
}

/**
 * Atomik dosya yazar: önce geçici dosya, sonra rename (aynı dizin → atomik).
 * Böylece okuyucu (push) hiçbir zaman yarım yazılmış dosya görmez.
 *
 * @param {string} filePath
 * @param {string} content
 */
async function atomicWrite(filePath, content) {
  const tmpPath = `${filePath}.tmp`;
  try {
    await writeFile(tmpPath, content, "utf-8");
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {}); // yarım temp'i temizle
    throw err;
  }
}

/**
 * Bir JSONL dosyasındaki tüm geçerli satırları parse eder (dosya yoksa []).
 * Bozuk satırlar atlanır.
 *
 * @param {string} filePath
 * @returns {Promise<Array>}
 */
async function readJsonLines(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const items = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed));
    } catch {
      // yarım/bozuk satırı atla
    }
  }
  return items;
}

/**
 * Dosyadaki mevcut mesaj ID'lerini Set olarak döndürür.
 * @param {string} filePath
 * @returns {Promise<Set<string>>}
 */
async function readExistingIdsFromJsonl(filePath) {
  const entries = await readJsonLines(filePath);
  const ids = new Set();
  for (const entry of entries) {
    const id = getEntryId(entry);
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * messages.json okur; bozuksa karantinaya alıp boş array döner.
 *
 * Karantina: dosya `messages.json.corrupt-<ts>` olarak yeniden adlandırılır
 * (veri kaybolmaz), hata yüksek sesle loglanır, append sıfırdan sürer.
 * IO hataları (yoksa ENOENT) fırlatılır — bozuk içerik karantinaya alınır.
 *
 * @param {string} jsonPath
 * @param {object} logger
 * @returns {Promise<object[]>}
 */
async function readExistingMessages(jsonPath, logger) {
  let raw;
  try {
    raw = await readFile(jsonPath, "utf-8");
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("veri bir array değil");
    }
    return parsed;
  } catch (parseErr) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantinePath = `${jsonPath}.corrupt-${stamp}`;
    await rename(jsonPath, quarantinePath); // başarısızsa yukarı fırlar (güvenli)
    logger.error?.(
      `🚨 BOZUK messages.json karantinaya alındı: ${quarantinePath} ` +
        `(${parseErr.message}) — append sıfırdan sürüyor`
    );
    return [];
  }
}

/**
 * Mesajları yerel diske yazar (append).
 *
 * Mesajlar kanal + UTC tarihine göre gruplanır; her grup için
 * ilgili dizin recursive oluşturulur, messages.json ve messages.md
 * güncellenir.
 *
 * @param {object[]} messages - KickMessage dizisi
 * @param {object} [options]
 * @param {string} [options.baseDir] - staging kök dizini
 * @param {object} [options.logger] - karantina/uyarı logları için
 * @param {boolean} [options.writeMarkdown=false] - messages.md de yazılsın mı
 * @returns {Promise<{ total: number, files: Array<{channel: string, date: string, dir: string}> }>}
 * @throws {Error} messages bir array değilse veya bir mesaj geçersizse.
 *   Kısmi grup hatasında hata `writtenMessages` (başarıyla yazılan) ve
 *   `pendingMessages` (geri alınması gereken) alanlarını taşır.
 */
export async function appendMessages(messages, options = {}) {
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const logger = options.logger ?? console;
  const writeMarkdown = options.writeMarkdown ?? false;

  if (!Array.isArray(messages)) {
    throw new Error("messages bir array olmalı");
  }
  if (messages.length === 0) {
    return { total: 0, files: [] };
  }
  messages.forEach(assertValidMessage);

  // Kanal + UTC tarih + saat (HH) bazında grupla
  const groups = new Map();
  for (const msg of messages) {
    const date = new Date(msg.timestamp);
    const iso = date.toISOString();
    const dateStr = iso.substring(0, 10); // YYYY-MM-DD
    const hour = iso.substring(11, 13);   // HH (00..23)
    const key = `${msg.channel}|${dateStr}|${hour}`;
    if (!groups.has(key)) {
      groups.set(key, {
        channel: msg.channel,
        dateStr,
        hour,
        dir: buildLogDir(msg.channel, date, baseDir),
        messages: [],
      });
    }
    groups.get(key).messages.push(msg);
  }

  const files = [];
  const writtenMessages = [];
  try {
    for (const group of groups.values()) {
      await mkdir(group.dir, { recursive: true });

      // Saatlik NDJSON (<hh>.jsonl): O(1) append + id tekilleştirme / yıldız koruması
      const jsonlPath = join(group.dir, `${group.hour}.jsonl`);
      const seenIds = await readExistingIdsFromJsonl(jsonlPath);
      const linesToAppend = [];
      for (const msg of group.messages) {
        const id = typeof msg.id === "string" && msg.id.length > 0 ? msg.id : null;
        if (id && seenIds.has(id)) {
          // Aynı ID zaten varsa (yıldızlı sansür veya duplicate) üzerine yazma
          continue;
        }
        if (id) seenIds.add(id);
        linesToAppend.push(JSON.stringify(toCompactTuple(msg)));
      }
      if (linesToAppend.length > 0) {
        await appendFile(jsonlPath, `${linesToAppend.join("\n")}\n`, "utf-8");
      }
      writtenMessages.push(...group.messages); // grup buradan itibaren "yazıldı"

      // messages.md türetilmiş ve isteğe bağlı bir görüntüdür (varsayılan kapalı):
      // hatası loglanır, append'i durdurmaz (json = tek doğruluk kaynağı)
      if (writeMarkdown) {
        try {
          const mdPath = join(group.dir, "messages.md");
          let mdContent = "";
          try {
            mdContent = await readFile(mdPath, "utf-8");
          } catch (err) {
            if (err.code !== "ENOENT") throw err;
          }
          if (mdContent.length === 0) {
            mdContent = `# ${group.channel} — ${group.dateStr}\n\n`;
          }
          mdContent += `${group.messages.map(toMarkdownLine).join("\n")}\n`;
          await atomicWrite(mdPath, mdContent);
        } catch (err) {
          logger.error?.(
            `⚠️ messages.md yazılamadı (${group.dir}): ${err.message} — json güncellendi, md bir sonraki eklemeyi bekler`
          );
        }
      }

      files.push({ channel: group.channel, date: group.dateStr, dir: group.dir });
    }
  } catch (err) {
    // Kısmi başarı: hangi mesajların gerçekten yazıldığı bildirilsin ki
    // uygulama yalnızca yazılmayanları geri alsın (çoğalma olmasın)
    const writtenSet = new Set(writtenMessages);
    err.writtenMessages = writtenMessages;
    err.pendingMessages = messages.filter((m) => !writtenSet.has(m));
    throw err;
  }

  return { total: messages.length, files };
}

/**
 * Bir günün messages.json dosyasını okur.
 * Dosya yoksa boş döner.
 *
 * @param {string} channel
 * @param {string|Date|number} timestamp - hangi gün (UTC)
 * @param {object} [options]
 * @param {string} [options.baseDir]
 * @returns {Promise<object[]>}
 */
export async function readMessages(channel, timestamp, options = {}) {
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const dir = buildLogDir(channel, timestamp, baseDir);
  const dateStr = new Date(timestamp).toISOString().substring(0, 10);

  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }

  const messages = [];
  // 1. Eski günlük messages.json varsa oku (geriye dönük uyumluluk)
  if (entries.some((e) => e.isFile() && e.name === "messages.json")) {
    const raw = await readFile(join(dir, "messages.json"), "utf-8");
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) {
      throw new Error(`${join(dir, "messages.json")} içindeki veri bir array değil`);
    }
    for (const entry of data) {
      messages.push(fromStoredEntry(entry, { channel, dateStr }));
    }
  }

  // 2. Saatlik <hh>.jsonl dosyalarını sırayla oku (00.jsonl .. 23.jsonl)
  const hourFiles = entries
    .filter((e) => e.isFile() && /^\d{2}\.jsonl$/.test(e.name))
    .map((e) => e.name)
    .sort();
  for (const name of hourFiles) {
    const lines = await readJsonLines(join(dir, name));
    for (const entry of lines) {
      messages.push(fromStoredEntry(entry, { channel, dateStr }));
    }
  }

  // 3. deletions.jsonl yamalarını uygula (orijinal içerik korunur)
  if (entries.some((e) => e.isFile() && e.name === "deletions.jsonl")) {
    const deletions = await readJsonLines(join(dir, "deletions.jsonl"));
    const delMap = new Map();
    for (const d of deletions) {
      if (d?.id) delMap.set(d.id, d);
    }
    for (const msg of messages) {
      if (msg.id && delMap.has(msg.id)) {
        const d = delMap.get(msg.id);
        msg.deleted = true;
        if (d.deletedAt) msg.deletedAt = d.deletedAt;
        if (d.deletedBy) msg.deletedBy = d.deletedBy;
      }
    }
  }

  return messages;
}

/**
 * Silinen mesajları ilgili günün deletions.jsonl dosyasına O(1) append ile yazar.
 * Orijinal mesaj kaydı ve içeriği değiştirilmez; okuma sırasında birleştirilir.
 *
 * @param {Array<{channel: string, dateStr: string, messageId: string, deletedAt: string, deletedBy?: string|null}>} deletions
 * @param {object} [options]
 * @param {string} [options.baseDir]
 * @returns {Promise<{ updated: number }>}
 */
export async function markMessagesDeleted(deletions, options = {}) {
  if (!Array.isArray(deletions) || deletions.length === 0) {
    return { updated: 0 };
  }
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;

  const groups = new Map();
  for (const d of deletions) {
    if (!d?.channel || !d?.dateStr || !d?.messageId) continue;
    const key = `${d.channel}|${d.dateStr}`;
    if (!groups.has(key)) {
      groups.set(key, {
        dir: buildLogDir(d.channel, `${d.dateStr}T00:00:00.000Z`, baseDir),
        lines: [],
      });
    }
    groups.get(key).lines.push(
      JSON.stringify({
        id: d.messageId,
        deletedAt: d.deletedAt,
        ...(d.deletedBy ? { deletedBy: d.deletedBy } : {}),
      })
    );
  }

  let updated = 0;
  for (const group of groups.values()) {
    await mkdir(group.dir, { recursive: true });
    await appendFile(join(group.dir, "deletions.jsonl"), `${group.lines.join("\n")}\n`, "utf-8");
    updated += group.lines.length;
  }

  return { updated };
}

/**
 * Ban / timeout / unban moderasyon eventlerini günlük moderation.json dosyasına yazar.
 *
 * @param {Array<object>} events
 * @param {object} [options]
 * @param {string} [options.baseDir]
 * @param {object} [options.logger]
 * @returns {Promise<{ total: number }>}
 */
export async function appendModerationEvents(events, options = {}) {
  if (!Array.isArray(events) || events.length === 0) {
    return { total: 0 };
  }
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const logger = options.logger ?? console;

  const groups = new Map();
  for (const ev of events) {
    if (!ev?.channel) continue;
    assertValidChannel(ev.channel);
    const ts = ev.timestamp ?? new Date().toISOString();
    const date = new Date(ts);
    if (Number.isNaN(date.getTime())) continue;
    const dateStr = date.toISOString().substring(0, 10);
    const key = `${ev.channel}|${dateStr}`;
    if (!groups.has(key)) {
      groups.set(key, {
        dir: buildLogDir(ev.channel, date, baseDir),
        events: [],
      });
    }
    const { channel: _ch, ...rest } = ev;
    groups.get(key).events.push({ ...rest, timestamp: date.toISOString() });
  }

  for (const group of groups.values()) {
    await mkdir(group.dir, { recursive: true });
    const modPath = join(group.dir, "moderation.json");
    const existing = await readExistingMessages(modPath, logger);
    await atomicWrite(modPath, `${JSON.stringify([...existing, ...group.events])}\n`);
  }

  return { total: events.length };
}

/**
 * Canlı izleyici örneklemlerini günlük viewers.jsonl dosyasına O(1) append ile yazar.
 * Satır biçimi: ["HH:MM", viewerCount]
 *
 * @param {Array<{channel: string, viewerCount: number, timestamp?: string}>} samples
 * @param {object} [options]
 * @param {string} [options.baseDir]
 * @returns {Promise<{ total: number }>}
 */
export async function appendViewerSamples(samples, options = {}) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { total: 0 };
  }
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const groups = new Map();

  for (const s of samples) {
    if (!s?.channel || typeof s.viewerCount !== "number" || !Number.isFinite(s.viewerCount)) continue;
    assertValidChannel(s.channel);
    const date = new Date(s.timestamp ?? Date.now());
    if (Number.isNaN(date.getTime())) continue;
    const iso = date.toISOString();
    const dateStr = iso.substring(0, 10);
    const hhmm = iso.substring(11, 16);
    const key = `${s.channel}|${dateStr}`;
    if (!groups.has(key)) {
      groups.set(key, {
        dir: buildLogDir(s.channel, date, baseDir),
        lines: [],
      });
    }
    groups.get(key).lines.push(JSON.stringify([hhmm, Math.max(0, Math.round(s.viewerCount))]));
  }

  let total = 0;
  for (const group of groups.values()) {
    await mkdir(group.dir, { recursive: true });
    await appendFile(join(group.dir, "viewers.jsonl"), `${group.lines.join("\n")}\n`, "utf-8");
    total += group.lines.length;
  }
  return { total };
}

/**
 * Bir günün viewers.jsonl dosyasını okur.
 * @param {string} channel
 * @param {string|Date|number} timestamp
 * @param {object} [options]
 * @param {string} [options.baseDir]
 * @returns {Promise<Array<{channel: string, timestamp: string, viewerCount: number}>>}
 */
export async function readViewerSamples(channel, timestamp, options = {}) {
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;
  const dir = buildLogDir(channel, timestamp, baseDir);
  const dateStr = new Date(timestamp).toISOString().substring(0, 10);
  const lines = await readJsonLines(join(dir, "viewers.jsonl"));
  const out = [];
  for (const entry of lines) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [hhmm, count] = entry;
    if (typeof hhmm !== "string" || typeof count !== "number") continue;
    out.push({
      channel,
      timestamp: `${dateStr}T${hhmm}:00.000Z`,
      viewerCount: count,
    });
  }
  return out;
}

/**
 * Bugünün ve dünün (UTC) log dosyalarından bellek içi `id -> kayıt` indeksini kurar.
 *
 * @param {string} [baseDir]
 * @param {object} [options]
 * @param {Date} [options.now]
 * @param {object} [options.logger]
 * @returns {Promise<Map<string, { channel: string, dateStr: string, record: object }>>}
 */
export async function buildMessageIndex(baseDir = DEFAULT_BASE_DIR, options = {}) {
  const index = new Map();
  const now = options.now ?? new Date();
  const logger = options.logger ?? console;

  const yesterday = new Date(now.getTime() - 86_400_000);
  const dates = [
    yesterday.toISOString().substring(0, 10),
    now.toISOString().substring(0, 10),
  ];

  let channels;
  try {
    channels = await readdir(baseDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return index;
    throw err;
  }

  for (const dirent of channels) {
    if (!dirent.isDirectory()) continue;
    const channel = dirent.name;
    if (channel === "." || channel === ".." || !CHANNEL_RE.test(channel)) continue;

    for (const dateStr of dates) {
      try {
        const records = await readMessages(channel, `${dateStr}T00:00:00.000Z`, { baseDir });
        for (const record of records) {
          if (record.id) {
            index.set(record.id, { channel, dateStr, record });
          }
        }
      } catch (err) {
        logger.error?.(`⚠️ İndeks okunamadı (${channel}/${dateStr}): ${err.message}`);
      }
    }
  }

  return index;
}
