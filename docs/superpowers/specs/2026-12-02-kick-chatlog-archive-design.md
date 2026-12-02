# Tasarım Dokümanı — Kick Chatlog Archive

**Tarih:** 2026-12-02
**Durum:** Onaylandı

## 1. Amaç ve Neden

Kick platformunda yayın yapan, 10.000+ takipçisi olan streamerların sohbet
mesajlarını kalıcı olarak arşivlemek. Amaç, sohbet geçmişini GitHub üzerinde
versiyonlu, sorgulanabilir, yeniden üretilebilir bir biçimde saklamak.

## 2. Hedefler

- Gerçek zamanlı Kick chat dinleme (WebSocket)
- Mesajları normalize edip yerel olarak yazma
- 15 dakikada bir GitHub'a push
- `/chatlogs/username/year/month/day` klasör yapısı
- Modular, test edilebilir mimari

## 3. Hedef Dışı (Non-Goals)

- Bot/yanıt gönderme (read-only)
- Kullanıcı kimlik doğrulama
- Web arayüzü / dashboard
- Gerçek zamanlı bildirim
- Çoklu platform (sadece Kick)

## 4. Anti-Hedefler

- API key'lerin GitHub'a sızması → `.gitignore` + `.agentignore` + `.env` kullanımı
- Token israfı → `.agentignore` ile büyük klasörlerin okunması engellenir
- Mesaj kaybı → yerel staging + periyodik push

## 5. Kısıtlar

- Node.js v22+
- GitHub API rate limit (5000 saatlik, PAT ile)
- Kick WebSocket reconnect (centrifuge dahili, JWT otomatik yenilenir)

## 6. Yaklaşımlar

### Seçilen Yaklaşım: centrifuge + Octokit + node-cron

- `centrifuge` → Kick'in güncel realtime altyapısı (Centrifugo) için resmi client;
  credential gerektirmeyen read-only abonelik
- `octokit` → Resmi GitHub SDK, PAT ile dosya oluştur/güncelle
- `node-cron` → 15 dakikada bir push zamanlaması

### Reddedilen Yaklaşımlar

| Yaklaşım | Neden reddedildi |
|----------|-----------------|
| `@retconned/kick-js` | Eski Pusher altyapısına bağlı; Kick yeni sisteme geçince app key geçersizleşti |
| Ham `ws` + Pusher | Kick Pusher'ı bıraktı; Centrifugo protokolü elle uygulamak gereksiz risk |
| `simple-git` + lokal klon | Git bağımlılığı ağır, sunucu ortamında kurulum zorlaşır |
| `setInterval` | node-cron daha esnek, cron ifadeleri destekler |
| API polling | WebSocket gerçek zamanlı, polling mesaj kaçırır |

## 7. Mimari

```
src/
├── config/          # .env yükleme, streamer listesi
│   └── index.js
├── kick/            # Kick realtime bağlantısı, chat dinleyici
│   └── listener.js
├── collector/       # Mesaj toplama, normalizasyon
│   └── index.js
├── storage/         # Yerel dosya yazımı
│   └── writer.js
├── github/          # Octokit ile push
│   └── pusher.js
├── scheduler/       # node-cron zamanlayıcı
│   └── index.js
└── index.js         # Ana giriş noktası
```

### Veri Akışı

```
kick realtime WebSocket (centrifuge)
       ↓
  collector (normalize: user, message, timestamp, reply)
       ↓
  storage (yerel: /chatlogs/user/y/m/d/messages.json + .md)
       ↓
  node-cron (*/15)
       ↓
  github/pusher (octokit → GitHub API)
```

## 8. Veri Modeli

```json
{
  "username": "xqc",
  "year": 2026,
  "month": 12,
  "day": 02,
  "messages": [
    {
      "user": "chatter123",
      "message": "Hello!",
      "timestamp": "2026-12-02T14:30:00.000Z",
      "reply": null
    }
  ]
}
```

## 9. Güvenlik

- `.env` → `.gitignore` + `.agentignore` içinde
- GitHub token sadece `process.env.GITHUB_TOKEN` üzerinden
- `.env.example` şablon commit edilir
- API key'ler asla log'a yazılmaz

## 10. Test Stratejisi

- Birim test: collector, storage, config
- Entegrasyon test: mock WebSocket + mock GitHub API
- Manuel test: canlı Kick realtime bağlantısı ile doğrulama
