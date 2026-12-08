// YouTube-only presentation. Retrieval, media delivery and other platforms stay unchanged.
const { platformIcon } = require('./emojiConfig');
const { extractYouTubeId } = require('./youtube');
const { extractMemberComment } = require('./memberComment');
const { safeText, fit } = require('../../services/socialPostPresentation');

function verifiedVideoTitle(metadata, originalUrl) {
  const raw = metadata?._raw || metadata;
  if (!raw || typeof raw !== 'object') return null;
  const id = extractYouTubeId(originalUrl);
  if (!id) return null;
  const ids = [raw.id, raw.webpage_url && extractYouTubeId(raw.webpage_url),
    metadata?.webpage_url && extractYouTubeId(metadata.webpage_url)].filter(Boolean).map(String);
  if (!ids.includes(id) || ids.some(value => value !== id)) return null;
  const title = raw.title || metadata?.title;
  if (typeof title !== 'string' || !title.trim()) return null;
  const safe = safeText(title.trim());
  return safe.length <= 4096 ? safe : fit(safe, 4095).replace(/\\$/, '') + '…';
}

function buildYouTubeCard(message, originalUrl, metadata) {
  const preservation = extractMemberComment(message.content, originalUrl);
  let comment = null;
  if (preservation.comment) {
    const source = String(message.content), index = source.indexOf(originalUrl);
    let start = index, end = index + originalUrl.length;
    if (source[start - 1] === '<' && source[end] === '>') { start--; end++; }
    // Preserve the member's internal whitespace and emojis; do not clean/translate it.
    comment = (source.slice(0, start) + source.slice(end)).trim();
  }
  const member = message.author?.id ? `<@${message.author.id}>` : 'Unknown member';
  const icon = platformIcon('youtube');
  const heading = icon ? `${icon} YouTube` : 'YouTube';
  return {
    cardText: {
      header: `${heading}\n${comment ? `**${member} says:** ${comment}` : `Shared by ${member}`}`,
      footer: verifiedVideoTitle(metadata, originalUrl) || '',
      omitEmptyFooter: true,
      buttonLabel: 'View on YouTube',
      buttonUrl: originalUrl.length <= 512 ? originalUrl : null,
    },
    safeToDelete: preservation.safeToDelete,
  };
}

function maskedYouTubeLink(originalUrl) {
  // Discord's supported masked-link syntax, without <url> (which suppresses embeds).
  // Encode Markdown delimiters only; retain the original URL for storage/source button.
  return `[YouTube](${String(originalUrl).replace(/[()<>\\\s]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())})`;
}

module.exports = { buildYouTubeCard, verifiedVideoTitle, maskedYouTubeLink };
