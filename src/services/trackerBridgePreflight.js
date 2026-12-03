// Receiver-only, one-shot diagnostics. This module never starts the receiver,
// changes configuration, imports an envelope, or calls a calendar/Discord write.
const { createHash } = require('node:crypto');
const { config } = require('./trackerBridgeReceiver');
const calendar = require('../stores/eventSchedulerStore');
const EXPECTED = Object.freeze({ repo: 'StrayMoon03/youtiful-stay-event-bridge', repoId: 1479022383,
  guildId: '1523195553662636072', guildName: 'Harmony',
  fingerprint: '338e9d07187ef594729b053a4797890c5ce7ba6981418273e3dbe5120bad8b90' });
const REQUIRED = ['HARMONY_TRACKER_BRIDGE_REPO', 'HARMONY_TRACKER_BRIDGE_TOKEN',
  'HARMONY_TRACKER_CONTEXT_GUILD_ID', 'HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM'];
const BOUNDS = Object.freeze({ requests: 3, responseBytes: 65536, totalMs: 45000, requestMs: 10000 });
let running = null, lastResult = null;
const safeFailures = new WeakMap();
function failure(code) { const error = new Error('Tracker preflight check failed.'); safeFailures.set(error, code); return error; }
function createPreflight({ getConfig = config, getWorkspace = calendar.getOwnerWorkspace,
  fetchImpl = (...args) => globalThis.fetch(...args), expected = EXPECTED, bounds = BOUNDS } = {}) {
  return async function run(client, env = process.env) {
    const result = { status: 'FAIL', receiver_enabled: env.HARMONY_TRACKER_BRIDGE_ENABLED === 'true',
      checks: {}, calendar_actions_performed: false, discord_writes: false, github_ref_changes: false };
    let stage = 'configuration', requests = 0, expired = false;
    const deadline = Date.now() + bounds.totalMs;
    async function limited(work) {
      const remaining = deadline - Date.now();
      if (expired || remaining <= 0) throw failure('TIME_BUDGET_EXCEEDED');
      let timer;
      try {
        return await Promise.race([Promise.resolve().then(work), new Promise((_, reject) => {
          timer = setTimeout(() => { expired = true; reject(failure('TIME_BUDGET_EXCEEDED')); }, remaining);
        })]);
      } finally { clearTimeout(timer); }
    }
    try {
      // Presence alone is not a pass. No secret value is included in results.
      if (env.HARMONY_TRACKER_BRIDGE_ENABLED !== 'false') {
        result.status = 'SKIPPED'; result.reason = 'RECEIVER_MUST_BE_DISABLED'; return result;
      }
      const missing = REQUIRED.filter(name => typeof env[name] !== 'string' || !env[name].trim());
      if (missing.length) { result.status = 'SKIPPED'; result.reason = 'INCOMPLETE_CONFIGURATION'; result.missing = missing; return result; }
      let cfg;
      try { cfg = getConfig({ ...env, HARMONY_TRACKER_BRIDGE_ENABLED: 'true' }); }
      catch { throw failure('INVALID_SIGNING_CONFIGURATION'); }
      if (!cfg || cfg.owner + '/' + cfg.repo !== expected.repo || cfg.contextGuildId !== expected.guildId) throw failure('WRONG_REPOSITORY_OR_CONTEXT');
      result.checks.configuration_complete = true;
      // config() parses an Ed25519 PRIVATE key; it does not start any worker.
      stage = 'signing_key';
      result.signing_fingerprint = cfg.signer.fingerprint;
      if (cfg.signer.fingerprint !== expected.fingerprint) throw failure('SIGNING_FINGERPRINT_MISMATCH');
      result.checks.signing_key = true;
      stage = 'guild';
      const guild = await limited(() => client.guilds.fetch(cfg.contextGuildId));
      if (guild?.id !== expected.guildId || guild.name !== expected.guildName) throw failure('WRONG_GUILD');
      result.context_guild_id = guild.id;
      result.checks.context_guild = true;
      stage = 'workspace';
      const saved = getWorkspace(guild.id);
      if (!saved?.owner_workspace_channel_id || !saved?.owner_workspace_message_id) throw failure('WORKSPACE_NOT_CONFIGURED');
      const channel = await limited(() => guild.channels.fetch(saved.owner_workspace_channel_id));
      if (channel?.guildId !== guild.id || !channel.isTextBased?.() || !channel.messages?.fetch) throw failure('WORKSPACE_CHANNEL_MISMATCH');
      const message = await limited(() => channel.messages.fetch({ message: saved.owner_workspace_message_id, force: true }));
      if (message?.id !== saved.owner_workspace_message_id || message.author?.id !== client.user?.id ||
          !message.embeds?.some(embed => /OWNER EVENT WORKSPACE/i.test(embed.title || ''))) throw failure('WORKSPACE_MESSAGE_MISMATCH');
      result.checks.saved_workspace = true;
      async function github(route, body) {
        if (++requests > bounds.requests) throw failure('REQUEST_BUDGET_EXCEEDED');
        return limited(async () => {
          const response = await fetchImpl('https://api.github.com/repos/' + expected.repo + route, {
            method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(Math.max(1, Math.min(bounds.requestMs, deadline - Date.now()))),
            headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Harmony-Tracker-Preflight',
              ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
          if (!response.ok) { result.http_status = response.status; throw failure('GITHUB_REQUEST_REJECTED'); }
          const reader = response.body?.getReader();
          if (!reader) throw failure('GITHUB_BODY_UNAVAILABLE');
          const chunks = []; let bytes = 0;
          try {
            while (true) { const part = await reader.read(); if (part.done) break;
              bytes += part.value.length;
              if (bytes > bounds.responseBytes) { await reader.cancel(); throw failure('GITHUB_RESPONSE_TOO_LARGE'); }
              chunks.push(Buffer.from(part.value));
            }
          } finally { reader.releaseLock(); }
          try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { throw failure('GITHUB_INVALID_JSON'); }
        });
      }
      stage = 'repository_read';
      const repo = await github('');
      if (repo.private !== true || Number(repo.id) !== expected.repoId) throw failure('WRONG_OR_PUBLIC_REPOSITORY');
      result.checks.token_authentication = true;
      result.checks.private_repository = true;
      stage = 'contents_read';
      const file = await github('/contents/docs/harmony-receiver-public-key.pem?ref=main');
      if (file.encoding !== 'base64' || typeof file.content !== 'string') throw failure('PUBLIC_KEY_FILE_INVALID');
      const bytes = Buffer.from(file.content, 'base64');
      const digest = createHash('sha256').update(bytes).digest('hex');
      const blobSha = createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), bytes])).digest('hex');
      if (digest !== expected.fingerprint || bytes.toString('utf8') !== cfg.signer.publicKey || file.sha !== blobSha) throw failure('PUBLISHED_KEY_MISMATCH');
      result.checks.contents_read = true;
      stage = 'contents_write';
      // Real permission check: re-submit only the SAME ALREADY-EXISTING public
      // key blob. Content addressing returns the existing object; no ref, file,
      // commit, receipt, envelope or Tracker status is changed.
      const blob = await github('/git/blobs', { content: bytes.toString('base64'), encoding: 'base64' });
      if (blob.sha !== blobSha) throw failure('CONTENTS_WRITE_NOT_CONFIRMED');
      result.checks.contents_write = true;
      result.status = 'PASS';
    } catch (error) {
      // Neither provider/Discord error bodies nor exception messages are logged:
      // they may contain user content or credentials supplied by a failed adapter.
      result.failed_stage = stage;
      result.reason = safeFailures.get(error) || 'PREFLIGHT_REQUEST_FAILED';
    }
    result.requests = requests;
    return result;
  };
}
const preflight = createPreflight();
async function runTrackerBridgePreflight(client) {
  if (running) return running;
  running = preflight(client).then(result => { lastResult = result; return result; });
  try { return await running; } finally { running = null; }
}
function startTrackerBridgePreflight(client) {
  // Nonblocking: a diagnostic outage cannot prevent Harmony's normal startup.
  return runTrackerBridgePreflight(client).then(result => {
    console.log('[tracker-bridge-preflight]', JSON.stringify(result)); return result;
  }).catch(() => {
    const result = { status: 'FAIL', reason: 'PREFLIGHT_INTERNAL_ERROR' };
    console.error('[tracker-bridge-preflight]', JSON.stringify(result)); return result;
  });
}
module.exports = { createPreflight, runTrackerBridgePreflight, startTrackerBridgePreflight,
  getTrackerBridgePreflightStatus: () => lastResult ? structuredClone(lastResult) : null, EXPECTED, BOUNDS };
