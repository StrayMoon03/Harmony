const inbox = require("../stores/trackerWorkspaceStore");

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
let timer = null;
let running = null;

function config(env = process.env) {
  const repo = String(env.HARMONY_TRACKER_BRIDGE_REPO || "").trim();
  const token = String(env.HARMONY_TRACKER_BRIDGE_TOKEN || "").trim();
  const contextGuildId = String(env.HARMONY_TRACKER_CONTEXT_GUILD_ID || "").trim();
  const match = repo.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match || !token || !contextGuildId) return null;
  return { owner: match[1], repo: match[2], token, contextGuildId };
}

async function githubJson(cfg, path) {
  const response = await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cfg.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Harmony-Tracker-Bridge",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Tracker bridge GitHub read returned HTTP ${response.status}.`);
  return response.json();
}

async function githubRaw(cfg, path) {
  const response = await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${path}`, {
    headers: {
      Accept: "application/vnd.github.raw+json",
      Authorization: `Bearer ${cfg.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Harmony-Tracker-Bridge",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Tracker bridge envelope read returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

async function listEnvelopeFiles(cfg) {
  const discoveries = await githubJson(cfg, "/contents/envelopes");
  const files = [];
  for (const discovery of Array.isArray(discoveries) ? discoveries.slice(0, 250) : []) {
    if (discovery.type !== "dir") continue;
    const revisions = await githubJson(cfg, `/contents/envelopes/${encodeURIComponent(discovery.name)}`);
    for (const revision of Array.isArray(revisions) ? revisions : []) {
      if (revision.type === "file" && /^\d+\.json$/.test(revision.name)) files.push(revision.path);
    }
  }
  return files;
}

async function pollOnce() {
  if (running) return running;
  running = (async () => {
    const cfg = config();
    if (!cfg) return { configured: false, imported: 0, matched: 0, skipped: 0 };
    let imported = 0, matched = 0, skipped = 0;
    for (const path of await listEnvelopeFiles(cfg)) {
      const raw = await githubRaw(cfg, path);
      let envelope;
      try { envelope = JSON.parse(raw.toString("utf8")); } catch { skipped++; continue; }
      // Synthetic probes and unfinished research are intentionally invisible to production Harmony.
      if (envelope.synthetic || envelope.research_state !== "ready_for_import") { skipped++; continue; }
      try {
        const result = inbox.importApprovedRaw(cfg.contextGuildId, raw);
        if (result.outcome === "matched" || result.outcome === "stale") matched++;
        else imported++;
      } catch (error) {
        // A malformed/unapproved/conflicting envelope never blocks unrelated deliveries.
        console.error("Tracker bridge envelope rejected:", path, error instanceof Error ? error.message : String(error));
        skipped++;
      }
    }
    return { configured: true, imported, matched, skipped };
  })();
  try { return await running; } finally { running = null; }
}

function startTrackerBridgeReceiver({ intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  if (timer) return;
  if (!config()) {
    console.log("Tracker bridge receiver is not configured; automatic imports are off.");
    return;
  }
  pollOnce().catch(error => console.error("Tracker bridge initial poll failed:", error instanceof Error ? error.message : String(error)));
  timer = setInterval(() => {
    pollOnce().catch(error => console.error("Tracker bridge poll failed:", error instanceof Error ? error.message : String(error)));
  }, intervalMs);
  timer.unref?.();
}

module.exports = { config, pollOnce, startTrackerBridgeReceiver, listEnvelopeFiles };
