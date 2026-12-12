// turn raw extractor output into something a person can act on. the raw text
// is still returned as `detail` for debugging.
const rules = [
  [/sign in to confirm|not a bot|confirm you.?re not a bot/i, "youtube is blocking this server right now. try again later or add another instance in settings."],
  [/yt-dlp was not found/i, "this server is missing yt-dlp. if you run it, check the install."],
  [/timed out/i, "the service took too long to answer. try again in a bit."],
  [/private|login required|log in|sign in|requires authentication|login wall/i, "this post is private or needs an account to view."],
  [/age.?restrict|confirm your age|inappropriate for some users/i, "this content is age-restricted and can't be fetched without an account."],
  [/not available in your country|geo.?restrict|region/i, "this content isn't available in the server's region."],
  [/members.?only|join this channel/i, "this content is for channel members only."],
  [/live event|is live|premieres? in/i, "live streams and premieres can't be downloaded until they end."],
  [/no video could be found|no media|no downloadable|found no|no post metadata|unsupported url/i, "couldn't find any downloadable media at this link."],
  [/http error 404|not found|has been removed|deleted|unavailable|does not exist/i, "this content is unavailable. it may have been removed, made private, or blocked for this server."],
  [/http error 429|too many requests|rate.?limit/i, "the service is rate limiting this server. try again later."],
];

function friendlyError(error) {
  const detail = String(error?.message || error || "unknown error").trim();
  for (const [pattern, message] of rules) {
    if (pattern.test(detail)) return { error: message, detail: detail.slice(0, 2000) };
  }
  return { error: "couldn't process this link.", detail: detail.slice(0, 2000) };
}

module.exports = { friendlyError };
