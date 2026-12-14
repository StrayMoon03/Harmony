const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com"]);
const SHARE_PATH_REGEX = /^\/share\/(?:(?:reel|p)\/)?([A-Za-z0-9_-]+)\/?$/i;
const MEDIA_PATH_REGEX = /^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)\/?$/i;
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 8000;

/**
 * True for Instagram app "share" links such as
 * https://www.instagram.com/share/<code>, /share/reel/<code> and
 * /share/p/<code>. The code in these links is NOT the post shortcode.
 *
 * @param {string} url
 * @returns {boolean}
 */
function isInstagramShareLink(url) {
  try {
    const parsed = new URL(url);
    return (
      INSTAGRAM_HOSTS.has(parsed.hostname.toLowerCase()) &&
      SHARE_PATH_REGEX.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Resolves an Instagram share link to the post's canonical
 * https://www.instagram.com/reel|p|tv/<shortcode>/ URL.
 *
 * Uses plain, logged-out HTTP requests only (no cookies, no session).
 * Redirects are followed by hand so that only Instagram hosts are contacted
 * and the request stops as soon as a /reel/, /p/ or /tv/ URL appears.
 * Throws when the link cannot be resolved so the caller files a normal
 * error report instead of ignoring the link.
 *
 * @param {string} url
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<string>}
 */
async function resolveInstagramShareUrl(url, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!isInstagramShareLink(url)) {
    throw new Error("Not an Instagram share link.");
  }

  const first = new URL(url);
  let current = `https://www.instagram.com${first.pathname}`;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (options.signal) signals.push(options.signal);

    let response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        },
        signal: AbortSignal.any(signals),
      });
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      throw new Error(
        `Harmony could not resolve this Instagram share link: ${error?.message ?? error}`
      );
    }

    const location = response.headers?.get?.("location");
    if (!(response.status >= 300 && response.status < 400) || !location) {
      throw new Error(
        `Harmony could not resolve this Instagram share link (HTTP ${response.status}, no redirect).`
      );
    }

    let next;
    try {
      next = new URL(location, current);
    } catch {
      throw new Error("Instagram sent an invalid redirect for this share link.");
    }

    if (!INSTAGRAM_HOSTS.has(next.hostname.toLowerCase())) {
      throw new Error("Instagram redirected this share link to an unexpected host.");
    }

    const media = next.pathname.match(MEDIA_PATH_REGEX);
    if (media) {
      const kind = media[1].toLowerCase() === "reels" ? "reel" : media[1].toLowerCase();
      return `https://www.instagram.com/${kind}/${media[2]}/`;
    }

    current = next.href;
  }

  throw new Error("Instagram share link redirected too many times.");
}

module.exports = {
  isInstagramShareLink,
  resolveInstagramShareUrl,
};
