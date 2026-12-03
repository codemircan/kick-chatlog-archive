import { test, describe } from "node:test";
import assert from "node:assert/strict";

// ---- Mock Octokit -------------------------------------------------

function makeMockOctokit({ getFileResponses = [], putResponses = [] } = {}) {
  const calls = [];
  let getFileIdx = 0;
  let putFileIdx = 0;

  return {
    calls,
    async request(route, params) {
      calls.push({ route, params });
      if (route.startsWith("GET ")) {
        const resp = getFileResponses[Math.min(getFileIdx, getFileResponses.length - 1)];
        getFileIdx++;
        if (resp instanceof Error) throw resp;
        return resp;
      }
      if (route.startsWith("PUT ")) {
        const resp = putResponses[Math.min(putFileIdx, putResponses.length - 1)];
        putFileIdx++;
        if (resp instanceof Error) throw resp;
        return resp;
      }
      throw new Error(`Beklenmeyen route: ${route}`);
    },
  };
}

function httpError(status, message = "err", headers = {}) {
  const err = new Error(message);
  err.status = status;
  err.response = { headers };
  return err;
}

function okGet(sha) {
  return { status: 200, data: { sha } };
}

function okPut(sha, commitSha) {
  return { status: 201, data: { content: { sha }, commit: { sha: commitSha } } };
}

const VALID = { token: "ghp_fake", owner: "codemircan", repo: "kick-chatlog-archive" };
const PATH = "chatlogs/xqc/2026/12/03/messages.json";

// ---- createPusher parametre doğrulaması ---------------------------

describe("createPusher parametreler", () => {
  test("eksik token hata fırlatır", async () => {
    const { createPusher } = await import("../src/github/pusher.js");
    assert.throws(() => createPusher({ owner: "o", repo: "r" }), /token gerekli/);
    assert.throws(() => createPusher({ token: "", owner: "o", repo: "r" }), /token gerekli/);
  });

  test("eksik owner/repo hata fırlatır", async () => {
    const { createPusher } = await import("../src/github/pusher.js");
    assert.throws(() => createPusher({ token: "t", repo: "r" }), /owner gerekli/);
    assert.throws(() => createPusher({ token: "t", owner: "o" }), /repo gerekli/);
  });
});

// ---- buildRepoPath ------------------------------------------------

describe("buildRepoPath", () => {
  test("chatlogs/username/year/month/day/file yolunu üretir", async () => {
    const { buildRepoPath } = await import("../src/github/pusher.js");
    const p = buildRepoPath("xqc", "2026-12-03T10:00:00.000Z", "messages.json");
    assert.equal(p, "chatlogs/xqc/2026/12/03/messages.json");
  });

  test("ay/gün sıfır dolgulu, UTC", async () => {
    const { buildRepoPath } = await import("../src/github/pusher.js");
    assert.equal(
      buildRepoPath("xqc", "2026-01-05T23:30:00+02:00", "messages.md"),
      "chatlogs/xqc/2026/01/05/messages.md"
    );
  });

  test("geçersiz girdileri reddeder", async () => {
    const { buildRepoPath } = await import("../src/github/pusher.js");
    assert.throws(() => buildRepoPath("../evil", "2026-12-03T00:00:00Z", "a.json"), /Geçersiz kanal/);
    assert.throws(() => buildRepoPath("xqc", "bad-date", "a.json"), /Geçersiz timestamp/);
    assert.throws(() => buildRepoPath("xqc", "2026-12-03T00:00:00Z", "../../x"), /Geçersiz dosya/);
  });
});

// ---- buildCommitMessage -------------------------------------------

describe("buildCommitMessage", () => {
  test("chatlogs: username - YYYY-MM-DD formatı", async () => {
    const { buildCommitMessage } = await import("../src/github/pusher.js");
    assert.equal(
      buildCommitMessage("paymoneywubby", "2026-12-03T18:00:00.000Z"),
      "chatlogs: paymoneywubby - 2026-12-03"
    );
  });

  test("geçersiz timestamp reddedilir", async () => {
    const { buildCommitMessage } = await import("../src/github/pusher.js");
    assert.throws(() => buildCommitMessage("xqc", "not-a-date"), /Geçersiz timestamp/);
  });
});

// ---- toBase64 -----------------------------------------------------

describe("toBase64", () => {
  test("UTF-8 içeriği doğru kodlar", async () => {
    const { toBase64 } = await import("../src/github/pusher.js");
    // "hello" → aGVsbG8=
    assert.equal(toBase64("hello"), "aGVsbG8=");
    // Türkçe karakterler UTF-8 olarak kodlanmalı
    const b64 = toBase64("Türkçe şğüİ");
    assert.equal(Buffer.from(b64, "base64").toString("utf-8"), "Türkçe şğüİ");
  });

  test("string olmayan içerik reddedilir", async () => {
    const { toBase64 } = await import("../src/github/pusher.js");
    assert.throws(() => toBase64(123), /content bir string/);
  });
});

// ---- pushFile -----------------------------------------------------

describe("pushFile", () => {
  test("yeni dosya: GET 404 → PUT sha'sız (create)", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(404, "Not Found")],
      putResponses: [okPut("newsha", "commit1")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const result = await pusher.pushFile(PATH, '{"a":1}', "chatlogs: xqc - 2026-12-03");

    assert.equal(result.ok, true);
    assert.equal(result.created, true);
    assert.equal(result.sha, "newsha");
    assert.equal(result.commitSha, "commit1");

    // GET ve PUT çağrıldı
    const get = mock.calls.find((c) => c.route.startsWith("GET"));
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    assert.ok(get, "GET çağrılıyor");
    assert.ok(put, "PUT çağrılıyor");

    // PUT parametreleri
    assert.equal(put.params.owner, "codemircan");
    assert.equal(put.params.repo, "kick-chatlog-archive");
    assert.equal(put.params.path, PATH);
    assert.equal(put.params.message, "chatlogs: xqc - 2026-12-03");
    assert.equal(put.params.content, Buffer.from('{"a":1}', "utf-8").toString("base64"));
    assert.equal("sha" in put.params, false, "yeni dosyada sha gönderilmemeli");
  });

  test("mevcut dosya: GET sha → PUT sha'lı (update)", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [okGet("oldsha")],
      putResponses: [okPut("updatedsha", "commit2")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const result = await pusher.pushFile(PATH, "yeni içerik", "chatlogs: xqc - 2026-12-03");

    assert.equal(result.created, false);
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    assert.equal(put.params.sha, "oldsha", "güncellemede sha gönderilmeli");
  });

  test("sahte token (401) → açıklayıcı hata", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(401, "Bad credentials")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(
      () => pusher.pushFile(PATH, "x", "msg"),
      /token geçersiz veya yetkisiz \(401\)/
    );
  });

  test("rate limit (403 + x-ratelimit-remaining:0) → sıfırlanma zamanıyla hata", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    const mock = makeMockOctokit({
      getFileResponses: [
        httpError(403, "API rate limit exceeded", {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(reset),
        }),
      ],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(
      () => pusher.pushFile(PATH, "x", "msg"),
      (err) => {
        assert.ok(err.message.includes("rate limit aşıldı"), err.message);
        assert.ok(err.message.includes(new Date(reset * 1000).toISOString()), err.message);
        return true;
      }
    );
  });

  test("404 repo → açıklayıcı hata", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(404, "Not Found")],
      putResponses: [httpError(404, "Not Found")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(
      () => pusher.pushFile(PATH, "x", "msg"),
      /bulunamadı \(404\)/
    );
  });

  test("409 çakışma → tekrar deneme mesajı", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [okGet("sha1")],
      putResponses: [httpError(409, "Conflict")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile(PATH, "x", "msg"), /Çakışma \(409\)/);
  });

  test("path traversal reddedilir (API çağrısı yapılmaz)", async () => {
    const mock = makeMockOctokit();
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile("../secrets.json", "x", "msg"), /Geçersiz repo yolu/);
    await assert.rejects(() => pusher.pushFile("/abs/path.json", "x", "msg"), /Geçersiz repo yolu/);
    assert.equal(mock.calls.length, 0, "API çağrısı yapılmamalı");
  });

  test("boş message reddedilir", async () => {
    const mock = makeMockOctokit();
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile(PATH, "x", ""), /message bir string/);
    assert.equal(mock.calls.length, 0);
  });
});

// ---- pushFiles ----------------------------------------------------

describe("pushFiles", () => {
  test("dosyaları sırayla push eder", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(404), httpError(404)],
      putResponses: [okPut("s1", "c1"), okPut("s2", "c2")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const results = await pusher.pushFiles([
      { path: "chatlogs/a/2026/12/03/messages.json", content: "[]", message: "m1" },
      { path: "chatlogs/a/2026/12/03/messages.md", content: "# a", message: "m1" },
    ]);

    assert.equal(results.length, 2);
    assert.equal(results[0].sha, "s1");
    assert.equal(results[1].sha, "s2");
  });

  test("hata durumunda kısmi bilgi ile fırlatır", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(404), httpError(401)],
      putResponses: [okPut("s1", "c1")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(
      () =>
        pusher.pushFiles([
          { path: "chatlogs/a/2026/12/03/messages.json", content: "[]", message: "m" },
          { path: "chatlogs/b/2026/12/03/messages.json", content: "[]", message: "m" },
        ]),
      (err) => {
        assert.match(err.message, /401/);
        assert.equal(err.pushed.length, 1, "ilk dosya push edilmişti");
        return true;
      }
    );
  });

  test("array olmayan input reddedilir", async () => {
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: makeMockOctokit() });
    await assert.rejects(() => pusher.pushFiles("not-array"), /files bir array/);
  });
});
