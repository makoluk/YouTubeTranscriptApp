# YouTube Transcript App (Node.js + Express)

YouTube URL verince transcript ceken bir servis ve basit web arayuzu.

## Strateji Sirasi

1. `yt-dlp` (primary)
2. `youtube-transcript` npm paketi (fallback)
3. Ikisi de basarisizsa `FAILED`

`BLOCKED` (captcha/consent/429/403) algilanirsa aninda durur.

## API

### POST `/transcript`

Request:

```json
{
  "url": "https://www.youtube.com/watch?v=...",
  "lang": "tr"
}
```

Response:

```json
{
  "status": "OK",
  "videoId": "xxxxxxxxxxx",
  "title": "Video title",
  "uploader": "Channel name",
  "lang": "tr",
  "transcriptText": "...",
  "segments": [{ "start": 0, "duration": 1.2, "text": "..." }],
  "source": "yt-dlp",
  "fetchedAt": "2026-02-08T00:00:00.000Z",
  "isStale": false,
  "error": { "code": "NO_TRANSCRIPT", "message": "..." }
}
```

`status` degerleri:

- `OK`
- `NO_TRANSCRIPT`
- `BLOCKED`
- `FAILED`

### GET `/health`

```json
{
  "status": "ok",
  "service": "youtube-transcript-app",
  "now": "2026-02-08T00:00:00.000Z"
}
```

## Kurulum

```bash
npm install
```

## yt-dlp Kurulumu

Uygulama `yt-dlp` varsa once onu kullanir. Yoksa otomatik npm fallback'e gecer.

Bu projede ayrica `tools/yt-dlp.exe` varsa otomatik kullanilir. PATH'e eklemek gerekmez.

### Windows

1. `winget install yt-dlp.yt-dlp`
2. Dogrula: `yt-dlp --version`

Alternatif:

1. `yt-dlp.exe` indir
2. PATH icindeki bir klasore koy
3. Dogrula: `yt-dlp --version`

### macOS

```bash
brew install yt-dlp
yt-dlp --version
```

### Linux (Debian/Ubuntu)

```bash
sudo apt update
sudo apt install -y yt-dlp
yt-dlp --version
```

Alternatif (tum Linux):

```bash
python3 -m pip install -U yt-dlp
yt-dlp --version
```

## Calistirma

```bash
npm start
```

Dev:

```bash
npm run dev
```

## Docker

Docker imaji olustur:

```bash
docker build -t youtube-transcript:latest .
```

Surekli calisacak container'i baslat:

```bash
docker run -d --name youtube-transcript --restart unless-stopped -p 3001:3000 youtube-transcript:latest
```

Adres:

```text
http://localhost:3001
```

Container icinde Linux `yt-dlp` otomatik kurulur.

## Env

- `PORT` (default: `3000`)

## Notlar

- Captcha bypass, proxy, fingerprinting, login yok.
- `yt-dlp` yoksa servis kapanmaz, npm fallback ile calisir.
- Cache: ayni video/lang icin 10 dakika in-memory.
- Rate limit: IP basina dakikada 30 istek.
