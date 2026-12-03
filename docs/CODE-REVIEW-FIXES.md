# Kod İncelemesi Düzeltmeleri (Faz 10)

İnceleme aralığı: `4cbbe33..03c739b` — sonuç: **"With fixes"**
(Critical/Important bulgular Faz 10 kapanışından önce düzeltilecek.)

Yaklaşım: TDD (önce failing test / RED, sonra implementasyon / GREEN).
**Durum: tamamlandı ✅ — 141/141 test yeşil.**

## Critical

- [x] **C1 — Kalıcı yazım: atomik + karantina + kısmi requeue**
  - `src/storage/writer.js`: `messages.json`/`messages.md` temp+`rename` ile atomik yazılır.
  - Bozuk `messages.json` → `messages.json.corrupt-<ts>` olarak karantinaya alınır,
    yüksek sesle loglanır, append `[]` ile devam eder (veri kaybolmaz).
  - Grup bazlı hata: hata nesnesine `writtenMessages` / `pendingMessages` eklenir.
  - `src/app.js` `doFlush`: hata durumunda yalnızca `pendingMessages` geri alınır
    (kısmi başarıda yazılmış mesajlar tekrar yazılmaz → çoğalma olmaz).
  - Test: `test/storage.test.js` (karantina, kısmi grup), `test/app.test.js` (kısmi requeue).

- [x] **C2 — Push GitHub arşivini asla küçültmez (merge-before-PUT)**
  - `src/github/pusher.js`: PUT öncesi uzak dosya okunur; `messages.json` uzak∪ yerel
    birleşim, `messages.md` satır birleşimi; birleşim uzakla aynıysa PUT atlanır
    (boş commit yok). Uzak içerik alınamazsa (büyük dosya) Git Blob API'ye düşülür.
  - Bozuk uzak JSON → dosya hata sayılır (sessiz küçülme/yok etme yok).
  - Test: `test/github.test.js` (alt küme → PUT yok, birleşim → PUT, blob fallback).

## Important

- [x] **I3 — İlk bağlantıda yeniden deneme**: `src/kick/listener.js`
  `connectWithRetry` — üstel backoff (varsayılan 5 deneme, 1s taban, 30s tavan),
  yalnızca geçici hatalar (ağ/5xx/429/408); 404 ve diğer 4xx denemez.
  Test: `test/kick-ws.test.js` (503→200 kurtarır, 404 anında biter).

- [x] **I4 — Depo büyümesi**: kabul edildi + dokümante edildi (README
  "Büyüme karakteristiği" notu + PHASES.md Faz 10 kararı).
  C2 ile "içerik değişmediyse commit yok" da eklenmiş oldu.

- [x] **I5 — `MIN_FOLLOWERS`**: bilgi amaçlı bırakıldı (kullanıcı kararı).
  Karar PHASES.md'ye not edildi; config'e yorum satırı eklendi.

- [x] **I6 — Push sırasında flush yarışı**: `src/app.js` flush ve pushJob tek
  `flushChain` kuyruğuna girer (`enqueue` → push içinde `doFlush` doğrudan çağrılır).
  Test: `test/app.test.js` (pushLogs sürerken flush yazımı başlamaz).

- [x] **I7 — disconnect sırasında sızan WS**: `src/kick/listener.js`
  `stopped` flag; connect dönüşü durdurulmuşsa handle anında disconnect edilir.
  Test: `test/kick-ws.test.js` (disconnect-during-connect).

## Minor

- [x] M1 — `assertValidPath`: `..` alt dizi kontrolü yerine segment kontrolü.
- [x] M2 — Config: `PUSH_INTERVAL_MINUTES`/`MIN_FOLLOWERS` tam sayı doğrulaması (yüklenirken).
- [x] M3 — `live-push-test.js`: OWNER/REPO zorunlu env (başkasının repo'suna push riski yok).
- [x] M4 — `src/index.js`: kapanış watchdog (10 sn'de asılı kalırsa force-exit).
- [x] M5 — Per-message stdout log kapatılabilir (`logMessages` seçeneği / `LOG_MESSAGES` env).
- [x] M6 — README: ince ayarlı PAT notu (tek repo, contents:write).
- [x] M7 — `createCollector` Faz 4 şartnamesi gereği korunur; app kendi buffer'ını
  kullanır (requeue gerektiriyor) — PHASES.md'de karar olarak not edildi.
- [x] M8 — Test boşlukları: karantina kurtarma, "uzak asla küçülmez", disconnect-during-connect
  (yukarıdaki testlerle kapanıyor).

## Kararlar (kullanıcı onayı)

1. `MIN_FOLLOWERS` bilgi amaçlı bırakılır (filtreleme yok).
2. Depo büyümesi kabul edilir + dokümante edilir; şartname yolu
   `/chatlogs/username/year/month/day` korunur.

## Durum

- [x] Tüm `npm test` yeşil (141/141: 117 mevcut + 24 yeni)
- [x] PHASES.md Faz 10 ✅ + karar notları
- [x] Commit + push (`1a381e1`)
