// Faz 4 uçtan uca doğrulama: canlı Kick akışı → listener → collector normalize
import { createListener } from "./src/kick/listener.js";
import { createCollector } from "./src/collector/index.js";

const STREAMERS = ["paymoneywubby"];
const collector = createCollector();

console.log("Canlı collector testi:", STREAMERS.join(", "));

const listener = createListener(
  STREAMERS,
  (msg) => {
    // msg zaten normalize (listener collector'ı kullanıyor) — collector'a tekrar geçirmeden
    // ham veriyi collector üzerinden de doğrulamak için normalizeMessage ile karşılaştır
    collector.collect(msg.channel, {
      content: msg.message,
      created_at: msg.timestamp,
      sender: { username: msg.user },
      reply: msg.reply ? { content: msg.reply } : undefined,
    });
  },
  { logger: true }
);

setTimeout(() => {
  const all = collector.drain();
  console.log(`\n📊 SONUÇ: ${all.length} mesaj collector'da`);
  console.log("\nİlk 3 normalize mesaj (JSON):");
  for (const m of all.slice(0, 3)) {
    console.log(JSON.stringify(m));
  }

  // Şema doğrulaması
  const valid =
    all.length > 0 &&
    all.every(
      (m) =>
        typeof m.channel === "string" &&
        typeof m.user === "string" &&
        typeof m.message === "string" &&
        !Number.isNaN(Date.parse(m.timestamp)) &&
        m.timestamp.endsWith("Z") &&
        (m.reply === null || typeof m.reply === "string")
    );
  console.log("\nŞema geçerli:", valid);

  listener.disconnect();
  process.exit(all.length > 0 && valid ? 0 : 1);
}, 30000);
