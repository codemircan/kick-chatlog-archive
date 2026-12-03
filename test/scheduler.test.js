import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs = [];

async function makeTempBase() {
  const dir = await mkdtemp(join(tmpdir(), "chatlog-sched-"));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

// sessiz logger
const silent = { log() {}, error() {} };

/** temp base'e örnek log yapısı oluşturur */
async function seed(base, channel, date, { json = "[]", md = "# x\n" } = {}) {
  const [y, m, d] = date.split("-");
  const dir = join(base, channel, y, m, d);
  await mkdir(dir, { recursive: true });
  if (json != null) await writeFile(join(dir, "messages.json"), json, "utf-8");
  if (md != null) await writeFile(join(dir, "messages.md"), md, "utf-8");
  return dir;
}

function makeMockPusher({ failPaths = [] } = {}) {
  const calls = [];
  let counter = 0;
  return {
    calls,
    async pushFile(path, content, message) {
      calls.push({ path, content, message });
      if (failPaths.some((p) => path.includes(p))) {
        throw new Error("GitHub token geçersiz veya yetkisiz (401)");
      }
      counter++;
      return { ok: true, path, sha: `sha${counter}`, commitSha: `c${counter}`, created: true };
    },
  };
}

// ---- collectPendingLogs --------------------------------------------

describe("collectPendingLogs", () => {
  test("beklenen yapıdaki dosyaları toplar", async () => {
    const { collectPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();

    await seed(base, "xqc", "2026-12-03");
    await seed(base, "paymoneywubby", "2026-12-02");

    const files = await collectPendingLogs(base);

    assert.equal(files.length, 4); // 2 kanal × (json + md)
    const paths = files.map((f) => f.repoPath);
    assert.ok(paths.includes("chatlogs/xqc/2026/12/03/messages.json"));
    assert.ok(paths.includes("chatlogs/xqc/2026/12/03/messages.md"));
    assert.ok(paths.includes("chatlogs/paymoneywubby/2026/12/02/messages.json"));
    assert.ok(paths.includes("chatlogs/paymoneywubby/2026/12/02/messages.md"));
  });

  test("alanlar doğru türetilir", async () => {
    const { collectPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    await seed(base, "xqc", "2026-01-05");

    const files = await collectPendingLogs(base);
    const json = files.find((f) => f.fileName === "messages.json");

    assert.equal(json.channel, "xqc");
    assert.equal(json.date, "2026-01-05");
    assert.equal(json.repoPath, "chatlogs/xqc/2026/01/05/messages.json");
    assert.ok(json.abs.endsWith(join("xqc", "2026", "01", "05", "messages.json")));
  });

  test("dizin yoksa boş array döner", async () => {
    const { collectPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    const files = await collectPendingLogs(join(base, "yok"));
    assert.deepEqual(files, []);
  });

  test("yapıya uymayan dosyaları yok sayar", async () => {
    const { collectPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();

    // messages.json olmayan dosya adı
    const oddDir = join(base, "xqc", "2026", "12", "03");
    await mkdir(oddDir, { recursive: true });
    await writeFile(join(oddDir, "readme.txt"), "x", "utf-8");
    // yanlış derinlik
    const shallow = join(base, "top-level.json");
    await writeFile(shallow, "[]", "utf-8");

    const files = await collectPendingLogs(base);
    assert.equal(files.length, 0);
  });
});

// ---- pushPendingLogs ------------------------------------------------

describe("pushPendingLogs", () => {
  test("dosyaları push eder, commit mesajı formatı doğru", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    await seed(base, "xqc", "2026-12-03", { json: '[{"user":"a"}]', md: "# xqc\n" });
    const pusher = makeMockPusher();

    const results = await pushPendingLogs({ pusher, baseDir: base, logger: silent });

    assert.equal(results.pushed, 2);
    assert.equal(results.failed, 0);

    for (const call of pusher.calls) {
      assert.equal(call.message, "chatlogs: xqc - 2026-12-03");
    }
    const jsonCall = pusher.calls.find((c) => c.path.endsWith("messages.json"));
    assert.equal(jsonCall.content, '[{"user":"a"}]', "dosya içeriği okunup push edilmeli");
    assert.equal(jsonCall.path, "chatlogs/xqc/2026/12/03/messages.json");
  });

  test("boş staging → hiç API çağrısı yok", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    const pusher = makeMockPusher();

    const results = await pushPendingLogs({ pusher, baseDir: base, logger: silent });

    assert.equal(results.pushed, 0);
    assert.equal(pusher.calls.length, 0);
  });

  test("pusher yoksa hata fırlatır", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    await assert.rejects(
      () => pushPendingLogs({ baseDir: base, logger: silent }),
      /pusher gerekli/
    );
  });

  test("kısmi hata: biri başarısız diğeri devam eder", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    await seed(base, "xqc", "2026-12-03"); // json + md
    const pusher = makeMockPusher({ failPaths: ["messages.md"] });

    const results = await pushPendingLogs({ pusher, baseDir: base, logger: silent });

    assert.equal(results.pushed, 1);
    assert.equal(results.failed, 1);
    assert.equal(results.errors.length, 1);
    assert.match(results.errors[0].error, /401/);
    assert.equal(results.errors[0].path, "chatlogs/xqc/2026/12/03/messages.md");
  });

  test("cleanup=true: eski gün dosyalarını siler, bugünkü kalır", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    const yesterday = new Date(Date.now() - 86400000).toISOString().substring(0, 10);
    const today = new Date().toISOString().substring(0, 10);

    const oldDir = await seed(base, "xqc", yesterday);
    const todayDir = await seed(base, "xqc", today);
    const pusher = makeMockPusher();

    const results = await pushPendingLogs({ pusher, baseDir: base, cleanup: true, logger: silent });
    assert.equal(results.pushed, 4);

    // eski gün silindi
    await assert.rejects(() => stat(oldDir), { code: "ENOENT" });
    // bugün hâlâ duruyor
    const info = await stat(todayDir);
    assert.ok(info.isDirectory());
  });

  test("cleanup=true: push'u başarısız olan gün silinmez", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    const yesterday = new Date(Date.now() - 86400000).toISOString().substring(0, 10);
    const oldDir = await seed(base, "xqc", yesterday);
    const pusher = makeMockPusher({ failPaths: ["xqc"] }); // tüm xqc dosyaları başarısız

    await pushPendingLogs({ pusher, baseDir: base, cleanup: true, logger: silent });

    const info = await stat(oldDir);
    assert.ok(info.isDirectory(), "başarısız push sonrası dosya silinmemeli");
  });

  test("pusher skipped dönerse dosya başarılı sayılır (inceleme C2)", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    await seed(base, "xqc", "2026-12-03"); // json + md
    const pusher = {
      calls: [],
      async pushFile(path, content, message) {
        this.calls.push({ path, content, message });
        return { ok: true, path, sha: "s", commitSha: "c", created: false, skipped: true };
      },
    };

    const results = await pushPendingLogs({ pusher, baseDir: base, logger: silent });

    assert.equal(results.pushed, 2, "skip = uzak zaten güncel = başarılı");
    assert.equal(results.skipped, 2, "skipped sayacı raporlanmalı");
    assert.equal(results.failed, 0);
  });

  test("skip edilen eski gün de cleanup ile silinir (inceleme C2)", async () => {
    const { pushPendingLogs } = await import("../src/scheduler/index.js");
    const base = await makeTempBase();
    const yesterday = new Date(Date.now() - 86400000).toISOString().substring(0, 10);
    const oldDir = await seed(base, "xqc", yesterday);
    const pusher = {
      calls: [],
      async pushFile(path, content, message) {
        this.calls.push({ path });
        return { ok: true, path, sha: "s", commitSha: "", created: false, skipped: true };
      },
    };

    const results = await pushPendingLogs({ pusher, baseDir: base, cleanup: true, logger: silent });

    assert.equal(results.pushed, 2);
    await assert.rejects(() => stat(oldDir), { code: "ENOENT" }, "uzak güncel → yerel temizlenir");
  });
});

// ---- createScheduler -------------------------------------------------

describe("createScheduler", () => {
  function makeMockCron() {
    const scheduled = [];
    return {
      scheduled,
      schedule(expression, func, options) {
        const task = {
          expression,
          func,
          options,
          stopped: false,
          stop() { this.stopped = true; },
          start() { this.stopped = false; },
          destroy() { this.destroyed = true; },
        };
        scheduled.push(task);
        return task;
      },
    };
  }

  test("geçersiz job/expression reddedilir", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();

    assert.throws(() => createScheduler({ job: null, cron: cronMock }), /job bir function/);
    assert.throws(() => createScheduler({ job: () => {}, expression: "", cron: cronMock }), /expression bir string/);
    assert.throws(() => createScheduler({ cron: cronMock }), /job bir function/);
    assert.equal(cronMock.scheduled.length, 0, "geçersiz girdide cron kaydı olmamalı");
  });

  test("node-cron'u */15 * * * * ve noOverlap ile kaydeder", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();

    const scheduler = createScheduler({ job: async () => "ok", cron: cronMock });

    assert.equal(cronMock.scheduled.length, 1);
    const reg = cronMock.scheduled[0];
    assert.equal(reg.expression, "*/15 * * * *");
    assert.equal(reg.options.noOverlap, true, "çakışma önleme aktif olmalı");
    assert.equal(reg.options.name, "chatlog-push");
    assert.equal(typeof scheduler.runNow, "function");
    assert.equal(typeof scheduler.stop, "function");
    assert.equal(typeof scheduler.destroy, "function");
  });

  test("özel expression kullanılır", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();

    createScheduler({ job: () => {}, expression: "0 */2 * * *", cron: cronMock });

    assert.equal(cronMock.scheduled[0].expression, "0 */2 * * *");
  });

  test("runNow job'ı çağırır ve sonucu döndürür", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();
    let called = 0;

    const scheduler = createScheduler({
      job: async () => { called++; return { pushed: 7 }; },
      cron: cronMock,
      logger: silent,
    });

    const result = await scheduler.runNow();
    assert.equal(called, 1);
    assert.deepEqual(result, { pushed: 7 });
  });

  test("job hatası runNow'ı düşürmez, loglanır ve yutulur", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();
    const errors = [];

    const scheduler = createScheduler({
      job: async () => { throw new Error("rate limit aşıldı"); },
      cron: cronMock,
      logger: { log() {}, error: (...args) => errors.push(args.join(" ")) },
    });

    const result = await scheduler.runNow();
    assert.deepEqual(result, { error: "rate limit aşıldı" });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /rate limit/);

    // ikinci çağrısız da çalışmaya devam eder (inFlight kilitli değil)
    const result2 = await scheduler.runNow();
    assert.deepEqual(result2, { error: "rate limit aşıldı" });
  });

  test("eşzamanlı tetikleme: ikincisi atlanır (in-flight kilidi)", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");
    const cronMock = makeMockCron();

    let release;
    const gate = new Promise((r) => { release = r; });
    let starts = 0;

    const scheduler = createScheduler({
      job: async () => { starts++; await gate; return { done: true }; },
      cron: cronMock,
      logger: silent,
    });

    const first = scheduler.runNow(); // çalışıyor
    const second = await scheduler.runNow(); // atlanmalı
    assert.deepEqual(second, { skipped: true });
    assert.equal(starts, 1, "ikinci job başlamamalı");

    release();
    const firstResult = await first;
    assert.deepEqual(firstResult, { done: true });

    // job bitince tekrar çalışabilir
    release = () => {}; // gate artık açık
    const third = await scheduler.runNow();
    assert.deepEqual(third, { done: true });
    assert.equal(starts, 2);
  });

  test("gerçek cron tetiklenir ve job çağrılır", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");

    let runs = 0;
    const scheduler = createScheduler({
      expression: "* * * * * *", // her saniye (test için)
      job: async () => { runs++; },
      name: "test-tick",
      logger: silent,
    });

    try {
      // ilk tetikleme için 2.5 sn bekle (güvenli pay)
      await new Promise((r) => setTimeout(r, 2500));
      assert.ok(runs >= 1, `cron en az 1 kez tetiklenmeli (gerçek: ${runs})`);
    } finally {
      scheduler.destroy();
    }
  });

  test("gerçek cron: noOverlap yavaş job'da üst üste koşmayı önler", async () => {
    const { createScheduler } = await import("../src/scheduler/index.js");

    let active = 0;
    let maxActive = 0;
    let starts = 0;
    const scheduler = createScheduler({
      expression: "* * * * * *", // her saniye
      job: async () => {
        starts++;
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 1400)); // 1 sn'den uzun
        active--;
      },
      name: "test-overlap",
      logger: silent,
    });

    try {
      await new Promise((r) => setTimeout(r, 3500));
      assert.ok(starts >= 1, `en az 1 tetikleme olmalı (gerçek: ${starts})`);
      assert.equal(maxActive, 1, `job'lar üst üste koşmamalı (maxActive: ${maxActive})`);
    } finally {
      scheduler.destroy();
    }
  });
});

// ---- intervalToCron ------------------------------------------------------

describe("intervalToCron", () => {
  test("1-59 arası tam sayıdan */N * * * * üretir", async () => {
    const { intervalToCron } = await import("../src/scheduler/index.js");
    assert.equal(intervalToCron(1), "*/1 * * * *");
    assert.equal(intervalToCron(15), "*/15 * * * *");
    assert.equal(intervalToCron(59), "*/59 * * * *");
    assert.equal(intervalToCron("5"), "*/5 * * * *", "sayı string'e çevrilebilir");
  });

  test("geçersiz değerleri reddeder", async () => {
    const { intervalToCron } = await import("../src/scheduler/index.js");
    for (const bad of [0, 60, 90, -1, 15.5, "abc", null, undefined, NaN]) {
      assert.throws(() => intervalToCron(bad), /1-59 arası tam sayı/, `değer: ${String(bad)}`);
    }
  });
});
