import { test, describe } from "node:test";
import assert from "node:assert/strict";

// ---- Mock Octokit -------------------------------------------------

function makeMockOctokit({ getFileResponses = [], putResponses = [], blobResponses = [] } = {}) {
  const calls = [];
  const idx = { get: 0, put: 0, blob: 0 };

  const pick = (responses, key, label) => {
    if (responses.length === 0) {
      throw new Error(`${label} yanıtı yapılandırılmamış`);
    }
    const resp = responses[Math.min(idx[key], responses.length - 1)];
    idx[key]++;
    if (resp instanceof Error) throw resp;
    return resp;
  };

  return {
    calls,
    async request(route, params) {
      calls.push({ route, params });
      if (route.startsWith("PUT ")) return pick(putResponses, "put", "PUT");
      if (route.startsWith("GET ")) {
        if (route.includes("/git/blobs/")) return pick(blobResponses, "blob", "blob");
        return pick(getFileResponses, "get", "GET");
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

/** Uzak dosya içeriğiyle GET yanıtı (contents API, base64). */
function okGetContent(sha, content) {
  return {
    status: 200,
    data: { sha, content: Buffer.from(content, "utf-8").toString("base64"), encoding: "base64" },
  };
}

/** Git Blob API yanıtı (contents API içerik döndürmediğinde). */
function okBlob(content) {
  return {
    status: 200,
    data: { content: Buffer.from(content, "utf-8").toString("base64"), encoding: "base64" },
  };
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
      getFileResponses: [okGetContent("oldsha", "[]\n")],
      putResponses: [okPut("updatedsha", "commit2")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const result = await pusher.pushFile(PATH, '[{"user":"yeni"}]', "chatlogs: xqc - 2026-12-03");

    assert.equal(result.created, false);
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    assert.equal(put.params.sha, "oldsha", "güncellemede sha gönderilmeli");
    // birleşim: uzak [] ∪ yerel [yeni]
    const sent = JSON.parse(Buffer.from(put.params.content, "base64").toString("utf-8"));
    assert.deepEqual(sent, [{ user: "yeni" }]);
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
      getFileResponses: [okGetContent("sha1", "[]\n")],
      putResponses: [httpError(409, "Conflict")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile(PATH, '[{"n":1}]', "msg"), /Çakışma \(409\)/);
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

// ---- pushFile: uzak içerik birleşimi (inceleme C2) -----------------------

describe("pushFile birleştirme — GitHub arşivi asla küçülmez (C2)", () => {
  const arr = (msgs) => `${JSON.stringify(msgs, null, 2)}\n`;
  const putCount = (mock) => mock.calls.filter((c) => c.route.startsWith("PUT")).length;
  const sentJson = (mock) => {
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    return JSON.parse(Buffer.from(put.params.content, "base64").toString("utf-8"));
  };

  test("yerel uzak alt küme ise PUT atlanır (skip), uzak değişmez", async () => {
    const remote = arr([{ user: "a", message: "1" }, { user: "b", message: "2" }]);
    const local = arr([{ user: "a", message: "1" }]);
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("sha1", remote)],
      putResponses: [okPut("x", "y")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const res = await pusher.pushFile(PATH, local, "msg");

    assert.equal(res.ok, true);
    assert.equal(res.skipped, true, "değişiklik yoksa skip işaretlenmeli");
    assert.equal(res.sha, "sha1");
    assert.equal(putCount(mock), 0, "PUT çağrılmamalı (boş commit yok)");
  });

  test("yerelde yeni mesaj varsa uzak ∪ yerel push edilir (uzak mesajlar korunur)", async () => {
    const remote = arr([{ user: "a", message: "1" }, { user: "b", message: "2" }]);
    const local = arr([{ user: "a", message: "1" }, { user: "c", message: "3" }]);
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("sha1", remote)],
      putResponses: [okPut("newsha", "commit")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const res = await pusher.pushFile(PATH, local, "msg");

    assert.equal(res.skipped ?? false, false);
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    assert.equal(put.params.sha, "sha1", "güncelleme mevcut sha ile yapılmalı");
    assert.deepEqual(sentJson(mock).map((m) => m.user), ["a", "b", "c"], "uzak mesajlar kaybolmamalı");
  });

  test("uzakta olup yerelde olmayan mesajlar birleşimde kalır (küçülme yok)", async () => {
    // İkinci örnek instance taze staging ile push ediyor: yerel 1 mesaj, uzak 3
    const remote = arr([
      { user: "a", message: "1" },
      { user: "b", message: "2" },
      { user: "c", message: "3" },
    ]);
    const local = arr([{ user: "c", message: "3" }]);
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("sha1", remote)],
      putResponses: [okPut("x", "y")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await pusher.pushFile(PATH, local, "msg");

    // yerel = uzak alt küme → skip; PUT olmamalı
    assert.equal(putCount(mock), 0, "alt küme ise skip — uzak dosya aynen kalır");
  });

  test("aynı mesajdan uzakta daha çok varsa (çoğaltma) birleşim korur", async () => {
    const dup = { user: "spammer", message: "LUL", timestamp: "2026-12-03T10:00:00.000Z" };
    const remote = arr([dup]); // uzakta 1 örnek
    const local = arr([dup, { ...dup }]); // yerelde 2 örnek (ikinci yeni gelmiş olabilir)
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("sha1", remote)],
      putResponses: [okPut("x", "y")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await pusher.pushFile(PATH, local, "msg");

    assert.equal(sentJson(mock).length, 2, "maks örnek sayısı korunmalı (kayıp çoğaltma olmasın)");
  });

  test("messages.md satır birleşimi yapılır, tekrar yok", async () => {
    const remote = "# xqc — 2026-12-03\n\n- `10:00:00` **a**: bir\n";
    const local = "# xqc — 2026-12-03\n\n- `10:00:00` **a**: bir\n- `10:00:01` **b**: iki\n";
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("md1", remote)],
      putResponses: [okPut("md2", "c")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await pusher.pushFile("chatlogs/xqc/2026/12/03/messages.md", local, "msg");

    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    const sent = Buffer.from(put.params.content, "base64").toString("utf-8");
    assert.ok(sent.includes("**a**: bir"), "uzak satır korunmalı");
    assert.ok(sent.includes("**b**: iki"), "yerel satır eklenmeli");
    assert.equal(sent.split("**a**: bir").length - 1, 1, "satır tekrarlanmamalı");
    assert.ok(sent.endsWith("\n"), "trailing newline korunmalı");
  });

  test("messages.md içerik aynıysa PUT atlanır", async () => {
    const content = "# xqc — 2026-12-03\n\n- `10:00:00` **a**: bir\n";
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("md1", content)],
      putResponses: [okPut("x", "y")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const res = await pusher.pushFile("chatlogs/xqc/2026/12/03/messages.md", content, "msg");

    assert.equal(res.skipped, true);
    assert.equal(putCount(mock), 0);
  });

  test("GET içerik yoksa Git Blob API ile okunur (>1 MB dosya)", async () => {
    const remote = arr([{ user: "a" }]);
    const mock = makeMockOctokit({
      getFileResponses: [okGet("bigsha")], // contents API içerik döndürmez
      blobResponses: [okBlob(remote)],
      putResponses: [okPut("u1", "c1")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    const res = await pusher.pushFile(PATH, arr([{ user: "a" }, { user: "b" }]), "msg");

    const blobCall = mock.calls.find((c) => c.route.includes("/git/blobs/"));
    assert.ok(blobCall, "blob API çağrılmalı");
    assert.equal(blobCall.params.sha, "bigsha");
    const put = mock.calls.find((c) => c.route.startsWith("PUT"));
    assert.ok(put, "birleşim farklı → PUT olmalı");
    assert.equal(put.params.sha, "bigsha");
    assert.deepEqual(sentJson(mock).map((m) => m.user), ["a", "b"]);
    assert.equal(res.ok, true);
  });

  test("bozuk uzak JSON → hata, PUT yapılmaz (üzerine yazma yok)", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [okGetContent("sha1", "{bozuk json")],
      putResponses: [okPut("x", "y")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile(PATH, "[]", "msg"), /birleştirilemedi/);
    assert.equal(putCount(mock), 0, "bozuk uzak dosya asla ezilmemeli");
  });

  test("segment bazlı traversal: '..' segmenti reddedilir, '..' içeren adlar geçer", async () => {
    const mock = makeMockOctokit({
      getFileResponses: [httpError(404, "Not Found")],
      putResponses: [okPut("s1", "c1")],
    });
    const { createPusher } = await import("../src/github/pusher.js");
    const pusher = createPusher({ ...VALID, octokit: mock });

    await assert.rejects(() => pusher.pushFile("chatlogs/../secret.json", "x", "m"), /Geçersiz repo yolu/);
    await assert.rejects(() => pusher.pushFile("chatlogs/a/2026/12/03/..", "x", "m"), /Geçersiz repo yolu/);
    assert.equal(mock.calls.length, 0, "reddedilen yolda API çağrısı olmamalı");

    const res = await pusher.pushFile("chatlogs/a..b/2026/12/03/messages.json", "[]", "m");
    assert.equal(res.ok, true, "'..' içeren geçerli adlar reddedilmemeli");
  });
});
