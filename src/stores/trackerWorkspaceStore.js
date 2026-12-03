const { createHash } = require("node:crypto");
const { getDb } = require("../db/sqlite");

function canonicalEnvelope(envelope) {
  return JSON.stringify(envelope);
}

function sha256Raw(rawEnvelope) {
  return createHash("sha256").update(Buffer.isBuffer(rawEnvelope) ? rawEnvelope : Buffer.from(rawEnvelope, "utf8")).digest("hex");
}

function parseRawEnvelope(rawEnvelope) {
  const raw = Buffer.isBuffer(rawEnvelope) ? rawEnvelope.toString("utf8") : String(rawEnvelope);
  return { raw, envelope: JSON.parse(raw), hash: sha256Raw(raw) };
}

function validateReadyEnvelope(envelope) {
  if (!envelope || envelope.schema_version !== "1.0" || envelope.record_type !== "discovery_envelope") {
    throw new Error("Unsupported Tracker envelope.");
  }
  if (envelope.synthetic) throw new Error("Synthetic Tracker envelopes cannot enter the production Owner Event Workspace.");
  if (envelope.origin !== "youtiful_stay_tracker" && envelope.origin !== "owner_submission") {
    throw new Error("Only Tracker-approved or owner-submitted envelopes can enter the Owner Event Workspace.");
  }
  if (envelope.research_state !== "ready_for_import") throw new Error("Tracker event is not approved for Harmony yet.");
  if (!envelope.discovery_id || !Number.isInteger(envelope.revision) || envelope.revision < 1) throw new Error("Tracker event identity is incomplete.");
  if (!envelope.event?.title || !envelope.event?.original_timing?.date) throw new Error("Approved Tracker event needs a title and event date.");
  if (envelope.verification?.status === "needs_verification") throw new Error("Tracker event still needs verification.");
}

function importApprovedRaw(contextGuildId, rawEnvelope) {
  const parsed = parseRawEnvelope(rawEnvelope), envelope = parsed.envelope;
  validateReadyEnvelope(envelope);
  const db = getDb(), now = new Date().toISOString(), hash = parsed.hash;
  const existing = db.prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id = ? AND discovery_id = ?").get(contextGuildId, envelope.discovery_id);
  if (existing) {
    if (envelope.revision < existing.revision) return { outcome: "stale", record: existing };
    if (envelope.revision === existing.revision) {
      if (existing.envelope_sha256 !== hash) throw new Error("Tracker envelope conflict: same discovery revision has different content.");
      return { outcome: "matched", record: existing };
    }
    db.prepare(`UPDATE tracker_workspace_inbox SET revision=?, envelope_sha256=?, tracker_page_id=?, status=?, event_json=?, envelope_json=?, updated_at=?
      WHERE context_guild_id=? AND discovery_id=?`).run(envelope.revision, hash, envelope.tracker_page_id, envelope.event.status === "cancelled" ? "cancelled" : "waiting", JSON.stringify(envelope.event), parsed.raw, now, contextGuildId, envelope.discovery_id);
    return { outcome: "imported", record: get(contextGuildId, envelope.discovery_id) };
  }
  db.prepare(`INSERT INTO tracker_workspace_inbox
    (context_guild_id, discovery_id, revision, envelope_sha256, tracker_page_id, status, event_json, envelope_json, imported_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(contextGuildId, envelope.discovery_id, envelope.revision, hash, envelope.tracker_page_id, envelope.event.status === "cancelled" ? "cancelled" : "waiting", JSON.stringify(envelope.event), parsed.raw, now, now);
  return { outcome: "imported", record: get(contextGuildId, envelope.discovery_id) };
}

function get(contextGuildId, discoveryId) {
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND discovery_id=?").get(contextGuildId, discoveryId) || null;
}
function waiting(contextGuildId) {
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND status='waiting' ORDER BY updated_at DESC").all(contextGuildId);
}
function waitingCount(contextGuildId) { return waiting(contextGuildId).length; }

function importApproved(contextGuildId, envelope) {
  return importApprovedRaw(contextGuildId, canonicalEnvelope(envelope));
}

function markPublished(contextGuildId, discoveryId, calendarEventId) {
  const info = getDb().prepare("UPDATE tracker_workspace_inbox SET status='published', calendar_event_id=?, updated_at=? WHERE context_guild_id=? AND discovery_id=? AND status='waiting'")
    .run(calendarEventId, new Date().toISOString(), contextGuildId, discoveryId);
  if (!info.changes) throw new Error("Tracker approval is no longer waiting.");
  return get(contextGuildId, discoveryId);
}

module.exports = { importApproved, importApprovedRaw, get, waiting, waitingCount, markPublished, sha256Raw, validateReadyEnvelope };
