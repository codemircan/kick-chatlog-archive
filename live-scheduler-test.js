// Faz 7 canlı kabul testi
// 1) Varsayılan */15 scheduler gerçek node-cron ile kurulur
// 2) runNow() job'ı çağırır
// 3) Gerçek cron tetiklemesi izlenir (hızlı expression ile)
// 4) stop()/destroy() çalışır
//
// GitHub API'sine çağrı YAPMAZ — job sahte/log-only'dır.

import { createScheduler } from "./src/scheduler/index.js";

const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log(`   ${cond ? "✅" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const silent = { log() {}, error() {} };

// ---- 1. Varsayılan */15 scheduler ----------------------------------
console.log("1. Varsayılan scheduler (*/15 * * * *)...");
let jobCalls = 0;
const s1 = createScheduler({
  job: async () => {
    jobCalls++;
    return { pushed: 0, marker: "faz7" };
  },
  logger: silent,
});

check("task oluşturuldu", s1.task && typeof s1.task === "object");
check(
  "expression */15 * * * *",
  s1.task.cronExpression === "*/15 * * * *",
  `gerçek: ${s1.task.cronExpression}`
);
check("runNow/stop/destroy mevcut", typeof s1.runNow === "function" && typeof s1.stop === "function" && typeof s1.destroy === "function");

// ---- 2. runNow() job'ı çağırır --------------------------------------
console.log("\n2. runNow()...");
const r1 = await s1.runNow();
check("job çağrıldı", jobCalls === 1, `çağrı sayısı: ${jobCalls}`);
check("sonuç döndü", r1 && r1.marker === "faz7", JSON.stringify(r1));

// ---- 3. Gerçek cron tetiklemesi (hızlı expression) -------------------
console.log("\n3. Gerçek cron tetiklemesi (her saniye)...");
let tickCalls = 0;
const s2 = createScheduler({
  expression: "* * * * * *",
  name: "faz7-tick-test",
  job: async () => {
    tickCalls++;
  },
  logger: silent,
});

await new Promise((r) => setTimeout(r, 2500));
check("cron en az 1 kez tetiklendi", tickCalls >= 1, `tetikleme: ${tickCalls}`);
s2.destroy();

// ---- 4. Hata dayanıklılığı -------------------------------------------
console.log("\n4. Job hatası cron'u çökmez...");
let errLogged = 0;
const s3 = createScheduler({
  expression: "* * * * * *",
  name: "faz7-error-test",
  job: async () => {
    throw new Error("test hatası");
  },
  logger: { log() {}, error() { errLogged++; } },
});
const r3 = await s3.runNow();
check("hata yutuldu, sonuç döndü", r3 && r3.error === "test hatası", JSON.stringify(r3));
check("hata loglandı", errLogged === 1, `log: ${errLogged}`);
await new Promise((r) => setTimeout(r, 1500));
check("cron hâlâ çalışıyor (hata sonrası da)", errLogged >= 2, `log: ${errLogged}`);
s3.destroy();

// ---- 5. stop()/destroy() ---------------------------------------------
console.log("\n5. stop()/destroy()...");
let afterStop = 0;
const s4 = createScheduler({
  expression: "* * * * * *",
  name: "faz7-stop-test",
  job: async () => { afterStop++; },
  logger: silent,
});
s4.stop();
await new Promise((r) => setTimeout(r, 1500));
check("stop sonrası tetikleme yok", afterStop === 0, `çağrı: ${afterStop}`);
s4.start();
await new Promise((r) => setTimeout(r, 1500));
check("start sonrası tekrar tetiklenir", afterStop >= 1, `çağrı: ${afterStop}`);
s4.destroy();

// ---- Sonuç -------------------------------------------------------------
s1.destroy();
const failed = results.filter((r) => !r.ok);
console.log(`\n📊 SONUÇ: Faz 7 kabul testi ${failed.length === 0 ? "GEÇTİ" : "KALDI"}`);
console.log(`   ${results.length - failed.length}/${results.length} kontrol geçti`);
process.exit(failed.length === 0 ? 0 : 1);
