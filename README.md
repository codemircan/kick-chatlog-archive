# Kick Chatlog Archive

Kick streamer sohbet kayıtlarını gerçek zamanlı toplayıp GitHub'a arşivleyen
Node.js uygulaması.

**Durum:** Faz 1–10 tamamlandı ✅ — 141 birim test + canlı kabul testleri
geçti (`docs/LIVE-TEST-REPORT.md`). Sürüm `0.1.0`.
Kod incelemesi düzeltmeleri: **[docs/CODE-REVIEW-FIXES.md](docs/CODE-REVIEW-FIXES.md)**.

## Özellikler

- **Gerçek zamanlı yakalama** — Kick'in güncel realtime protokolü
  (Centrifugo WebSocket); eski Pusher entegrasyonu kullanılmaz
- **Normalize edilmiş şema** — her mesaj: `channel`, `user`, `message`,
  `timestamp` (ISO 8601 / UTC), `reply` (varsa)
- **Dayanıklı yerel yazım** — atomik dosya yazımı (tmp + rename),
  bozuk `messages.json` karantinaya alınır (`messages.json.corrupt-<ts>`,
  veri kaybolmaz), kısmi hatada yalnızca yazılmayan mesajlar geri alınır
- **Güvenli push (arşiv asla küçülmez)** — PUT öncesi uzak dosya okunur ve
  birleştirilir (`messages.json` uzak ∪ yerel, `messages.md` satır birleşimi);
  içerik zaten güncelse push atlanır (boş commit yok)
- **Bağlantı dayanıklılığı** — ilk bağlantıda geçici hatalar üstel backoff
  ile yeniden denenir (varsayılan 5 deneme); kalıcı 4xx denenmez
- **Yerel staging** — `chatlogs/<kullanıcı>/<yıl>/<ay>/<gün>/`
  altında `messages.json` (JSON array) + `messages.md` (okunabilir günlük)
- **Otomatik GitHub push** — varsayılan 15 dakikada bir Contents API ile
  (sha'lı güncelleme; commit mesajı `chatlogs: <kullanıcı> - YYYY-MM-DD`)
- **Otomatik temizlik** — push sonrası yalnızca *tamamen push edilmiş*
  eski gün dosyaları yerelden silinir; bugünün verisi durur
- **Dayanıklı kapanış** — Ctrl+C / SIGTERM / `q`+Enter: devam eden push
  beklenir, kalan mesajlar diske yazılır, bağlantılar kapatılır
  (10 sn'yi aşarsa zorla çıkış)
- **Çakışma önleme** — `noOverlap` + süreç-içi in-flight kilidi; flush ve
  push tek kuyrukta sıralanır; kısmi hata toleransı (bir dosya başarısız
  olsa bile diğerleri devam eder)
- **Arşiv sitesi:** https://codemircan.github.io/kick-chatlog-archive/ (gezinti + tüm geçmişte arama)

## Mimari

```
Kick realtime (WSS)
      │  App\Events\ChatMessageEvent
      ▼
src/kick/listener.js ──normalize──▶ src/collector/index.js
      │                                    │
      ▼ handleMessage (src/app.js)         │ tek kaynak: normalizeMessage
   bellek buffer ◀─────────────────────────┘
      │  flush: 30 sn arayla / 200 mesajda / push öncesi / kapanışta
      ▼
src/storage/writer.js ──▶ chatlogs/<user>/<yyyy>/<mm>/<dd>/ (yerel)
      ▲                        │
      │ cleanup (eski günler)  │ src/scheduler/index.js (node-cron, */15)
      │                        ▼
src/github/pusher.js ◀── pushPendingLogs ──▶ GitHub Contents API
```

| Modül | Görev |
|---|---|
| `src/config/index.js` | `.env` + `config/streamers.json` yükleme ve doğrulama |
| `src/kick/listener.js` | Kanal bilgisi → JWT → WS bağlantısı → abonelik → mesaj olayları |
| `src/collector/index.js` | Ham Kick verisini normalize eder (tek kaynak) |
| `src/storage/writer.js` | Yerel JSON + markdown yazma (path-traversal korumalı) |
| `src/github/pusher.js` | Octokit Contents API: oluşturma/güncelleme, hata eşleme |
| `src/scheduler/index.js` | `node-cron` zamanlaması, bekleyen dosyaları push eder |
| `src/app.js` | Tüm modülleri bağlar: buffer, flush, push döngüsü, kapanış |
| `src/index.js` | Giriş noktası: config → app → sinyaller |

## Hızlı Başlangıç

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
# .env içini doldurun (GITHUB_TOKEN, GITHUB_REPO_OWNER, GITHUB_REPO_NAME)
npm test                  # 141 test geçmeli
npm start
```

Adım adım kurulum (PAT oluşturma, hedef repo hazırlığı, streamer listesi):
**[docs/SETUP.md](docs/SETUP.md)** · Sorunlar için:
**[docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)**

## Yapılandırma

### `.env`

| Değişken | Zorunlu | Varsayılan | Açıklama |
|---|---|---|---|
| `GITHUB_TOKEN` | evet | — | GitHub PAT — ince ayarlı (fine-grained) önerilir: tek repo + **Contents: Read and write** |
| `GITHUB_REPO_OWNER` | evet | — | Hedef repo sahibi |
| `GITHUB_REPO_NAME` | evet | — | Hedef repo adı (**repo önceden oluşturulmuş olmalı**) |
| `PUSH_INTERVAL_MINUTES` | hayır | `15` | Push aralığı, **1–59** tam sayı dakika (açılışta doğrulanır) |
| `MIN_FOLLOWERS` | hayır | `10000` | Takipçi alt sınırı (bilgi amaçlı; akış sabit listeyle çalışır — bkz. "Tasarım notu") |
| `LOG_MESSAGES` | hayır | `true` | Gelen her mesajı stdout'a loglar; `false` ile susturulur |
| `STAGING_DIR` | hayır | `chatlogs/` | Yerel staging kökü (test için) |

> **Tasarım notu:** İzlenecek kanallar sabittir ve `config/streamers.json`
> ile belirlenir; uygulama açılışta kanal listesini otomatik filtrelemez.
> `MIN_FOLLOWERS`, streamer seçimi için referans değerdir.

### `config/streamers.json`

```json
{ "streamers": ["rraene", "eray", "jahrein"] }
```

Kick kullanıcı adları (küçük harf); her kanal için ayrı bir realtime
bağlantısı kurulur.

## Çalıştırma

```bash
npm start        # üretim modu
npm run dev      # watch modu (dosya değişince yeniden başlar)
npm test         # node --test test/  (141 test, ağ gerektirmez)
```

**Kapanış:** terminalde `Ctrl+C` (SIGINT), `kill <pid>` (SIGTERM) veya
`q` + `Enter`. Hepsi aynı yolu izler: zamanlayıcı durdurulur → devam eden
push tamamlanır → kalan mesajlar diske yazılır → bağlantılar kapatılır.

## GitHub'daki klasör yapısı

```
chatlogs/
└── xqc/
    └── 2026/
        └── 12/
            └── 03/
                ├── messages.json   # [{channel,user,message,timestamp,reply}, ...]
                └── messages.md     # - `17:23:01` **kullanıcı**: mesaj (yanıt: ...)
```

Tarih **UTC** türetilir. Yerel `chatlogs/` klasörü yalnızca staging'dir
(git'e girmez); GitHub'daki dosyalar uygulama tarafından push edilir.

> **Büyüme karakteristiği (kabul edilen sınırlama):** Şartname gereği her
> push, gün dosyasının tamamını yeniden yazar. GitHub sunucu tarafında
> delta sıkıştırması uyguladığı için *gerçek* depo büyümesi, gün içindeki
> ham içerik büyümesinden çok daha küçüktür; buna rağmen çok meşgul bir
> kanalda yüzlerce MB'lık gün dosyaları oluşabilir. İçerik değişmediyse
> push atlanır (boş commit üretilmez). Karar ve ayrıntı:
> `docs/PHASES.md` (Faz 10 kararları).

## Canlı test scriptleri

Proje kökünde; ağ + `GITHUB_TOKEN` gerektirir
(`docs/LIVE-TEST-REPORT.md` içindeki kanıtlarla):

| Komut | Kapsam |
|---|---|
| `node live-test.js` | Kick WS dinleyici (45 sn) |
| `node e2e-test.js` | Toplama + yerel yazma |
| `node live-push-test.js` | GitHub push/verify/cleanup |
| `node live-scheduler-test.js` | Cron davranışı (11 kontrol) |
| `node live-app-test.js` | Tam akış: `npm start` + e2e (17 kontrol, ~3-4 dk) |

## Dokümanlar

- [docs/SETUP.md](docs/SETUP.md) — kurulum rehberi
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — sorun giderme
- [docs/PHASES.md](docs/PHASES.md) — 10 fazlı plan ve durum
- [docs/LIVE-TEST-REPORT.md](docs/LIVE-TEST-REPORT.md) — canlı test raporu
- [docs/CODE-REVIEW-FIXES.md](docs/CODE-REVIEW-FIXES.md) — kod incelemesi düzeltmeleri

## Güvenlik

- `.env` `.gitignore` **ve** `.agentignore` içinde; asla commit edilmez
- Token yalnızca ortam değişkeninden okunur, diske yazılmaz
- `.env.example` şablon olarak commit edilir (gerçek değer yok)
- Depo yolu ve kanal adı girişleri path-traversal'e karşı doğrulanır
  (yerel yazma + GitHub push'ında)
- `chatlogs/` (yerel staging) ve `node_modules/` git'e girmez

## Lisans

MIT
