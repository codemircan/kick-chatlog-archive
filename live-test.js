// Faz 3 canlı bağlantı testi
import { loadConfig } from "../src/config/index.js";
import { createListener } from "../src/kick/listener.js";

const config = loadConfig();
console.log("Streamerlar:", config.streamers.join(", "));

let messageCount = 0;
const listener = createListener(
  config.streamers.slice(0, 2), // İlk 2 streamer ile test
  (msg) => {
    messageCount++;
    console.log(`[${msg.channel}] ${msg.user}: ${msg.message.substring(0, 50)}`);
  },
  { logger: true }
);

// 10 saniye sonra kapat
setTimeout(() => {
  console.log(`\n📊 Toplam mesaj: ${messageCount}`);
  listener.disconnect();
  process.exit(0);
}, 10000);
