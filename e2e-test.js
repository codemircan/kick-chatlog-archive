// Faz 5 uçtan uca doğrulama: canlı Kick akışı → collector → storage writer
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createListener } from "./src/kick/listener.js";
import { appendMessages, readMessages } from "./src/storage/writer.js";

const STREAMERS = ["paymoneywubby"];
const base = await mkdtemp(join(tmpdir(), "chatlog-e2e-"));
console.log("Staging dizini:", base);

let received = 0;
const buffer = [];

const listener = createListener(
  STREAMERS,
  (msg) => {
    received++;
    buffer.push(msg);
  },
  { logger: true }
);

setTimeout(async () => {
  console.log(`\n1. ${buffer.length} mesaj toplandı, diske yazılıyor...`);

  const result = await appendMessages(buffer, { baseDir: base });
  console.log("   appendMessages:", JSON.stringify(result));

  // 2. Aynı gün ikinci append (Faz 6 push senaryosu: gün içinde biriken veri)
  await appendMessages(buffer.slice(0, 5), { baseDir: base });

  const dir = result.files[0].dir;
  const jsonRaw = await readFile(join(dir, "messages.json"), "utf-8");
  const mdRaw = await readFile(join(dir, "messages.md"), "utf-8");
  const parsed = JSON.parse(jsonRaw);

  console.log(`\n2. Dosyalar:`);
  console.log(`   ${join(dir, "messages.json")} → ${parsed.length} mesaj`);
  console.log(`   ${join(dir, "messages.md")} → ${mdRaw.split("\n").length} satır`);

  console.log(`\n3. messages.json ilk 2 kayıt:`);
  for (const m of parsed.slice(0, 2)) console.log("   ", JSON.stringify(m));

  console.log(`\n4. messages.md ilk 6 satır:`);
  for (const line of mdRaw.split("\n").slice(0, 6)) console.log("   ", line);

  // 5. readMessages round-trip
  const reread = await readMessages(result.files[0].channel, result.files[0].date, { baseDir: base });
  console.log(`\n5. readMessages round-trip: ${reread.length} mesaj`);

  // Şema doğrulaması
  const valid =
    received > 0 &&
    parsed.length === buffer.length + 5 &&
    parsed.every(
      (m) =>
        typeof m.channel === "string" &&
        typeof m.user === "string" &&
        typeof m.message === "string" &&
        !Number.isNaN(Date.parse(m.timestamp)) &&
        m.timestamp.endsWith("Z")
    ) &&
    mdRaw.startsWith("# paymoneywubby") &&
    reread.length === parsed.length;

  console.log(`\n📊 SONUÇ: alınan=${received} yazılan=${parsed.length} şema_geçerli=${valid}`);
  listener.disconnect();
  process.exit(valid ? 0 : 1);
}, 30000);
