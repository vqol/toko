# toko environment variables

everything is optional. set them in `.env`-style private variables on your host, never in the repo.

## youtube and other services

youtube videos use youtube's own api first and need none of these. they apply to yt-dlp: every other service, and youtube links the api refuses (mixes, for example).

| variable | what it does |
| --- | --- |
| `TOKO_YTDLP_COOKIES_BASE64` | base64 of a netscape-format cookie export. fixes youtube's "sign in to confirm you're not a bot" on server ips. |
| `TOKO_YTDLP_COOKIES_CONTENT` | the same cookie export as plain text, if your host handles multi-line values. |
| `TOKO_YTDLP_COOKIES` | path to a cookie file on disk. |
| `TOKO_YTDLP_PROXY` | proxy url for yt-dlp and youtube's api. a residential proxy alone, without cookies, gets youtube working on a blocked server ip. youtube's api path takes http(s) proxies only. |
| `TOKO_YTDLP_BROWSER` | `chrome`, `firefox` or `brave`: read cookies straight from a local browser. ignored on vercel. |
| `TOKO_YTDLP_IMPERSONATE` | a yt-dlp impersonation target for tiktok, such as `chrome`. needs curl_cffi installed. |
| `TOKO_YTDLP_JS_RUNTIME` | javascript runtime yt-dlp uses for youtube. default `node`. |
| `IG_COOKIE` | a raw instagram `Cookie` header, for posts instagram hides from logged-out visitors. |

## binaries

| variable | what it does |
| --- | --- |
| `TOKO_YTDLP_PATH` | use this yt-dlp binary instead of the bundled one. |
| `TOKO_FFMPEG_PATH` | use this ffmpeg binary instead of ffmpeg-static. |
| `TOKO_YTDLP_TIMEOUT_MS` | how long yt-dlp may take to start sending data. default `45000`. |

## limits

| variable | default | what it does |
| --- | --- | --- |
| `PORT` | `3000` | port to listen on. |
| `TOKO_MAX_BATCH` | `25` (`4` on vercel) | links per request. |
| `TOKO_MAX_PLAYLIST` | `50` (`4` on vercel) | videos taken from one playlist. |
| `TOKO_EXTRACT_CONCURRENCY` | `4` | links processed at the same time per request. |
| `TOKO_MAX_DOWNLOADS` | `8` | downloads streaming at once before new ones get "busy". |
| `TOKO_RATE_LIMIT_BATCH` | `20` | link submissions per ip per minute. |
| `TOKO_RATE_LIMIT_DOWNLOAD` | `60` | downloads per ip per minute. |
| `TOKO_TRUST_PROXY` | on for vercel | trust `x-forwarded-for`, so rate limits see real ips behind a reverse proxy. only turn on behind one. |
