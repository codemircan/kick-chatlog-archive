// Faz 3 canlı test - canlı kanal ile
import { createListener } from "./src/kick/listener.js";

const STREAMERS = ["paymoneywubby"];

console.log("Canlı test:", STREAMERS.join(", "));
console.log("Tarih:", new Date().toISOString());

let messageCount = 0;

const listener = createListener(
  STREAMERS,
  (msg) => {
    messageCount++;
    console.log(`✅ MESAJ #${messageCount} [${msg.channel}] ${msg.user}: ${msg.message.substring(0, 100)}`);
    console.log(`   timestamp: ${msg.timestamp} | reply: ${msg.reply}`);
  },
  { logger: true }
);

// 45 saniye bekle, mesaj topla
setTimeout(() => {
  console.log(`\n📊 SONUÇ:`);
  console.log(`   Toplam mesaj: ${messageCount}`);
  console.log(`   Süre: 45 sn`);
  listener.disconnect();
  process.exit(messageCount > 0 ? 0 : 1);
}, 45000);
