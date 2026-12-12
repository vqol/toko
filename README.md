# toko - by atmoss

a simple media downloader.

no ads. no tracking. just toko.

### supported platforms

youtube, tiktok, instagram, x, reddit, soundcloud, streamable, vimeo, twitch clips,
bluesky, dailymotion, facebook, tumblr, pinterest and loom. public posts only.

### what it does

- paste one link or a whole list, get every file. playlists too.
- pick a max quality, or grab just the audio.
- remux, convert, crop or shrink files right in your browser. nothing gets uploaded.
- fallback instances: if a link fails, toko retries it on another instance you trust.

### discord

https://discord.gg/AGd3PgxwMA

come say hi, report something annoying, or suggest something stupid.

## run

```bash
npm install
npm start
```

open <http://localhost:3000>. needs node 20 or newer.

`npm run dev` restarts on changes, `npm test` runs the tests.

## vercel deployment

youtube videos go through youtube's own api first (the ios client, h264 up
to 1080p plus aac, downloaded in ranged chunks and merged with ffmpeg). it
falls back to the visionos client when ios gets the bot check. playlists use
the same api. it needs no cookies and works from server ips. anything the api
refuses falls back to yt-dlp, which youtube may block on vercel's ip.
browser cookies do not work in a serverless function.

for the yt-dlp fallback, set these private environment variables:

```text
TOKO_YTDLP_COOKIES_BASE64=<your cookie export>
TOKO_YTDLP_PROXY=<your proxy>
```

the proxy should use the same network as the cookies.

never commit cookies or proxy urls. seriously.

for local browser cookies, use:

```bash
TOKO_YTDLP_BROWSER=chrome / firefox / brave npm start
```

## docs

for more, take a look at the **[docs](docs/)**.

- [env vars](docs/env_variables.md)

## important stuff

toko is still being worked on. things will break occasionally.

if something does break, tell us instead of staring at it for 20 minutes hoping it'll fix itself.

<3 from atmoss.