const { createHash, randomUUID } = require("node:crypto");
const { getDb } = require("../db/sqlite");

const STATES = new Set(["Needs Review", "Watching", "Ignored", "Resolved"]);
const CATEGORIES = ["Event", "Release", "New Content", "Merch / Sale", "Appearance", "Ticketing", "Pop-up", "Announcement", "Unknown"];
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const normalize = (value) => String(value || "").normalize("NFC").replace(/\s+/gu, " ").trim();
function transaction(work) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function getSettings(guildId) {
  return getDb().prepare("SELECT * FROM radar_settings WHERE guild_id = ?").get(guildId) || null;
}
function listSettings() {
  return getDb().prepare("SELECT * FROM radar_settings WHERE enabled = 1").all();
}
function saveSettings(guildId, channelId, calendarGuildId = null) {
  getDb().prepare(`INSERT INTO radar_settings(guild_id, channel_id, calendar_guild_id, updated_at)
    VALUES(?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id,
    calendar_guild_id=COALESCE(excluded.calendar_guild_id, radar_settings.calendar_guild_id),
    enabled=1, updated_at=excluded.updated_at`).run(guildId, channelId, calendarGuildId, new Date().toISOString());
}
function setCalendarTarget(guildId, targetId) {
  getDb().prepare("UPDATE radar_settings SET calendar_guild_id=?, updated_at=? WHERE guild_id=?")
    .run(targetId, new Date().toISOString(), guildId);
}
function setEnabled(guildId, enabled) {
  getDb().prepare("UPDATE radar_settings SET enabled = ?, updated_at = ? WHERE guild_id = ?")
    .run(enabled ? 1 : 0, new Date().toISOString(), guildId);
}
function setDeliveryError(guildId, message) {
  getDb().prepare("UPDATE radar_settings SET delivery_error = ? WHERE guild_id = ?").run(message, guildId);
}
function ensureSources(guildId, definitions) {
  const insert = getDb().prepare(`INSERT INTO radar_sources(guild_id, provider, account_id, source_url, authority, account_metadata)
    VALUES(?,?,?,?,?,?) ON CONFLICT(guild_id, provider, account_id) DO NOTHING`);
  for (const source of definitions) {
    insert.run(guildId, source.key, source.accountId, source.url, "official", JSON.stringify(source.accountMetadata || {}));
  }
}
function addSource(guildId,definition) {
 const checked=require('../services/radarSources/registry').definition(definition.url);
 if(checked.key!==definition.key || checked.accountId!==definition.accountId)throw Error('Official source identity mismatch.');
 if(listSources(guildId).length>=32 && !listSources(guildId).some(s=>s.provider===definition.key && s.account_id===definition.accountId))throw Error('Official source limit reached.');
 ensureSources(guildId,[definition]);return listSources(guildId).find(s=>s.provider===definition.key && s.account_id===definition.accountId);
}
function sourceHealth(guildId,now=new Date()) {
 return listSources(guildId).map(s=>({id:s.id,provider:s.provider,url:s.source_url,enabled:Boolean(s.enabled),lastAttempt:s.last_attempt_at,lastSuccess:s.last_success_at,nextPoll:s.next_poll_at,
 state:!s.enabled?'paused':s.error?'failed':!s.last_success_at?'not verified':now-Date.parse(s.last_success_at)>3600000?'stale':s.limitation?'limited':'checked',error:s.error,limitation:s.limitation,continuation:Boolean(s.traversal_state)}));
}
function listSources(guildId) {
  return getDb().prepare("SELECT * FROM radar_sources WHERE guild_id = ? ORDER BY id").all(guildId);
}
function updateSource(id, patch) {
  const columns = new Set(["initialized_at", "catchup_since", "cursor", "etag", "last_modified", "last_attempt_at",
    "last_success_at", "next_poll_at", "result", "error", "limitation", "enabled", "traversal_state", "watch_cursor"]);
  const entries = Object.entries(patch);
  if (!entries.length || entries.some(([key]) => !columns.has(key))) throw new Error("Invalid Radar source state.");
  getDb().prepare(`UPDATE radar_sources SET ${entries.map(([key]) => key + " = ?").join(",")} WHERE id = ?`)
    .run(...entries.map(([, value]) => value), id);
}
function getDiscovery(guildId, id) {
  return getDb().prepare("SELECT * FROM radar_discoveries WHERE guild_id = ? AND id = ?").get(guildId, id) || null;
}
function listDiscoveries(guildId) {
  return getDb().prepare("SELECT * FROM radar_discoveries WHERE guild_id = ? ORDER BY id DESC").all(guildId);
}
function supportingSources(discoveryId) {
  return getDb().prepare(`SELECT o.*, s.provider, s.account_id, s.authority, a.active, a.snapshot FROM radar_support a
    JOIN radar_observations o ON o.id=a.observation_id JOIN radar_sources s ON s.id=o.source_id
    WHERE a.discovery_id = ? ORDER BY o.id`).all(discoveryId)
    .map((row) => row.active ? row : { ...row, ...JSON.parse(row.snapshot) });
}
function watchedItems(sourceId) {
  return getDb().prepare(`SELECT DISTINCT o.* FROM radar_observations o
    JOIN radar_support a ON a.observation_id=o.id JOIN radar_discoveries d ON d.id=a.discovery_id
    WHERE o.source_id=? AND a.active=1 AND d.review_state!='Ignored' AND (d.review_state='Watching' OR json_array_length(o.metadata,'$.linkedEvidence')>0 OR json_array_length(o.metadata,'$.linkedFailures')>0) ORDER BY o.id`).all(sourceId);
}
function knownItems(sourceId) {
  return new Set(getDb().prepare("SELECT item_id FROM radar_observations WHERE source_id=?").all(sourceId).map((row) => row.item_id));
}
function setReviewState(guildId, id, state) {
  if (!STATES.has(state)) throw new Error("Invalid Radar review state.");
  return getDb().prepare("UPDATE radar_discoveries SET review_state=?, updated_at=? WHERE guild_id=? AND id=? AND handoff_result IS NULL")
    .run(state, new Date().toISOString(), guildId, id).changes > 0;
}
function ingest(source, item, classification, now = new Date().toISOString()) {
  if (!item.id || !item.url) throw new Error("Radar item identity is required.");
  const title = normalize(item.title) || "Untitled announcement";
  const summary = normalize(item.summary);
  // Complete source text belongs to the observation. Keep the existing
  // discovery/calendar-note bound so this pass does not expand handoff payloads.
  const discoverySummary = summary.slice(0, 6000);
  const metadata = item.metadata || {};
  const contentHash = hash([title, summary, item.publishedAt || null, metadata]);
  return transaction((db) => {
    const incomingAliases = [...new Set([item.url, ...(item.aliases || [])])];
    const existing = db.prepare("SELECT * FROM radar_observations WHERE source_id=? AND item_id=?").get(source.id, String(item.id)) ||
      db.prepare(`SELECT DISTINCT o.* FROM radar_observations o
        WHERE o.source_id=? AND (o.canonical_url IN (SELECT value FROM json_each(?))
        OR EXISTS(SELECT 1 FROM json_each(o.aliases) a JOIN json_each(?) b ON a.value=b.value))
        ORDER BY o.id LIMIT 1`).get(source.id, JSON.stringify(incomingAliases), JSON.stringify(incomingAliases));
    const itemId = existing?.item_id || String(item.id);
    const aliases = [...new Set([...(existing ? JSON.parse(existing.aliases) : []), ...incomingAliases])].sort();
    db.prepare(`INSERT INTO radar_observations(source_id,item_id,canonical_url,aliases,title,summary,published_at,
      source_updated_at,discovered_at,updated_at,content_hash,metadata) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(source_id,item_id) DO UPDATE SET canonical_url=excluded.canonical_url,
      aliases=excluded.aliases, title=excluded.title, summary=excluded.summary,
      published_at=excluded.published_at, source_updated_at=excluded.source_updated_at,
      updated_at=CASE WHEN content_hash != excluded.content_hash THEN excluded.updated_at ELSE updated_at END,
      content_hash=excluded.content_hash, metadata=excluded.metadata`).run(
      source.id, itemId, item.url, JSON.stringify(aliases), title, summary, item.publishedAt || null,
      item.updatedAt || null, now, now, contentHash, JSON.stringify(metadata));
    const observation = db.prepare("SELECT * FROM radar_observations WHERE source_id=? AND item_id=?").get(source.id, itemId);
    const prior = db.prepare(`SELECT d.* FROM radar_discoveries d JOIN radar_support a ON a.discovery_id=d.id
      WHERE a.observation_id=? AND a.active=1 AND d.guild_id=? ORDER BY d.id LIMIT 1`).get(observation.id, source.guild_id);
    if (!classification) return { observation, discovery: prior || null };
    const key = classification.correlationKey || null;
    let previous = prior;
    if (prior && (existing?.correlation_key || prior.correlation_key || null) !== key) {
      // Preserve the previous evidence and owner decision; changed primary identity gets a fresh review.
      db.prepare("UPDATE radar_support SET active=0, snapshot=? WHERE discovery_id=? AND observation_id=?")
        .run(JSON.stringify({ ...existing, correlation_key: existing?.correlation_key || prior.correlation_key }), prior.id, observation.id);
      db.prepare(`UPDATE radar_discoveries SET correlation_key=NULL WHERE id=? AND NOT EXISTS(
        SELECT 1 FROM radar_support a JOIN radar_observations o ON o.id=a.observation_id
        WHERE a.discovery_id=? AND a.active=1 AND o.correlation_key=?)`).run(prior.id, prior.id, prior.correlation_key);
      previous = null;
    }
    db.prepare("UPDATE radar_observations SET correlation_key=? WHERE id=?").run(key, observation.id);
    let discovery = previous;
    if (!discovery && classification.correlationKey) {
      discovery = db.prepare("SELECT * FROM radar_discoveries WHERE guild_id=? AND correlation_key=?")
        .get(source.guild_id, classification.correlationKey);
      if (!discovery) {
        // An exact former primary identity may return after an edit. Restore its
        // original decision rather than manufacturing another review of the same video.
        discovery = db.prepare(`SELECT d.* FROM radar_discoveries d JOIN radar_support a ON a.discovery_id=d.id
          WHERE d.guild_id=? AND d.correlation_key IS NULL AND a.active=0
          AND json_extract(a.snapshot,'$.correlation_key')=? ORDER BY d.id LIMIT 1`)
          .get(source.guild_id, classification.correlationKey);
        if (discovery) db.prepare("UPDATE radar_discoveries SET correlation_key=? WHERE id=?")
          .run(classification.correlationKey, discovery.id);
      }
    }
    if (!discovery) {
      const result = db.prepare(`INSERT INTO radar_discoveries(guild_id,title,summary,members,category,confidence,
        correlation_key,calendar_eligibility,eligibility_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(source.guild_id, title, discoverySummary, JSON.stringify(classification.members || []),
          classification.category, classification.confidence, classification.correlationKey || null,
          classification.eligibility, classification.reason, now, now);
      discovery = getDiscovery(source.guild_id, Number(result.lastInsertRowid));
    } else if (previous && (existing?.content_hash !== contentHash || previous.category !== classification.category || previous.confidence !== classification.confidence || previous.members !== JSON.stringify(classification.members || []))) {
      // Edits enrich the same discovery without undoing an owner's decision or calendar handoff.
      db.prepare(`UPDATE radar_discoveries SET title=?, summary=?, members=?, category=?, confidence=?,
        calendar_eligibility=CASE WHEN handoff_result IS NULL THEN ? ELSE calendar_eligibility END,
        updated_at=? WHERE id=?`)
        .run(title, discoverySummary, JSON.stringify(classification.members || []), classification.category,
          classification.confidence, classification.eligibility, now, discovery.id);
    }
    db.prepare(`INSERT INTO radar_support(discovery_id,observation_id) VALUES(?,?)
      ON CONFLICT(discovery_id,observation_id) DO UPDATE SET active=1,snapshot=NULL`).run(discovery.id, observation.id);
    return { observation, discovery: getDiscovery(source.guild_id, discovery.id) };
  });
}
function saveClassification(guildId, id, classification) {
  // Only derived classification changes. Identity, support, owner choices and handoff stay intact.
  getDb().prepare(`UPDATE radar_discoveries SET category=?, confidence=?, members=?,
    calendar_eligibility=CASE WHEN handoff_result IS NULL THEN ? ELSE calendar_eligibility END
    WHERE guild_id=? AND id=? AND (category!=? OR confidence!=? OR members!=?)`)
    .run(classification.category, classification.confidence, JSON.stringify(classification.members || []), classification.eligibility, guildId, id,
      classification.category, classification.confidence, JSON.stringify(classification.members || []));
  return getDiscovery(guildId, id);
}
function reserveHandoff(guildId, id, request) {
  getDb().prepare("UPDATE radar_discoveries SET handoff_request=COALESCE(handoff_request,?) WHERE guild_id=? AND id=?")
    .run(JSON.stringify(request), guildId, id);
  return JSON.parse(getDiscovery(guildId, id).handoff_request);
}
function calendarEvent(guildId, id) {
  return getDb().prepare("SELECT * FROM scheduled_events WHERE guild_id=? AND id=?").get(guildId, id);
}
function saveHandoff(guildId, id, result) {
  const record = result.record;
  const candidate = result.kind === "candidate";
  getDb().prepare(`UPDATE radar_discoveries SET calendar_guild_id=?, calendar_candidate_id=?, handoff_result=?,
    event_date=?, event_at=?, event_timezone=?, review_state='Resolved', calendar_eligibility='Ready',
    eligibility_reason='Calendar handoff completed; canonical calendar details retained.', updated_at=?
    WHERE guild_id=? AND id=? AND handoff_result IS NULL`)
    .run(result.guildId, candidate ? record.id : null, JSON.stringify(result),
      candidate ? record.proposed_event_date : record.event_date,
      candidate ? record.proposed_event_at : record.event_at,
      candidate ? record.proposed_event_timezone : record.event_timezone,
      new Date().toISOString(), guildId, id);
}
function dismissDiscovery(guildId, id) {
  // Inbox dismissal preserves evidence and any completed calendar relationship.
  getDb().prepare("UPDATE radar_discoveries SET review_state='Ignored', updated_at=? WHERE guild_id=? AND id=?")
    .run(new Date().toISOString(), guildId, id);
}
function existingDelivery(discoveryId, channelId) {
  return getDb().prepare("SELECT * FROM radar_deliveries WHERE discovery_id=? AND channel_id=?").get(discoveryId, channelId) || null;
}
function deleteDelivery(discoveryId, channelId) {
  getDb().prepare("DELETE FROM radar_deliveries WHERE discovery_id=? AND channel_id=?").run(discoveryId, channelId);
}
function delivery(discoveryId, channelId) {
  getDb().prepare(`INSERT INTO radar_deliveries(discovery_id,channel_id,token,started_at) VALUES(?,?,?,?)
    ON CONFLICT(discovery_id,channel_id) DO NOTHING`)
    .run(discoveryId, channelId, randomUUID(), new Date().toISOString());
  return getDb().prepare("SELECT * FROM radar_deliveries WHERE discovery_id=? AND channel_id=?").get(discoveryId, channelId);
}
function resetDeletedDelivery(discoveryId, channelId) {
  getDb().prepare(`UPDATE radar_deliveries SET message_id=NULL, delivered_hash=NULL, checked_at=NULL,
    recovery_before=NULL, token=?, started_at=? WHERE discovery_id=? AND channel_id=?`)
    .run(randomUUID(), new Date().toISOString(), discoveryId, channelId);
  return delivery(discoveryId, channelId);
}
function saveRecoveryProgress(discoveryId, channelId, before) {
  getDb().prepare("UPDATE radar_deliveries SET recovery_before=? WHERE discovery_id=? AND channel_id=?")
    .run(before, discoveryId, channelId);
}
function saveDelivery(discoveryId, channelId, messageId, contentHash, checkedAt = new Date().toISOString()) {
  getDb().prepare("UPDATE radar_deliveries SET message_id=?, delivered_hash=?, checked_at=?, recovery_before=NULL WHERE discovery_id=? AND channel_id=?")
    .run(messageId, contentHash, checkedAt, discoveryId, channelId);
}
module.exports = {
  CATEGORIES, dismissDiscovery, existingDelivery, deleteDelivery, hash, getSettings, listSettings, saveSettings, setEnabled, setDeliveryError,
  setCalendarTarget, ensureSources, addSource, sourceHealth, listSources, updateSource, getDiscovery, listDiscoveries, supportingSources,
  watchedItems, knownItems, setReviewState, ingest, saveClassification, reserveHandoff, calendarEvent, saveHandoff, delivery, saveDelivery, resetDeletedDelivery, saveRecoveryProgress,
};
