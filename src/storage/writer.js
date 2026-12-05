// Faz 5: Storage — normalize edilmiş mesajları yerel diske yazar.
//
// Yol yapısı: <baseDir>/chatlogs/<username>/<year>/<month>/<day>/
//   messages.json → kompakt tuple dizisi: [HH:MM:SS, user, message] veya [HH:MM:SS, user, message, reply]
//   messages.md   → isteğe bağlı human-readable markdown günlüğü (writeMarkdown: true)
//
// Tarih mesajın timestamp'inden (UTC) türetilir.

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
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
 * Tek bir mesajı kompakt tuple'a çevirir: [HH:MM:SS, user, message] veya
 * reply varsa [HH:MM:SS, user, message, reply].
 *
 * @param {object} msg - KickMessage
 * @returns {Array<string>}
 */
function toCompactTuple(msg) {
  const date = new Date(msg.timestamp);
  const time = date.toISOString().substring(11, 19);
  const tuple = [time, msg.user, msg.message];
  if (typeof msg.reply === "string" && msg.reply.length > 0) {
    tuple.push(msg.reply);
  }
  return tuple;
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
    const [time, user, message, reply] = entry;
    const timestamp =
      typeof time === "string" && /^\d{2}:\d{2}:\d{2}$/.test(time)
        ? `${dateStr}T${time}.000Z`
        : String(time ?? "");
    return {
      channel,
      user: String(user ?? "unknown"),
      message: String(message ?? ""),
      timestamp,
      reply: typeof reply === "string" && reply.length > 0 ? reply : null,
    };
  }
  return {
    channel: entry.channel ?? channel,
    user: entry.user,
    message: entry.message,
    timestamp: entry.timestamp,
    reply: entry.reply ?? null,
  };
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

  // Kanal + UTC tarihine göre grupla
  const groups = new Map();
  for (const msg of messages) {
    const date = new Date(msg.timestamp);
    const dateStr = date.toISOString().substring(0, 10); // YYYY-MM-DD
    const key = `${msg.channel}|${dateStr}`;
    if (!groups.has(key)) {
      groups.set(key, { channel: msg.channel, dateStr, dir: buildLogDir(msg.channel, date, baseDir), messages: [] });
    }
    groups.get(key).messages.push(msg);
  }

  const files = [];
  const writtenMessages = []; // json'a (kaynak gerçeklik) yazılmış mesajlar
  try {
    for (const group of groups.values()) {
      await mkdir(group.dir, { recursive: true });

      // messages.json: mevcut diziyi oku (bozuksa karantina), kompakt tuple'a çevir, ekle, atomik minify yaz
      const jsonPath = join(group.dir, "messages.json");
      const existingRaw = await readExistingMessages(jsonPath, logger);
      const existingTuples = existingRaw.map((entry) =>
        Array.isArray(entry) ? entry : toCompactTuple(entry)
      );
      const newTuples = group.messages.map(toCompactTuple);
      await atomicWrite(jsonPath, `${JSON.stringify([...existingTuples, ...newTuples])}\n`);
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
  const jsonPath = join(dir, "messages.json");
  try {
    const raw = await readFile(jsonPath, "utf-8");
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) {
      throw new Error(`${jsonPath} içindeki veri bir array değil`);
    }
    return data.map((entry) => fromStoredEntry(entry, { channel, dateStr }));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}
