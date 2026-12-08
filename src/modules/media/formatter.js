const { platformIcon } = require("./emojiConfig");

function buttonUrlForPlatform(platform, originalUrl) {
  if (!originalUrl) return null;
  const value = String(originalUrl);

  if (String(platform).toLowerCase() === "tiktok") {
    try {
      const parsed = new URL(value);
      if (["tiktok.com", "www.tiktok.com"].includes(parsed.hostname.toLowerCase())) {
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString();
      }
    } catch {
      return null;
    }
  }

  return value.length <= 512 ? value : null;
}

function hasMemberComment(value) {
  return Boolean(value && String(value).trim());
}

// Plain Discord text stays above the original media. Mentions retain the same
// identity as Shared by; senders keep their existing allowedMentions policy.
function socialPostHeading({ platform, sharedById, memberComment }) {
  const icon = platformIcon(platform);
  const heading = icon ? `${icon} ${platform}` : platform;
  if (!hasMemberComment(memberComment)) return heading;
  const member = sharedById ? `<@${sharedById}>` : "Unknown member";
  return `${heading}\n**${member}:** ${memberComment}`;
}

// A near-limit member comment plus its heading may exceed Discord's 2,000
// character message limit. Split only that plain-text prelude, without losing
// text or cutting a Unicode emoji/grapheme. Ordinary posts still use one header.
function splitPostHeading(text) {
  const chunks = [];
  let chunk = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(String(text || "\u200b"))) {
    if (segment.length > 2000) throw new Error("A text character exceeds Discord's message limit.");
    if (chunk.length + segment.length > 2000) { chunks.push(chunk); chunk = ""; }
    chunk += segment;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

/**
 * Builds Harmony's media card.
 *
 * @param {object} options
 * @param {string} options.platform
 * @param {string} options.mediaType
 * @param {string|null} [options.creator]
 * @param {string} options.originalUrl
 * @param {string|number|Date|null} [options.originalDate]
 * @param {string} options.sharedById
 * @param {string|null} [options.memberComment]
 * @param {string|null} [options.footerNote]
 * @returns {{ header: string, footer: string, buttonLabel: string, buttonUrl: string|null }}
 */
function formatMediaCard({
  platform,
  creator,
  originalUrl,
  originalDate,
  sharedById,
  memberComment,
  footerNote,
}) {
  const parsedDate = originalDate ? new Date(originalDate) : null;
  const dateText = parsedDate && !Number.isNaN(parsedDate.getTime())
    ? parsedDate.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    })
    : null;
  const sharedBy = sharedById ? `<@${sharedById}>` : "Unknown member";
  const creatorText = creator && !/^unknown creator$/i.test(String(creator).trim())
    ? `@${String(creator).trim().replace(/^@+/, "")}`
    : null;
  const authorLine = creatorText
    ? `${creatorText}${dateText ? ` • ${dateText}` : ""}`
    : null;
  return {
    header: socialPostHeading({ platform, sharedById, memberComment }),
    footer: [
      authorLine,
      hasMemberComment(memberComment) ? null : `Shared by ${sharedBy}`,
      // Future original-post text/summaries follow source/optional Shared by, before
      // the existing media note. Phase 1 publishes no placeholder here.
      footerNote || null,
    ].filter((line) => line !== null).join("\n"),
    buttonLabel: `View on ${platform}`,
    buttonUrl: buttonUrlForPlatform(platform, originalUrl),
  };
}

function extractOriginalDate(metadata) {
  if (!metadata) return null;
  for (const raw of [metadata.timestamp, metadata.release_timestamp, metadata.epoch]) {
    const timestamp = Number(raw || 0);
    if (timestamp > 0) {
      const milliseconds = timestamp > 1e12 ? timestamp : timestamp * 1000;
      const parsed = new Date(milliseconds);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  for (const raw of [metadata.upload_date, metadata.release_date, metadata.date]) {
    const value = String(raw || "").trim();
    if (/^\d{8}$/.test(value)) {
      return new Date(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T00:00:00Z`);
    }
    if (/^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+-Z]+)?$/.test(value)) {
      const parsed = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  const createdAt = String(metadata.created_at || metadata.createdAt || "").trim();
  if (createdAt) {
    const parsed = new Date(createdAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

module.exports = {
  formatMediaCard,
  socialPostHeading,
  hasMemberComment,
  splitPostHeading,
  extractOriginalDate,
  buttonUrlForPlatform,
};
