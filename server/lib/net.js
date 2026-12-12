const dns = require("dns").promises;
const net = require("net");

const blocked = new net.BlockList();
// ipv4 ranges that must never be fetched by the server.
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
]) {
  blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

function isPrivateAddress(address) {
  if (net.isIPv4(address)) return blocked.check(address, "ipv4");
  if (net.isIPv6(address)) {
    // ipv4-mapped addresses (::ffff:a.b.c.d) are checked as ipv4.
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blocked.check(mapped[1], "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true;
}

// hosts the media proxy may fetch from.
const mediaHosts = [
  /(^|\.)cdninstagram\.com$/i,
  /(^|\.)fbcdn\.net$/i,
  /(^|\.)tiktokcdn(?:-[a-z0-9-]+)?\.com$/i,
  /(^|\.)tiktok(?:v|cdn|video|music)?\.com$/i,
  /(^|\.)ibytedtos\.com$/i,
  /(^|\.)byteoversea\.com$/i,
  /(^|\.)googlevideo\.com$/i,
  /(^|\.)redd\.it$/i,
  /(^|\.)redditmedia\.com$/i,
  /(^|\.)twimg\.com$/i,
  /(^|\.)streamable\.com$/i,
  /(^|\.)sndcdn\.com$/i,
];

// thumbnails come from a few extra hosts.
const thumbnailHosts = [
  ...mediaHosts,
  /(^|\.)ytimg\.com$/i,
  /(^|\.)ggpht\.com$/i,
  /(^|\.)redditstatic\.com$/i,
];

async function assertSafeUrl(value, allowedHosts) {
  const target = value instanceof URL ? value : new URL(value);
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    throw new Error("unsupported url protocol");
  }
  if (target.username || target.password) {
    throw new Error("urls with credentials are not allowed");
  }
  if (!allowedHosts.some((pattern) => pattern.test(target.hostname))) {
    throw new Error("host is not allowed");
  }
  const addresses = await dns.lookup(target.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("host resolves to a private address");
  }
  return target;
}

// fetch that re-checks every redirect hop against the allowlist.
async function safeFetch(value, allowedHosts, options = {}) {
  let target = await assertSafeUrl(value, allowedHosts);
  for (let hop = 0; hop <= 4; hop += 1) {
    const response = await fetch(target, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { response, target };
    }
    const location = response.headers.get("location");
    if (!location) return { response, target };
    response.body?.cancel().catch(() => {});
    target = await assertSafeUrl(new URL(location, target), allowedHosts);
  }
  throw new Error("too many redirects");
}

module.exports = { isPrivateAddress, mediaHosts, thumbnailHosts, assertSafeUrl, safeFetch };
