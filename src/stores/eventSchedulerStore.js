const { getDb } = require("../db/sqlite");

function normalizeCandidateUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(String(value).trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeCandidateTitle(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function candidateTitleSimilarity(left, right) {
  const a = new Set(normalizeCandidateTitle(left).split(' ').filter(Boolean));
  const b = new Set(normalizeCandidateTitle(right).split(' ').filter(Boolean));
  if (!a.size || !b.size) return 0;
  const overlap = [...a].filter((token) => b.has(token)).length;
  return overlap / new Set([...a, ...b]).size;
}

function canonicalDiscoveryTitle(value) {
  let title = normalizeCandidateTitle(value);
  if (!title) return "";
  title = title.replace(/뮤직뱅크/g, "music bank").replace(/글로벌 페스티벌/g, "global festival").replace(/재팬/g, "japan");
  const compact = title.replace(/\bstray kids\b/g, " ").replace(/\b202\d\b/g, " ").replace(/\s+/g, " ").trim();
  if (compact.includes("music bank") && compact.includes("global festival")) return "music bank global festival japan";
  if (compact.includes("fns") && (compact.includes("kayo") || compact.includes("music festival"))) return "fns music festival first night";
  return compact
    .replace(/\bworld tour\b/g, " ")
    .replace(/\bchina\b/g, " ")
    .replace(/\btaiwan\b/g, " ")
    .replace(/\bstray kids\b/g, " ")
    .replace(/\s+/g, " ").trim();
}

function parseProvenance(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value || "[]") : value;
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === "object") : [];
  } catch { return []; }
}

function mergeSourceProvenance(existing, incoming) {
  const sources = parseProvenance(existing);
  for (const item of parseProvenance(incoming)) {
    const key = `${item.provider || ""}:${item.sourceId || item.sourceUrl || ""}`;
    const at = sources.findIndex((current) => `${current.provider || ""}:${current.sourceId || current.sourceUrl || ""}` === key);
    if (at < 0) sources.push(item);
    else sources[at] = { ...sources[at], ...item };
  }
  return sources;
}

function mergeDiscoveryMetadata(existingValue, incomingValue, replace = false) {
  const parse = (value) => {
    try { const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : value; return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
    catch { return {}; }
  };
  const existing = parse(existingValue);
  const incoming = parse(incomingValue);
  if (replace) return incomingValue || existingValue || null;
  const merged = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if ((merged[key] === null || merged[key] === undefined || merged[key] === '') && value !== undefined && value !== null && value !== '') merged[key] = value;
  }
  return Object.keys(merged).length ? JSON.stringify(merged) : null;
}

function isStrongCrossSourceMatch(existing, incoming) {
  if (existing?.source_type !== "automatic_discovery" || !existing?.proposed_event_date || existing.proposed_event_date !== incoming.proposedEventDate) return false;
  const left = canonicalDiscoveryTitle(existing.title);
  const right = canonicalDiscoveryTitle(incoming.title);
  if (!left || !right) return false;
  if (left === right) return true;
  const similarity = candidateTitleSimilarity(existing.title, incoming.title);
  if (similarity < 0.78) return false;
  const leftLocation = normalizeCandidateTitle(parseProvenance(existing.source_provenance).map((item) => item.location).filter(Boolean).join(" "));
  const rightLocation = normalizeCandidateTitle(parseProvenance(incoming.sourceProvenance).map((item) => item.location).filter(Boolean).join(" "));
  const matchingLocation = leftLocation && rightLocation && candidateTitleSimilarity(leftLocation, rightLocation) >= 0.5;
  const timesClose = existing.proposed_event_at && incoming.proposedEventAt
    && Math.abs(new Date(existing.proposed_event_at).getTime() - new Date(incoming.proposedEventAt).getTime()) <= 30 * 60 * 1000;
  return Boolean(matchingLocation || timesClose);
}

function candidateMatchIdentityTokens(value) {
  const tokens = normalizeCandidateTitle(value).split(' ').filter(Boolean);
  // Discovery titles may include the artist and tour-country context that
  // manual calendar titles omit. Keep actual stop names such as Fukuoka.
  if (tokens[0] === 'stray' && tokens[1] === 'kids') tokens.splice(0, 2);
  return tokens.filter((token) => token !== 'japan');
}

function candidateMatchIdentitySimilarity(left, right) {
  const a = new Set(candidateMatchIdentityTokens(left));
  const b = new Set(candidateMatchIdentityTokens(right));
  if (a.size < 3 || b.size < 3) return 0;
  const overlap = [...a].filter((token) => b.has(token)).length;
  return overlap / new Set([...a, ...b]).size;
}

function candidateMatchesCalendarEvent(candidate, event) {
  const title = normalizeCandidateTitle(candidate?.title);
  const sourceUrl = normalizeCandidateUrl(candidate?.source_url);
  if (!title && !sourceUrl) return false;
  const sameTitle = normalizeCandidateTitle(event.title) === title;
  const similarTitle = title && candidateTitleSimilarity(event.title, candidate.title) >= 0.75;
  const sameDate = Boolean(candidate.proposed_event_date && event.event_date === candidate.proposed_event_date);
  const discoveredIdentity = Boolean(candidate.source_provider && candidate.discovery_key);
  const sameDateIdentityTitle = sameDate && discoveredIdentity && candidateMatchIdentitySimilarity(event.title, candidate.title) >= 0.8;
  const sameSource = Boolean(sourceUrl && normalizeCandidateUrl(event.link) === sourceUrl);
  const sameTime = Boolean(candidate.proposed_event_at && event.event_at && Math.abs(new Date(candidate.proposed_event_at).getTime() - new Date(event.event_at).getTime()) <= 2 * 60 * 60 * 1000);
  return sameSource || (sameDate && (sameTitle || similarTitle || sameDateIdentityTitle || sameTime)) || (sameTitle && sameTime);
}

function createEvent({ guildId, sourceChannelId, destinationChannelId, title, link, timezone, eventAt, eventEndAt = null, eventDate, eventTimezone, eventLocation, calendarType, category, member = null, allDay = false, description, createdBy, announcements, calendarEventType = null, eventChannelId = null, discordEventId = null, discordEventOrigin = "harmony", recurrenceSeriesId = null, recurrenceRule = null, recurrenceIndex = null, recurrenceEndDate = null, recurrenceEndCount = null, recurrenceException = false, recurrenceNativeEnabled = false, recurrenceDefaultDescription = null, announcementChannelId = null, announcementOffsets = [], announcementMessage = null, withinTransaction = false }) {
  const db = getDb();
  const now = new Date().toISOString();
  // The legacy announcement column is NOT NULL, but calendar-only all-day
  // events do not need a timezone. Keep that legacy column valid without
  // inventing an event timezone; event_timezone remains nullable metadata.
  const storedTimezone = timezone || "America/New_York";
  if (!withinTransaction) db.exec("BEGIN IMMEDIATE");
  try {
    const result = db.prepare(`
      INSERT INTO scheduled_events (
        guild_id, source_channel_id, destination_channel_id, title,
        link, timezone, calendar_type, event_at, event_end_at, event_date, event_timezone, event_location, description, category, member, all_day, calendar_event_type, event_channel_id, discord_event_id, discord_event_origin, recurrence_series_id, recurrence_rule, recurrence_index, recurrence_end_date, recurrence_end_count, recurrence_exception, recurrence_native_enabled, recurrence_default_description, announcement_channel_id, announcement_offsets, announcement_message, created_by, created_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).run(guildId, sourceChannelId, destinationChannelId, title, link, storedTimezone, calendarType || null, eventAt || null, eventEndAt || null, eventDate || null, eventTimezone === undefined ? storedTimezone : eventTimezone, eventLocation || null, description || null, category || null, member || null, allDay ? 1 : 0, calendarEventType, eventChannelId, discordEventId, discordEventOrigin || "harmony", recurrenceSeriesId, recurrenceRule, recurrenceIndex, recurrenceEndDate, recurrenceEndCount, recurrenceException ? 1 : 0, typeof recurrenceNativeEnabled === "number" ? recurrenceNativeEnabled : (recurrenceNativeEnabled ? 1 : 0), recurrenceDefaultDescription, announcementChannelId, JSON.stringify(announcementOffsets || []), announcementMessage || null, createdBy, now);
    const eventId = Number(result.lastInsertRowid);
    const insert = db.prepare(`
      INSERT INTO scheduled_announcements (
        event_id, scheduled_for, message, origin, status, created_at
      ) VALUES (?, ?, ?, 'manual', 'pending', ?)
    `);
    for (const item of announcements || []) {
      insert.run(eventId, item.scheduledFor, item.message, now);
    }
    if (!withinTransaction) db.exec("COMMIT");
    return eventId;
  } catch (error) {
    if (!withinTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function createCalendarEvent({ guildId, calendarChannelId, title, link = "", timezone = "America/New_York", eventAt = null, eventEndAt = null, eventDate, eventTimezone = timezone, eventLocation = null, calendarType, category, member = null, allDay = false, description = null, createdBy, calendarEventType = null, eventChannelId = null, discordEventId = null, discordEventOrigin = "harmony", recurrenceSeriesId = null, recurrenceRule = null, recurrenceIndex = null, recurrenceEndDate = null, recurrenceEndCount = null, recurrenceException = false, recurrenceNativeEnabled = false, recurrenceDefaultDescription = null, announcementChannelId = null, announcementOffsets = [], announcementMessage = null, withinTransaction = false }) {
  return createEvent({
    withinTransaction,
    guildId,
    sourceChannelId: calendarChannelId || "",
    destinationChannelId: calendarChannelId || "",
    title,
    link: link || "",
    timezone,
    eventAt,
    eventEndAt,
    eventDate,
    eventTimezone,
    eventLocation,
    calendarType,
    category,
    member,
    allDay,
    description,
    calendarEventType,
    eventChannelId,
    discordEventId,
    discordEventOrigin,
    recurrenceSeriesId,
    recurrenceRule,
    recurrenceIndex,
    recurrenceEndDate,
    recurrenceEndCount,
    recurrenceException,
    recurrenceNativeEnabled,
    recurrenceDefaultDescription,
    announcementChannelId,
    announcementOffsets,
    announcementMessage,
    createdBy,
    announcements: [],
  });
}

const YOUTIFUL_EVENT_TITLES = ["K-Drama With Us", "Bang Chan & Chaos", "Chan's Room", "SKZ CODE", "Concert Stream", "Games", "Chat Only"];
function listCalendarEventTitles(guildId, calendarType = "community") {
  return getDb().prepare("SELECT * FROM calendar_event_titles WHERE guild_id = ? AND calendar_type = ? ORDER BY title").all(guildId, calendarType);
}
function ensureDefaultCalendarEventTitles(guildId, calendarType = "community") {
  const now = new Date().toISOString();
  if (getDb().prepare("SELECT 1 FROM calendar_event_titles WHERE guild_id = ? AND calendar_type = ? LIMIT 1").get(guildId, calendarType)) return listCalendarEventTitles(guildId, calendarType);
  const insert = getDb().prepare("INSERT OR IGNORE INTO calendar_event_titles (guild_id, calendar_type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  for (const title of calendarType === "community" ? YOUTIFUL_EVENT_TITLES : []) insert.run(guildId, calendarType, title, now, now);
  return listCalendarEventTitles(guildId, calendarType);
}
function addCalendarEventTitle(guildId, calendarType, title) {
  const clean = String(title || "").trim().slice(0, 100);
  if (!clean) throw new Error("A title is required.");
  if (clean.toLowerCase() === "other / custom") throw new Error("Other / Custom is a one-off option, not a saved recurring title.");
  const now = new Date().toISOString();
  getDb().prepare("INSERT OR IGNORE INTO calendar_event_titles (guild_id, calendar_type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(guildId, calendarType, clean, now, now);
  return listCalendarEventTitles(guildId, calendarType);
}
function renameCalendarEventTitle(guildId, calendarType, oldTitle, newTitle) {
  const clean = String(newTitle || "").trim().slice(0, 100);
  if (!clean || clean.toLowerCase() === "other / custom") throw new Error("Choose a valid recurring title.");
  const result = getDb().prepare("UPDATE calendar_event_titles SET title = ?, updated_at = ? WHERE guild_id = ? AND calendar_type = ? AND title = ?").run(clean, new Date().toISOString(), guildId, calendarType, oldTitle);
  return result.changes > 0;
}
function removeCalendarEventTitle(guildId, calendarType, title) {
  return getDb().prepare("DELETE FROM calendar_event_titles WHERE guild_id = ? AND calendar_type = ? AND title = ?").run(guildId, calendarType, title).changes > 0;
}
function saveDiscordEventReminder(guildId, discordEventId, userId, offsetSeconds, remindAt) {
  const offsets = Array.isArray(offsetSeconds) ? offsetSeconds : [offsetSeconds];
  const valid = [...new Set(offsets.map(Number).filter((value) => [259200, 86400, 3600].includes(value)))];
  const db = getDb();
  db.prepare("UPDATE discord_event_reminder_schedules SET status = 'cancelled' WHERE discord_event_id = ? AND user_id = ? AND status = 'pending'").run(discordEventId, userId);
  const insert = db.prepare(`INSERT INTO discord_event_reminder_schedules (guild_id, discord_event_id, user_id, reminder_offset_seconds, remind_at, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT(discord_event_id, user_id, reminder_offset_seconds) DO UPDATE SET remind_at = excluded.remind_at, status = 'pending'`);
  const now = new Date().toISOString();
  for (const offset of valid) {
    const at = Array.isArray(remindAt) ? remindAt.find((item) => Number(item.offset) === offset)?.remindAt : remindAt;
    if (at) insert.run(guildId, discordEventId, userId, offset, at, now);
  }
  // Keep the legacy row populated for older tooling and migrations.
  if (valid.length && !Array.isArray(remindAt)) getDb().prepare(`INSERT INTO discord_event_reminders (guild_id, discord_event_id, user_id, reminder_offset_seconds, remind_at, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT(discord_event_id, user_id) DO UPDATE SET reminder_offset_seconds = excluded.reminder_offset_seconds, remind_at = excluded.remind_at, status = 'pending'`).run(guildId, discordEventId, userId, valid[0], remindAt, now);
}
function cancelDiscordEventReminder(discordEventId, userId) {
  const db = getDb();
  const a = db.prepare("UPDATE discord_event_reminder_schedules SET status = 'cancelled' WHERE discord_event_id = ? AND user_id = ? AND status = 'pending'").run(discordEventId, userId).changes;
  const b = db.prepare("UPDATE discord_event_reminders SET status = 'cancelled' WHERE discord_event_id = ? AND user_id = ? AND status = 'pending'").run(discordEventId, userId).changes;
  return a + b > 0;
}
function dueDiscordEventReminders(nowIso, limit = 50) {
  return getDb().prepare("SELECT * FROM discord_event_reminder_schedules WHERE status = 'pending' AND remind_at <= ? ORDER BY remind_at LIMIT ?").all(nowIso, limit);
}
function markDiscordEventReminderSent(discordEventId, userId, offsetSeconds = null) {
  const db = getDb();
  if (offsetSeconds == null) db.prepare("UPDATE discord_event_reminder_schedules SET status = 'sent' WHERE discord_event_id = ? AND user_id = ? AND status = 'pending'").run(discordEventId, userId);
  else db.prepare("UPDATE discord_event_reminder_schedules SET status = 'sent' WHERE discord_event_id = ? AND user_id = ? AND reminder_offset_seconds = ? AND status = 'pending'").run(discordEventId, userId, offsetSeconds);
  db.prepare("UPDATE discord_event_reminders SET status = 'sent' WHERE discord_event_id = ? AND user_id = ? AND status = 'pending'").run(discordEventId, userId);
}

function getEvent(guildId, eventId) {
  return getDb().prepare(`
    SELECT e.*, COUNT(a.id) AS announcement_count,
      SUM(CASE WHEN a.status = 'pending' THEN 1 ELSE 0 END) AS pending_count
    FROM scheduled_events e
    LEFT JOIN scheduled_announcements a ON a.event_id = e.id
    WHERE e.guild_id = ? AND e.id = ? AND e.cancelled_at IS NULL
    GROUP BY e.id
  `).get(guildId, eventId);
}
function getEventByDiscordId(guildId, discordEventId) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND discord_event_id = ? AND cancelled_at IS NULL").get(guildId, discordEventId) || null;
}

function getEventByDiscordIdIncludingCancelled(guildId, discordEventId) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND discord_event_id = ? ORDER BY CASE WHEN cancelled_at IS NULL THEN 0 ELSE 1 END, id LIMIT 1").get(guildId, discordEventId) || null;
}

// Discord lifecycle callbacks can be delivered more than once. Keep the
// Discord ID on the canceled calendar row as durable linkage/history, while
// making all pending work inert in the same transaction.
function cancelDiscordLinkedEvent(guildId, discordEventId, cancelledBy = "discord") {
  const db = getDb();
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const event = db.prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND discord_event_id = ? ORDER BY CASE WHEN cancelled_at IS NULL THEN 0 ELSE 1 END, id LIMIT 1")
      .get(guildId, discordEventId);
    if (!event) {
      db.exec("COMMIT");
      return null;
    }
    const changed = !event.cancelled_at;
    db.prepare("UPDATE scheduled_events SET cancelled_at = COALESCE(cancelled_at, ?), cancelled_by = COALESCE(cancelled_by, ?) WHERE guild_id = ? AND id = ?")
      .run(now, cancelledBy, guildId, event.id);
    db.prepare("UPDATE scheduled_announcements SET status = 'cancelled' WHERE event_id = ? AND status = 'pending'")
      .run(event.id);
    db.prepare("UPDATE discord_event_reminder_schedules SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
      .run(guildId, discordEventId);
    db.prepare("UPDATE discord_event_reminders SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
      .run(guildId, discordEventId);
    db.exec("COMMIT");
    return { event: { ...event, cancelled_at: event.cancelled_at || now, cancelled_by: event.cancelled_by || cancelledBy }, changed };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Projected recurring rows intentionally have no native Discord ID. During
// explicit adoption, an exact title + start instant is a fallback only for an
// existing Harmony recurrence series; ordinary one-off events must never be
// hijacked by this comparison.
function findActiveCommunityEventByTitleAndAt(guildId, title, eventAt) {
  if (!title || !eventAt) return null;
  return getDb().prepare(`
    SELECT * FROM scheduled_events
    WHERE guild_id = ? AND calendar_type = 'community'
      AND title = ? AND event_at = ? AND recurrence_series_id IS NOT NULL
      AND recurrence_index IS NOT NULL AND cancelled_at IS NULL
    ORDER BY CASE WHEN discord_event_id IS NOT NULL THEN 0 ELSE 1 END, id
    LIMIT 1
  `).get(guildId, title, eventAt) || null;
}

// A recurring native import may be re-adopting a one-off Harmony row that was
// itself created from Discord.  Ordinary one-off calendar rows are deliberately
// excluded: title/time alone is not strong enough to hijack them.
function findAdoptableNativeEventByTitleAndAt(guildId, title, eventAt) {
  if (!title || !eventAt) return null;
  return getDb().prepare(`
    SELECT * FROM scheduled_events
    WHERE guild_id = ? AND calendar_type = 'community'
      AND title = ? AND event_at = ? AND cancelled_at IS NULL
      AND (
        (recurrence_series_id IS NOT NULL AND recurrence_index IS NOT NULL)
        OR (recurrence_series_id IS NULL AND discord_event_origin = 'adopted')
      )
    ORDER BY CASE WHEN recurrence_series_id IS NULL THEN 0 ELSE 1 END,
             CASE WHEN discord_event_id IS NOT NULL THEN 0 ELSE 1 END, id
    LIMIT 1
  `).get(guildId, title, eventAt) || null;
}

function getSeriesAnchor(guildId, seriesId) {
  if (!seriesId) return null;
  return getDb().prepare(`
    SELECT * FROM scheduled_events
    WHERE guild_id = ? AND recurrence_series_id = ? AND recurrence_index = 0 AND cancelled_at IS NULL
    LIMIT 1
  `).get(guildId, seriesId) || null;
}

function getCalendarCandidate(guildId, candidateId) {
  return getDb().prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? AND id = ?").get(guildId, candidateId) || null;
}

function listCalendarCandidates(guildId, status = null) {
  return status
    ? getDb().prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? AND status = ? ORDER BY created_at, id").all(guildId, status)
    : getDb().prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? ORDER BY created_at, id").all(guildId);
}

function findCandidateCalendarMatches(guildId, candidate) {
  const title = normalizeCandidateTitle(candidate?.title);
  const sourceUrl = normalizeCandidateUrl(candidate?.source_url);
  if (!title && !sourceUrl) return [];
  const rows = getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND calendar_type = 'stray_kids' AND cancelled_at IS NULL ORDER BY event_at, id").all(guildId);
  return rows.filter((event) => candidateMatchesCalendarEvent(candidate, event));
}

function createOrGetCalendarCandidate({ guildId, title = null, proposedEventAt = null, proposedEventDate = null, proposedEventEndDate = null, proposedEventTimezone = null, sourceUrl = null, sourceType = 'member_submission', sourceProvider = null, discoveryKey = null, sourceMetadata = null, sourceProvenance = [], submitterId = null, submittedNote = null, discordEventId = null }) {
  // A discovery source URL can legitimately support multiple distinct dates
  // (for example one tour announcement linking to every tour stop). Source
  // identity and event-date/title matching, not URL equality, dedupe these.
  const isDiscovery = sourceType === 'automatic_discovery' || sourceType === 'owner_entry';
  const normalizedUrl = isDiscovery ? null : normalizeCandidateUrl(sourceUrl);
  const hasDiscoveryIdentity = isDiscovery && sourceProvider && discoveryKey;
  if (!normalizedUrl && !discordEventId && !hasDiscoveryIdentity) throw new Error('A complete http(s) source link is required.');
  const dedupeKey = hasDiscoveryIdentity ? `discovery:${sourceProvider}:${discoveryKey}` : (normalizedUrl ? `url:${normalizedUrl}` : `discord:${discordEventId}`);
  const db = getDb();
  const now = new Date().toISOString();
  const saveProvenance = (existing, crossSourceMatch = false, replaceSchedule = false) => {
    const merged = mergeSourceProvenance(existing.source_provenance, sourceProvenance);
    const providerAlreadyPresent = parseProvenance(existing.source_provenance).some((item) => item.provider === sourceProvider);
    const cross = crossSourceMatch || (sourceType === 'automatic_discovery' && !providerAlreadyPresent && merged.length > 1);
    const updateSchedule = replaceSchedule && ['open', 'processing'].includes(existing.status);
    let existingExplicitAllDay = false;
    try { existingExplicitAllDay = JSON.parse(existing.source_metadata || '{}')?.allDay === true; } catch { /* Unknown metadata must not block safe field enrichment. */ }
    const fillMissingTime = !updateSchedule && !existingExplicitAllDay && !existing.proposed_event_at && Boolean(proposedEventAt);
    const fillMissingTimezone = !updateSchedule && !existingExplicitAllDay && !existing.proposed_event_timezone && Boolean(proposedEventTimezone);
    let mergedMetadata = mergeDiscoveryMetadata(existing.source_metadata, sourceMetadata, updateSchedule);
    // A Radar date-only submission may match an already-timed candidate. Keep
    // the canonical time authoritative instead of marking that record all-day.
    if (sourceProvider === 'skz-radar' && existing.proposed_event_at && !updateSchedule) {
      const metadata = JSON.parse(mergedMetadata || '{}');
      if (metadata.allDay === true) mergedMetadata = JSON.stringify({ ...metadata, allDay: false });
    }
    db.prepare(`UPDATE calendar_candidates SET
      source_provenance = ?,
      title = CASE WHEN ? THEN ? ELSE COALESCE(title, ?) END,
      proposed_event_at = CASE WHEN ? THEN ? WHEN ? THEN ? ELSE proposed_event_at END,
      proposed_event_date = CASE WHEN ? THEN ? ELSE COALESCE(proposed_event_date, ?) END,
      proposed_event_end_date = CASE WHEN ? THEN ? ELSE COALESCE(proposed_event_end_date, ?) END,
      proposed_event_timezone = CASE WHEN ? THEN ? WHEN ? THEN ? ELSE proposed_event_timezone END,
      source_url = COALESCE(source_url, ?), source_url_normalized = COALESCE(source_url_normalized, ?),
      source_metadata = ?,
      updated_at = ? WHERE guild_id = ? AND id = ?`).run(
      JSON.stringify(merged), updateSchedule ? 1 : 0, title?.trim() || null, title?.trim() || null,
      updateSchedule ? 1 : 0, proposedEventAt, fillMissingTime ? 1 : 0, proposedEventAt,
      updateSchedule ? 1 : 0, proposedEventDate, proposedEventDate,
      updateSchedule ? 1 : 0, proposedEventEndDate, proposedEventEndDate,
      updateSchedule ? 1 : 0, proposedEventTimezone, fillMissingTimezone ? 1 : 0, proposedEventTimezone,
      sourceUrl?.trim() || null, normalizedUrl,
      mergedMetadata,
      now, guildId, existing.id
    );
    return { crossSourceMatch: cross, candidate: getCalendarCandidate(guildId, existing.id) };
  };
  const updateExistingDiscovery = (existing) => {
    const changed = Boolean(existing && (existing.title !== (title?.trim() || null) || existing.proposed_event_at !== proposedEventAt || existing.proposed_event_date !== proposedEventDate || existing.proposed_event_timezone !== proposedEventTimezone || existing.source_metadata !== sourceMetadata));
    if (!existing) return { candidate: existing, duplicate: true, duplicateReason: 'same-discovery', updated: false, sourceChanged: changed };
    if (!['open', 'processing'].includes(existing.status)) {
      const { crossSourceMatch, candidate } = saveProvenance(existing);
      return { candidate, duplicate: true, duplicateReason: 'same-discovery', updated: false, sourceChanged: changed, crossSourceMatch };
    }
    db.prepare(`UPDATE calendar_candidates SET title = ?, proposed_event_at = ?, proposed_event_date = ?, proposed_event_end_date = ?, proposed_event_timezone = ?, source_url = ?, source_url_normalized = ?, source_metadata = ?, updated_at = ? WHERE guild_id = ? AND id = ?`).run(
      title?.trim() || null, proposedEventAt, proposedEventDate, proposedEventEndDate, proposedEventTimezone,
      sourceUrl?.trim() || null, normalizedUrl, sourceMetadata, now, guildId, existing.id
    );
    const { crossSourceMatch, candidate } = saveProvenance(getCalendarCandidate(guildId, existing.id));
    return { candidate, duplicate: true, duplicateReason: 'same-discovery', updated: changed, sourceChanged: changed, crossSourceMatch };
  };
  if (sourceProvider && discoveryKey) {
    const existingDiscovery = db.prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? AND source_provider = ? AND discovery_key = ?").get(guildId, sourceProvider, discoveryKey);
    if (existingDiscovery) return updateExistingDiscovery(existingDiscovery);
  }
  const existing = normalizedUrl
    ? db.prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? AND source_url_normalized = ?").get(guildId, normalizedUrl)
    : db.prepare("SELECT * FROM calendar_candidates WHERE guild_id = ? AND discord_event_id = ?").get(guildId, discordEventId);
  if (existing) {
    if (sourceType === 'automatic_discovery' && existing.source_type === 'automatic_discovery') {
      const { crossSourceMatch, candidate } = saveProvenance(existing, existing.source_provider !== sourceProvider);
      return { candidate, duplicate: true, duplicateReason: 'same-source', crossSourceMatch };
    }
    return { candidate: existing, duplicate: true, duplicateReason: 'same-source' };
  }
  if (normalizedUrl) {
    const canonical = db.prepare("SELECT id, title, link FROM scheduled_events WHERE guild_id = ? AND cancelled_at IS NULL AND link IS NOT NULL").all(guildId).find((event) => normalizeCandidateUrl(event.link) === normalizedUrl) || null;
    if (canonical) return { candidate: null, duplicate: true, duplicateReason: 'already-calendar', canonicalEvent: canonical };
  }

  if (sourceType === 'automatic_discovery' && proposedEventDate) {
    const sameDate = db.prepare(`SELECT * FROM calendar_candidates WHERE guild_id = ? AND source_type = 'automatic_discovery' AND proposed_event_date = ? ORDER BY created_at, id`).all(guildId, proposedEventDate);
    const match = sameDate.find((candidate) => isStrongCrossSourceMatch(candidate, { title, proposedEventDate, proposedEventAt, sourceProvenance }));
    if (match) {
      const { crossSourceMatch, candidate } = saveProvenance(match, true);
      return { candidate, duplicate: true, duplicateReason: 'cross-source-event', updated: false, crossSourceMatch };
    }
  }

  const strong = sourceType !== 'owner_entry' && title && proposedEventDate
    ? db.prepare(`SELECT * FROM calendar_candidates WHERE guild_id = ? AND status IN ('open','processing','added','linked') AND proposed_event_date = ? AND lower(trim(title)) = lower(trim(?)) LIMIT 1`).get(guildId, proposedEventDate, title)
    : null;
  if (strong) return { candidate: strong, duplicate: true, duplicateReason: 'same-title-date' };

  const result = db.prepare(`
    INSERT INTO calendar_candidates (
      guild_id, title, proposed_event_at, proposed_event_date, proposed_event_end_date, proposed_event_timezone,
      source_url, source_url_normalized, source_type, source_provider, discovery_key, source_metadata, source_provenance, submitter_id, submitted_note,
      discord_event_id, dedupe_key, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
  `).run(guildId, title?.trim() || null, proposedEventAt, proposedEventDate, proposedEventEndDate, proposedEventTimezone, sourceUrl?.trim() || null, normalizedUrl, sourceType, sourceProvider, discoveryKey, sourceMetadata, JSON.stringify(mergeSourceProvenance([], sourceProvenance)), submitterId, submittedNote?.trim() || null, discordEventId, dedupeKey, now, now);
  return { candidate: getCalendarCandidate(guildId, Number(result.lastInsertRowid)), duplicate: false, duplicateReason: null };
}

function getCalendarDiscoveryState(guildId, sourceKey) {
  return getDb().prepare("SELECT * FROM calendar_discovery_state WHERE guild_id = ? AND source_key = ?").get(guildId, sourceKey) || null;
}

function getCalendarDiscoveryConfig(guildId) {
  return getDb().prepare("SELECT * FROM calendar_discovery_config WHERE guild_id = ?").get(guildId) || null;
}

function saveCalendarDiscoveryConfig(guildId, patch = {}) {
  const existing = getCalendarDiscoveryConfig(guildId);
  const next = { enabled: existing?.enabled ? 1 : 0, ...patch };
  getDb().prepare(`INSERT INTO calendar_discovery_config (guild_id, enabled, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`).run(
    guildId, next.enabled ? 1 : 0, new Date().toISOString()
  );
  return getCalendarDiscoveryConfig(guildId);
}

function saveCalendarDiscoveryState(guildId, sourceKey, patch = {}) {
  const existing = getCalendarDiscoveryState(guildId, sourceKey);
  const now = new Date().toISOString();
  const next = {
    initialized: existing?.initialized ? 1 : 0,
    lastSuccessAt: existing?.last_success_at || null,
    lastRunAt: existing?.last_run_at || null,
    lastSourceHash: existing?.last_source_hash || null,
    etag: existing?.etag || null,
    lastModified: existing?.last_modified || null,
    lastError: existing?.last_error || null,
    ...patch,
  };
  getDb().prepare(`INSERT INTO calendar_discovery_state (guild_id, source_key, initialized, last_success_at, last_run_at, last_source_hash, etag, last_modified, last_error, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, source_key) DO UPDATE SET initialized = excluded.initialized, last_success_at = excluded.last_success_at, last_run_at = excluded.last_run_at, last_source_hash = excluded.last_source_hash, etag = excluded.etag, last_modified = excluded.last_modified, last_error = excluded.last_error, updated_at = excluded.updated_at`).run(
    guildId, sourceKey, next.initialized ? 1 : 0, next.lastSuccessAt, next.lastRunAt, next.lastSourceHash, next.etag, next.lastModified, next.lastError, now
  );
  return getCalendarDiscoveryState(guildId, sourceKey);
}

function setCalendarDiscoveryEnabled(guildId, enabled) {
  return saveCalendarDiscoveryConfig(guildId, { enabled: enabled ? 1 : 0 });
}

function isCalendarDiscoveryEnabled(guildId) {
  return getCalendarDiscoveryConfig(guildId)?.enabled === 1;
}

function saveCalendarCandidateNotice(guildId, candidateId, noticeMessageId) {
  getDb().prepare("UPDATE calendar_candidates SET notice_message_id = ?, updated_at = ? WHERE guild_id = ? AND id = ?").run(noticeMessageId || null, new Date().toISOString(), guildId, candidateId);
  return getCalendarCandidate(guildId, candidateId);
}

function claimCalendarCandidate(guildId, candidateId) {
  return getDb().prepare("UPDATE calendar_candidates SET status = 'processing', updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'open'").run(new Date().toISOString(), guildId, candidateId).changes > 0;
}

function releaseCalendarCandidate(guildId, candidateId, note = null) {
  getDb().prepare("UPDATE calendar_candidates SET status = 'open', decision_note = ?, updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'processing'").run(note, new Date().toISOString(), guildId, candidateId);
  return getCalendarCandidate(guildId, candidateId);
}

function decideCalendarCandidate(guildId, candidateId, status, decisionBy, decisionNote = null, calendarEventId = null) {
  if (!['added', 'linked', 'dismissed'].includes(status)) throw new Error('Invalid candidate decision.');
  getDb().prepare("UPDATE calendar_candidates SET status = ?, calendar_event_id = COALESCE(?, calendar_event_id), decision_by = ?, decision_note = ?, updated_at = ? WHERE guild_id = ? AND id = ?").run(status, calendarEventId, decisionBy || null, decisionNote, new Date().toISOString(), guildId, candidateId);
  return getCalendarCandidate(guildId, candidateId);
}
function listUnlinkedCommunityEvents(guildId) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND calendar_type = 'community' AND discord_event_id IS NULL AND cancelled_at IS NULL ORDER BY event_date, id").all(guildId);
}

function listSeriesEvents(guildId, seriesId) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND recurrence_series_id = ? ORDER BY recurrence_index, event_date, id").all(guildId, seriesId);
}

function getSeriesEvent(guildId, seriesId, recurrenceIndex) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id = ? AND recurrence_series_id = ? AND recurrence_index = ? AND cancelled_at IS NULL LIMIT 1").get(guildId, seriesId, recurrenceIndex) || null;
}

function listNativeRecurringSeriesAnchors() {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE recurrence_native_enabled = 2 AND recurrence_series_id IS NOT NULL AND discord_event_id IS NOT NULL AND cancelled_at IS NULL ORDER BY event_at, id").all();
}

function createSeriesOccurrence(guildId, seriesId, occurrence, template) {
  // The projection worker can be reached by startup sync and the recurring
  // interval close together. Recheck under the write lock so two callers
  // cannot both observe a missing occurrence and insert duplicate rows.
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`
      SELECT * FROM scheduled_events
      WHERE guild_id = ? AND recurrence_series_id = ? AND recurrence_index = ?
      ORDER BY CASE WHEN cancelled_at IS NULL THEN 0 ELSE 1 END, id
      LIMIT 1
    `).get(guildId, seriesId, occurrence.occurrenceIndex);
    if (existing) {
      db.exec("COMMIT");
      return existing;
    }
    const now = new Date().toISOString();
    const storedTimezone = template.timezone || "UTC";
    const description = Number(template.recurrence_native_enabled) === 2 && template.recurrence_exception
      ? (template.recurrence_default_description ?? "")
      : template.description;
    const announcementOffsets = (() => {
      try { return JSON.parse(template.announcement_offsets || "[]"); } catch { return []; }
    })();
    const result = db.prepare(`
      INSERT INTO scheduled_events (
        guild_id, source_channel_id, destination_channel_id, title,
        link, timezone, calendar_type, event_at, event_end_at, event_date, event_timezone,
        event_location, description, category, member, all_day, calendar_event_type,
        event_channel_id, discord_event_id, recurrence_series_id, recurrence_rule,
        recurrence_index, recurrence_end_date, recurrence_end_count, recurrence_exception,
        recurrence_native_enabled, recurrence_default_description, discord_event_origin,
        announcement_channel_id, announcement_offsets,
        announcement_message, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      guildId,
      template.source_channel_id || template.destination_channel_id || "",
      template.destination_channel_id || template.source_channel_id || "",
      template.title,
      template.link || "",
      storedTimezone,
      template.calendar_type,
      occurrence.eventAt,
      occurrence.eventEndAt,
      occurrence.eventDate || occurrence.eventAt.slice(0, 10),
      template.event_timezone || storedTimezone,
      template.event_location || null,
      description || null,
      template.category || null,
      template.member || null,
      template.all_day ? 1 : 0,
      template.calendar_event_type || null,
      template.event_channel_id || null,
      null,
      seriesId,
      template.recurrence_rule,
      occurrence.occurrenceIndex,
      template.recurrence_end_date || null,
      template.recurrence_end_count || null,
      0,
      0,
      Number(template.recurrence_native_enabled) === 2 && template.recurrence_exception
        ? (template.recurrence_default_description ?? "")
        : null,
      "harmony",
      template.announcement_channel_id || null,
      JSON.stringify(announcementOffsets),
      template.announcement_message || null,
      template.created_by,
      now,
    );
    db.exec("COMMIT");
    return getEvent(guildId, Number(result.lastInsertRowid));
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function listRecurringNativeCandidates(nowIso, untilIso, limit = 100) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE calendar_type = 'community' AND recurrence_series_id IS NOT NULL AND recurrence_native_enabled = 1 AND discord_event_id IS NULL AND cancelled_at IS NULL AND event_at >= ? AND event_at < ? ORDER BY event_at LIMIT ?").all(nowIso, untilIso, limit);
}

function listAnnouncements(eventId) {
  return getDb().prepare(`
    SELECT * FROM scheduled_announcements
    WHERE event_id = ? AND status = 'pending'
    ORDER BY scheduled_for, id
  `).all(eventId);
}

function addAnnouncement(guildId, eventId, scheduledFor, message) {
  const db = getDb();
  const event = getEvent(guildId, eventId);
  if (!event) return { ok: false, reason: "missing" };
  if (Number(event.pending_count || 0) >= 12) return { ok: false, reason: "limit" };
  const duplicate = db.prepare(`
    SELECT id FROM scheduled_announcements
    WHERE event_id = ? AND scheduled_for = ? AND message = ? AND status = 'pending'
  `).get(eventId, scheduledFor, message);
  if (duplicate) return { ok: false, reason: "duplicate" };
  const result = db.prepare(`
    INSERT INTO scheduled_announcements (
      event_id, scheduled_for, message, origin, status, created_at
    ) VALUES (?, ?, ?, 'manual', 'pending', ?)
  `).run(eventId, scheduledFor, message, new Date().toISOString());
  return { ok: true, id: Number(result.lastInsertRowid) };
}

function listEvents(guildId, limit = 20) {
  return getDb().prepare(`
    SELECT e.*, COUNT(a.id) AS announcement_count,
      SUM(CASE WHEN a.status = 'pending' THEN 1 ELSE 0 END) AS pending_count
    FROM scheduled_events e
    JOIN scheduled_announcements a ON a.event_id = e.id
    WHERE e.guild_id = ? AND e.cancelled_at IS NULL
    GROUP BY e.id
    HAVING pending_count > 0
    ORDER BY MIN(CASE WHEN a.status = 'pending' THEN a.scheduled_for END)
    LIMIT ?
  `).all(guildId, limit);
}

function setCalendarChannels(guildId, strayKidsChannelId, communityChannelId) {
  getDb().prepare(`
    INSERT INTO calendar_settings (guild_id, stray_kids_channel_id, community_channel_id, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      stray_kids_channel_id = excluded.stray_kids_channel_id,
      community_channel_id = excluded.community_channel_id,
      updated_at = excluded.updated_at
  `).run(guildId, strayKidsChannelId || null, communityChannelId || null, new Date().toISOString());
}

function getCalendarChannels(guildId) {
  return getDb().prepare("SELECT * FROM calendar_settings WHERE guild_id = ?").get(guildId) || null;
}

function setManagerChannel(guildId, managerChannelId) {
  getDb().prepare(`
    INSERT INTO calendar_settings (guild_id, manager_channel_id, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      manager_channel_id = excluded.manager_channel_id,
      updated_at = excluded.updated_at
  `).run(guildId, managerChannelId || null, new Date().toISOString());
}

function getManagerChannel(guildId) {
  return getDb().prepare("SELECT manager_channel_id FROM calendar_settings WHERE guild_id = ?").get(guildId)?.manager_channel_id || null;
}

function setOwnerWorkspace(guildId, channelId, messageId) {
  getDb().prepare(`
    INSERT INTO calendar_settings (guild_id, owner_workspace_channel_id, owner_workspace_message_id, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      owner_workspace_channel_id = excluded.owner_workspace_channel_id,
      owner_workspace_message_id = excluded.owner_workspace_message_id,
      updated_at = excluded.updated_at
  `).run(guildId, channelId || null, messageId || null, new Date().toISOString());
}

function getOwnerWorkspace(guildId) {
  return getDb().prepare("SELECT owner_workspace_channel_id, owner_workspace_message_id FROM calendar_settings WHERE guild_id = ?").get(guildId) || null;
}

function setReconciliationChannel(guildId, reconciliationChannelId) {
  getDb().prepare(`
    INSERT INTO calendar_settings (guild_id, reconciliation_channel_id, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      reconciliation_channel_id = excluded.reconciliation_channel_id,
      updated_at = excluded.updated_at
  `).run(guildId, reconciliationChannelId || null, new Date().toISOString());
}

function getReconciliationChannel(guildId) {
  return getDb().prepare("SELECT reconciliation_channel_id FROM calendar_settings WHERE guild_id = ?").get(guildId)?.reconciliation_channel_id || null;
}

function listCalendarEvents(guildId, calendarType, monthStart, monthEnd) {
  return getDb().prepare(`
    SELECT * FROM scheduled_events
    WHERE guild_id = ? AND calendar_type = ? AND cancelled_at IS NULL
      AND (event_at >= ? AND event_at < ? OR event_date >= substr(?, 1, 10) AND event_date < substr(?, 1, 10))
    ORDER BY COALESCE(event_date, substr(event_at, 1, 10)), event_at, id
  `).all(guildId, calendarType, monthStart, monthEnd, monthStart, monthEnd);
}

function listEditableCalendarEvents(guildId, calendarType, monthStart, monthEnd) {
  return getDb().prepare(`
    SELECT * FROM scheduled_events
    WHERE guild_id = ? AND calendar_type = ? AND cancelled_at IS NULL
      AND ((event_at >= ? AND event_at < ? OR event_date >= substr(?, 1, 10) AND event_date < substr(?, 1, 10))
        OR discord_event_id IS NOT NULL)
    ORDER BY COALESCE(event_date, substr(event_at, 1, 10)), event_at, id
  `).all(guildId, calendarType, monthStart, monthEnd, monthStart, monthEnd);
}

function listPublishedCalendars(guildId, calendarType, monthKey) {
  return getDb().prepare(`SELECT * FROM calendar_publications WHERE guild_id = ? AND calendar_type = ? AND month_key = ? ORDER BY part_index`).all(guildId, calendarType, monthKey);
}

function savePublishedCalendar(guildId, calendarType, monthKey, partIndex, channelId, messageId) {
  getDb().prepare(`
    INSERT INTO calendar_publications (guild_id, calendar_type, month_key, part_index, channel_id, message_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, calendar_type, month_key, part_index) DO UPDATE SET
      channel_id = excluded.channel_id, message_id = excluded.message_id, updated_at = excluded.updated_at
  `).run(guildId, calendarType, monthKey, partIndex, channelId, messageId, new Date().toISOString());
}

function removePublishedCalendarPart(guildId, calendarType, monthKey, partIndex) {
  getDb().prepare(`DELETE FROM calendar_publications WHERE guild_id = ? AND calendar_type = ? AND month_key = ? AND part_index = ?`).run(guildId, calendarType, monthKey, partIndex);
}

function removePublishedCalendars(guildId, calendarType, monthKey) {
  getDb().prepare(`DELETE FROM calendar_publications WHERE guild_id = ? AND calendar_type = ? AND month_key = ?`).run(guildId, calendarType, monthKey);
}

function hasPublishedCalendar(guildId, calendarType, monthKey) {
  return Boolean(getDb().prepare(`SELECT 1 FROM calendar_publications WHERE guild_id = ? AND calendar_type = ? AND month_key = ? LIMIT 1`).get(guildId, calendarType, monthKey));
}

function cancelEvent(guildId, eventId, cancelledBy) {
  const db = getDb();
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const changed = db.prepare(`
      UPDATE scheduled_events
      SET cancelled_at = ?, cancelled_by = ?
      WHERE id = ? AND guild_id = ? AND cancelled_at IS NULL
    `).run(now, cancelledBy, eventId, guildId).changes;
    if (changed) {
      db.prepare(`
        UPDATE scheduled_announcements
        SET status = 'cancelled'
        WHERE event_id = ? AND status = 'pending'
      `).run(eventId);
    }
    db.exec("COMMIT");
    return changed > 0;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Mode 1 Harmony recurrences persist one row per occurrence and, when linked,
// one Discord Scheduled Event ID per row. Cancel only that occurrence and its
// pending work; keep the Discord ID and all sent/cancelled history intact.
function cancelHarmonyOwnedRecurringOccurrence(guildId, eventId, cancelledBy = "harmony") {
  const db = getDb();
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const event = db.prepare(`
      SELECT * FROM scheduled_events
      WHERE guild_id = ? AND id = ? AND recurrence_series_id IS NOT NULL
        AND recurrence_native_enabled = 1
    `).get(guildId, eventId);
    if (!event) {
      db.exec("COMMIT");
      return { event: null, changed: false };
    }

    const changed = !event.cancelled_at;
    db.prepare(`
      UPDATE scheduled_events
      SET cancelled_at = COALESCE(cancelled_at, ?), cancelled_by = COALESCE(cancelled_by, ?)
      WHERE guild_id = ? AND id = ?
    `).run(now, cancelledBy, guildId, eventId);
    db.prepare("UPDATE scheduled_announcements SET status = 'cancelled' WHERE event_id = ? AND status = 'pending'")
      .run(eventId);
    if (event.discord_event_id) {
      db.prepare("UPDATE discord_event_reminder_schedules SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
        .run(guildId, event.discord_event_id);
      db.prepare("UPDATE discord_event_reminders SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
        .run(guildId, event.discord_event_id);
    }
    db.exec("COMMIT");
    return {
      event: { ...event, cancelled_at: event.cancelled_at || now, cancelled_by: event.cancelled_by || cancelledBy },
      changed,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function cancelOneOffEvent(guildId, eventId, cancelledBy, { withinTransaction = false } = {}) {
  const db = getDb();
  const now = new Date().toISOString();
  if (!withinTransaction) db.exec("BEGIN IMMEDIATE");
  try {
    const event = db.prepare("SELECT * FROM scheduled_events WHERE id = ? AND guild_id = ? AND cancelled_at IS NULL")
      .get(eventId, guildId);
    if (!event) {
      if (!withinTransaction) db.exec("COMMIT");
      return { event: null, changed: false };
    }
    db.prepare("UPDATE scheduled_events SET cancelled_at = ?, cancelled_by = ? WHERE id = ? AND guild_id = ? AND cancelled_at IS NULL")
      .run(now, cancelledBy, eventId, guildId);
    db.prepare("UPDATE scheduled_announcements SET status = 'cancelled' WHERE event_id = ? AND status = 'pending'")
      .run(eventId);
    if (event.discord_event_id) {
      db.prepare("UPDATE discord_event_reminder_schedules SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
        .run(guildId, event.discord_event_id);
      db.prepare("UPDATE discord_event_reminders SET status = 'cancelled' WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
        .run(guildId, event.discord_event_id);
    }
    if (!withinTransaction) db.exec("COMMIT");
    return { event: { ...event, cancelled_at: now, cancelled_by: cancelledBy }, changed: true };
  } catch (error) {
    if (!withinTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function cancelSeriesEvents(guildId, seriesId, cancelledBy, fromIndex = null) {
  const db = getDb();
  const now = new Date().toISOString();
  const where = fromIndex == null
    ? "guild_id = ? AND recurrence_series_id = ? AND cancelled_at IS NULL"
    : "guild_id = ? AND recurrence_series_id = ? AND recurrence_index >= ? AND cancelled_at IS NULL";
  const params = fromIndex == null ? [now, cancelledBy, guildId, seriesId] : [now, cancelledBy, guildId, seriesId, fromIndex];
  const result = db.prepare(`UPDATE scheduled_events SET cancelled_at = ?, cancelled_by = ? WHERE ${where}`).run(...params);
  if (result.changes) {
    const announcementWhere = fromIndex == null
      ? "event_id IN (SELECT id FROM scheduled_events WHERE guild_id = ? AND recurrence_series_id = ?)"
      : "event_id IN (SELECT id FROM scheduled_events WHERE guild_id = ? AND recurrence_series_id = ? AND recurrence_index >= ?)";
    const announcementParams = fromIndex == null ? [guildId, seriesId] : [guildId, seriesId, fromIndex];
    db.prepare(`UPDATE scheduled_announcements SET status = 'cancelled' WHERE ${announcementWhere} AND status = 'pending'`).run(...announcementParams);
  }
  return result.changes;
}

function updateEvent(guildId, eventId, changes) {
  const event = getEvent(guildId, eventId);
  if (!event) return null;
  const allowed = ["title", "calendar_type", "event_at", "event_end_at", "event_date", "event_timezone", "event_location", "timezone", "description", "category", "member", "all_day", "link", "calendar_event_type", "event_channel_id", "discord_event_id", "discord_event_origin", "recurrence_series_id", "recurrence_rule", "recurrence_index", "recurrence_end_date", "recurrence_end_count", "recurrence_exception", "recurrence_native_enabled", "recurrence_default_description", "announcement_channel_id", "announcement_offsets", "announcement_message", "announcement_message_override"];
  const normalizedChanges = { ...changes };
  // event_timezone is nullable for all-day events, but the legacy timezone
  // column is NOT NULL. Preserve its compatibility value when an edit clears
  // the actual event timezone.
  if (Object.prototype.hasOwnProperty.call(normalizedChanges, "timezone") && !normalizedChanges.timezone) {
    normalizedChanges.timezone = event.timezone || "America/New_York";
  }
  const fields = allowed.filter((field) => Object.prototype.hasOwnProperty.call(normalizedChanges, field));
  if (!fields.length) return event;
  const assignments = fields.map((field) => `${field} = ?`).join(", ");
  getDb().prepare(`UPDATE scheduled_events SET ${assignments} WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL`)
    .run(...fields.map((field) => normalizedChanges[field]), guildId, eventId);
  return getEvent(guildId, eventId);
}

function getManagerPanel(guildId, calendarType) {
  return getDb().prepare("SELECT * FROM calendar_manager_panels WHERE guild_id = ? AND calendar_type = ?").get(guildId, calendarType) || null;
}

function saveManagerPanel(guildId, calendarType, channelId, messageId) {
  getDb().prepare(`
    INSERT INTO calendar_manager_panels (guild_id, calendar_type, channel_id, message_id, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, calendar_type) DO UPDATE SET
      channel_id = excluded.channel_id, message_id = excluded.message_id, updated_at = excluded.updated_at
  `).run(guildId, calendarType, channelId, messageId, new Date().toISOString());
}

function saveEventAnnouncements(guildId, eventId, channelId, offsets, items, announcementMessage = undefined) {
  const db = getDb();
  const event = getEvent(guildId, eventId);
  if (!event) return null;
  const normalized = [...new Set((offsets || []).map(Number).filter((value) => [604800, 259200, 86400, 3600].includes(value)))].sort((a, b) => b - a);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (announcementMessage !== undefined) {
      db.prepare("UPDATE scheduled_events SET announcement_channel_id = ?, announcement_offsets = ?, announcement_message = ? WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL")
        .run(channelId || null, JSON.stringify(normalized), announcementMessage || null, guildId, eventId);
    } else {
      db.prepare("UPDATE scheduled_events SET announcement_channel_id = ?, announcement_offsets = ? WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL")
        .run(channelId || null, JSON.stringify(normalized), guildId, eventId);
    }
    db.prepare("DELETE FROM scheduled_announcements WHERE event_id = ? AND status IN ('pending', 'sending')").run(eventId);
    const insert = db.prepare("INSERT INTO scheduled_announcements (event_id, scheduled_for, message, origin, status, created_at) VALUES (?, ?, ?, 'generated', 'pending', ?)");
    const now = new Date().toISOString();
    for (const item of items || []) {
      // Offset zero is a legacy representation of "starting now". It is no
      // longer an automatic announcement and must never be rebuilt/scheduled.
      if (event.event_at && item.scheduledFor === event.event_at) continue;
      insert.run(eventId, item.scheduledFor, item.message, now);
    }
    db.exec("COMMIT");
    return getEvent(guildId, eventId);
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

// Series projection uses this non-destructive variant. It never deletes or
// rewrites existing scheduled rows, so already-sent/manual reminders remain
// authoritative while missing future reminders are filled in idempotently.
function mergeEventAnnouncements(guildId, eventId, channelId, offsets, items, announcementMessage = undefined) {
  const db = getDb();
  const event = getEvent(guildId, eventId);
  if (!event) return null;
  const normalized = [...new Set((offsets || []).map(Number).filter((value) => [604800, 259200, 86400, 3600].includes(value)))].sort((a, b) => b - a);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (announcementMessage !== undefined) db.prepare("UPDATE scheduled_events SET announcement_channel_id = ?, announcement_offsets = ?, announcement_message = ? WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL").run(channelId || null, JSON.stringify(normalized), announcementMessage || null, guildId, eventId);
    else db.prepare("UPDATE scheduled_events SET announcement_channel_id = ?, announcement_offsets = ? WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL").run(channelId || null, JSON.stringify(normalized), guildId, eventId);
    const insert = db.prepare("INSERT INTO scheduled_announcements (event_id, scheduled_for, message, origin, status, created_at) SELECT ?, ?, ?, 'generated', 'pending', ? WHERE NOT EXISTS (SELECT 1 FROM scheduled_announcements WHERE event_id = ? AND scheduled_for = ? AND status <> 'cancelled')");
    const now = new Date().toISOString();
    for (const item of items || []) {
      if (event.event_at && item.scheduledFor === event.event_at) continue;
      insert.run(eventId, item.scheduledFor, item.message, now, eventId, item.scheduledFor);
    }
    db.exec("COMMIT");
    return getEvent(guildId, eventId);
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

function rebuildGeneratedEventAnnouncements(guildId, eventId, previousItems, nextItems) {
  const db = getDb();
  const now = new Date().toISOString();
  const previous = new Set((previousItems || []).map((item) => `${item.scheduledFor}\u0000${item.message}`));
  db.exec("BEGIN IMMEDIATE");
  try {
    const event = db.prepare("SELECT id FROM scheduled_events WHERE guild_id = ? AND id = ? AND cancelled_at IS NULL").get(guildId, eventId);
    if (!event) {
      db.exec("COMMIT");
      return false;
    }
    db.prepare("UPDATE scheduled_announcements SET status = 'cancelled' WHERE event_id = ? AND origin = 'generated' AND status = 'pending'")
      .run(eventId);
    const unknownPending = db.prepare("SELECT id, scheduled_for, message FROM scheduled_announcements WHERE event_id = ? AND origin = 'unknown' AND status = 'pending'").all(eventId);
    const cancelUnknown = db.prepare("UPDATE scheduled_announcements SET status = 'cancelled' WHERE id = ? AND status = 'pending'");
    for (const row of unknownPending) {
      if (previous.has(`${row.scheduled_for}\u0000${row.message}`)) cancelUnknown.run(row.id);
    }
    const insert = db.prepare("INSERT INTO scheduled_announcements (event_id, scheduled_for, message, origin, status, created_at) VALUES (?, ?, ?, 'generated', 'pending', ?)");
    for (const item of nextItems || []) insert.run(eventId, item.scheduledFor, item.message, now);
    db.exec("COMMIT");
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function rescheduleDiscordEventReminders(guildId, discordEventId, eventStartAt, now = new Date()) {
  if (!guildId || !discordEventId || !eventStartAt) return { schedules: 0, legacy: 0 };
  const start = new Date(eventStartAt).getTime();
  if (!Number.isFinite(start)) return { schedules: 0, legacy: 0 };
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db.prepare("SELECT user_id, reminder_offset_seconds FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
      .all(guildId, discordEventId);
    const update = db.prepare("UPDATE discord_event_reminder_schedules SET remind_at = ?, status = ? WHERE guild_id = ? AND discord_event_id = ? AND user_id = ? AND reminder_offset_seconds = ? AND status = 'pending'");
    for (const row of rows) {
      const remindAtMs = start - Number(row.reminder_offset_seconds) * 1000;
      update.run(new Date(remindAtMs).toISOString(), remindAtMs > nowMs ? "pending" : "cancelled", guildId, discordEventId, row.user_id, row.reminder_offset_seconds);
    }
    const legacyRows = db.prepare("SELECT user_id, reminder_offset_seconds FROM discord_event_reminders WHERE guild_id = ? AND discord_event_id = ? AND status = 'pending'")
      .all(guildId, discordEventId);
    const updateLegacy = db.prepare("UPDATE discord_event_reminders SET remind_at = ?, status = ? WHERE guild_id = ? AND discord_event_id = ? AND user_id = ? AND status = 'pending'");
    for (const row of legacyRows) {
      const remindAtMs = start - Number(row.reminder_offset_seconds) * 1000;
      updateLegacy.run(new Date(remindAtMs).toISOString(), remindAtMs > nowMs ? "pending" : "cancelled", guildId, discordEventId, row.user_id);
    }
    db.exec("COMMIT");
    return { schedules: rows.length, legacy: legacyRows.length };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function refreshPendingAnnouncementMessages(eventId, items) {
  const db = getDb();
  const update = db.prepare("UPDATE scheduled_announcements SET message = ? WHERE event_id = ? AND scheduled_for = ? AND status = 'pending'");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of items || []) update.run(item.message, eventId, item.scheduledFor);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function getDiscordEventReconciliation(guildId, discordEventId) {
  return getDb().prepare("SELECT * FROM discord_event_reconciliations WHERE guild_id = ? AND discord_event_id = ?").get(guildId, discordEventId) || null;
}

function saveDiscordEventReconciliation(guildId, discordEventId, noticeMessageId, status = "open") {
  const now = new Date().toISOString();
  getDb().prepare(`INSERT INTO discord_event_reconciliations (guild_id, discord_event_id, notice_message_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, discord_event_id) DO UPDATE SET notice_message_id = COALESCE(excluded.notice_message_id, discord_event_reconciliations.notice_message_id), status = excluded.status, updated_at = excluded.updated_at`)
    .run(guildId, discordEventId, noticeMessageId || null, status, now, now);
  return getDiscordEventReconciliation(guildId, discordEventId);
}

function claimDiscordEventReconciliation(guildId, discordEventId) {
  const result = getDb().prepare("UPDATE discord_event_reconciliations SET status = 'processing', updated_at = ? WHERE guild_id = ? AND discord_event_id = ? AND status = 'open'")
    .run(new Date().toISOString(), guildId, discordEventId);
  return result.changes > 0;
}

function dueAnnouncements(nowIso, limit = 25) {
  return getDb().prepare(`
    SELECT a.*, e.guild_id, COALESCE(e.announcement_channel_id, e.destination_channel_id) AS destination_channel_id, e.title, e.link, e.discord_event_id, e.event_channel_id
    FROM scheduled_announcements a
    JOIN scheduled_events e ON e.id = a.event_id
    WHERE a.status = 'pending'
      AND a.scheduled_for <= ?
      AND e.cancelled_at IS NULL
      AND (e.event_at IS NULL OR a.scheduled_for <> e.event_at)
    ORDER BY a.scheduled_for, a.id
    LIMIT ?
  `).all(nowIso, limit);
}

function markSending(id) {
  return getDb().prepare(`
    UPDATE scheduled_announcements
    SET status = 'sending', attempted_at = ?
    WHERE id = ? AND status = 'pending'
  `).run(new Date().toISOString(), id).changes > 0;
}

function markSent(id, discordMessageId) {
  getDb().prepare(`
    UPDATE scheduled_announcements
    SET status = 'sent', sent_at = ?, discord_message_id = ?, last_error = NULL
    WHERE id = ? AND status = 'sending'
  `).run(new Date().toISOString(), discordMessageId, id);
}

function markFailed(id, error) {
  getDb().prepare(`
    UPDATE scheduled_announcements
    SET status = 'pending', last_error = ?
    WHERE id = ? AND status = 'sending'
  `).run(String(error || "Unknown send error").slice(0, 500), id);
}


// Explicit owner approval uses the existing candidate row as a durable replay
// receipt. No open queue is exposed: receipt + event + Radar linkage commit
// together. Ordinary createCalendarEvent callers retain their own transaction.
function publishOwnerEntry({ guildId, calendarType, destinationLabel, input, actorId, onSaved = () => {} }) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = createOrGetCalendarCandidate({ ...input, guildId, sourceType: "owner_entry" });
    const c = result.candidate;
    if (!c) throw new Error("The calendar entry could not be recorded.");
    let event;
    if (["added", "linked"].includes(c.status)) {
      event = getEvent(guildId, c.calendar_event_id);
      if (!event || event.cancelled_at || event.calendar_type !== calendarType) throw new Error("The existing event is unavailable or belongs to another calendar. It was not recreated.");
    } else {
      if (c.status !== "open") throw new Error("This entry was already handled. Its decision was preserved.");
      const settings = getCalendarChannels(guildId) || {};
      let metadata = {}; try { metadata = JSON.parse(c.source_metadata || "{}"); } catch { /* Validated input supplied by owner service. */ }
      // Conservative exact-event protection across separately opened drafts.
      // Never reuse the aggressive discovery title matcher for owner entries.
      const exact = db.prepare(`SELECT * FROM scheduled_events WHERE guild_id=? AND calendar_type=?
        AND cancelled_at IS NULL AND title=? AND event_date=? AND event_at IS ? AND COALESCE(link,'')=? LIMIT 1`)
        .get(guildId, calendarType, c.title, c.proposed_event_date, c.proposed_event_at, c.source_url || '');
      if (exact) {
        decideCalendarCandidate(guildId, c.id, "linked", actorId, "Exact existing calendar event retained", exact.id);
        event = getEvent(guildId, exact.id);
      } else {
        const id = createCalendarEvent({ guildId, calendarType,
          calendarChannelId: settings[calendarType === "stray_kids" ? "stray_kids_channel_id" : "community_channel_id"] || null,
          title: c.title, link: c.source_url || "", eventDate: c.proposed_event_date,
          eventAt: c.proposed_event_at, eventTimezone: c.proposed_event_timezone, timezone: c.proposed_event_timezone,
          allDay: !c.proposed_event_at, category: metadata.calendarCategory || "other", description: c.submitted_note,
          createdBy: actorId, withinTransaction: true });
        decideCalendarCandidate(guildId, c.id, "added", actorId, "Explicit owner calendar approval", id);
        event = getEvent(guildId, id);
      }
    }
    const outcome = { kind: "event", guildId, calendarType, destinationLabel, record: event, disposition: "owner_approved" };
    onSaved(outcome);
    db.exec("COMMIT");
    return outcome;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

module.exports = {
  setOwnerWorkspace,
  getOwnerWorkspace,
  publishOwnerEntry,
  createEvent,
  createCalendarEvent,
  getEvent,
  getEventByDiscordId,
  getEventByDiscordIdIncludingCancelled,
  cancelDiscordLinkedEvent,
  findActiveCommunityEventByTitleAndAt,
  findAdoptableNativeEventByTitleAndAt,
  getSeriesAnchor,
  normalizeCandidateUrl,
  getCalendarCandidate,
  listCalendarCandidates,
  findCandidateCalendarMatches,
  createOrGetCalendarCandidate,
  getCalendarDiscoveryState,
  saveCalendarDiscoveryState,
  getCalendarDiscoveryConfig,
  saveCalendarDiscoveryConfig,
  setCalendarDiscoveryEnabled,
  isCalendarDiscoveryEnabled,
  saveCalendarCandidateNotice,
  claimCalendarCandidate,
  releaseCalendarCandidate,
  decideCalendarCandidate,
  listUnlinkedCommunityEvents,
  listSeriesEvents,
  getSeriesEvent,
  listNativeRecurringSeriesAnchors,
  createSeriesOccurrence,
  listRecurringNativeCandidates,
  listAnnouncements,
  addAnnouncement,
  listEvents,
  cancelEvent,
  cancelHarmonyOwnedRecurringOccurrence,
  cancelOneOffEvent,
  cancelSeriesEvents,
  updateEvent,
  getManagerPanel,
  saveManagerPanel,
  dueAnnouncements,
  markSending,
  markSent,
  markFailed,
  saveEventAnnouncements,
  rebuildGeneratedEventAnnouncements,
  mergeEventAnnouncements,
  refreshPendingAnnouncementMessages,
  getDiscordEventReconciliation,
  saveDiscordEventReconciliation,
  claimDiscordEventReconciliation,
  setCalendarChannels,
  getCalendarChannels,
  setManagerChannel,
  getManagerChannel,
  setReconciliationChannel,
  getReconciliationChannel,
  listCalendarEvents,
  listEditableCalendarEvents,
  listPublishedCalendars,
  savePublishedCalendar,
  removePublishedCalendarPart,
  removePublishedCalendars,
  hasPublishedCalendar,
  listCalendarEventTitles,
  ensureDefaultCalendarEventTitles,
  addCalendarEventTitle,
  YOUTIFUL_EVENT_TITLES,
  renameCalendarEventTitle,
  removeCalendarEventTitle,
  saveDiscordEventReminder,
  rescheduleDiscordEventReminders,
  cancelDiscordEventReminder,
  dueDiscordEventReminders,
  markDiscordEventReminderSent,
};
