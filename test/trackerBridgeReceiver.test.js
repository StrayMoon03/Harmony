const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

process.env.HARMONY_DB_PATH = path.join(os.tmpdir(), "harmony-tracker-receiver-" + process.pid + ".sqlite");
process.env.HARMONY_TRACKER_BRIDGE_REPO = "owner/private-bridge";
process.env.HARMONY_TRACKER_BRIDGE_TOKEN = "test-token";
process.env.HARMONY_TRACKER_CONTEXT_GUILD_ID = "harmony";
const inbox = require("../src/stores/trackerWorkspaceStore");
const receiver = require("../src/services/trackerBridgeReceiver");
const { closeDb } = require("../src/db/sqlite");

function approved() {
  return {
    schema_version:"1.0", record_type:"discovery_envelope", discovery_id:"receiver-1", revision:1,
    synthetic:false, origin:"youtiful_stay_tracker", tracker_page_id:"page-test", research_state:"ready_for_import",
    event:{ title:"Receiver event", status:"confirmed", original_timing:{date:"2026-12-20",start_time:"20:00",timezone:"Asia/Seoul"} },
    verification:{status:"verified"}
  };
}

test.after(() => { closeDb(); try { fs.unlinkSync(process.env.HARMONY_DB_PATH); } catch {} });

test("receiver imports exact approved bytes and repeat poll matches without duplicate", async () => {
  const raw = JSON.stringify(approved(), null, 2) + "\n";
  const oldFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/contents/envelopes")) return new Response(JSON.stringify([{type:"dir",name:"receiver-1"}]), {status:200});
    if (u.endsWith("/contents/envelopes/receiver-1")) return new Response(JSON.stringify([{type:"file",name:"1.json",path:"envelopes/receiver-1/1.json"}]), {status:200});
    if (u.endsWith("/contents/envelopes/receiver-1/1.json")) return new Response(Buffer.from(raw), {status:200});
    return new Response("missing", {status:404});
  };
  try {
    const first = await receiver.pollOnce();
    assert.equal(first.imported, 1);
    assert.equal(inbox.get("harmony","receiver-1").envelope_json, raw);
    const second = await receiver.pollOnce();
    assert.equal(second.matched, 1);
    assert.equal(inbox.waiting("harmony").filter(r => r.discovery_id === "receiver-1").length, 1);
  } finally { global.fetch = oldFetch; }
});

test("receiver skips synthetic and unfinished envelopes", async () => {
  const synthetic = {...approved(), discovery_id:"probe", synthetic:true, research_state:"needs_verification"};
  const raw = JSON.stringify(synthetic);
  const oldFetch = global.fetch;
  global.fetch = async (url) => {
    const u=String(url);
    if (u.endsWith("/contents/envelopes")) return new Response(JSON.stringify([{type:"dir",name:"probe"}]),{status:200});
    if (u.endsWith("/contents/envelopes/probe")) return new Response(JSON.stringify([{type:"file",name:"1.json",path:"envelopes/probe/1.json"}]),{status:200});
    return new Response(raw,{status:200});
  };
  try {
    const result=await receiver.pollOnce();
    assert.equal(result.skipped,1);
    assert.equal(inbox.get("harmony","probe"),null);
  } finally { global.fetch=oldFetch; }
});
