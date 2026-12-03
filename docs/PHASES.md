# Faz Planı — Kick Chatlog Archive

Her faz tamamlandığında test edilerek doğrulanır. Sıradaki faza geçmek için
öncekinin geçtiği kanıtlanır.

---

## Faz 1: İskelet ve Yapılandırma ✅ (Bu dosya)

**Kapsam:**
- [x] Proje dizin yapısı
- [x] `package.json`
- [x] `.gitignore` (node_modules, .env, loglar)
- [x] `.agentignore` (agent token israfını önler)
- [x] `.env.example` şablonu
- [x] `README.md`
- [x] Tasarım dokümanı
- [x] Faz planı (bu dosya)

**Test:** `npm install` çalışır, dosya yapısı doğru.

---

## Faz 2: Config Modülü ✅

**Kapsam:**
- [x] `src/config/index.js` — .env yükleme, validasyon
- [x] `config/streamers.json` — izlenecek streamer listesi
- [x] Zorunlu alan kontrolü (GITHUB_TOKEN vb.)
- [x] Hata mesajları (eksik config → açıklayıcı hata)

**Test:** 9/9 birim test geçti (`npm test`). Eksik .env → hata fırlatır. Dolu .env → doğru değerleri döner.

---

## Faz 3: Kick Dinleyici ✅

**Kapsam:**
- [x] `src/kick/listener.js` — Kick realtime (Centrifugo) dinleyicisi
- [x] ChatMessage event'i dinleme (`App\Events\ChatMessageEvent`)
- [x] Birden fazla streamer'a aynı anda bağlanma
- [x] Bağlantı hata yönetimi ve reconnect (centrifuge + taze JWT)
- [x] Cloudflare workaround (artık gerekmedi — yeni API Cloudflare'sız)

**Not:** Kick, eski Pusher sistemini bırakıp Centrifugo tabanlı yeni bir
realtime altyapısına geçmiştir (`wss://realtime.*.platform.kick.com`).
`@retconned/kick-js` bu yüzden kaldırıldı; yerine resmi `centrifuge`
client'ı kullanılıyor. Akış: kanal bilgisi → JWT → WS URL → abonelik.

**Test:**
- 16/16 birim test geçti (`npm test`). normalizeMessage şeması doğrulandı.
- Canlı kabul testi: `node live-test.js` → canlı kanala bağlandı, 45 sn'de
  61 mesaj alındı (user, message, timestamp, reply alanları dolu).

---

## Faz 4: Collector (Normalizasyon) ✅

**Kapsam:**
- [x] `src/collector/index.js` — ham mesajı normalize etme
- [x] Alanlar: `user`, `message`, `timestamp`, `reply`
- [x] Eksik alanlar için varsayılan (reply: null, user: "unknown", message: "")
- [x] Timestamp formatını ISO 8601'e çevirme (`+00:00` → `Z`, geçersiz → şimdi)
- [x] `createCollector()` — bellek buffer'ı (collect / peek / drain)
- [x] Listener normalizasyonu collector'a taşındı (tek kaynak)

**Test:** 27/27 birim test geçti (`npm test`) — 11'i collector testi.
Örnek ham mesaj → doğru şema. Canlı uçtan uca: `node e2e-test.js` →
30 sn'de 193 mesaj normalize edildi, şema doğrulaması `true`.

---

## Faz 5: Storage (Yerel Yazma) ✅

**Kapsam:**
- [x] `src/storage/writer.js` — `chatlogs/username/year/month/day/` yolu
- [x] `messages.json` yazma (append, pretty-print JSON array)
- [x] `messages.md` yazma (human-readable, başlık + `HH:MM:SS **user**: mesaj`)
- [x] Klasör oluşturma (recursive, `mkdir { recursive: true }`)
- [x] Tarih UTC (mesaj timestamp'inden), ay/gün sıfır dolgulu
- [x] `readMessages()` — push için geri okuma (Faz 6 beslenir)
- [x] Path traversal koruması (kanal adı doğrulama)
- [x] `chatlogs/` → .gitignore + .agentignore'a eklendi

**Test:** 43/43 birim test geçti (`npm test`) — 16'sı storage testi
(geçici dizinde). Canlı uçtan uca: `node e2e-test.js` → 26 canlı mesaj
yazıldı, ikinci append ile 31 kayıt, `readMessages` round-trip başarılı,
şema doğrulaması `true`.

---

## Faz 6: GitHub Push ✅

**Kapsam:**
- [x] `src/github/pusher.js` — Octokit client (`createPusher`)
- [x] Dosya oluşturma/güncelleme (GET sha → PUT /repos/{owner}/{repo}/contents/{path})
- [x] Base64 encoding (UTF-8, `toBase64`)
- [x] Commit mesajı: `chatlogs: username - YYYY-MM-DD` (`buildCommitMessage`)
- [x] Hata yönetimi: 401, 403 rate limit (sıfırlanma zamanı), 404, 409, 422
- [x] `buildRepoPath()` — `chatlogs/<user>/<yyyy>/<mm>/<dd>/<file>` repo yolu
- [x] `pushFiles()` — toplu push, kısmi başarı bilgisi
- [x] Path traversal koruması (API çağrısı yapılmadan reddeder)

**Test:** 63/63 birim test geçti (`npm test`) — 14'ü GitHub testi (mock
octokit). Canlı kabul: `node live-push-test.js` → sahte token 401 hatası
döndü, geçerli token ile dosya push edildi, GitHub'dan GET ile içerik
doğrulandı, sha'lı güncelleme çalıştı, test dosyası silindi. GitHub
commit geçmişi: `fbd4674` (push) → `241e2db` (update) → `09d7a8c` (cleanup).

---

## Faz 7: Scheduler (Zamanlayıcı) ✅

**Kapsam:**
- [x] `src/scheduler/index.js` — node-cron `*/15 * * * *` (`createScheduler`)
- [x] `pushPendingLogs()` — `chatlogs/` altındaki bekleyen messages.json/md dosyalarını GitHub'a push eder
- [x] `collectPendingLogs()` — yapıya uymayan yolları yok sayar, ENOENT → []
- [x] Push sonrası yerel temizleme (opsiyonel `cleanup: true`; yalnızca tamamen push edilmiş ESKİ günler silinir, bugünkü veri durur)
- [x] Çakışma önleme: node-cron `noOverlap: true` + process-içi in-flight kilidi (`runNow` ile cron aynı anda koşamaz)
- [x] Job hataları loglanır ve yutulur — cron tetiklemeleri devam eder
- [x] `runNow()` (manuel/acil push), `stop()`/`start()`/`destroy()`

**Test:** 81/81 birim test geçti (`npm test`) — 18'i scheduler testi
(mock cron + gerçek cron tetikleme + gerçek noOverlap davranışı).
Canlı kabul: `node live-scheduler-test.js` → **11/11 kontrol geçti**:
varsayılan `*/15 * * * *` kaydı (`task.cronExpression`), `runNow()` job
çağrısı, gerçek cron tetiklemesi (2 sn'de 2 tetik), hata yutma +
loglama + cron'un çalışmaya devam etmesi, `stop()` sonrası tetikleme
olmaması, `start()` sonrası tekrar tetiklenmesi.

---

## Faz 8: Entegrasyon ve Ana Giriş ✅

**Kapsam:**
- [x] `src/app.js` — tüm modülleri bağlar (`createApp`): listener →
  buffer → storage → scheduler → GitHub push; tüm fabrikalar
  bağımlılık olarak enjekte edilebilir (test edilebilirlik)
- [x] `src/index.js` — ince giriş: `loadConfig()` → `createApp()` →
  sinyal/akış dinleyicileri → `start()`
- [x] Startup logları (repo, streamerlar, push aralığı, staging, ilk
  push zamanı, bağlantı logları)
- [x] Graceful shutdown: SIGINT/SIGTERM + stdin `q` → `app.stop()`
  (timer kapat → scheduler destroy → devam eden push'u bekle → son
  flush → disconnect); idempotent
- [x] Buffer flush: 30 sn arayla / 200 mesajda / push öncesi /
  kapanışta; yazım hatasında batch geri alınır (sıra korunur);
  flush'ler zincirle serileştirilir (eşzamanlı yazım kaybı yok)
- [x] `intervalToCron()` — 1-59 dk → cron ifadesi (geçersiz değer hata)
- [x] `STAGING_DIR` env ile staging kökü değiştirilebilir
- [x] `npm start` ile tam akış çalışır

**Test:** 108/108 birim test geçti (`npm test`) — 27'si Faz 8'de
(25 app testi + 2 intervalToCron). Canlı kabul:
`node live-app-test.js` → **17/17 kontrol geçti**:
- Aşama A: gerçek `npm start` → startup logları ✓, **10 kanal Kick'e
  bağlandı** ✓, `q`+Enter ile graceful shutdown, çıkış kodu 0 ✓
  (Windows'ta `child.kill()` sinyal handler'ı tetiklemediği için
  stdin `q` aynı stop() yolunu kullanır — sinyal handler'ları kodda)
- Aşama B: canlı kanal `paymoneywubby` → **44 gerçek mesaj** toplandı,
  6 flush ile yerel staging'e yazıldı, cron `*/1` tetiklendi → 2 dosya
  GitHub'a push edildi (`chatlogs: paymoneywubby - 2026-12-03` commit
  biçimi ✓), GitHub'da 40 mesaj doğrulandı (push anındaki içerik yerel
  dosyanın prefix'i ✓ — push sonrası4 mesaj daha geldi), temizlikle
  test dosyaları silindi ✓

---

## Faz 9: Test ve Doğrulama ✅

**Kapsam:**
- [x] Birim testler (node:test) — **117/117** (`npm test`): app 25,
  collector 11, config 9, github 20, kick-ws 9, kick 7, scheduler 20,
  storage 16
- [x] Mock WebSocket testi — `test/kick-ws.test.js` (9 test): `global
  fetch` mock'u (Kick REST uçları) + `centrifugeFactory` enjeksiyonu
  (`src/kick/listener.js`'e eklendi) ile REST akışı, JWT yenileme,
  abonelik kanalı, ChatMessageEvent işleme/normalizasyon, event
  filtreleme, bozuk JSON dayanıklılığı, çoklu kanal
- [x] Mock GitHub API testi — `test/github.test.js` (20 test, mock
  octokit): create/update, 401/403 rate limit/404/409/422, path
  traversal, pushFiles kısmi başarı
- [x] Manuel canlı test raporu — `docs/LIVE-TEST-REPORT.md` (Faz 3-8
  canlı kanıtları, ortam, yeniden çalıştırma, sınırlamalar)

**Test:** `npm test` → **117/117 test geçti** (0 başarısız). Rapor:
`docs/LIVE-TEST-REPORT.md`.

---

## Faz 10: Dokümantasyon ve Teslim ✅

**Kapsam:**
- [x] README güncelleme — sürüm durumu, yeni özellikler, env tablosu
  (`LOG_MESSAGES`), PAT notu (ince ayarlı önerilir), büyüme
  karakteristiği açıklaması
- [x] Kurulum rehberi — `docs/SETUP.md` (fresh-clone ile doğrulandı)
- [x] Sorun giderme rehberi — `docs/TROUBLESHOOTING.md` (gerçek hata
  mesajlarıyla eşleşen belirti → neden → çözüm bölümleri)
- [x] Son kod incelemesi — `4cbbe33..03c739b` aralığı incelendi; sonuç
  **"With fixes"** → tüm bulgular `docs/CODE-REVIEW-FIXES.md`
  kapsamında TDD ile düzeltildi (C1/C2, I3-I7, M1-M8)

**Kod incelemesi kararları (kullanıcı onayı):**
- `MIN_FOLLOWERS` yalnızca bilgi amaçlıdır — uygulama filtreleme yapmaz,
  sabit `config/streamers.json` listesi dinlenir
- Gün dosyasının her push'ta tamamen yeniden yazılmasına bağlı repo
  büyümesi **kabul edildi** (şartname yolu `/chatlogs/username/year/month/day`
  korunur; içerik değişmediyse push atlanır, GitHub delta sıkıştırması
  gerçek büyümeyi sınırlar)
- `createCollector` (Faz 4 şartname artefaktı) korunur; `createApp` kendi
  buffer'ını kullanır (kısmi hata durumunda yalnızca pending geri
  alınabilmesi için) — bkz. `docs/CODE-REVIEW-FIXES.md`

**Test:** `npm test` → **141/141 test geçti** (0 başarısız; 117 mevcut +
24 yeni inceleme düzeltmesi testi). Fresh-clone kurulum + `npm test`
doğrulandı; eksik `.env` ile başlatma temiz şekilde exit 1 verir.
