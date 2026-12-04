import test from "node:test";
import assert from "node:assert/strict";
import { parseLogPath, extractLogFiles, buildRawUrl, formatTime, matchesQuery, highlightHtml } from "../docs/assets/core.js";

test("parseLogPath geçerli gün dosyasını ayrıştırır", () => {
  assert.deepEqual(parseLogPath("chatlogs/xqc/2026/12/03/messages.json"),
    { channel: "xqc", date: "2026-12-03" });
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
