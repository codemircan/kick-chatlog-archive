import test from "node:test";
import assert from "node:assert/strict";
import { computeDayAnalytics, detectEngagementAnomalies, parseLogPath, extractLogFiles, extractAuxFiles, buildRawUrl, formatDuration, formatTime, getModerationBadges, isStarredContent, matchesQuery, matchesSearch, highlightHtml, createByteCache, normalizeStoredMessage, parseLogText, parseSearchQuery, parseViewerText, searchAll, isTreeCacheFresh } from "../docs/assets/core.js";

test("parseLogPath geçerli gün ve saat dosyalarını ayrıştırır", () => {
  assert.deepEqual(parseLogPath("chatlogs/xqc/2026/12/03/messages.json"),
    { channel: "xqc", date: "2026-12-03" });
  assert.deepEqual(parseLogPath("chatlogs/xqc/2026/12/03/16.jsonl"),
    { channel: "xqc", date: "2026-12-03", hour: "16" });
});

test("parseLogText hem JSON dizisi hem tek/çok satırlı JSONL parse eder", () => {
  assert.deepEqual(parseLogText('[{"user":"a","message":"1"}]'), [{ user: "a", message: "1" }]);
  assert.deepEqual(parseLogText('["16:00:00","a","1"]'), [["16:00:00", "a", "1"]]);
  assert.deepEqual(parseLogText('["16:00:00","a","1"]\n["16:00:01","b","2"]\n'), [
    ["16:00:00", "a", "1"],
    ["16:00:01", "b", "2"],
  ]);
});

test("parseLogPath geçersiz yolları null döner", () => {
  for (const p of [
    "chatlogs/xqc/2026/12/03/messages.md",   // yanlış dosya adı
    "chatlogs/xqc/2026/12/messages.json",    // eksik segment
    "src/app.js", "chatlogs/xqc/2026/12/03/messages.json.bak", "",
  ]) assert.equal(parseLogPath(p), null, p);
});

test("extractLogFiles yalnız messages.json'ları alır, yeni→eski sıralar", () => {
  const resp = { truncated: false, tree: [
    { path: "chatlogs/a/2026/12/01/messages.json", type: "blob", size: 10 },
    { path: "chatlogs/a/2026/12/03/messages.json", type: "blob", size: 20 },
    { path: "chatlogs/a/2026/12/02/messages.json", type: "blob", size: 30 },
    { path: "chatlogs/a/2026/12/03/messages.md",   type: "blob", size: 5 },
    { path: "chatlogs/a/2026/12/03", type: "tree" },
    { path: "README.md", type: "blob", size: 1 },
  ] };
  const files = extractLogFiles(resp);
  assert.deepEqual(files.map((f) => f.date), ["2026-12-03", "2026-12-02", "2026-12-01"]);
  assert.equal(files[0].channel, "a");
  assert.equal(files[0].path, "chatlogs/a/2026/12/03/messages.json");
  assert.equal(files[0].size, 20);
});

test("extractLogFiles truncated:true ile hata fırlatır", () => {
  assert.throws(() => extractLogFiles({ truncated: true, tree: [] }), /kırp/);
});

test("buildRawUrl tam URL üretir", () => {
  assert.equal(buildRawUrl("chatlogs/a/2026/12/03/messages.json"),
    "https://raw.githubusercontent.com/codemircan/kick-chatlog-archive/master/chatlogs/a/2026/12/03/messages.json");
});

test("formatTime UTC HH:MM döner (yerel saat değil)", () => {
  assert.equal(formatTime("2026-12-03T23:05:00.000Z"), "23:05");
  assert.equal(formatTime("2026-12-03T00:00:00.000Z"), "00:00");
  assert.equal(formatTime("16:13:46"), "16:13");
});

test("normalizeStoredMessage kompakt tuple ve eski obje formatlarını normalize eder", () => {
  assert.deepEqual(
    normalizeStoredMessage(["16:13:46", "Iuent", "tuhaf bi durum"], { channel: "eray", date: "2026-12-03" }),
    {
      channel: "eray",
      user: "Iuent",
      message: "tuhaf bi durum",
      timestamp: "2026-12-03T16:13:46.000Z",
      reply: null,
    }
  );
  assert.deepEqual(
    normalizeStoredMessage(["16:14:00", "u2", "selam", "yanıt metni"], { channel: "eray", date: "2026-12-03" }),
    {
      channel: "eray",
      user: "u2",
      message: "selam",
      timestamp: "2026-12-03T16:14:00.000Z",
      reply: "yanıt metni",
    }
  );
  assert.deepEqual(
    normalizeStoredMessage(
      { channel: "eray", user: "u1", message: "eski", timestamp: "2026-12-03T10:00:00.000Z", reply: null },
      { channel: "eray", date: "2026-12-03" }
    ),
    {
      channel: "eray",
      user: "u1",
      message: "eski",
      timestamp: "2026-12-03T10:00:00.000Z",
      reply: null,
    }
  );
});

test("matchesQuery user/message/reply üzerinde case-insensitive çalışır", () => {
  const msg = { user: "xQc", message: "Bir LUL daha", reply: "Haklısın" };
  assert.equal(matchesQuery(msg, "lul"), true);
  assert.equal(matchesQuery(msg, "XQC"), true);
  assert.equal(matchesQuery(msg, "haklısın"), true);   // reply dahil
  assert.equal(matchesQuery(msg, "yokboylebirsey"), false);
  assert.equal(matchesQuery({ ...msg, reply: null }, "haklısın"), false);
});

test("highlightHtml etiketleri escape eder (XSS) ve eşleşmeyi sarar", () => {
  const out = highlightHtml('<img src=x onerror="alert(1)"> LUL', "lul");
  assert.ok(!out.includes("<img"), "ham etiket geçmemeli");
  assert.ok(out.includes("&lt;img"), "escape edilmiş metin görünür");
  assert.ok(out.includes("<mark>LUL</mark>"), "eşleşme sarılır");
});

test("highlightHtml regex özel karakterlerini literal ele alır", () => {
  assert.equal(highlightHtml("a.b aab", "a.b"), "<mark>a.b</mark> aab",
    "tüm eşleşme sarılır; nokta joker değil literal");
  assert.equal(highlightHtml("axb a.b", "a.b"), "axb <mark>a.b</mark>",
    "'.' 'x'i eşleştirmez — joker değil");
});

test("highlightHtml boş/regex kaçışı bozulmaz", () => {
  assert.equal(highlightHtml("selam", "selam"), "<mark>selam</mark>");
  assert.equal(highlightHtml("5 < 6 & 7 > 2", "5"), "<mark>5</mark> &lt; 6 &amp; 7 &gt; 2");
});

test("LRU bütçe aşıldığında en eski anahtarı bırakır", () => {
  const c = createByteCache({ maxBytes: 100 });
  c.set("a", "A", 60);
  c.set("b", "B", 60);          // a bırakılmalı (60+60 > 100)
  assert.equal(c.get("a"), undefined);
  assert.equal(c.get("b"), "B");
  assert.ok(c.totalBytes <= 100);
});

test("get baytağırlığını yeniler (MRU)", () => {
  const c = createByteCache({ maxBytes: 100 });
  c.set("a", "A", 50);
  c.set("b", "B", 50);          // toplam 100 = bütçe, ikisi de kalır
  c.get("a");                    // a tazelenir → kullanım sırası: b, a
  c.set("c", "C", 50);          // 150 > 100 → LRU olan b bırakılır
  assert.equal(c.get("b"), undefined, "tazelenmeyen b bırakılmalı");
  assert.notEqual(c.get("a"), undefined, "tazelenen a kalmalı");
  assert.equal(c.get("c"), "C");
});

test("aynı key tekrar set edilince bayt toplamı güncellenir", () => {
  const c = createByteCache({ maxBytes: 100 });
  c.set("a", "A", 80);
  c.set("a", "AA", 10);
  assert.equal(c.totalBytes, 10);
  c.set("b", "B", 90);          // 10+90 = 100 = bütçe → kimse bırakılmaz
  assert.equal(c.get("a"), "AA", "bütçe içinde kalmalı");
  assert.equal(c.totalBytes, 100);
});

test("tek dosya bütçeden büyükse bile set edilir ama sonrakileri ezer", () => {
  const c = createByteCache({ maxBytes: 100 });
  c.set("big", "X", 500);       // kural: tek öğe her zaman sığar
  assert.equal(c.get("big"), "X");
  c.set("next", "Y", 100);      // big bırakılır
  assert.equal(c.get("big"), undefined);
  assert.equal(c.get("next"), "Y");
});

const files = (n) => Array.from({ length: n }, (_, i) => ({
  channel: "a", date: `2026-12-${String(n - i).padStart(2, "0")}`,  // yeni→eski
  path: `chatlogs/a/2026/12/${String(n - i).padStart(2, "0")}/messages.json`, size: 1,
}));

function mockFetch(log, { failAt = new Set(), content = () => "[]" } = {}) {
  return async (url) => {
    log.push(url);
    const day = url.match(/(\d{2})\/messages\.json$/)[1];
    if (failAt.has(day)) throw new Error("ağ hatası");
    return content(url);
  };
}

test("arama batch'ler halinde, eşzamanlılık 8'i aşmaz, sonuçları kademeli yield eder", async () => {
  let inFlight = 0, maxInFlight = 0;
  const fetchJson = async (url) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    return JSON.stringify([{ user: "u", message: "kelime araması", timestamp: "2026-12-01T00:00:00Z", reply: null, channel: "a" }]);
  };
  const cache = createByteCache({ maxBytes: 1_000_000 });
  const yields = [];
  for await (const y of searchAll(files(20), { query: "kelime", fetchJson, cache })) yields.push(y);

  assert.ok(maxInFlight <= 8, `eşzamanlılık ${maxInFlight} > 8`);
  assert.equal(yields.length, 3, "20 dosya → 8+8+4 = 3 batch");
  assert.equal(yields[0].done, 8);
  assert.equal(yields[2].done, 20);
  assert.equal(yields[0].total, 20);
  assert.equal(yields[0].matches.length, 8, "ilk batch hemen yield edildi (kademeli)");
  assert.equal(yields[0].matches[0].date, "2026-12-20", "en yeni önce");
});

test("channel filtresi diğer kanalların fetch'ini hiç çağırmaz", async () => {
  const log = [];
  const mixed = [
    { channel: "a", date: "2026-12-02", path: "chatlogs/a/2026/12/02/messages.json", size: 1 },
    { channel: "b", date: "2026-12-01", path: "chatlogs/b/2026/12/01/messages.json", size: 1 },
  ];
  const cache = createByteCache({ maxBytes: 1_000_000 });
  let count = 0;
  for await (const _ of searchAll(mixed, {
    query: "x", channel: "a", cache,
    fetchJson: async (u) => { count++; log.push(u); return "[]"; },
  })) { /* */ }
  assert.equal(count, 1);
  assert.ok(log[0].includes("/chatlogs/a/"));
});

test("kesintiden devam (start) ve hatalı dosya taramayı durdurmaz", async () => {
  const cache = createByteCache({ maxBytes: 1_000_000 });
  const failAt = new Set(["02"]); // ikinci dosya hatalı
  const fetchJson = mockFetch([], { failAt });
  const yields = [];
  for await (const y of searchAll(files(10), { query: "x", fetchJson, cache, start: 0 })) yields.push(y);
  const last = yields.at(-1);
  assert.equal(last.done, 10, "hata taramayı durdurmaz, sonuna kadar gider");
  assert.equal(last.errors, 1, "hata sayılır ve raporlanır");

  // start=8 ile devam: ilk 8 dosyaya hiç dokunulmaz (taze önbellek —
  // ilk turda önbelleğe giren dosyalar fetch'i gizlemesin)
  const log2 = [];
  const cache2 = createByteCache({ maxBytes: 1_000_000 });
  for await (const _ of searchAll(files(10), {
    query: "x", cache: cache2, start: 8,
    fetchJson: async (u) => { log2.push(u); return "[]"; },
  })) { /* */ }
  assert.equal(log2.length, 2, "yalnız kalan 2 dosya çekilir");
});

test("aynı dosya ikinci aramada önbellekten gelir (fetch çağrılmaz)", async () => {
  const cache = createByteCache({ maxBytes: 1_000_000 });
  const body = JSON.stringify([{ user: "u", message: "a", timestamp: "2026-12-01T00:00:00Z", reply: null, channel: "a" }]);
  let calls = 0;
  const fetchJson = async () => { calls++; return body; };
  for await (const _ of searchAll(files(3), { query: "a", fetchJson, cache })) { /* */ }
  assert.equal(calls, 3);
  for await (const _ of searchAll(files(3), { query: "a", fetchJson, cache })) { /* */ }
  assert.equal(calls, 3, "ikinci turda yeni fetch yok");
});

test("tarama sonrası önbellek bütçeyi aşmaz (150 MB senaryosunun küçük modeli)", async () => {
  const maxBytes = 10_000;  // tek dosya (~6.7 KB) bütçeye sığmalı, 40 dosya (~268 KB) sığmamalı
  const cache = createByteCache({ maxBytes });
  const bigBody = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ user: "u", message: "m".repeat(40), timestamp: "2026-12-01T00:00:00Z", reply: null, channel: "a", i })));
  const fetchJson = async () => bigBody;  // dosya başına ~6.7 KB, 40 dosya = ~268 KB >> 10 KB
  for await (const _ of searchAll(files(40), { query: "m", fetchJson, cache })) { /* */ }
  assert.ok(cache.totalBytes <= maxBytes, `bütçe aşıldı: ${cache.totalBytes}`);
});

test("isTreeCacheFresh TTL içinde true, dışında false, giriş yoksa false", () => {
  const now = 1_000_000_000_000, ttl = 600_000; // 10 dk
  assert.equal(isTreeCacheFresh({ ts: now - 599_000 }, now, ttl), true);
  assert.equal(isTreeCacheFresh({ ts: now - 601_000 }, now, ttl), false);
  assert.equal(isTreeCacheFresh(null, now, ttl), false);
});

test("abort sonrası yeni fetch çağrılmaz", async () => {
  const cache = createByteCache({ maxBytes: 1_000_000 });
  const ac = new AbortController();
  let calls = 0;
  const fetchJson = async () => {
    calls++;
    if (calls === 8) ac.abort();  // ilk batch tamamlanınca iptal
    return "[]";
  };
  const yields = [];
  let aborted = false;
  try {
    for await (const y of searchAll(files(40), { query: "x", fetchJson, cache, signal: ac.signal })) yields.push(y);
  } catch (err) {
    aborted = err?.name === "AbortError";
  }
  assert.ok(aborted, "abort sinyali AbortError ile sonuçlanmalı");
  assert.equal(yields.length, 0, "iptalden sonra batch yield edilmemeli");
  assert.ok(calls <= 9, `iptal sonrası çağrı ${calls} — ilk batch + belki 1 kontrol`);
});

test("moderasyon yardımcıları: formatDuration, isStarredContent, getModerationBadges", () => {
  assert.equal(formatDuration(600), "10dk");
  assert.equal(formatDuration(45), "45sn");
  assert.equal(formatDuration(3600), "1sa");
  assert.equal(isStarredContent("***"), true);
  assert.equal(isStarredContent("selam"), false);

  const badges = getModerationBadges({
    deleted: true,
    deletedAt: "2026-12-03T16:00:00Z",
    message: "****",
    moderation: { type: "timeout", mod: "abc", duration: 600, ts: "2026-12-03T16:00:00Z" },
  });
  assert.deepEqual(badges.map((b) => b.label), ["SİLİNDİ", "TIMEOUT 10dk", "GİZLENDİ"]);
  assert.ok(badges[1].tooltip.includes("abc") && badges[1].tooltip.includes("10dk"));
});

test("parseSearchQuery ve matchesSearch type:/mod: operatörlerini ve toggle'ı destekler", () => {
  const parsed = parseSearchQuery("type:timeout mod:Abc merhaba");
  assert.deepEqual(parsed, { text: "merhaba", type: "timeout", mod: "abc" });

  const msg = {
    user: "xuser",
    message: "merhaba chat",
    moderation: { type: "timeout", mod: "AbcMod", duration: 600 },
  };
  const plain = { user: "yuser", message: "merhaba chat" };

  assert.equal(matchesSearch(msg, parsed), true);
  assert.equal(matchesSearch(plain, parsed), false);
  assert.equal(matchesSearch(plain, { text: "merhaba", type: "", mod: "" }, { onlyModeration: true }), false);
  assert.equal(matchesSearch(msg, { text: "", type: "", mod: "" }, { onlyModeration: true, modType: "timeout" }), true);
});

test("extractAuxFiles deletions.jsonl ve moderation.json yollarını eşler", () => {
  const aux = extractAuxFiles({
    tree: [
      { path: "chatlogs/eray/2026/12/03/deletions.jsonl" },
      { path: "chatlogs/eray/2026/12/03/moderation.json" },
    ],
  });
  assert.deepEqual(aux.get("eray|2026-12-03"), {
    deletionsPath: "chatlogs/eray/2026/12/03/deletions.jsonl",
    moderationPath: "chatlogs/eray/2026/12/03/moderation.json",
  });
});

test("computeDayAnalytics ve detectEngagementAnomalies izleyici sıçraması + düşük chatter anomalisini yakalar", () => {
  const viewerSamples = [
    ...parseViewerText('["16:00",1000]\n["16:05",1050]\n["16:10",980]\n["16:15",3200]\n["16:20",3400]\n'),
  ];
  const messages = [];
  // İlk 3 pencerede 20'şer benzersiz chatter (~%2), son 2 pencerede izleyici 3.2x artarken chatter 5'e düşer (~%0.15)
  for (const [hhmm, n] of [["16:01", 20], ["16:06", 20], ["16:11", 20], ["16:16", 5], ["16:21", 5]]) {
    for (let i = 0; i < n; i++) {
      messages.push({
        user: `u${i}`,
        message: i === 0 ? "[emote:123:KEKW] selam" : "selam",
        timestamp: `2026-12-06T${hhmm}:00.000Z`,
      });
    }
  }

  const analytics = computeDayAnalytics(messages, viewerSamples);
  assert.equal(analytics.totalMessages, 70);
  assert.equal(analytics.peakViewers, 3400);
  assert.equal(analytics.topEmotes[0].name, "KEKW");
  assert.equal(analytics.topEmotes[0].count, 5);
  assert.equal(analytics.anomalies.length, 1);
  assert.equal(analytics.anomalies[0].startTime, "16:15");
  assert.equal(analytics.anomalies[0].endTime, "16:20");
});

test("raid ve room_mode olayları grafik işaretçilerine ve anomali açıklamasına eklenir", async () => {
  const { normalizeModerationEvent } = await import("../src/kick/listener.js");

  const raidEv = normalizeModerationEvent("eray", "App\\Events\\StreamHostEvent", {
    host_username: "jahrein",
    number_viewers: 2500,
    optional_message: "iyi yayınlar",
    created_at: "2026-12-06T16:15:30Z",
  });
  assert.equal(raidEv.type, "raid");
  assert.equal(raidEv.user, "jahrein");
  assert.equal(raidEv.viewers, 2500);

  const modeEv = normalizeModerationEvent("eray", "App\\Events\\ChatroomUpdatedEvent", {
    subscribers_mode: { enabled: true },
    emotes_mode: { enabled: false },
    created_at: "2026-12-06T16:16:00Z",
  });
  assert.equal(modeEv.type, "room_mode");
  assert.equal(modeEv.subMode, true);
  assert.equal(modeEv.emoteMode, false);

  const viewerSamples = parseViewerText('["16:00",1000]\n["16:05",1050]\n["16:10",980]\n["16:15",3200]\n');
  const msgs = [
    ...Array.from({ length: 20 }, (_, i) => ({ user: `u${i}`, message: "a", timestamp: "2026-12-06T16:01:00Z" })),
    ...Array.from({ length: 20 }, (_, i) => ({ user: `u${i}`, message: "a", timestamp: "2026-12-06T16:06:00Z" })),
    ...Array.from({ length: 20 }, (_, i) => ({ user: `u${i}`, message: "a", timestamp: "2026-12-06T16:11:00Z" })),
    ...Array.from({ length: 5 }, (_, i) => ({ user: `u${i}`, message: "a", timestamp: "2026-12-06T16:16:00Z" })),
    normalizeStoredMessage(raidEv, { channel: "eray", date: "2026-12-06" }),
    normalizeStoredMessage(modeEv, { channel: "eray", date: "2026-12-06" }),
  ];

  const analytics = computeDayAnalytics(msgs, viewerSamples);
  assert.equal(analytics.markers.length, 2);
  assert.equal(analytics.markers[0].label, "RAID +2500");
  assert.equal(analytics.markers[1].label, "SUB AÇIK");
  assert.equal(analytics.anomalies[0].explainedBy, "raid");
});
