import { test, describe } from "node:test";
import assert from "node:assert/strict";

// ---- Yardımcılar ----------------------------------------------------

const baseConfig = (overrides = {}) => ({
  githubToken: "ghp_fake",
  repoOwner: "codemircan",
  repoName: "kick-chatlog-archive",
  pushIntervalMinutes: 15,
  minFollowers: 10000,
  streamers: ["xqc", "rraene"],
  ...overrides,
});

const msg = (channel, user, message) => ({
  channel,
  user,
  message,
  timestamp: "2026-12-03T10:00:00.000Z",
  reply: null,
});

/**
 * Tüm bağımlılıkları mock'lar; çağrı sırasını `order` alanında toplar.
 */
function makeDeps({ writeImpl, pushImpl } = {}) {
  const order = [];
  const calls = { listener: [], scheduler: [], pusher: [], write: [], push: [], logs: [], errors: [] };

  const listenerHandle = {
    disconnected: false,
    disconnect() {
      this.disconnected = true;
    },
  };
  const listenerFactory = (streamers, onMessage, opts) => {
    calls.listener.push({ streamers, onMessage, opts });
    return listenerHandle;
  };

  const task = {
    stopped: false,
    destroyed: false,
    getNextRun: () => new Date("2026-12-03T12:00:00.000Z"),
    stop() {
      this.stopped = true;
    },
    start() {
      this.stopped = false;
    },
    destroy() {
      this.destroyed = true;
    },
  };
  const schedulerFactory = ({ job, expression, name, logger }) => {
    calls.scheduler.push({ job, expression, name, logger });
    return {
      task,
      runNow: () => job(),
      stop: () => task.stop(),
      start: () => task.start(),
      destroy: () => task.destroy(),
    };
  };

  const pusher = { pushFile: async () => ({ ok: true }) };
  const pusherFactory = (opts) => {
    calls.pusher.push(opts);
    return pusher;
  };

  // Kayıt sarmalayıcısı: özel impl başarılı olursa calls'a yazılır
  // (hatalı denemeler çağrı kaydına girmez — çağrı = başarılı yazımdır)
  const writeMessages = async (msgs, opts) => {
    const res = writeImpl
      ? await writeImpl(msgs, opts)
      : { total: msgs.length, files: [{ channel: msgs[0]?.channel, date: "2026-12-03", dir: "/d" }] };
    order.push("write");
    calls.write.push({ msgs: msgs.map((m) => ({ ...m })), opts });
    return res;
  };

  const pushLogs = async (opts) => {
    const res = pushImpl ? await pushImpl(opts) : { pushed: 2, failed: 0, errors: [], files: [] };
    order.push("push");
    calls.push.push(opts);
    return res;
  };

  const logger = {
    log: (...a) => calls.logs.push(a.map(String).join(" ")),
    error: (...a) => calls.errors.push(a.map(String).join(" ")),
  };

  return { order, calls, listenerFactory, schedulerFactory, pusherFactory, writeMessages, pushLogs, logger, task, listenerHandle, pusher };
}

async function makeApp(overrides = {}, deps = null) {
  const { writeImpl, pushImpl, ...appOverrides } = overrides;
  const d = deps ?? makeDeps({ writeImpl, pushImpl });
  const { createApp } = await import("../src/app.js");
  const app = createApp({
    config: baseConfig(),
    ...d,
    ...appOverrides,
  });
  return { app, deps: d };
}

const tick = () => new Promise((r) => setImmediate(r));

// ---- createApp doğrulama --------------------------------------------

describe("createApp config doğrulama", () => {
  test("config yoksa hata fırlatır", async () => {
    const { createApp } = await import("../src/app.js");
    assert.throws(() => createApp({}), /config gerekli/);
  });

  test("eksik githubToken/repoOwner/repoName hata fırlatır", async () => {
    const { createApp } = await import("../src/app.js");
    const deps = makeDeps();
    assert.throws(() => createApp({ config: baseConfig({ githubToken: "" }), ...deps }), /config.githubToken gerekli/);
    assert.throws(() => createApp({ config: baseConfig({ repoOwner: undefined }), ...deps }), /config.repoOwner gerekli/);
    assert.throws(() => createApp({ config: baseConfig({ repoName: "" }), ...deps }), /config.repoName gerekli/);
  });

  test("boş streamers hata fırlatır", async () => {
    const { createApp } = await import("../src/app.js");
    const deps = makeDeps();
    assert.throws(() => createApp({ config: baseConfig({ streamers: [] }), ...deps }), /streamers/);
    assert.throws(() => createApp({ config: baseConfig({ streamers: "xqc" }), ...deps }), /streamers/);
  });

  test("pusher token/owner/repo ile oluşturulur (fail-fast)", async () => {
    const { app, deps } = await makeApp();
    assert.equal(deps.calls.pusher.length, 1);
    assert.deepEqual(deps.calls.pusher[0], {
      token: "ghp_fake",
      owner: "codemircan",
      repo: "kick-chatlog-archive",
    });
    assert.equal(app.pusher, deps.pusher);
  });

  test("geçersiz pushIntervalMinutes cron'a çevrilirken hata verir", async () => {
    const { createApp } = await import("../src/app.js");
    const deps = makeDeps();
    for (const bad of [0, 60, 15.5, "abc", -1]) {
      assert.throws(
        () => createApp({ config: baseConfig({ pushIntervalMinutes: bad }), ...deps }),
        /1-59 arası tam sayı/,
        `değer: ${bad}`
      );
    }
  });
});

// ---- start ------------------------------------------------------------

describe("app.start", () => {
  test("listener config.streamers ile çağrılır, handleMessage bağlanır", async () => {
    const { app, deps } = await makeApp();
    app.start();

    assert.equal(deps.calls.listener.length, 1);
    const call = deps.calls.listener[0];
    assert.deepEqual(call.streamers, ["xqc", "rraene"]);
    assert.equal(typeof call.onMessage, "function");
    assert.equal(call.opts.logger, true);

    // listener'dan gelen mesaj handleMessage'a ulaşır
    call.onMessage(msg("xqc", "alice", "merhaba"));
    assert.equal(app.stats.messages, 1);
    assert.equal(app.stats.buffered, 1);
  });

  test("scheduler */15 * * * * ile kaydedilir (pushIntervalMinutes=15)", async () => {
    const { app, deps } = await makeApp();
    app.start();

    assert.equal(deps.calls.scheduler.length, 1);
    const s = deps.calls.scheduler[0];
    assert.equal(s.expression, "*/15 * * * *");
    assert.equal(s.name, "chatlog-push");
    assert.equal(typeof s.job, "function");
    assert.equal(app.expression, "*/15 * * * *");
  });

  test("pushIntervalMinutes=1 → */1 * * * *", async () => {
    const { app, deps } = await makeApp({ config: baseConfig({ pushIntervalMinutes: 1 }) });
    app.start();
    assert.equal(deps.calls.scheduler[0].expression, "*/1 * * * *");
  });

  test("startup logları repo/streamer/aralık/staging içerir", async () => {
    const { app, deps } = await makeApp({ baseDir: "/tmp/staging" });
    app.start();

    const all = deps.calls.logs.join("\n");
    assert.match(all, /Repo: codemircan\/kick-chatlog-archive/);
    assert.match(all, /Streamerlar: xqc, rraene/);
    assert.match(all, /Push aralığı: 15 dk \(\*\/15 \* \* \* \*\)/);
    assert.match(all, /Staging: \/tmp\/staging/);
    assert.match(all, /Kick'e bağlanılıyor \(2 kanal\)/);
    assert.match(all, /İlk push: 2026-12-03T12:00:00\.000Z/);
  });

  test("ikinci start() no-op'tur", async () => {
    const { app, deps } = await makeApp();
    app.start();
    app.start();
    assert.equal(deps.calls.listener.length, 1);
    assert.equal(deps.calls.scheduler.length, 1);
    assert.equal(app.started, true);
  });
});

// ---- flush ------------------------------------------------------------

describe("buffer flush", () => {
  test("messageLimit aşılınca otomatik flush", async () => {
    const { app, deps } = await makeApp({ messageLimit: 2 });
    app.start();

    app.handleMessage(msg("xqc", "a", "1"));
    assert.equal(deps.calls.write.length, 0, "eşik dolmadan yazılmaz");

    app.handleMessage(msg("xqc", "b", "2"));
    await tick();

    assert.equal(deps.calls.write.length, 1);
    assert.equal(deps.calls.write[0].msgs.length, 2);
    const { DEFAULT_BASE_DIR } = await import("../src/storage/writer.js");
    assert.equal(deps.calls.write[0].opts.baseDir, DEFAULT_BASE_DIR, "varsayılan staging kullanılır");
    assert.equal(app.stats.buffered, 0, "flush sonrası buffer boş");
    assert.equal(app.stats.flushes, 1);
    assert.equal(app.stats.flushedMessages, 2);
  });

  test("flushInterval timer'ı periyodik flush yapar", async () => {
    const { app, deps } = await makeApp({ flushIntervalMs: 40, messageLimit: 1000 });
    app.start();
    app.handleMessage(msg("xqc", "a", "selam"));

    await new Promise((r) => setTimeout(r, 150));
    assert.ok(deps.calls.write.length >= 1, `timer flush yapmalı (gerçek: ${deps.calls.write.length})`);
    assert.equal(app.stats.buffered, 0);
    await app.stop();
  });

  test("boş buffer flush'u write çağırmaz", async () => {
    const { app, deps } = await makeApp();
    app.start();
    const res = await app.flush();
    assert.equal(res.total, 0);
    assert.equal(deps.calls.write.length, 0);
  });

  test("yazım hatasında batch buffer'a geri alınır, sıra korunur", async () => {
    let fail = true;
    const writeImpl = async (msgs, opts) => {
      if (fail) throw new Error("disk dolu");
      return { total: msgs.length, files: [] };
    };
    const { app, deps } = await makeApp({ messageLimit: 2, writeImpl });
    app.start();

    app.handleMessage(msg("xqc", "a", "1"));
    app.handleMessage(msg("xqc", "b", "2")); // eşik → flush → hata
    await tick();

    assert.equal(app.stats.writeErrors, 1);
    assert.equal(app.stats.buffered, 2, "mesajlar kaybolmamalı");
    assert.match(deps.calls.errors.join("\n"), /disk dolu/);

    // yeni mesaj gelir, sonra başarılı flush hepsini sırayla yazar
    app.handleMessage(msg("xqc", "c", "3"));
    fail = false;
    await app.flush();

    assert.equal(deps.calls.write.length, 1);
    assert.deepEqual(
      deps.calls.write[0].msgs.map((m) => m.user),
      ["a", "b", "c"],
      "sıra korunmalı"
    );
    assert.equal(app.stats.buffered, 0);
    assert.equal(app.stats.writeErrors, 1);
  });
});

// ---- pushJob (runPush) ------------------------------------------------

describe("pushJob", () => {
  test("önce flush, sonra pushLogs (sıra doğru)", async () => {
    const { app, deps } = await makeApp();
    app.start();
    app.handleMessage(msg("xqc", "a", "merhaba"));

    const res = await app.runPush();

    assert.deepEqual(deps.order, ["write", "push"], "flush push'tan önce olmalı");
    assert.equal(res.pushed, 2);
    assert.equal(app.stats.pushes, 1);
    assert.equal(app.stats.pushedFiles, 2);
  });

  test("pushLogs pusher+baseDir+cleanup:true ile çağrılır", async () => {
    const { app, deps } = await makeApp({ baseDir: "/staging" });
    app.start();
    await app.runPush();

    assert.equal(deps.calls.push.length, 1);
    const opts = deps.calls.push[0];
    assert.equal(opts.pusher, deps.pusher);
    assert.equal(opts.baseDir, "/staging");
    assert.equal(opts.cleanup, true);
    assert.equal(opts.logger, deps.logger);
  });

  test("boş buffer'da da pushLogs çağrılır (diskte bekleyen olabilir)", async () => {
    const { app, deps } = await makeApp();
    app.start();
    await app.runPush();
    assert.equal(deps.calls.write.length, 0, "boş buffer'da disk yazımı yok");
    assert.equal(deps.calls.push.length, 1, "yine de push yapılır");
  });

  test("flush hatasında pushLogs çağrılmaz, hata yayılır", async () => {
    const writeImpl = async () => {
      throw new Error("disk yazım hatası");
    };
    const { app, deps } = await makeApp({ writeImpl });
    app.start();
    app.handleMessage(msg("xqc", "a", "x"));

    await assert.rejects(() => app.runPush(), /disk yazım hatası/);
    assert.equal(deps.calls.push.length, 0);
    assert.equal(app.stats.pushes, 0);
  });

  test("pushLogs hatası stats'e yazılmaz, hata yayılır (scheduler yutar)", async () => {
    const pushImpl = async () => {
      throw new Error("GitHub rate limit aşıldı");
    };
    const { app } = await makeApp({ pushImpl });
    app.start();

    await assert.rejects(() => app.runPush(), /rate limit/);
    assert.equal(app.stats.pushes, 0);
    assert.equal(app.stats.pushErrors, 0);
  });

  test("kısmi push hatası pushErrors'a yazılır", async () => {
    const pushImpl = async () => ({ pushed: 3, failed: 2, errors: [{ path: "p", error: "401" }], files: [] });
    const { app } = await makeApp({ pushImpl });
    app.start();
    await app.runPush();
    assert.equal(app.stats.pushes, 1);
    assert.equal(app.stats.pushedFiles, 3);
    assert.equal(app.stats.pushErrors, 2);
  });
});

// ---- kısmi flush + push/flush sıralaması (inceleme düzeltmeleri) --------

describe("inceleme düzeltmeleri: flush", () => {
  test("kısmi yazım hatasında yalnızca yazılmayan mesajlar geri alınır (C1)", async () => {
    let failOnce = true;
    const writeImpl = async (msgs) => {
      if (failOnce) {
        failOnce = false;
        const err = new Error("ikinci grup başarısız");
        err.writtenMessages = msgs.slice(0, 1);
        err.pendingMessages = msgs.slice(1);
        throw err;
      }
      return { total: msgs.length, files: [] };
    };
    const { app, deps } = await makeApp({ messageLimit: 3, writeImpl });
    app.start();

    app.handleMessage(msg("xqc", "a", "1"));
    app.handleMessage(msg("xqc", "b", "2"));
    app.handleMessage(msg("xqc", "c", "3")); // eşik → flush → kısmi hata
    await tick();

    assert.equal(app.stats.writeErrors, 1);
    assert.equal(app.stats.buffered, 2, "yalnızca yazılmayan 2 mesaj geri alınmalı");
    assert.equal(app.stats.flushedMessages, 1, "kısmen yazılmış mesaj sayılmalı");

    await app.flush();

    assert.equal(deps.calls.write.length, 1, "ilk deneme hataydı, başarılı çağrı kaydına girmez");
    assert.deepEqual(
      deps.calls.write[0].msgs.map((m) => m.user),
      ["b", "c"],
      "yalnızca pending mesajlar tekrar yazılır (çoğalma yok)"
    );
    assert.equal(app.stats.buffered, 0);
    assert.equal(app.stats.flushedMessages, 3, "toplam: 1 kısmi + 2 tam");
  });

  test("pushLogs sürerken paralel flush push bitene kadar bekler (I6)", async () => {
    let releasePush;
    const pushGate = new Promise((r) => (releasePush = r));
    const events = [];
    const pushImpl = async () => {
      events.push("push-start");
      await pushGate;
      events.push("push-end");
      return { pushed: 1, failed: 0, errors: [], files: [] };
    };
    const { app, deps } = await makeApp({ pushImpl });
    app.start();
    app.handleMessage(msg("xqc", "a", "1"));

    const pushPromise = app.runPush(); // ön flush (write) + pushLogs kapıda
    await tick();
    assert.deepEqual(events, ["push-start"], "pushLogs başlamış olmalı");
    assert.equal(deps.calls.write.length, 1, "pre-push flush tamam");

    app.handleMessage(msg("xqc", "b", "2")); // push sürerken gelir
    const flushPromise = app.flush();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(deps.calls.write.length, 1, "push bitmeden yeni yazım olmamalı");
    assert.equal(app.stats.buffered, 1);

    releasePush();
    await pushPromise;
    await flushPromise;

    assert.deepEqual(events, ["push-start", "push-end"]);
    assert.deepEqual(deps.order, ["write", "push", "write"], "sıra: flush → push → flush");
    assert.equal(deps.calls.write[1].msgs.length, 1, "push sonrası flush yazdı");
    assert.equal(app.stats.buffered, 0);
  });
});

// ---- stop ---------------------------------------------------------------

describe("app.stop", () => {
  test("kalan buffer'ı yazar, scheduler destroy, listener disconnect", async () => {
    const { app, deps } = await makeApp();
    app.start();
    app.handleMessage(msg("xqc", "a", "son mesaj"));

    await app.stop();

    assert.equal(deps.calls.write.length, 1, "kalan mesajlar yazılmalı");
    assert.equal(deps.calls.write[0].msgs.length, 1);
    assert.equal(deps.task.destroyed, true);
    assert.equal(deps.listenerHandle.disconnected, true);
    assert.equal(app.started, false);
    assert.match(deps.calls.logs.join("\n"), /Uygulama durduruldu/);
  });

  test("duraklatma sonrası timer flush yapmaz", async () => {
    const { app, deps } = await makeApp({ flushIntervalMs: 40 });
    app.start();
    await app.stop();
    const count = deps.calls.write.length;
    app.handleMessage(msg("xqc", "a", "geç"));
    await new Promise((r) => setTimeout(r, 150));
    // stop sonrası timer kapalı; buffer birikir ama timer flush'u olmaz
    assert.equal(deps.calls.write.length, count, "timer kapanmış olmalı");
    assert.equal(app.stats.buffered, 1);
  });

  test("idempotent: iki kez stop ve start'sız stop güvenli", async () => {
    const { app, deps } = await makeApp();
    await app.stop(); // start'sız
    assert.equal(deps.calls.write.length, 0);

    app.start();
    await app.stop();
    await app.stop();
    assert.equal(deps.listenerHandle.disconnected, true);
    assert.equal(deps.task.destroyed, true);
  });

  test("devam eden push stop'ta beklenir ve tamamlanır", async () => {
    let releasePush;
    const pushGate = new Promise((r) => (releasePush = r));
    const pushImpl = async () => {
      await pushGate;
      return { pushed: 1, failed: 0, errors: [], files: [] };
    };
    const { app, deps } = await makeApp({ pushImpl });
    app.start();

    const pushPromise = app.runPush(); // devam ediyor
    await tick();
    const stopPromise = app.stop(); // push bitene kadar beklemeli
    let stopDone = false;
    stopPromise.then(() => (stopDone = true));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(stopDone, false, "stop push'un bitmesini beklemeli");

    releasePush();
    await pushPromise;
    await stopPromise;

    assert.equal(app.stats.pushes, 1, "push tamamlanmış olmalı");
    assert.equal(deps.listenerHandle.disconnected, true);
  });
});

// ---- stats ----------------------------------------------------------------

describe("stats", () => {
  test("stats snapshot'i döner,.started buffer içerir", async () => {
    const { app } = await makeApp();
    app.start();
    app.handleMessage(msg("xqc", "a", "1"));
    app.handleMessage(msg("xqc", "b", "2"));

    const s = app.stats;
    assert.equal(s.messages, 2);
    assert.equal(s.buffered, 2);
    assert.equal(s.started, true);
    assert.equal(s.flushes, 0);
    assert.equal(s.pushes, 0);

    // snapshot bağımsız (kopya)
    s.messages = 999;
    assert.equal(app.stats.messages, 2);
  });
});

// ---- moderasyon & tekilleştirme -------------------------------------------

describe("moderasyon ve id tekilleştirme", () => {
  test("aynı id ve yıldızlı içerik duplicate oluşturmaz, orijinali korur", async () => {
    const { app, deps } = await makeApp();
    app.start();

    app.handleMessage({ ...msg("xqc", "u1", "orijinal"), id: "id-1" });
    app.handleMessage({ ...msg("xqc", "u1", "****"), id: "id-1" });
    app.handleMessage({ ...msg("xqc", "u1", "tekrar"), id: "id-1" });

    assert.equal(app.stats.messages, 1);
    await app.flush();
    assert.equal(deps.calls.write.length, 1);
    assert.equal(deps.calls.write[0].msgs.length, 1);
    assert.equal(deps.calls.write[0].msgs[0].message, "orijinal");
  });

  test("bufferdaki mesaj silinince orijinal içerik korunarak deleted işaretlenir", async () => {
    const { app, deps } = await makeApp();
    app.start();

    app.handleMessage({ ...msg("xqc", "u1", "kötü söz"), id: "id-del" });
    app.handleModeration({
      type: "delete",
      channel: "xqc",
      messageId: "id-del",
      deletedAt: "2026-12-03T12:01:00.000Z",
      deletedBy: "mod",
    });

    await app.flush();
    const written = deps.calls.write[0].msgs[0];
    assert.equal(written.message, "kötü söz");
    assert.equal(written.deleted, true);
    assert.equal(written.deletedAt, "2026-12-03T12:01:00.000Z");
    assert.equal(written.deletedBy, "mod");
  });
});
