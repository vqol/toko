// shown on the updates page, newest first.
export const RELEASES = [
  {
    version: "0.5.0",
    date: "2026-12-12",
    title: "the big rewrite",
    image: null,
    changes: [
      "brand new interface: one simple dark look, a box made for lists of links, thumbnails, and progress bars for every download",
      "youtube downloads go through youtube's own api now: faster, and no more \"sign in to confirm you're not a bot\" for most videos",
      "media and audio-only modes right in the link box, so getting just the sound is one tap",
      "themes are gone. there's one look now, and it's the good one",
      "one-click downloads: the best quality starts saving right away, other qualities are a click away",
      "download all results at once, retry failed links, remove or clear results",
      "paste button, drag and drop, enter to submit, and share-to-toko on android",
      "eight more services: vimeo, twitch clips, bluesky, dailymotion, facebook, tumblr, pinterest and loom",
      "instagram photos and carousels, and /share/ links",
      "fallback instances now retry only the links that failed, and downloads from them work",
      "remux: audio extraction to mp3 or m4a, crop presets, real progress and cancel",
      "file names keep their unicode characters, and choosing a quality now gives you that exact quality",
      "fixed downloads being cut off after 45 seconds",
      "much clearer error messages, rate limiting, and stricter security on the server",
      "no more google fonts or third-party requests from the page, so no tracking at all",
    ],
  },
  {
    version: "0.4.0",
    date: "2026-09-14",
    title: "remux grows up",
    image: null,
    changes: [
      "remux can crop, change the file format and compress to a target size",
      "time estimates while remuxing",
      "file size estimates on downloads",
      "a secret theme",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-09-11",
    title: "remux, x, reddit and streamable",
    image: "imgs/changelog/3.png",
    changes: [
      "remux: fix files with broken formatting",
      "x, streamable and reddit downloads",
      "youtube playlists",
      "fixed downloads on vercel deployments",
      "removed duplicate formats, preferring the one with audio",
      "a bunch of security fixes",
    ],
  },
  {
    version: "0.2.0",
    date: "2026-09-09",
    title: "instagram",
    image: "imgs/changelog/2.gif",
    changes: ["instagram downloads", "splash images and a favicon"],
  },
  {
    version: "0.1.0",
    date: "2026-09-07",
    title: "first release",
    image: "imgs/changelog/1.png",
    changes: ["youtube downloads", "early tiktok support", "batch downloads"],
  },
];

// used before /api/info answers, or if it can't be reached.
export const FALLBACK_SERVICES = [
  { id: "youtube", name: "youtube", media: ["video", "audio", "playlists"] },
  { id: "tiktok", name: "tiktok", media: ["video", "audio"] },
  { id: "instagram", name: "instagram", media: ["video", "photo"] },
  { id: "x", name: "x (twitter)", media: ["video", "audio"] },
  { id: "reddit", name: "reddit", media: ["video", "audio"] },
  { id: "soundcloud", name: "soundcloud", media: ["audio"] },
  { id: "streamable", name: "streamable", media: ["video", "audio"] },
];

export const SPLASHES = [
  "imgs/splash/luckystarsplash1.png",
  "imgs/splash/luckystarsplash2.png",
  "imgs/splash/luckystarsplash4.jpg",
];
