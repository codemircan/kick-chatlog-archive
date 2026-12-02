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
 * Yapılandırmayı yükle ve doğrula
 * @throws {Error} Eksik zorunlu alan varsa
 * @returns {{ githubToken: string, repoOwner: string, repoName: string, pushIntervalMinutes: number, minFollowers: number, streamers: string[] }}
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
    pushIntervalMinutes: parseInt(process.env.PUSH_INTERVAL_MINUTES || DEFAULTS.PUSH_INTERVAL_MINUTES, 10),
    minFollowers: parseInt(process.env.MIN_FOLLOWERS || DEFAULTS.MIN_FOLLOWERS, 10),
    streamers: loadStreamers(),
  };
}
