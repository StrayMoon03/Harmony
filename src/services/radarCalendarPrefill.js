const { extractSourceTiming, instantFor } = require("./radarActionableTiming");
const { validTimezone } = require("./eventSchedulerService");

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || "") &&
    Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

function validInstant(value) {
  // Date.parse accepts a bare year/month and invents the remaining date/time.
  // Only a complete date + exact time + explicit offset can supply a prefill.
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:[0-5]\d)$/.test(value) &&
    validDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

// Suggestions only. Never write extracted timing to Radar or calendar storage.
// Original publication context may resolve a nearby year; it never supplies an event date.
// Translations are never timing evidence.
function calendarPrefill(discovery, source) {
  const result = { date: validDate(discovery.event_date) ? discovery.event_date : "", time: "",
    timezone: discovery.event_timezone && validTimezone(discovery.event_timezone) ? discovery.event_timezone : "" };
  if (!result.date && result.timezone && validInstant(discovery.event_at)) {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: result.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(discovery.event_at));
    const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
    result.date = `${fields.year}-${fields.month}-${fields.day}`;
  }
  if (result.date) {
    if (validInstant(discovery.event_at) && result.timezone) {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: result.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(discovery.event_at));
      const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
      if (`${fields.year}-${fields.month}-${fields.day}` === result.date) result.time = `${fields.hour}:${fields.minute}`;
    }
    return result;
  }
  // Only a single unambiguous event start can populate the event editor.
  // Applications, sale windows, replay periods and deadlines remain separate evidence.
  const evidence = extractSourceTiming(source || { title: discovery.title, summary: discovery.summary });
  const events = evidence.entries.filter(e => e.kind === "event" ||
    // A same-day broadcast/show window has an explicit start. Transaction and
    // replay windows, and multi-day schedules, are not event-start suggestions.
    (e.kind === "window" && e.endDate === e.date &&
      ["Event", "Broadcast", "Livestream", "Appearance", "Premiere", "Listening party"].includes(e.subject)));
  if (evidence.uncertain || events.length !== 1) return result;
  const event = events[0];
  result.date = event.date;
  result.time = event.time || "";
  result.timezone = event.timezone || "";
  // A source-zone DST fold/gap cannot silently select an instant for the owner.
  if (result.time && result.timezone && !instantFor(result.date, result.time, result.timezone)) {
    result.time = "";
  }

  return result;
}

module.exports = { calendarPrefill, validDate, validInstant };
