// Derived source evidence only. Never writes observations, identities or owner decisions.
// Keep legacy storage categories/correlation intact; refine the human-facing label.
const { extractSourceTiming, isEventStart } = require('./radarActionableTiming');
const { cleanContent } = require('./radarPresentation');
const CONTENT_FRESH_DAYS = 7; // Same civil-day horizon as the existing source catch-up.
function metadataOf(source) {
  if (source?.metadata && typeof source.metadata === 'object') return source.metadata;
  try { return JSON.parse(source?.metadata || '{}'); } catch { return {}; }
}
function youtubeUrl(value) {
  try {
    const u = new URL(value);
    if (!/^(?:www\.|m\.)?youtube\.com$|^youtu\.be$/i.test(u.hostname)) return null;
    const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) :
      /^\/(?:shorts|embed)\//.test(u.pathname) ? u.pathname.split('/')[2] : u.pathname === '/watch' ? u.searchParams.get('v') : null;
    return /^[\w-]{11}$/.test(id || '') ? u : null;
  } catch { return null; }
}
function contentIdentity(source = {}) {
  source ||= {};
  const title = String(source.title || '').normalize('NFC');
  const meta = metadataOf(source);
  const body = cleanContent(String(source.summary || '').slice(0, 12000), title);
  const genres = [
    ['Music Video Teaser', /(?:music\s*video|뮤직비디오|ミュージックビデオ|\bMV\b).{0,35}(?:teaser|ティーザー|티저)|(?:teaser|ティーザー|티저).{0,35}(?:music\s*video|\bMV\b)/i],
    ['Behind the Scenes / Making-of', /making(?:[- ]of|\s+(?:movie|film|video))|behind[- ]the[- ]scenes|メイキング|ビハインド|비하인드|메이킹/i],
    ['Dance Practice', /dance\s*practice|안무\s*연습|ダンスプラクティス/i],
    ['Performance Video', /performance\s*(?:video|film)|퍼포먼스\s*비디오|パフォーマンスビデオ/i],
    ['Livestream', /live[- ]?stream|生配信|생방송|라이브\s*방송/i],
    ['Television Appearance', /television|\bTV\s*(?:appearance|broadcast)|テレビ|방송\s*출연/i],
    ['Music Video', /music\s*video|\bMV\b|뮤직비디오|ミュージックビデオ/i],
  ];
  const titleGenre = genres.find(([, re]) => re.test(title));
  const explicitShort = /(?:^|\s)#shorts\b|\bYouTube\s+Shorts?\b/i.test(title);
  const videoTitle = explicitShort || /\bvideo\b|\bteaser\b|vlog|skz[ -]?code|talker|racha[ -]?log|動画|映像|영상|티저|ティーザー/i.test(title);
  const canonical = youtubeUrl(source.canonical_url || source.url);
  // Body context refines generic video headings only, not an unrelated news story
  // whose footer advertises an album/video. Platform duration is never evidence.
  const genre = titleGenre || ((canonical || videoTitle) && genres.find(([, re]) => re.test(body)));
  const isContent = Boolean(canonical || videoTitle || genre && genre[0] !== 'Television Appearance');
  const links = Array.isArray(meta.links) && meta.links.length <= 100 ? meta.links.map(youtubeUrl).filter(Boolean) : [];
  const videoIds = new Set(links.map(u => u.hostname === 'youtu.be' ? u.pathname.slice(1) :
    /^\/(?:shorts|embed)\//.test(u.pathname) ? u.pathname.split('/')[2] : u.searchParams.get('v')).filter(Boolean));
  const directShort = u => u && /^\/shorts\/[\w-]{11}\/?$/.test(u.pathname);
  const short = Boolean(directShort(canonical) || isContent && (
    explicitShort ||
    videoIds.size === 1 && links.some(directShort)));
  const label = short ? 'YouTube Short' + (genre ? ' · ' + genre[0] : '') : genre?.[0] ||
    (isContent ? 'Other Video / Unclassified Content' : null);
  const releaseSubject = !short && !titleGenre && !videoTitle && /album|single|release|アルバム|発売|リリース|앨범|발매/i.test(title);
  return { isContent: isContent && !releaseSubject, videoSubject: Boolean(titleGenre || videoTitle), label: releaseSubject ? null : label, body };
}
function contentLabel(discovery, source) {
  return (discovery.category==='Appearance' && hasScheduledTiming(source)?'Television / Broadcast':null) || contentIdentity(source).label || (discovery.category === 'New Content' ? 'Other Video / Unclassified Content' :
    discovery.category === 'Announcement' ? 'Official Announcement' : discovery.category || 'Unknown');
}
function relevantTiming(source, entries) {
  // Album/product release dates in video promotion are not that video's event.
  // Actual premieres, broadcasts, live events and actionable windows survive.
  const content = contentIdentity(source);
  return content.isContent && (content.videoSubject || source?.provider === 'youtube-uploads') ?
    entries.filter(e => e.subject !== 'Release' || (
      !/album|single|product|アルバム|シングル|商品|앨범|싱글/i.test(e.evidence) &&
      /(?:music\s*video|video|teaser|\bMV\b|動画|映像|뮤직비디오|영상).{0,35}(?:release|premiere|公開|공개)/i.test(e.evidence))) : entries;
}
function hasScheduledTiming(source) {
  return relevantTiming(source, extractSourceTiming(source).entries).some(isEventStart);
}
function historicalContent(source, today) {
  const content = contentIdentity(source);
  if (!content.isContent) return false;
  const published = Object.hasOwn(source, 'published_at') ? source.published_at : source.publishedAt;
  if (!/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(published || '') || !Number.isFinite(Date.parse(published))) return false;
  const date = published.slice(0, 10);
  if (new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) return false;
  const cutoff = new Date(today + 'T00:00:00Z');
  cutoff.setUTCDate(cutoff.getUTCDate() - CONTENT_FRESH_DAYS);
  if (published.slice(0, 10) >= cutoff.toISOString().slice(0, 10)) return false;
  const meta = metadataOf(source);
  const text = String(source.title || '') + '\n' +
    String(meta.timingText || source.summary || '').slice(0, 60000);
  // Keep consequential notices and unresolved actual scheduling evidence, not
  // just the date of an old album advertised in a video description.
  if (/livestream|live[- ]?stream|premiere|listening\s*party|生配信|プレミア公開|라이브\s*방송|생방송/i.test(text)) return false;
  if (/cancel(?:led|ed|lation)?|reschedul|postpon|replay|中止|延期|振替|再配信|다시\s*보기|취소|연기/i.test(text)) return false;
  if (/(?:event|broadcast|livestream|premiere|schedule|appearance|ticket|application|registration|reservation|開催|放送|生配信|応募|申込|受付|공연|방송|행사|신청|티켓).{0,80}(?:tba|tbc|to be announced|details? (?:soon|to follow)|unconfirmed|未定|後日|추후|미정)/i.test(text)) return false;
  return true;
}
module.exports = { contentIdentity, contentLabel, relevantTiming, hasScheduledTiming, historicalContent, CONTENT_FRESH_DAYS };
