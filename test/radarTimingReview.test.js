const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
process.env.HARMONY_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'radar-q-review-')), 'test.sqlite');
process.env.HARMONY_RADAR_TRANSLATION_PROVIDER = 'disabled';
const { extractSourceTiming } = require('../src/services/radarActionableTiming');
const { calendarPrefill } = require('../src/services/radarCalendarPrefill');
const { channelView, compactTiming } = require('../src/services/radarChannelPresentation');
const { closeDb } = require('../src/db/sqlite');
test.after(() => closeDb());
const empty = { date: '', time: '', timezone: '' };
const now = new Date('2026-12-01T17:00:00Z');
const source = (title, summary = '') => ({ title, summary, provider: 'jype-notice', authority: 'official', published_at: '2026-11-17' });
const preview = s => channelView({}, s, { translated: false }, null, now).timing;
for (const text of [
  'Application deadline: December 5, 2026 at 20:00 KST.',
  'Replay deadline: December 5, 2026 at 20:00 KST.',
]) test('Q1: informational preview cannot promote non-event evidence: ' + text, () => {
  const s = source('Official notice', text), before = structuredClone(s);
  assert.deepEqual(calendarPrefill({}, s), empty);
  assert.match(preview(s), /Date: Not identified/);
  assert.doesNotMatch(preview(s), /Date: December 5|Time: 8:00 PM/);
  // Purpose-labelled source information remains useful in the compact Radar
  // card, separately from event suggestions in the calendar/review preview.
  assert.match(compactTiming({}, s)[0].value, /deadline: Dec 5/);
  assert.deepEqual(s, before);
});
for (const [titleLabel, bodyLabel, expectedLabel] of [
  ['Event', 'Broadcast', 'Broadcast'],
  ['Broadcast', 'Event', 'Broadcast'],
  ['Event', 'Livestream', 'Livestream'],
  ['Broadcast', 'Livestream', 'Livestream'],
]) test('Q2: repeated identical timing uses compatible purpose labels once: ' + titleLabel + '/' + bodyLabel, () => {
  const s = source(titleLabel + ': 2026-12-05 20:00 KST', bodyLabel + ': December 5, 2026 at 8 PM KST.'), before = structuredClone(s);
  const parsed = extractSourceTiming(s);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].subject, expectedLabel);
  assert.deepEqual(calendarPrefill({}, s), { date: '2026-12-05', time: '20:00', timezone: 'Asia/Seoul' });
  assert.match(preview(s), /Date: December 5, 2026/);
  assert.match(preview(s), /Time: 8:00 PM KST/);
  assert.deepEqual(s, before);
});
for (const text of [
  'Registration opens December 5, 2026 at 20:00 KST.',
  'Ticket sales: December 5, 2026 – December 8, 2026.',
  'Replay release: December 5, 2026 at 20:00 KST.',
]) test('Q1: non-event start/window stays out of event suggestions: ' + text, () => {
  const s = source('Official notice', text);
  assert.deepEqual(calendarPrefill({}, s), empty);
  assert.match(preview(s), /Date: Not identified/);
  assert.doesNotMatch(preview(s), /Date: December 5|Time: 8:00 PM/);
  assert.ok(extractSourceTiming(s).entries.length); // Preserve informational evidence.
});
test('Q1: confirmed owner timing and actual event timing still appear in the review preview', () => {
  const s = source('Official notice', 'Application deadline: December 5, 2026 at 20:00 KST.');
  const known = { event_date: '2026-12-10', event_at: '2026-12-10T11:00:00Z', event_timezone: 'Asia/Seoul' };
  assert.deepEqual(calendarPrefill(known, s), { date: '2026-12-10', time: '20:00', timezone: 'Asia/Seoul' });
  assert.match(channelView(known, s, { translated: false }, null, now).timing, /Date: December 10, 2026/);
  assert.match(preview(source('Broadcast: December 5, 2026 at 20:00 KST.')), /Time: 8:00 PM KST/);
});
for (const [title, body] of [
  ['Event: 2026-12-05 20:00 KST', 'Broadcast: December 6, 2026 at 8 PM KST.'],
  ['Event: 2026-12-05 20:00 KST', 'Broadcast: December 5, 2026 at 9 PM KST.'],
  ['Event: 2026-12-05 20:00 KST', 'Broadcast: December 5, 2026 at 8 PM JST.'],
  ['Event: 2026-12-05 20:00 KST', 'Release: December 5, 2026 at 8 PM KST.'],
  ['Broadcast: 2026-12-05 20:00 KST', 'Appearance: December 5, 2026 at 8 PM KST.'],
]) test('Q2: distinct purpose/date/time/zone stays competing: ' + body, () => {
  const s = source(title, body);
  assert.equal(extractSourceTiming(s).entries.length, 2);
  assert.deepEqual(calendarPrefill({}, s), empty);
});
test('Q2: application and event sharing timing remain separate; deadline never supplies an event label', () => {
  const s = source('Event: 2026-12-05 20:00 KST', 'Application deadline: December 5, 2026 at 8 PM KST.');
  const entries = extractSourceTiming(s).entries;
  assert.deepEqual(entries.map(e => e.kind), ['event', 'deadline']);
  assert.deepEqual(calendarPrefill({}, s), { date: '2026-12-05', time: '20:00', timezone: 'Asia/Seoul' });
});
test('Q2: deduplication retains both original excerpts and rescheduling evidence', () => {
  const s = source('Event: 2026-12-05 20:00 KST', 'Broadcast new date: December 5, 2026 at 8 PM KST.');
  const entries = extractSourceTiming(s).entries;
  assert.equal(entries.length, 1); assert.equal(entries[0].rescheduled, true);
  assert.ok(entries[0].evidence.includes(s.title)); assert.ok(entries[0].evidence.includes(s.summary.replace(/\.$/, '')));
});
test('Q2: identical same-day show windows with generic/specific labels keep one start suggestion', () => {
  const s = source('Event: 2026-12-05 20:00-21:00 KST', 'Broadcast: December 5, 2026 at 20:00-21:00 KST.');
  assert.equal(extractSourceTiming(s).entries.length, 1);
  assert.deepEqual(calendarPrefill({}, s), { date: '2026-12-05', time: '20:00', timezone: 'Asia/Seoul' });
});
test('Q2: different show-window endpoints cannot be hidden by contextual label deduplication', () => {
  const s = source('Event: 2026-12-05 20:00-21:00 KST', 'Broadcast: December 5, 2026 at 20:00-22:00 KST.');
  assert.equal(extractSourceTiming(s).entries.length, 2);
  assert.deepEqual(calendarPrefill({}, s), empty);
});
