// Faz 8: Ana giriş — config yükle, uygulamayı başlat, kapanışı yönet.
//
// Kapanış yolları (hepsi aynı stop() yolunu kullanır):
//   - SIGINT / SIGTERM (Ctrl+C, kill)
//   - stdin'e "q" + Enter yazmak
import { loadConfig } from "./config/index.js";
import { createApp } from "./app.js";

function main() {
  const config = loadConfig();

  // Per-message loglar açıktır; LOG_MESSAGES=false ile susturulabilir
  const logMessages = !["false", "0", "no"].includes(String(process.env.LOG_MESSAGES ?? "").toLowerCase());

  const app = createApp({
    config,
    logMessages,
    ...(process.env.STAGING_DIR ? { baseDir: process.env.STAGING_DIR } : {}),
  });

  let shuttingDown = false;
  const shutdown = async (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n\n🔌 ${reason} alındı — kapatılıyor...`);

    // Watchdog: stop() asılı kalırsa (ör. kilitli dosya) process zorla çıkar
    const watchdog = setTimeout(() => {
      console.error("⚠️ Kapatma 10 sn içinde tamamlanmadı — zorla çıkılıyor");
      process.exit(1);
    }, 10_000);

    try {
      await app.stop();
      clearTimeout(watchdog);
      process.exit(0);
    } catch (err) {
      clearTimeout(watchdog);
      console.error("⚠️ Kapatma hatası:", err.message);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  // Pratik kapanış: "q" + Enter (Windows'ta kill ile sinyal
  // handler'ı tetiklenmediğinden testler de bunu kullanır)
  if (process.stdin.isTTY || process.stdin.readable) {
    process.stdin.on("data", (chunk) => {
      const text = String(chunk).trim().toLowerCase();
      if (text === "q" || text === "quit" || text === "exit") {
        void shutdown(`stdin "${text}"`);
      }
    });
    process.stdin.resume();
  }

  app.start();
}

try {
  main();
} catch (err) {
  console.error("❌ Başlatma hatası:", err.message);
  process.exit(1);
}
