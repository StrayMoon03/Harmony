const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

process.env.HARMONY_DB_PATH = path.join(os.tmpdir(), "harmony-tracker-inbox-" + process.pid + ".sqlite");
const { getDb, closeDb } = require("../src/db/sqlite");
const inbox = require("../src/stores/trackerWorkspaceStore");
const owner = require("../src/services/ownerCalendarService");

function envelope(overrides = {}) {
  const base = {
    schema_version: "1.0", record_type: "discovery_envelope", discovery_id: "tracker-event-1", revision: 1,
    synthetic: false, origin: "youtiful_stay_tracker", created_at: "2026-12-02T12:00:00Z",
    tracker_page_id: "page_034850c677ec8191961cb762c9557c94", research_state: "ready_for_import",
    event: {
      title: "Official livestream", type: "livestream", members: ["Stray Kids"],
      identity: { key: "official:1", basis: "source_item", publisher: "JYPE", source_item_id: "1", programme: null, occurrence_date: null },
      original_timing: { date: "2026-12-20", start_time: "20:00", end_date: null, end_time: null, timezone: "Asia/Seoul" },
      eastern_timing: { timezone: "America/New_York", starts_at: "2026-12-20T06:00:00-05:00", ends_at: null, derived_from_revision: 1 },
      viewing: { platform: "YouTube", instructions: null, links: ["https://example.com/watch"], geographic_restrictions: null, membership_restrictions: null, appearance: "live" },
      status: "confirmed", replay: { availability: "unknown", url: null, expires_at: null }
    },
    evidence: [], verification: { status: "verified", checked_at: "2026-12-02T12:00:00Z", unknowns: [] },
    community: { watch_party_suitability: "suitable", recommendation: null },
    change: { kind: "initial", supersedes_revision: null, description: null },
    owner_input: { source_url: null, copied_announcement: null, attachment_reference: null, attachment_transfer: "none" }
  };
  return { ...base, ...overrides, event: { ...base.event, ...(overrides.event || {}) } };
}

test.after(() => { closeDb(); try { fs.unlinkSync(process.env.HARMONY_DB_PATH); } catch {} });

test("approved Tracker import waits in workspace and creates no calendar event", () => {
  const result = inbox.importApproved("harmony", envelope());
  assert.equal(result.outcome, "imported");
  assert.equal(inbox.waitingCount("harmony"), 1);
  assert.equal(getDb().prepare("SELECT COUNT(*) n FROM scheduled_events").get().n, 0);
  const body = owner.workspaceHome("harmony", "youtiful", { now: new Date("2026-12-02T12:00:00Z") });
  assert.match(body.embeds[0].toJSON().description, /TRACKER APPROVALS WAITING · 1/);
  assert.match(body.embeds[0].toJSON().description, /Nothing here is published automatically/);
});

test("same revision is idempotent and conflicting same revision is rejected", () => {
  assert.equal(inbox.importApproved("harmony", envelope()).outcome, "matched");
  assert.throws(() => inbox.importApproved("harmony", envelope({ event: { title: "Changed without revision" } })), /conflict/);
  assert.equal(inbox.waitingCount("harmony"), 1);
});

test("new revision updates the same workspace record instead of duplicating it", () => {
  const changed = envelope({ revision: 2, event: { title: "Official livestream — updated" }, change: { kind: "correction", supersedes_revision: 1, description: "Title corrected" } });
  assert.equal(inbox.importApproved("harmony", changed).outcome, "imported");
  assert.equal(inbox.get("harmony", "tracker-event-1").revision, 2);
  assert.equal(JSON.parse(inbox.get("harmony", "tracker-event-1").event_json).title, "Official livestream — updated");
  assert.equal(inbox.waitingCount("harmony"), 1);
});

test("unapproved, unverified and synthetic envelopes never enter workspace", () => {
  assert.throws(() => inbox.importApproved("harmony", envelope({ research_state: "needs_verification", discovery_id: "bad-1" })), /not approved/);
  assert.throws(() => inbox.importApproved("harmony", envelope({ verification: { status: "needs_verification", checked_at: null, unknowns: ["time"] }, discovery_id: "bad-2" })), /needs verification/);
  assert.throws(() => inbox.importApproved("harmony", envelope({ synthetic: true, discovery_id: "bad-3" })), /Synthetic/);
});


test("workspace exposes waiting Tracker event as a selectable approval, not a calendar event", () => {
  const body = owner.workspaceHome("harmony", "youtiful", { now: new Date("2026-12-02T12:00:00Z") });
  const rows = body.components.map(row => row.toJSON());
  const tracker = rows.flatMap(row => row.components || []).find(component => component.custom_id === "harmony-manager:owner:tracker:youtiful");
  assert.ok(tracker);
  assert.equal(tracker.options[0].value, "tracker-event-1");
  assert.match(tracker.options[0].label, /updated/);
  assert.equal(getDb().prepare("SELECT COUNT(*) n FROM scheduled_events").get().n, 0);
});


test("raw import binds SHA-256 to exact received bytes", () => {
  const exact = JSON.stringify(envelope({ discovery_id: "raw-1" }), null, 2) + "\n";
  const result = inbox.importApprovedRaw("harmony", exact);
  const expected = require("node:crypto").createHash("sha256").update(Buffer.from(exact, "utf8")).digest("hex");
  assert.equal(result.record.envelope_sha256, expected);
  assert.equal(result.record.envelope_json, exact);
});

test("published Tracker identity reopens on a newer revision instead of duplicating", () => {
  inbox.importApproved("harmony", envelope({ discovery_id: "revision-after-publish" }));
  inbox.markPublished("harmony", "revision-after-publish", 42);
  const revised = envelope({ discovery_id: "revision-after-publish", revision: 2,
    event: { title: "Official livestream — rescheduled" },
    change: { kind: "reschedule", supersedes_revision: 1, description: "Official schedule changed" } });
  const result = inbox.importApproved("harmony", revised);
  assert.equal(result.outcome, "imported");
  assert.equal(result.record.status, "waiting");
  assert.equal(result.record.calendar_event_id, 42);
  assert.equal(inbox.waiting("harmony").filter(row => row.discovery_id === "revision-after-publish").length, 1);
});
