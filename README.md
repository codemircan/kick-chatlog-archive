# Kick Chatlog Archive

Kick streamer sohbet kayıtlarını toplayan ve GitHub'a arşivleyen Node.js uygulaması.

## Amaç

10.000+ takipçisi olan ve aktif yayın yapan Kick streamerların sohbet mesajlarını
(kullanıcı, mesaj, zaman damgası, yanıt) gerçek zamanlı olarak toplayıp,
`/chatlogs/username/year/month/day` klasör yapısıyla GitHub reposuna pushlar.

## Tech Stack

| Katman | Teknoloji |
|--------|-----------|
| Runtime | Node.js v22+ |
| Kick Chat | `centrifuge` (Kick realtime / Centrifugo WebSocket) |
| GitHub Push | `octokit` (PAT ile) |
| Zamanlayıcı | `node-cron` (15 dk aralıkla) |
| Config | `dotenv` |

## Kurulum

```bash
# Bağımlılıkları kur
npm install

# Ortam değişkenlerini kopyala ve doldur
cp .env.example .env
# .env dosyasını düzenle: GITHUB_TOKEN, GITHUB_REPO_OWNER, GITHUB_REPO_NAME

# Çalıştır
npm start
```

## Yapılandırma (.env)

```env
GITHUB_TOKEN=ghp_xxx        # GitHub Personal Access Token (repo scope)
GITHUB_REPO_OWNER=xxx       # GitHub kullanıcı adı
GITHUB_REPO_NAME=chatlogs   # Hedef repo adı
PUSH_INTERVAL_MINUTES=15    # Push aralığı
MIN_FOLLOWERS=10000         # Takipçi alt sınırı
```

## Streamer Listesi

İzlenecek streamerlar `config/streamers.json` dosyasında tanımlanır:

```json
{
  "streamers": ["xqc", "adinross", "kaicenat"]
}
```

## Klasör Yapısı (GitHub'da)

```
chatlogs/
└── xqc/
    └── 2026/
        └── 12/
            └── 02/
                ├── messages.json
                └── messages.md
```

## Geliştirme

```bash
npm run dev    # Watch modu
npm test       # Testleri çalıştır
```

## Güvenlik

- `.env` dosyası `.gitignore` ve `.agentignore` içinde, asla commit edilmez
- GitHub token sadece environment variable'dan okunur
- `.env.example` şablon olarak commit edilir, gerçek değerler asla
