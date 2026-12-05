const { createHash } = require("node:crypto");
const { getDb } = require("../db/sqlite");
const sha256Raw = raw => createHash("sha256").update(Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8")).digest("hex");
const isCancellation = envelope => envelope.event?.status === "cancelled" || envelope.change?.kind === "cancellation";
function transaction(work) {
  const db = getDb(); db.exec("BEGIN IMMEDIATE");
  try { const result = work(db); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
function validateReadyEnvelope(e, {allowVisualTracker=false}={}) {
  if (e?.publication_authority && (!allowVisualTracker || e.publication_authority!=='visual_tracker_owner')) throw new Error('Reserved website publication authority cannot be supplied by an outbox producer.');
  if (!e || e.schema_version !== "1.0" || e.record_type !== "discovery_envelope") throw new Error("Unsupported Tracker envelope.");
  if (e.synthetic !== false) throw new Error("Synthetic Tracker envelopes cannot enter the production Owner Event Workspace.");
  if (!["youtiful_stay_tracker", "owner_submission"].includes(e.origin)) throw new Error("Only Tracker-approved or owner-submitted envelopes can enter the Owner Event Workspace.");
  if (e.research_state !== "ready_for_import") throw new Error("Tracker event is not approved for Harmony yet.");
  if (typeof e.discovery_id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(e.discovery_id) || !Number.isSafeInteger(e.revision) || e.revision < 1) throw new Error("Tracker event identity is incomplete.");
  if (!e.tracker_page_id || (!isCancellation(e) && (!e.event?.title || !require('../services/radarCalendarPrefill').validDate(e.event?.original_timing?.date)))) throw new Error("Approved Tracker event needs a title and event date.");
  if (!["verified", "partially_verified"].includes(e.verification?.status)) throw new Error("Tracker event still needs verification.");
}
function get(contextGuildId, discoveryId) {
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND discovery_id=?").get(contextGuildId, discoveryId) || null;
}
function receipt(context, id, revision) {
  return getDb().prepare("SELECT * FROM tracker_bridge_receipts WHERE context_guild_id=? AND discovery_id=? AND revision=?").get(context, id, revision) || null;
}
function importApprovedRaw(context, rawEnvelope, { signReceipt, allowVisualTracker=false } = {}) {
  const raw = Buffer.isBuffer(rawEnvelope) ? rawEnvelope : Buffer.from(rawEnvelope, "utf8");
  if (raw.length > 262144) throw new Error("Tracker envelope exceeds 256 KiB.");
  const e = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)), hash = sha256Raw(raw);
  validateReadyEnvelope(e,{allowVisualTracker});
  return transaction(db => {
    let saved = receipt(context, e.discovery_id, e.revision);
    if (saved && saved.envelope_sha256 !== hash) throw new Error("Tracker envelope conflict: same discovery revision has different content.");
    const existing = get(context, e.discovery_id), now = new Date().toISOString();
    let outcome;
    if (saved) outcome = "matched";
    else {
      if (existing && e.revision < existing.revision) throw new Error("Unrecorded stale Tracker revision cannot be acknowledged safely.");
      if (existing && e.revision === existing.revision) {
        if (existing.envelope_sha256 !== hash) throw new Error("Tracker envelope conflict: same discovery revision has different content.");
        outcome = "matched";
      } else if (existing) {
        db.prepare(`UPDATE tracker_workspace_inbox SET revision=?,envelope_sha256=?,tracker_page_id=?,status='waiting',event_json=?,envelope_json=?,updated_at=?
          WHERE context_guild_id=? AND discovery_id=?`).run(e.revision, hash, e.tracker_page_id, JSON.stringify(e.event), raw.toString("utf8"), now, context, e.discovery_id);
        outcome = "imported";
      } else {
        db.prepare(`INSERT INTO tracker_workspace_inbox(context_guild_id,discovery_id,revision,envelope_sha256,tracker_page_id,status,event_json,envelope_json,imported_at,updated_at)
          VALUES(?,?,?,?,?,'waiting',?,?,?,?)`).run(context, e.discovery_id, e.revision, hash, e.tracker_page_id, JSON.stringify(e.event), raw.toString("utf8"), now, now);
        outcome = "imported";
      }
      db.prepare("INSERT INTO tracker_bridge_receipts(context_guild_id,discovery_id,revision,envelope_sha256,outcome,processed_at) VALUES(?,?,?,?,?,?)")
        .run(context, e.discovery_id, e.revision, hash, outcome, now);
      saved = receipt(context, e.discovery_id, e.revision);
    }
    if (!saved.receipt_json && signReceipt) {
      const signed = signReceipt(saved); // Same transaction as genuine inbox processing.
      db.prepare("UPDATE tracker_bridge_receipts SET receipt_json=? WHERE context_guild_id=? AND discovery_id=? AND revision=?")
        .run(JSON.stringify(signed), context, e.discovery_id, e.revision);
      saved = receipt(context, e.discovery_id, e.revision);
    }
    return { outcome, record: get(context, e.discovery_id), receipt: saved };
  });
}
function waiting(context) {
  // 'cancelled' rows from the initial PR meant incoming cancellations, not an
  // owner decision. Keep them visible; explicit owner resolution uses published.
  return getDb().prepare("SELECT * FROM tracker_workspace_inbox WHERE context_guild_id=? AND status IN ('waiting','cancelled') AND COALESCE(json_extract(envelope_json,'$.publication_authority'),'')!='visual_tracker_owner' ORDER BY updated_at DESC").all(context);
}
function markPublished(context, id, eventId, revision = null) {
  const row = get(context, id);
  if (!row || (revision !== null && row.revision !== revision)) throw new Error("Tracker revision changed. Reopen it before saving.");
  if (row.status === 'published' && row.calendar_event_id === eventId) return row;
  const info = getDb().prepare("UPDATE tracker_workspace_inbox SET status='published',calendar_event_id=?,updated_at=? WHERE context_guild_id=? AND discovery_id=? AND status IN ('waiting','cancelled') AND revision=?")
    .run(eventId, new Date().toISOString(), context, id, row.revision);
  if (!info.changes) throw new Error("Tracker approval is no longer waiting.");
  return get(context, id);
}
function linkedEvent(row) {
  return row?.calendar_event_id ? getDb().prepare("SELECT e.*, (SELECT COUNT(*) FROM scheduled_announcements a WHERE a.event_id=e.id) AS announcement_count FROM scheduled_events e WHERE e.id=?").get(row.calendar_event_id) || null : null;
}
function pendingReceipts(context, limit = 2) {
  return getDb().prepare("SELECT rowid AS delivery_sequence,* FROM tracker_bridge_receipts WHERE context_guild_id=? AND receipt_json IS NOT NULL AND uploaded_at IS NULL ORDER BY CASE WHEN rowid>? THEN 0 ELSE 1 END,rowid LIMIT ?").all(context, pollCursor('receipts:' + context)?.last || 0, limit);
}
function markReceiptUploaded(row) {
  getDb().prepare("UPDATE tracker_bridge_receipts SET uploaded_at=? WHERE context_guild_id=? AND discovery_id=? AND revision=? AND envelope_sha256=?")
    .run(new Date().toISOString(), row.context_guild_id, row.discovery_id, row.revision, row.envelope_sha256);
}
function pollCursor(id) { return JSON.parse(getDb().prepare("SELECT cursor_json FROM tracker_bridge_poll_state WHERE receiver_id=?").get(id)?.cursor_json || 'null'); }
function savePollCursor(id, value) { getDb().prepare("INSERT INTO tracker_bridge_poll_state VALUES(?,?) ON CONFLICT(receiver_id) DO UPDATE SET cursor_json=excluded.cursor_json").run(id, JSON.stringify(value)); }
module.exports = { importApproved: (context, e) => importApprovedRaw(context, JSON.stringify(e)), importApprovedRaw, get, waiting,
  waitingCount: context => waiting(context).length, markPublished, sha256Raw, validateReadyEnvelope, isCancellation, linkedEvent,
  transaction, receipt, pendingReceipts, markReceiptUploaded, pollCursor, savePollCursor,
  markReceiptAttempt: row => savePollCursor('receipts:' + row.context_guild_id, { last: row.delivery_sequence }) };
