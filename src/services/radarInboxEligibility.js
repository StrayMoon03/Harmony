// Read-only inbox eligibility. Never writes dates, owner decisions or calendar data.
// Unlike a display preview, inspect all retained timing evidence within a safety
// bound; an incomplete inspection must fail open, never claim an item has ended.
const { validDate, validInstant } = require('./radarCalendarPrefill');
const { YOUTIFUL_TIMEZONE_OPTIONS, validTimezone } = require('./eventSchedulerService');
const { extractSourceTiming } = require('./radarActionableTiming');
function localDay(now, zone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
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
    const evidence = extractSourceTiming(source);
    if (evidence.incomplete) return { visible: true, reason: 'incomplete-evidence', today };
    uncertain ||= evidence.uncertain;
    evidence.openings.forEach(s => openings.add(s));
    evidence.closings.forEach(s => closings.add(s));
    for (const entry of evidence.entries) {
      // A window ends at its endpoint; an opening alone cannot prove expiry.
      if (entry.kind === 'cancelled') { uncertain = true; continue; }
      dates.push(entry.endDate || entry.date);
    }
  }
  if (dates.some(d => d >= today)) return { visible: true, reason: 'today-or-future', today };
  if ([...openings].some(s => !closings.has(s))) uncertain = true;
  if (!dates.length || uncertain) return { visible: true, reason: 'unknown-or-ambiguous', today };
  return { visible: false, reason: 'definitively-past', today };
}
module.exports = { eligibility, operatingDay };
