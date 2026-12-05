# GitHub Pages Arşiv Sitesi Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Kick sohbet arşivini (`chatlogs/<kanal>/<yıl>/<ay>/<gün>/messages.json`) GitHub Pages'te gezilebilir ve tüm geçmişte aranabilir statik site olarak yayınlamak.

**Architecture:** `docs/` içinde build'siz tek sayfalık uygulama (vanilla ESM). Dosya listesi GitHub Trees API'den (ETag + localStorage önbelleği), içerik `raw.githubusercontent.com`'dan (CORS `*`) okunur — hiçbir yerde token yok, `src/` koduna ve veri formatına dokunulmaz. Saf mantık `docs/assets/core.js` içinde (node:test ile test edilir), DOM glue `docs/assets/app.js` içinde (tarayıcıda doğrulanır). Arama akışlıdır: dosyalar en yeniden eskiye 8'li partilerde çekilir, eşleşmeler çıkarılır, ham içerik bayt bütçeli LRU önbelleğe girip taramadan sonra bırakılabilir.

**Tech Stack:** Vanilla HTML/CSS/ES modules (framework yok, build yok), `node --test`, GitHub Pages + GitHub REST API + raw.githubusercontent.com.

**Spec:** `docs/superpowers/specs/2026-12-04-github-pages-archive-site-design.md`

## Global Constraints

- Veri formatı değişmez: mesaj şeması `{channel, user, message, timestamp, reply}` (`reply: string|null`); `src/` koduna dokunulmaz.
- Site hiçbir yerde `GITHUB_TOKEN` kullanmaz; salt-okunur public veri.
- Sabit URL'ler: Trees API `https://api.github.com/repos/codemircan/kick-chatlog-archive/git/trees/master?recursive=1`; raw tabanı `https://raw.githubusercontent.com/codemircan/kick-chatlog-archive/master/`.
- Arama tüm geçmişte çalışır (kullanıcı kararı); bellek sınırlı: LRU **32 MB** bayt bütçesi, tarama partisi **8**, ilk gösterilen sonuç **500**, minimum sorgu uzunluğu **2** karakter, ağaç önbelleği TTL **10 dk**.
- Saatler **UTC** (`HH:MM`, başlıkta "UTC" ibaresi).
- Arayüz dili Türkçe; koyu tema.
- Windows ortamı: `npx` execution policy ile engelli → testler `cmd /c "npm test"` ile koşulur; commit mesajı çok satırlıysa geçici dosya + `git commit -F <path>`.
- `npm test` her görev sonunda yeşil (141 mevcut test bozulmaz).
- Yeni test dosyası: `test/site.test.js` (mevcut `test/` düzenine eklenir, `node --test test/` otomatik kapsar).

## Review Focus

Spec'in hiçbir görevinin tek başına testle örtmediği, kullanıcıyı en çok ısıracak girdi/hata sınıfları:

1. **Mesaj içeriğinde HTML/JS (XSS):** sohbet metni attacker kontrolünde; render ve vurgulama kaçak yaparsa site ele geçirilir. → Task 2: `highlightHtml` testi `<script>`/`onerror` içerikli mesajda etiketlerin escape edildiğini pinler.
2. **Trees API rate limit (60 istek/saat/IP):** her gezinme çağrısı limiti yakar; önbellek unutulursa site bir saatte kilitlenir. → Task 5: `isTreeCacheFresh` saf kararı test edilir (TTL dolmadan cacheden, dolunca ağdan) + 403'te bayat önbelleğe düşme adımı.
3. **Büyük gün dosyası (4.2 MB / 26.523 mesaj):** gün görünümü 26k DOM düğümünü askıya almadan basmalı. → Task 5: render `DocumentFragment` ile; Task 7 canlı doğrulamada en büyük gerçek dosya açılır.
4. **Arama bellek sınırları (150 MB+ tarama):** her şeyi tutmak siteyi öldürür. → Task 4: test, 20 dosyalık tarama sonrası önbellek `maxBytes`'ı aşmaz (LRU bırakma) ve ham metin eşleşmedikten sonra sonuç kümesinde yer almaz pinler.
5. **İptal sonrası kaçak fetch:** kullanıcı İptal'e basar ama partiler koşmaya devam ederse sekme şişer. → Task 4: abort testi, sinyal sonrası yeni fetch çağrılmadığını pinler.

---

### Task 1: `core.js` — yol ve liste yardımcıları

**Files:**
- Create: `docs/assets/core.js`
- Create: `test/site.test.js`

**Interfaces:**
- Consumes: —
- Produces (diğer görevler bunları kullanır):
  - `parseLogPath(path: string) → {channel: string, date: string} | null` — `date` biçimi `YYYY-MM-DD`
  - `extractLogFiles(treeResponse: object) → Array<{channel, date, path, size}>` — yalnız `chatlogs/**/messages.json`, **yeni→eski** sıralı; `treeResponse.truncated === true` ise hata fırlatır
  - `buildRawUrl(path: string) → string`
  - `formatTime(iso: string) → string` — UTC `HH:MM`

- [ ] **Step 1: Write the failing tests**

`test/site.test.js` oluştur (mevcut test dosyalarındaki `node:test` + `node:assert/strict` desenini kullan):

```js
import test from "node:test";
import assert from "node:assert/strict";
import { parseLogPath, extractLogFiles, buildRawUrl, formatTime } from "../docs/assets/core.js";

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cmd /c "npm test 2>&1"`
Expected: `test/site.test.js` FAIL — `Cannot find module .../docs/assets/core.js` (diğer 141 test PASS).

- [ ] **Step 3: Implement in `docs/assets/core.js`**

ESM export; regex kalıbı `^chatlogs/([^/]+)/(\d{4})/(\d{2})/(\d{2})/messages\.json$`. `extractLogFiles` `truncated === true` ise `new Error("Ağaç listesi kırpıldı (truncated) — arşiv çok büyük, manifest çözümü gerekli")`. `formatTime` `Date` üzerinde `getUTCHours`/`getUTCMinutes` kullanır (asla yerel getter).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cmd /c "npm test 2>&1"`
Expected: 147/147 PASS (141 + 6).

- [ ] **Step 5: Commit**

```bash
git add docs/assets/core.js test/site.test.js
git commit -m "feat(site): log yolu ve agac listesi yardimcilari"
```

---

### Task 2: `core.js` — eşleştirme ve güvenli vurgulama (XSS)

**Files:**
- Modify: `docs/assets/core.js`
- Modify: `test/site.test.js`

**Interfaces:**
- Consumes: Task 1 çıktısı (aynı dosya)
- Produces:
  - `matchesQuery(msg: {user, message, reply}, query: string) → boolean` — case-insensitive; `user`, `message`, `reply` (null değilse) üzerinden
  - `highlightHtml(text: string, query: string) → string` — HTML-escape edilmiş, eşleşmeler `<mark>` ile sarılmış; `query` regex special karakterlerinden bağımsız literal eşleşme

- [ ] **Step 1: Write the failing tests**

`test/site.test.js` sonuna ekle:

```js
import { matchesQuery, highlightHtml } from "../docs/assets/core.js"; // (mevcut import bloğuna birleştir)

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cmd /c "npm test 2>&1"`
Expected: 4 yeni test FAIL (`matchesQuery is not a function`).

- [ ] **Step 3: Implement `matchesQuery` and `highlightHtml` in `docs/assets/core.js`**

`matchesQuery`: `query.toLocaleLowerCase()` (veya `toLowerCase`) ile `includes`. `highlightHtml`: önce orijinal metinde `indexOf` döngüsüyle literal eşleşmelerin indislerini bul, metni parçalara böl, **her parçayı** `& < > "` için escape et, eşleşen parçaları `<mark>` ile birleştir — escape edilmiş metinde arama YAPMA (kaçak olur). Regex kullanma (Task 2, Special-3 pin'i).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cmd /c "npm test 2>&1"`
Expected: 151/151 PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/assets/core.js test/site.test.js
git commit -m "feat(site): sorgu eslestirme ve guvenli highlight"
```

---

### Task 3: `core.js` — bayt bütçeli LRU önbellek

**Files:**
- Modify: `docs/assets/core.js`
- Modify: `test/site.test.js`

**Interfaces:**
- Produces:
  - `createByteCache({maxBytes: number}) → {get(key: string): any|undefined, set(key: string, value: any, bytes: number): void, totalBytes: number}` — LRU: `get` baytağırlığını yeniler; `set` bütçe aşıldığında en az kullanılanı bırakır; aynı key tekrar set edilirse baytı güncellenir

- [ ] **Step 1: Write the failing tests**

```js
import { createByteCache } from "../docs/assets/core.js"; // import bloğuna ekle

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cmd /c "npm test 2>&1"`
Expected: 4 yeni test FAIL.

- [ ] **Step 3: Implement `createByteCache` in `docs/assets/core.js`**

İçerik: `Map` (insertion order = LRU sırası, `get`/`set` ile `delete`+yeniden `set` ile taşı). `set` sırasında bütçe aşılırsa baştan (en eski) silerek bütçeye inene kadar devam et; tek öğe kuralı: döngü silmesi boşalmadan yeni öğeyi yine de ekle (yukarıdaki test 4 pin'i). `totalBytes` getter.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cmd /c "npm test 2>&1"`
Expected: 155/155 PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/assets/core.js test/site.test.js
git commit -m "feat(site): bayt butceli LRU onbellek"
```

---

### Task 4: `core.js` — akışlı arama motoru

**Files:**
- Modify: `docs/assets/core.js`
- Modify: `test/site.test.js`

**Interfaces:**
- Consumes: Task 1 `buildRawUrl`, Task 2 `matchesQuery`, Task 3 `createByteCache`
- Produces:
  - `async function* searchAll(files, options) → AsyncGenerator<{matches: object[], done: number, total: number, errors: number}>`
  - `files`: `extractLogFiles` çıktısı (zaten yeni→eski)
  - `options`: `{query: string, channel?: string, fetchJson: (url: string, opts?: object) => Promise<string>, cache: ReturnType<typeof createByteCache>, signal?: AbortSignal, start?: number, onProgress?: ({done, total}) => void}`
  - Her **batch** (8 dosya) bir yield; `matches` o batch'in eşleşmeleri (mesaj objeleri, `channel`/`date` alanlarıyla zenginleştirilmiş); `errors` biriken hata sayımı; `signal.aborted` ise bir sonraki batch'ten önce durur (yeni fetch yok); `start` ile kesintiden devam

- [ ] **Step 1: Write the failing tests**

```js
import { searchAll } from "../docs/assets/core.js"; // import bloğuna ekle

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cmd /c "npm test 2>&1"`
Expected: 6 yeni test FAIL.

- [ ] **Step 3: Implement `searchAll` in `docs/assets/core.js`**

Yaklaşım: `channel` varsa önce dosyaları ona göre süz, sonra `start`'tan itibaren süzülmüş listeyi 8'li partilere böl; her partiyi `Promise.all` ile çek (her biri: `cache.get(path)` yoksa `fetchJson(buildRawUrl(path))` → metni `cache.set(path, text, bytes)` → `JSON.parse` → `matchesQuery` süz → ham metni yalnızca önbellekte tut, sonuçta `matches` dizisi). Parse/fetch hatası → o dosya `errors++`, parti devam. Her parti tamamlandığında **sırasıyla**: (1) `signal.aborted` kontrolü → `AbortError` fırlat (`err.name = "AbortError"`, henüz hiçbir şey yield EDİLMEDİ — pin: `yields.length === 0`), (2) `onProgress({done, total})` çağır, (3) `{matches, done, total, errors}` yield et. JSON parse çökmesi (bozuk dosya) da hata sayılır. `bytes` = `new TextEncoder().encode(text).length`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cmd /c "npm test 2>&1"`
Expected: 161/161 PASS. (Testlerde abort senaryosunda `calls <= 9` esnekliği varsa da `maxInFlight <= 8` sıkı — implementasyon bu iki pini birlikte karşılamalı.)

- [ ] **Step 5: Commit**

```bash
git add docs/assets/core.js test/site.test.js
git commit -m "feat(site): akisli arama motoru (batch, LRU, abort, devam)"
```

---

### Task 5: Site kabuğu — HTML/CSS/glue (görüntüleme)

**Files:**
- Create: `docs/index.html`
- Create: `docs/assets/style.css`
- Create: `docs/assets/app.js`
- Create: `docs/.nojekyll`
- Modify: `docs/assets/core.js` (`isTreeCacheFresh` ekle)
- Modify: `test/site.test.js` (Tree önbellek kararı testi)

**Interfaces:**
- Consumes: Task 1–4 tüm export'ları (`docs/assets/core.js`'den `import`)
- Produces:
  - `isTreeCacheFresh(entry: {ts: number}|null, now: number, ttlMs: number) → boolean` — `core.js`'e eklenir (saf, test edilir)
  - Hash rotaları: `#/`, `#/kanal/<ad>`, `#/kanal/<ad>/<YYYY-MM-DD>`, `#/ara?s=<q>&kanal=<ad>`
  - Uygulama akışı: `loadTree()` (ETag + localStorage, TTL 10 dk, 403'te bayat önbelleğe düşme, `truncated` hatasını Türkçe göster) → görünüm render

- [ ] **Step 1: Write the failing test (Tree önbellek kararı)**

```js
import { isTreeCacheFresh } from "../docs/assets/core.js"; // import bloğuna ekle

test("isTreeCacheFresh TTL içinde true, dışında false, giriş yoksa false", () => {
  const now = 1_000_000_000_000, ttl = 600_000; // 10 dk
  assert.equal(isTreeCacheFresh({ ts: now - 599_000 }, now, ttl), true);
  assert.equal(isTreeCacheFresh({ ts: now - 601_000 }, now, ttl), false);
  assert.equal(isTreeCacheFresh(null, now, ttl), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cmd /c "npm test 2>&1"`
Expected: FAIL (`isTreeCacheFresh is not a function`).

- [ ] **Step 3: Implement `isTreeCacheFresh` in `docs/assets/core.js` + run test**

Run: `cmd /c "npm test 2>&1"` → 162/162 PASS. Commit:

```bash
git add docs/assets/core.js test/site.test.js
git commit -m "feat(site): agac onbellek tazelik karari"
```

- [ ] **Step 4: Write `docs/index.html`, `docs/assets/style.css`, `docs/.nojekyll`**

- `index.html`: `<div id="app">` kabuğu, `<script type="module" src="./assets/app.js">`, `<meta name="viewport">`, sayfa başlığı "Kick Sohbet Arşivi". Koyu tema CSS: arka plan `#0f1115`, metin `#e6e6e6`, `<mark>` sarı vurgu, sohbet satırı: `HH:MM` gri + **kullanıcı** renkli + mesaj; mobil tek kolon.
- `.nojekyll`: boş dosya.

- [ ] **Step 5: Write `docs/assets/app.js` — router + loadTree + görüntüleme görünümleri**

Kapsam (hepsi glue, test edilmez — Task 7 canlı doğrular):

- **Router:** `hashchange` → rota ayrıştır → render. Bilinmeyen rota → ana sayfa.
- **`loadTree()`:** `localStorage` anahtarı `kick-tree-v1` → `{etag, ts, files}`. Tazelik `isTreeCacheFresh` (TTL 600_000). Taze ise `If-None-Match` ile fetch: `304` → önbellekten; `200` → `extractLogFiles` + kaydet; `403` (rate limit) → **bayat** önbellek varsa onu kullan + uyarı rozeti, yoksa hata ekranı + "Tekrar dene"; `truncated` hatası → hata ekranı (mesajı aynen göster).
- **Ana sayfa `#/`:** istatistikler (kanal sayısı, dosya sayısı, tarih aralığı — `files`'tan), kanal listesi (alfabetik), arama kutusu (form → `#/ara?...`).
- **Kanal `#/kanal/<ad>`:** gün listesi (yeni→eski, `files`'tan süz) + en yeni günün akışı (raw fetch ile).
- **Gün `#/kanal/<ad>/<tarih>`:** `files`'tan doğru `path` → raw fetch → tüm mesajlar sırayla; saat `formatTime` (UTC, başlıkta "UTC"); `reply` varsa tırnaklı alt satır; **26k satır için tek `DocumentFragment` ile biriktirip bir kez DOM'a ekle** (Review Focus-3).
- **Boş/hata durumları:** "Henüz push edilmiş sohbet verisi yok" (files boş), "Kanal bulunamadı", "Arama sonucu yok", API hatası + Tekrar dene.
- Ham içerik `core.js`'in `highlightHtml`'ı dışında asla `innerHTML`'a veri konmaz (rota parametreleri textContent ile).

- [ ] **Step 6: Verify — syntax + tüm testler**

Run: `node --check docs/assets/app.js && node --check docs/assets/core.js` → sessiz çıkış (0). `cmd /c "npm test 2>&1"` → 162/162 PASS.

- [ ] **Step 7: Commit**

```bash
git add docs/index.html docs/assets/style.css docs/assets/app.js docs/.nojekyll
git commit -m "feat(site): tek sayfa uygulama - router, agac onbelleği, gorunumler"
```

---

### Task 6: Arama görünümü (UI)

**Files:**
- Modify: `docs/assets/app.js`

**Interfaces:**
- Consumes: `searchAll` (Task 4), `highlightHtml` (Task 2), `createByteCache` (Task 3) — uygulama yaşam boyu tek `cache = createByteCache({maxBytes: 32 * 1024 * 1024})` tutar
- Produces: `#/ara?s=<q>&kanal=<ad>` görünümü

- [ ] **Step 1: Implement search view in `docs/assets/app.js`**

- Form: arama kutusu (min 2 karakter; kısaysa uyarı), kanal seçimi (opsiyonel, "Tümü"), **Ara** + **İptal** düğmesi.
- Akış: rota parametrelerinden `searchAll(files, {query, channel, fetchJson, cache, signal, onProgress})` async-for ile; her yield'te sonuçları **biriktir ve kademeli ekle** (ilk sonuçlar saniyeler içinde görünür — spec). İlerleme: "312/1240 gün tarandı" + iptal edilebilir (AbortController; rota değişince de iptal).
- Sonuç satırı: gün/kana göre gruplanmış, `highlightHtml` ile vurgulu, tıklanınca gün görünümüne (`#/kanal/<ad>/<tarih>`) gider.
- **İlk 500 sonuç** gösterilir + "Daha fazla göster" düğmesi (DOM şişmesin). Hata/bayat dosya sayacı görünürde ("12 dosya okunamadı").
- `errors > 0` ve `truncated`/ağ hatasında: taranan kısım korunur + **"Devam et"** düğmesi `start = done` ile devam ettirir (spec: kesintide taranan kısmı koru).

- [ ] **Step 2: Verify — syntax + testler**

Run: `node --check docs/assets/app.js` → 0. `cmd /c "npm test 2>&1"` → 162/162 PASS (glue test edilmez, sabit kalır).

- [ ] **Step 3: Commit**

```bash
git add docs/assets/app.js
git commit -m "feat(site): tum gecmis arama gorunumu (ilerleme, iptal, devam et)"
```

---

### Task 7: Yayına alma ve canlı doğrulama

**Files:**
- Modify: `README.md` (site bağlantısı, 1 satır)

**Interfaces:**
- Consumes: Task 5–6 çıktısı (site hazır)
- Produces: canlı URL `https://codemircan.github.io/kick-chatlog-archive/`

- [ ] **Step 1: Tam test koşusu**

Run: `cmd /c "npm test 2>&1"` → 162/162 PASS (0 başarısız).

- [ ] **Step 2: Commit + push**

Çakışma olursa önce `git pull --rebase origin master` (uygulama 15 dk'da bir push eder):

```bash
git add -A
git commit -m "feat(site): github pages arsiv sitesi"
git pull --rebase origin master
git push origin master
```

- [ ] **Step 3: GitHub Pages'i aç**

```powershell
gh api -X POST /repos/codemircan/kick-chatlog-archive/pages -f source[branch]=master -f source[path]=/docs
# zaten açıksa 422 → gh api /repos/.../pages ile mevcut ayarı doğrula (source[path] = /docs)
```

- [ ] **Step 4: Yayınlanmasını bekle ve statik doğrula**

`gh api /repos/codemircan/kick-chatlog-archive/pages --jq ".status, .html_url"` → `built` olana kadar tekrarla (30 sn aralıkla, en fazla ~5 dk). Sonra:

```powershell
curl.exe -s -o NUL -w "%{http_code}" https://codemircan.github.io/kick-chatlog-archive/   # 200
curl.exe -s https://codemircan.github.io/kick-chatlog-archive/ | Select-String "Kick Sohbet Arşivi"  # HTML gelir
```

- [ ] **Step 5: Canlı uçtan uca doğrulama (tarayıcı)**

Tarayıcı aracıyla canlı URL'yi aç ve pin'le:
1. Ana sayfa yüklenir, konsol hatası yok; Trees API çağrısı 200 (rate limit yok).
2. Kanal listesi gerçek kanalları gösterir (repoda 7 gerçek gün dosyası var: `chatlogs/eray/2026/12/03` vb.).
3. Bir **gün görünümü** açılır, gerçek mesajlar UTC saatlerle sıralı görünür; en büyük dosya (`eray/2026/12/03`, 4.2 MB / 26.523 mesaj) askıya almadan yüklenir (Review Focus-3).
4. Kısa bir arama (ör. veride geçen gerçek bir kelime — önce gün görünümünden bir mesaj seç) sonuçları kademeli gösterir; **İptal** çalışır.
5. Var olmayan kanal rotası → "Kanal bulunamadı"; boş sorgu → uyarı.

- [ ] **Step 6: README'ye site bağlantısı ekle + commit + push**

`README.md`'ye Özellikler bölümünden sonra 1 satır: `- **Arşiv sitesi:** https://codemircan.github.io/kick-chatlog-archive/ (gezinti + tüm geçmişte arama)`.

```bash
git add README.md
git commit -m "docs: arsiv sitesi baglantisi"
git push origin master
```

---

## Self-Review Notları (plan yazıldıktan sonra)

- **Spec coverage:** dosya düzeni (Task 5), Trees+ETag+TTL+403 (Task 5), raw+CORS (Task 1 URL + Task 5 fetch), akışlı arama+LRU 32MB+parti 8+ilerleme+iptal+devam et (Task 3/4/6), hash rotaları (Task 5/6), UTC (Task 1 `formatTime` + Task 5 render), boş durumlar (Task 5/6), test ayrımı (Task 1–5), yayına alma (Task 7). `truncated` → Task 1 testi + Task 5 hata ekranı.
- **Tip tutarlılığı:** `files` öğesi `{channel, date, path, size}` her yerde aynı; `searchAll` yield şekli Task 4'te tanımlı, Task 6 onu kullanıyor.
