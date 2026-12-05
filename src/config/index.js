import { config as loadDotenv } from "dotenv";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

// .env yükle
loadDotenv({ path: join(ROOT, ".env") });

// Zorunlu alanlar
const REQUIRED = ["GITHUB_TOKEN", "GITHUB_REPO_OWNER", "GITHUB_REPO_NAME"];

// Varsayılanlar
const DEFAULTS = {
  PUSH_INTERVAL_MINUTES: 15,
  MIN_FOLLOWERS: 10000,
  ENABLE_MARKDOWN: false,
};

/**
 * Eksik zorunlu alanları topla
 */
function findMissing() {
  return REQUIRED.filter((key) => !process.env[key] || process.env[key].trim() === "");
}

/**
 * Streamer listesini yükle
 */
function loadStreamers() {
  const path = join(ROOT, "config", "streamers.json");
  try {
    const raw = readFileSync(path, "utf-8");
    const data = JSON.parse(raw);
    if (!data.streamers || !Array.isArray(data.streamers)) {
      throw new Error('streamers.json içinde "streamers" bir array olmalı');
    }
    return data.streamers;
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new Error(`Streamers dosyası bulunamadı: ${path}`);
    }
    throw err;
  }
}

/**
 * Ortam değişkenini tam sayı olarak okur ve doğrular.
 * parseInt tuzağına ("15abc" → 15, "abc" → NaN) karşı tam sayı kalıbı
 * ve aralık kontrolü yapılır; açıklayıcı Türkçe hata fırlatılır.
 *
 * @param {string} key - hata mesajında görünecek ad
 * @param {string|undefined} raw - ham ortam değeri
 * @param {number} fallback - değer yoksa
 * @param {number} min - alt sınır (dahil)
 * @param {number|null} max - üst sınır (dahil); null ise sınırsız
 * @returns {number}
 * @throws {Error}
 */
function parseIntEnv(key, raw, fallback, min, max) {
  const str = String(raw ?? fallback).trim();
  const range = max == null ? `${min}+` : `${min}-${max}`;
  if (!/^-?\d+$/.test(str)) {
    throw new Error(`Geçersiz ${key}: ${JSON.stringify(str)} — ${range} arası tam sayı gerekli (.env dosyası)`);
  }
  const n = Number(str);
  if (n < min || (max != null && n > max)) {
    throw new Error(`Geçersiz ${key}: ${str} — ${range} arası tam sayı gerekli (.env dosyası)`);
  }
  return n;
}

/**
 * Yapılandırmayı yükle ve doğrula
 * @throws {Error} Eksik zorunlu alan varsa veya sayısal alanlar geçersizse
 * @returns {{ githubToken: string, repoOwner: string, repoName: string, pushIntervalMinutes: number, minFollowers: number, enableMarkdown: boolean, streamers: string[] }}
 */
export function loadConfig() {
  const missing = findMissing();
  if (missing.length > 0) {
    throw new Error(
      `Eksik yapılandırma alanları: ${missing.join(", ")}\n` +
        `.env dosyasını kontrol edin (örnek: .env.example)`
    );
  }

  return {
    githubToken: process.env.GITHUB_TOKEN,
    repoOwner: process.env.GITHUB_REPO_OWNER,
    repoName: process.env.GITHUB_REPO_NAME,
    pushIntervalMinutes: parseIntEnv(
      "PUSH_INTERVAL_MINUTES",
      process.env.PUSH_INTERVAL_MINUTES,
      DEFAULTS.PUSH_INTERVAL_MINUTES,
      1,
      59
    ),
    // MIN_FOLLOWERS bilgi amaçlıdır: uygulama filtreleme yapmaz
    // (sabit streamers.json listesi dinlenir) — bkz. PHASES.md Faz 10 kararı
    minFollowers: parseIntEnv("MIN_FOLLOWERS", process.env.MIN_FOLLOWERS, DEFAULTS.MIN_FOLLOWERS, 0, null),
    enableMarkdown:
      process.env.ENABLE_MARKDOWN != null
        ? String(process.env.ENABLE_MARKDOWN).trim().toLowerCase() === "true"
        : DEFAULTS.ENABLE_MARKDOWN,
    streamers: loadStreamers(),
  };
}
