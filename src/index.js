import { loadConfig } from "./config/index.js";
import { createListener } from "./kick/listener.js";

try {
  const config = loadConfig();
  console.log("✅ Config yüklendi:");
  console.log(`   Repo: ${config.repoOwner}/${config.repoName}`);
  console.log(`   Streamerlar: ${config.streamers.join(", ")}`);

  console.log("\n🔌 Kick'e bağlanılıyor...");
  const listener = createListener(
    config.streamers,
    (msg) => {
      console.log(`[${msg.channel}] ${msg.user}: ${msg.message}`);
    },
    { logger: false }
  );

  console.log(`\n${config.streamers.length} kanal dinleniyor. Durdurmak için Ctrl+C`);

  // Graceful shutdown
  process.on("SIGINT", () => {
    console.log("\n\n🔌 Bağlantılar kapatılıyor...");
    listener.disconnect();
    process.exit(0);
  });
} catch (err) {
  console.error("❌ Hata:", err.message);
  process.exit(1);
}
