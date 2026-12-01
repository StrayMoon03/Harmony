// Read-only inbox eligibility. Never writes dates, owner decisions or calendar data.
// Unlike a display preview, inspect all retained timing evidence within a safety
// bound; an incomplete inspection must fail open, never claim an item has ended.
const { validDate, validInstant } = require('./radarCalendarPrefill');
const { YOUTIFUL_TIMEZONE_OPTIONS, validTimezone } = require('./eventSchedulerService');
const MAX_TEXT = 60000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = MONTHS.join('|');
const datePattern = () => new RegExp(`(?<!\\d)(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)|(\\d{4})[年년]\\s*(\\d{1,2})[月월]\\s*(\\d{1,2})[日일]|\\b(${MONTH})\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?\\b`, 'gi');
const ACTION = /\b(?:events?|concerts?|broadcasts?|appearances?|livestreams?|live streams?|fan meetings?|fan events?|listening part(?:y|ies)|releases?|premieres?|ticket(?:ing|s| sales)?|applications?|registrations?|pre[- ]?orders?|orders?|deadlines?)\b|開催|公演|放送|出演|生配信|ファンミーティング|発売|リリース|チケット|応募|申込|受付|予約販売|締切|공연|방송|출연|라이브|발매|신청|응모|예매|마감/i;
const PUBLICATION = /\b(?:published|publication|posted|announc(?:ed|ement|ements|ing))\b|掲載日|投稿日|公開日|発表日|게시일|발표일/i;
const UNCERTAIN = /\b(?:tentative|preliminary|provisional|unconfirmed|tbc|tbd|postponed|subject to change|date (?:not confirmed|to be announced)|not on|not scheduled for|no longer scheduled)\b|日程未定|開催未定|延期|仮日程|날짜 미정|연기/i;
const FUTURE_UNKNOWN = /\b(?:additional|future|new|rescheduled)\s+(?:event\s+)?dates?\b.{0,60}\b(?:pending|unknown|soon|later|to (?:be announced|follow))\b|\b(?:event|broadcast|appearance|livestream|fan meeting)\s+dates?\s*(?::\s*)?(?:tba|tbd|not announced|to be announced)|\b(?:additional|another|future|rescheduled)\s+(?:event|concert|broadcast|appearance|livestream|ticket sale)s?\b.{0,60}\b(?:coming soon|to be announced|will be announced|pending|unknown)\b|日程は後日|新たな日程|추후 일정/i;
const CLOSE = /\b(?:deadlines?|clos(?:e|es|ed)|end(?:s|ed)?|expired|until|through|due|by)\b|締切|期限|受付終了|販売終了|まで|마감|까지/i;
const RANGE = /^\s*(?:[-–—~〜～]|to|through|until)\s*$/i;
const day = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
function localDay(now, zone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function datesIn(text) {
  return [...text.matchAll(datePattern())].map(m => {
    const year = m[1] || m[4] || m[9];
    const month = m[1] ? m[2] : m[4] ? m[5] : MONTHS.indexOf(m[7].toLowerCase()) + 1;
    const date = m[1] ? m[3] : m[4] ? m[6] : m[8];
    const value = year ? day(year, month, date) : null;
    return { date: validDate(value) ? value : null, year, month: Number(month), day: Number(date), index: m.index, end: m.index + m[0].length };
  });
}
function subject(text) {
  if (/ticket|チケット|예매/i.test(text)) return 'ticket';
  if (/application|apply|応募|申込|受付|신청|응모/i.test(text)) return 'application';
  if (/registration|登録/i.test(text)) return 'registration';
  if (/pre[- ]?order|予約販売/i.test(text)) return 'preorder';
  if (/\border|注文/i.test(text)) return 'order';
  return null;
}
function operatingDay(now = new Date()) {
  // The existing calendar presentation default is the first Youtiful option
  // (Eastern). Pass it explicitly: an undefined Intl timezone uses host locale.
  return localDay(now, YOUTIFUL_TIMEZONE_OPTIONS[0].value);
}
function eligibility(discovery, sources, { now = new Date() } = {}) {
  // Same operating date as the existing owner Calendar Manager. No new setting,
  // no source publication date and no translation are consulted.
  const today = operatingDay(now);
  if (discovery.review_state === 'Ignored') return { visible: false, reason: 'ignored', today };
  const dates = [], openings = new Set(), closings = new Set();
  let uncertain = false;
  if (validDate(discovery.event_date)) dates.push(discovery.event_date);
  else if (validInstant(discovery.event_at)) {
    if (!discovery.event_timezone || !validTimezone(discovery.event_timezone)) uncertain = true;
    else dates.push(localDay(new Date(discovery.event_at), discovery.event_timezone));
  }
  const active = sources.filter(s => s.active !== 0);
  for (const source of active.length ? active : sources) {
    const text = String(source.title || '') + '\n' + String(source.summary || '');
    if (text.length > MAX_TEXT) return { visible: true, reason: 'incomplete-evidence', today };
    if (FUTURE_UNKNOWN.test(text)) uncertain = true;
    for (const clause of text.replace(/https?:\/\/[^\s<>]+/giu, '').split(/[。！？!?;；\n]|\.(?=\s|$)/u)) {
      const tokens = datesIn(clause);
      if (!ACTION.test(clause)) {
        // An unlabelled date may be another action in a list. It is not enough
        // to extract a calendar date, but prevents claiming complete coverage.
        if (!PUBLICATION.test(clause) && tokens.length) uncertain = true;
        continue;
      }
      if (PUBLICATION.test(clause)) {
        // Mixed publication/action wording is ambiguous. Do not borrow its date.
        if (tokens.length) uncertain = true;
        continue;
      }
      if (UNCERTAIN.test(clause) || /\b(?:previous|prior|earlier|historical)\b|last year|以前|昨年|이전|지난/i.test(clause)) { uncertain = true; continue; }
      if (!tokens.length) {
        if (/\b\d{4}[-/.]\d{1,2}|(?:date\s*:?|on|:)\s*\d{4}\b|\d{1,2}[月월]|\btba\b|\btbd\b|未定|미정/i.test(clause)) uncertain = true;
        continue;
      }
      const between = tokens.length === 2 ? clause.slice(tokens[0].end, tokens[1].index)
        .replace(/\b(?:at\s*)?\d{1,2}:\d{2}\s*(?:AM|PM)?\s*(?:JST|KST|UTC)?/gi, '')
        .replace(/\((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|月|火|水|木|金|土|日)\)/gi, '') : '';
      const window = tokens.length === 2 && RANGE.test(between);
      // Shared explicit year in a same-year range (Nov 20 – Dec 13, 2026).
      // Never infer a year for an isolated date or a year-crossing range.
      if (window && tokens[0].month <= tokens[1].month) {
        const year = tokens.find(t => t.year)?.year;
        if (year) for (const t of tokens) if (!t.year) {
          const value = day(year, t.month, t.day); t.date = validDate(value) ? value : null;
        }
      }
      if (tokens.some(t => !t.date)) { uncertain = true; continue; }
      if (window && tokens[0].date > tokens[1].date) { uncertain = true; continue; }
      // A shortened/partial endpoint cannot prove that a window has ended.
      if (tokens.length === 1 && /(?:[-–—~〜～]|\b(?:to|through|until)\b)\s*\d{1,2}\b/i.test(clause.slice(tokens[0].end))) { uncertain = true; continue; }
      const s = subject(clause);
      if (s && !window && !CLOSE.test(clause)) openings.add(s);
      if (s && (window || CLOSE.test(clause))) closings.add(s);
      dates.push(...tokens.map(t => t.date));
    }
  }
  if (dates.some(d => d >= today)) return { visible: true, reason: 'today-or-future', today };
  // An opening date alone says nothing about when that window stops accepting
  // action. A past opening must not erase an ongoing sale/application.
  if ([...openings].some(s => !closings.has(s))) uncertain = true;
  if (!dates.length || uncertain) return { visible: true, reason: 'unknown-or-ambiguous', today };
  return { visible: false, reason: 'definitively-past', today };
}
module.exports = { eligibility, operatingDay };
