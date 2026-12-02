// Faz 5: Storage — normalize edilmiş mesajları yerel diske yazar.
//
// Yol yapısı: <baseDir>/chatlogs/<username>/<year>/<month>/<day>/
//   messages.json → mesaj dizisi (JSON array, pretty-print, append)
//   messages.md   → human-readable markdown günlüğü
//
// Tarih mesajın timestamp'inden (UTC) türetilir.

import { mkdir, readFile, writeFile } from "node:fs/promises";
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
 * Mesajları yerel diske yazar (append).
 *
 * Mesajlar kanal + UTC tarihine göre gruplanır; her grup için
 * ilgili dizin recursive oluşturulur, messages.json ve messages.md
 * güncellenir.
 *
 * @param {object[]} messages - KickMessage dizisi
 * @param {object} [options]
 * @param {string} [options.baseDir] - staging kök dizini
 * @returns {Promise<{ total: number, files: Array<{channel: string, date: string, dir: string}> }>}
 * @throws {Error} messages bir array değilse veya bir mesaj geçersizse
 */
export async function appendMessages(messages, options = {}) {
  const baseDir = options.baseDir ?? DEFAULT_BASE_DIR;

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
  for (const group of groups.values()) {
    await mkdir(group.dir, { recursive: true });

    // messages.json: mevcut diziyi oku, ekle, yaz
    const jsonPath = join(group.dir, "messages.json");
    let existing = [];
    try {
      const raw = await readFile(jsonPath, "utf-8");
      existing = JSON.parse(raw);
      if (!Array.isArray(existing)) {
        throw new Error(`${jsonPath} içindeki veri bir array değil`);
      }
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    existing.push(...group.messages);
    await writeFile(jsonPath, `${JSON.stringify(existing, null, 2)}\n`, "utf-8");

    // messages.md: yoksa başlık yaz, satırları ekle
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
    await writeFile(mdPath, mdContent, "utf-8");

    files.push({ channel: group.channel, date: group.dateStr, dir: group.dir });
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
  const jsonPath = join(buildLogDir(channel, timestamp, baseDir), "messages.json");
  try {
    const raw = await readFile(jsonPath, "utf-8");
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) {
      throw new Error(`${jsonPath} içindeki veri bir array değil`);
    }
    return data;
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}
