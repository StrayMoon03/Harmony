const { createHash } = require("node:crypto");
const { getDb } = require("../db/sqlite");

function canonicalEnvelope(envelope) {
  return JSON.stringify(envelope);
}

function sha256(envelope) {
  return createHash("sha256").update(canonicalEnvelope(envelope)).digest("hex");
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

function importApproved(contextGuildId, envelope) {
  validateReadyEnvelope(envelope);
  const db = getDb(), now = new Date().toISOString(), hash = sha256(envelope);
  const existing = db.prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id = ? AND discovery_id = ?").get(contextGuildId, envelope.discovery_id);
  if (existing) {
    if (envelope.revision < existing.revision) return { outcome: "stale", record: existing };
    if (envelope.revision === existing.revision) {
      if (existing.envelope_sha256 !== hash) throw new Error("Tracker envelope conflict: same discovery revision has different content.");
      return { outcome: "matched", record: existing };
    }
    if (existing.status === "published") throw new Error("A newer Tracker revision cannot silently replace an event that was already published.");
    db.prepare(`UPDATE tracker_workspace_inbox SET revision=?, envelope_sha256=?, tracker_page_id=?, status=?, event_json=?, envelope_json=?, updated_at=?
      WHERE context_guild_id=? AND discovery_id=?`).run(envelope.revision, hash, envelope.tracker_page_id, envelope.event.status === "cancelled" ? "cancelled" : "waiting", JSON.stringify(envelope.event), canonicalEnvelope(envelope), now, contextGuildId, envelope.discovery_id);
    return { outcome: "imported", record: get(contextGuildId, envelope.discovery_id) };
  }
  db.prepare(`INSERT INTO tracker_workspace_inbox
    (context_guild_id, discovery_id, revision, envelope_sha256, tracker_page_id, status, event_json, envelope_json, imported_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(contextGuildId, envelope.discovery_id, envelope.revision, hash, envelope.tracker_page_id, envelope.event.status === "cancelled" ? "cancelled" : "waiting", JSON.stringify(envelope.event), canonicalEnvelope(envelope), now, now);
  return { outcome: "imported", record: get(contextGuildId, envelope.discovery_id) };
}

function get(contextGuildId, discoveryId) {
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND discovery_id=?").get(contextGuildId, discoveryId) || null;
}
function waiting(contextGuildId) {
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND status='waiting' ORDER BY updated_at DESC").all(contextGuildId);
}
function waitingCount(contextGuildId) { return waiting(contextGuildId).length; }

module.exports = { importApproved, get, waiting, waitingCount, sha256, validateReadyEnvelope };
