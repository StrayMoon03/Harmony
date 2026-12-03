const inbox = require('../stores/trackerWorkspaceStore');
const { signerFromPem } = require('./trackerBridgeReceipt');
const LIMITS = { requests: 12, envelopes: 4, receipts: 2, directories: 2, elapsedMs: 20000, treeEntries: 2000 };
let timer = null, running = null;
function config(env = process.env) {
  if (env.HARMONY_TRACKER_BRIDGE_ENABLED !== 'true') return null;
  const match = String(env.HARMONY_TRACKER_BRIDGE_REPO || '').match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  const token = String(env.HARMONY_TRACKER_BRIDGE_TOKEN || '').trim(), contextGuildId = String(env.HARMONY_TRACKER_CONTEXT_GUILD_ID || '').trim();
  if (!match || !token || !contextGuildId || !env.HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM) return null;
  let signer;
  try { signer = signerFromPem(env.HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM); } catch { throw new Error('Tracker receipt signing key is invalid; receiver is off.'); }
  return { owner: match[1], repo: match[2], token, contextGuildId, signer };
}
function budget(fetchImpl) {
  const started = Date.now(); let requests = 0;
  return { get requests() { return requests; }, async request(cfg, route, { method = 'GET', body, raw = false, missing = false } = {}) {
    if (requests >= LIMITS.requests || Date.now() - started >= LIMITS.elapsedMs) throw new Error('Tracker bridge work budget reached; continuation saved.');
    requests++;
    const response = await fetchImpl(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}${route}`, {
      method, headers: { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Harmony-Tracker-Bridge', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, Math.min(15000, LIMITS.elapsedMs - (Date.now() - started))))
    });
    if (missing && response.status === 404) return null;
    if (!response.ok) throw new Error(`Tracker bridge GitHub ${method} returned HTTP ${response.status}.`);
    const limit = raw ? 262144 : 1048576;
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Tracker bridge response body is unavailable.');
    const chunks = []; let size = 0;
    try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length;
      if (size > limit) { await reader.cancel(); throw new Error('Tracker bridge response exceeds safety limit; manual inspection required.'); }
      chunks.push(Buffer.from(part.value));
    } } finally { reader.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    return raw ? bytes : JSON.parse(bytes.toString('utf8'));
  } };
}
function treeEntries(value) {
  if (!Array.isArray(value?.tree) || value.truncated || value.tree.length > LIMITS.treeEntries) throw new Error('Tracker bridge tree exceeds supported bounds; manual inspection required.');
  return value.tree;
}
async function listEnvelopeFiles(cfg, work) {
  const root = treeEntries(await work.request(cfg, '/git/trees/main'));
  const entry = root.find(x => x.path === 'envelopes' && x.type === 'tree');
  if (!entry) return [];
  return treeEntries(await work.request(cfg, '/git/trees/' + entry.sha)).filter(x => x.type === 'tree' && /^[a-z0-9][a-z0-9_-]{0,95}$/.test(x.path)).sort((a,b) => a.path.localeCompare(b.path));
}
async function uploadReceipt(cfg, row, work) {
  const route = `/contents/receipts/harmony/${row.discovery_id}/${row.revision}.json`;
  const bytes = Buffer.from(row.receipt_json + '\n');
  const existing = await work.request(cfg, route, { missing: true });
  if (existing) {
    if (existing.encoding !== 'base64' || !Buffer.from(existing.content, 'base64').equals(bytes)) throw new Error('Tracker receipt destination conflict; existing receipt preserved.');
  } else {
    const result = await work.request(cfg, route, { method: 'PUT', body: { message: `Harmony acknowledgment ${row.discovery_id} revision ${row.revision}`, content: bytes.toString('base64'), branch: 'main' } });
    if (!result?.content?.sha) throw new Error('Tracker receipt upload was not acknowledged by GitHub.');
  }
  inbox.markReceiptUploaded(row);
}
async function pollOnce({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (running) return running;
  running = (async () => {
    const cfg = config(env), result = { configured: !!cfg, imported: 0, matched: 0, skipped: 0, acknowledged: 0, errors: [] };
    if (!cfg) return result;
    const work = budget(fetchImpl), receiverId = `${cfg.owner}/${cfg.repo}:${cfg.contextGuildId}`;
    let receiptAttempts = 0;
    const error = e => result.errors.push(e instanceof SyntaxError ? 'Tracker bridge JSON was invalid.' : e.message); // Never include headers, key or response bodies.
    try {
      const repo = await work.request(cfg, '');
      if (repo.private !== true) throw new Error('Tracker bridge must be a private repository.');
      // Pending receipts survive crashes/restarts and are retried independently
      // of envelope processing. Upload failure cannot re-publish a calendar.
      for (const row of inbox.pendingReceipts(cfg.contextGuildId, LIMITS.receipts)) {
        receiptAttempts++;
        try { await uploadReceipt(cfg, row, work); result.acknowledged++; } catch (e) { error(e); } finally { inbox.markReceiptAttempt(row); }
      }
      const directories = await listEnvelopeFiles(cfg, work);
      let cursor = inbox.pollCursor(receiverId), inspected = 0;
      for (let n = 0; n < LIMITS.directories && directories.length && inspected < LIMITS.envelopes; n++) {
        let directory = cursor && !cursor.complete ? directories.find(d => d.path === cursor.directory) : null;
        directory ||= directories.find(d => d.path > (cursor?.directory || '')) || directories[0];
        const after = cursor?.directory === directory.path && !cursor.complete ? cursor.after : '';
        const revisions = treeEntries(await work.request(cfg, '/git/trees/' + directory.sha))
          .filter(x => x.type === 'blob' && /^[1-9]\d*\.json$/.test(x.path) && Number(x.path.slice(0, -5)) > Number(after ? after.slice(0, -5) : 0)).sort((a,b) => Number(a.path.slice(0, -5)) - Number(b.path.slice(0, -5)));
        if (!revisions.length) { cursor = { directory: directory.path, complete: true }; inbox.savePollCursor(receiverId, cursor); continue; }
        for (const file of revisions) {
          if (inspected >= LIMITS.envelopes) break;
          try {
            // Read immutable blob bytes, not a mutable contents path after listing.
            const raw = await work.request(cfg, '/git/blobs/' + file.sha, { raw: true });
            const e = JSON.parse(raw.toString('utf8'));
            if (e.discovery_id !== directory.path || e.revision !== Number(file.path.slice(0, -5))) throw new Error('Tracker envelope path/identity mismatch.');
            if (e.synthetic || e.research_state !== 'ready_for_import') result.skipped++;
            else {
              const saved = inbox.importApprovedRaw(cfg.contextGuildId, raw, { signReceipt: cfg.signer.signReceipt });
              result[saved.outcome === 'matched' ? 'matched' : 'imported']++;
            }
          } catch (e) { if (e.message.includes('work budget reached')) throw e; result.skipped++; error(e); }
          inspected++;
          cursor = { directory: directory.path, after: file.path, complete: file === revisions.at(-1) };
          inbox.savePollCursor(receiverId, cursor);
        }
      }
      // Newly persisted receipts use the same bounded return path this cycle if
      // quota remains. Older failures retain pending state for the next cycle.
      for (const row of inbox.pendingReceipts(cfg.contextGuildId, LIMITS.receipts - receiptAttempts)) {
        receiptAttempts++;
        try { await uploadReceipt(cfg, row, work); result.acknowledged++; } catch (e) { error(e); } finally { inbox.markReceiptAttempt(row); }
      }
    } catch (e) { error(e); }
    result.requests = work.requests;
    return result;
  })();
  try { return await running; } finally { running = null; }
}
function startTrackerBridgeReceiver({ intervalMs = 5 * 60 * 1000 } = {}) {
  if (timer) return;
  let cfg;
  try { cfg = config(); } catch (e) { console.error(e.message); return; }
  if (!cfg) { console.log('Tracker bridge receiver is disabled or not fully configured; automatic imports are off.'); return; }
  console.log('Tracker receipt public-key SHA-256:', cfg.signer.fingerprint);
  const run = () => pollOnce().then(r => { if (r.errors.length) console.error('Tracker bridge:', r.errors.join(' ')); }).catch(() => console.error('Tracker bridge poll failed.'));
  run(); timer = setInterval(run, intervalMs); timer.unref?.();
}
module.exports = { config, pollOnce, startTrackerBridgeReceiver, listEnvelopeFiles, LIMITS };
