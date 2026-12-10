// Opt-in transport only. The existing GitHub receiver and its owner gate are untouched.
const { createPrivateKey, createHash, sign } = require('node:crypto');
const protocol = require('./visualTrackerProtocol');
const radar = require('../stores/radarStore');
const inbox = require('../stores/trackerWorkspaceStore');
const calendar = require('../stores/eventSchedulerStore');
const owner = require('./ownerCalendarService');
const { calendarPrefill } = require('./radarCalendarPrefill');
const { extractSourceTiming, easternFor, isEventStart } = require('./radarActionableTiming');
const { relevantTiming } = require('./radarContent');
const { eligibility, operatingDay } = require('./radarInboxEligibility');
const { primarySource } = require('./radarPresentation');
const NAMES = { 'sony-info': 'Sony Music Japan', 'youtube-uploads': 'Official Stray Kids YouTube', 'jype-notice':'JYPE Notice','jype-schedule':'JYPE Schedule','sony-media':'Sony Music Japan Media' };
const LABEL = 'Stray Kids Calendar — Youtiful STAY Discord';
function config(env = process.env, {preflight=false}={}) {
  if (env.HARMONY_VISUAL_TRACKER_ENABLED !== 'true' && !(preflight && env.HARMONY_VISUAL_TRACKER_PREFLIGHT_ENABLED==='true')) return null;
  const c = { environment:env.HARMONY_VISUAL_TRACKER_ENVIRONMENT || 'production', secret: env.HARMONY_VISUAL_TRACKER_SECRET, url: env.HARMONY_VISUAL_TRACKER_IMPORT_URL,
    context: env.HARMONY_TRACKER_CONTEXT_GUILD_ID, uid: env.HARMONY_VISUAL_TRACKER_OWNER_UID,
    actor: env.HARMONY_VISUAL_TRACKER_OWNER_DISCORD_ID, channel: env.HARMONY_VISUAL_TRACKER_CALENDAR_CHANNEL_ID,
    key: env.HARMONY_TRACKER_BRIDGE_SIGNING_KEY_PEM };
  if (!c.secret || c.secret.length < 32 || !c.uid || !c.key || ![c.context, c.actor, ...(preflight?[]:[c.channel])].every(x => /^\d{17,20}$/.test(x || ''))) throw new Error('visual_tracker_configuration_incomplete');
  if(!['production','test'].includes(c.environment)) throw new Error('invalid_environment');
  protocol.endpoint(c.url);
  if(!hubUrl(env))throw Error('visual_tracker_hub_url_required');
  if (createPrivateKey(c.key).asymmetricKeyType !== 'ed25519') throw new Error('invalid_signing_key');
  return c;
}
function hubManaged(guild,env=process.env){return env.HARMONY_VISUAL_TRACKER_ENABLED==='true' && env.HARMONY_TRACKER_CONTEXT_GUILD_ID===guild;}
function hubUrl(env=process.env){try{return protocol.endpoint(env.HARMONY_VISUAL_TRACKER_HUB_URL).href;}catch{return null;}}
function requireHubReview(guild,env=process.env){if(hubManaged(guild,env))throw Error('Review and approve this Radar event in the Event Hub. Discord approval is unavailable for Hub-managed discoveries.');}
function videoIdentity(source) {
  if(!source) return null;
  const {extractYouTubeId}=require('../modules/media/youtube');
  const primary=extractYouTubeId(source.canonical_url);if(primary)return 'youtube:'+primary;
  if(!/music video|teaser|making|動画|映像|뮤직비디오|メイキング/i.test(source.title || ''))return null;
  let meta;try{meta=typeof source.metadata==='string'?JSON.parse(source.metadata):source.metadata || {};}catch{return null;}
  if(Array.isArray(meta.links) && meta.links.length>100)return null;
  const ids=[...new Set((Array.isArray(meta.links)?meta.links:[]).map(extractYouTubeId).filter(Boolean))];
  return ids.length===1?'youtube:'+ids[0]:null;
}
function proposal(discovery, sources) {
  const s = primarySource(discovery, sources), identityKey=videoIdentity(s), timing = calendarPrefill(discovery, s), evidence = extractSourceTiming(s || {});
  // Use the same original-source policy as Radar cards, prefill and suggestions.
  // Album promotion is excluded; a genuine video release/premiere survives.
  const entries=relevantTiming(s || {},evidence.entries);
  const starts=entries.filter(isEventStart);
  const scheduled=starts.length>0 || Boolean(timing.date && (discovery.event_date || discovery.event_at));
  const type = /livestream|生配信|라이브/i.test(discovery.title) ? 'Livestream / Online' :
    discovery.category === 'Appearance' ? 'TV / Broadcast' : /fan[- ]?meet|ファンミーティング|팬미팅/i.test(discovery.title) ? 'Fan Event' :
    scheduled && discovery.category === 'Event' ? 'Scheduled Event' : 'Other / Informational';
  const title=String(s?.title || discovery.title);
  let status = (evidence.entries.some(e => e.kind === 'cancelled' && ['Event','Broadcast','Livestream','Appearance','Premiere','Listening party'].includes(e.subject)) || /cancell?ed|cancellation|中止|취소/i.test(title) && /event|concert|livestream|broadcast|appearance|公演|イベント|配信|공연|방송/i.test(title) && !/not cancel|cancellation policy|ticket|application|reservation|チケット|応募|신청|티켓/i.test(title)) ? 'Canceled' : evidence.entries.some(e => e.rescheduled) ? 'Rescheduled' :
    evidence.entries.some(e => e.subject === 'Replay') ? 'Replay Available' : 'Announced';
  return { identityKey, title: discovery.title, eventType: type, originalDateTime: timing.date + (timing.time ? 'T' + timing.time : ''),
    originalTimeZone: timing.timezone, status, confirmationLevel: 'Unverified Speculation', reviewState: 'Needs Review',
    sourceName: NAMES[s?.provider] || 'Official source', sourceUrl: s?.canonical_url || '', sourcePublishedDate: s?.published_at || '',
    viewingPlatform:identityKey?'YouTube':'',
    viewingUrl: identityKey?'https://www.youtube.com/watch?v='+identityKey.slice(8):'', notes: require('./radarPresentation').preview(s?.summary || '', discovery.title, 500),
    members: JSON.parse(discovery.members || '[]'), calendarEligible: Boolean(timing.date && scheduled),
    eastern: timing.time && timing.timezone ? easternFor(timing.date, timing.time, timing.timezone) : null,
    timingCandidates: entries.slice(0,12).map(e=>({...e,evidence:e.evidence.slice(0,300),evidenceTruncated:e.evidence.length>300})), timingCandidatesTruncated:entries.length>12, verification: 'Needs Verification', watchPartySuitability: 'Needs Verification',
    evidence: sources.slice(0,20).flatMap(s=>{let meta;try{meta=typeof s.metadata==='string'?JSON.parse(s.metadata):s.metadata||{};}catch{meta={};}
      const linked=(meta.linkedEvidence||[]).slice(0,4).map(e=>({provider:s.provider,authority:s.authority,url:e.url,parentUrl:e.parent,depth:e.depth,title:String(e.title||'').slice(0,200),sourceText:String(e.text||'').slice(0,1000),sourceTextTruncated:String(e.text||'').length>1000}));return [{ provider: s.provider, authority:s.authority, contentHash:s.content_hash, itemId: s.item_id, url: s.canonical_url, title: String(s.title || '').slice(0,200),sourceTitleTruncated:String(s.title || '').length>200,publishedAt: s.published_at, sourceText:String(s.summary || '').slice(0,500), sourceTextTruncated:String(s.summary || '').length>500 },...linked];}).slice(0,40) };
}
function calendarLink(d) {
  let id;try{const handoff=JSON.parse(d.handoff_result || 'null');if(handoff?.kind==='event')id=handoff.record?.id;}catch{}
  if (!id) id=require('../db/sqlite').getDb().prepare("SELECT calendar_event_id FROM tracker_workspace_inbox WHERE context_guild_id=? AND json_extract(envelope_json,'$.radar_reference.guild')=? AND json_extract(envelope_json,'$.radar_reference.id')=? AND calendar_event_id IS NOT NULL LIMIT 1").get(d.guild_id,d.guild_id,d.id)?.calendar_event_id;
  if (!id) {
    const sources=radar.supportingSources(d.id),source=primarySource(d,sources),timing=calendarPrefill(d,source);
    const target=owner.destinations(d.guild_id).find(t=>t.key==='stay');
    const instant=timing.time && timing.timezone?require('./radarActionableTiming').instantFor(timing.date,timing.time,timing.timezone):null;
    if(target && timing.date) {
      const rows=require('../db/sqlite').getDb().prepare("SELECT id,link FROM scheduled_events WHERE guild_id=? AND calendar_type='stray_kids' AND cancelled_at IS NULL AND title=? AND event_date=? AND event_at IS ? LIMIT 3").all(target.guildId,d.title,timing.date,instant);
      const urls=new Set(sources.map(s=>s.canonical_url));const same=rows.filter(r=>urls.has(r.link));if(same.length===1)id=same[0].id;
    }
  }
  if (!id) return null;
  const event=inbox.linkedEvent({calendar_event_id:id});
  return event?{eventId:id,eventHash:radar.hash(event),guildId:event.guild_id,calendarType:event.calendar_type,title:event.title,date:event.event_date,eventAt:event.event_at,timezone:event.event_timezone}:null;
}
function stateKey(guild, id) { return `visual-radar:${guild}:${id}`; }
function currentHash(guild, id) { const d = radar.getDiscovery(guild, id); return d ? radar.hash(proposal(d, radar.supportingSources(id))) : null; }
const exporting = new Map();
async function exportRadar(guild, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const c = config(env); if (!c || guild !== c.context) return;
  if (exporting.has(guild)) return exporting.get(guild);
  const job = (async () => {
    let delivered = 0;
    const all=radar.listDiscoveries(guild),cursorKey='visual-export-cursor:'+guild,last=inbox.pollCursor(cursorKey)?.last;
    const next=(all.findIndex(d=>d.id===last)+1)%Math.max(1,all.length);
    for (const d of [...all.slice(next),...all.slice(0,next)]) {
      const existingState=inbox.pollCursor(stateKey(guild,d.id));
      const decision=eligibility(d,radar.supportingSources(d.id),{now});
      const sourceEligibility={visible:decision.visible,reason:decision.reason},eligibilityHash=radar.hash(sourceEligibility);
      if (!decision.visible && !existingState) continue;
      const link=calendarLink(d),linkHash=radar.hash(link);
      const event = proposal(d, radar.supportingSources(d.id)), sourceHash = radar.hash(event), key = stateKey(guild, d.id);
      let state = inbox.pollCursor(key);
      if (state?.sourceHash === sourceHash && state.ownerDecision === d.review_state && state.linkHash===linkHash && state.eligibilityHash===eligibilityHash && state.delivered) continue;
      if (delivered++ >= 5) break;
      if (!state || state.sourceHash !== sourceHash || state.ownerDecision !== d.review_state || state.linkHash!==linkHash || state.eligibilityHash!==eligibilityHash) {
        state = { sourceHash, linkHash, eligibilityHash, ownerDecision:d.review_state, revision: (state?.revision || 0) + 1, delivered: false };
        state.raw = JSON.stringify({ environment:c.environment, schema_version: protocol.VERSION, record_type: 'radar_discovery',
          discovery_id: `radar-${guild}-${d.id}`, revision: state.revision, sourceHash, origin: 'Harmony Research',
          radarGuildId: guild, radarDiscoveryId: d.id, ownerDecision: d.review_state, calendarLink:link, sourceEligibility, event });
        inbox.savePollCursor(key, state); // Persist immutable retry bytes before external I/O.
      }
      inbox.savePollCursor(cursorKey,{last:d.id}); // Persistent fair rotation, including failed records.
      try {
        const ack = await protocol.post(c.url, state.raw, c.secret, fetchImpl);
        if (ack.discovery_id !== `radar-${guild}-${d.id}` || ack.revision !== state.revision || ack.envelope_sha256 !== protocol.hash(state.raw) || ack.outcome !== 'stored') throw new Error('invalid_import_ack');
        inbox.savePollCursor(key, { ...state, delivered: true, error: null });
      } catch { inbox.savePollCursor(key, { ...state, error: 'tracker_delivery_failed' }); console.warn('[visual-tracker] tracker_delivery_failed; Discord delivery retained'); }
    }
  })();
  exporting.set(guild, job); try { return await job; } finally { exporting.delete(guild); }
}
function suppressDiscord(d, env = process.env) {
  try { if (env.HARMONY_VISUAL_TRACKER_MODE !== 'tracker-only' || env.HARMONY_VISUAL_TRACKER_CUTOVER_VERIFIED !== 'true' || !config(env)) return false; }
  catch { return false; }
  const state = inbox.pollCursor(stateKey(d.guild_id, d.id));
  return Boolean(state?.delivered && !state.error && state.sourceHash === currentHash(d.guild_id, d.id));
}
async function destination(client, c, {preflight=false}={}) {
  const target = owner.destinations(c.context).find(t => t.key === 'stay');
  if (!target || target.calendarType !== 'stray_kids') throw new Error('calendar_target_not_configured');
  const channels = calendar.getCalendarChannels(target.guildId);
  if ((!preflight || c.channel) && channels?.stray_kids_channel_id !== c.channel) throw new Error('calendar_target_mismatch');
  const actualChannel=channels?.stray_kids_channel_id;
  if (!actualChannel) throw new Error('calendar_target_not_configured');
  const guild = client.guilds.cache.get(target.guildId) || await client.guilds.fetch(target.guildId);
  const channel = guild.channels.cache.get(actualChannel) || await guild.channels.fetch(actualChannel);
  if (!channel?.isTextBased() || channel.guildId !== guild.id) throw new Error('calendar_channel_unavailable');
  await owner.authorize(client, c.context, c.actor); await owner.authorize(client, target.guildId, c.actor);
  return { guildId: guild.id, channelId: channel.id, calendarType: 'stray_kids', label: LABEL, guildName:guild.name || 'Not available', channelName:channel.name || 'Not available', pinned:Boolean(c.channel) };
}
const publishing = new Map();
async function approve(client, raw, c, {now=new Date()}={}) {
  const body = protocol.parse(raw), hash = protocol.hash(raw);
  if (body.synthetic===true || body.environment!==c.environment || body.schema_version !== protocol.VERSION || body.record_type !== 'tracker_calendar_approval' || body.ownerUid !== c.uid ||
      !/^web-[a-z0-9_-]{1,90}$/.test(body.discovery_id || '') || !Number.isSafeInteger(body.revision) || body.revision < 1 || !['publish','cancel','keep'].includes(body.action)) throw new Error('invalid_approval');
  const target = await destination(client, c), key = `visual-approval:${c.context}:${body.discovery_id}:${body.revision}`;
  const prior = inbox.pollCursor(key);
  if (prior) { if (prior.envelope_sha256 !== hash) throw new Error('revision_conflict'); return prior; }
  if (publishing.has(key)) { const active = publishing.get(key); if (active.hash !== hash) throw new Error('revision_conflict'); return active.job; }
  const job = (async () => {
    const assertSourceCurrent = () => {
      const currentDiscovery=body.radarGuildId?radar.getDiscovery(body.radarGuildId,body.radarDiscoveryId):null;
      if(currentDiscovery && body.action==='publish' && body.draft.date<operatingDay(now) && !eligibility(currentDiscovery,radar.supportingSources(currentDiscovery.id),{now}).visible) throw new Error('past_source_not_actionable');
      if (body.radarGuildId && (currentHash(body.radarGuildId, body.radarDiscoveryId) !== body.sourceHash ||
          radar.getDiscovery(body.radarGuildId, body.radarDiscoveryId)?.review_state === 'Ignored')) throw new Error('needs_updated_approval');
    };
    if (body.radarGuildId && body.radarGuildId !== c.context) throw new Error('invalid_source_context');
    assertSourceCurrent();
    owner.validateDraft(body.draft, body.action === 'publish');
    // Keep original request hash in the native immutable revision ledger.
    const envelope = { schema_version: '1.0', record_type: 'discovery_envelope', synthetic: false,
      discovery_id: body.discovery_id, revision: body.revision, origin: 'youtiful_stay_tracker',
      publication_authority:'visual_tracker_owner',tracker_page_id: 'github:StrayMoon03/youtiful-stay-events', research_state: 'ready_for_import', verification: { status: 'verified' },
      radar_reference:body.radarGuildId?{guild:body.radarGuildId,id:body.radarDiscoveryId}:null,
      event: { title: body.draft.title, status: body.action === 'publish' ? 'confirmed' : 'cancelled',
        original_timing: { date: body.draft.date }, original_source: body.evidence || [] }, request_sha256: hash };
    inbox.importApprovedRaw(c.context, JSON.stringify(envelope),{allowVisualTracker:true});
    let row = inbox.get(c.context, body.discovery_id);
    const sourceDiscovery=body.radarGuildId?radar.getDiscovery(body.radarGuildId,body.radarDiscoveryId):null;
    const priorCalendar=sourceDiscovery?calendarLink(sourceDiscovery):null;
    if (!row.calendar_event_id && priorCalendar) {
      if (priorCalendar.guildId!==target.guildId || priorCalendar.calendarType!=='stray_kids' || priorCalendar.eventHash!==body.expectedEventHash) throw new Error('existing_calendar_requires_updated_review');
      require('../db/sqlite').getDb().prepare('UPDATE tracker_workspace_inbox SET calendar_event_id=? WHERE context_guild_id=? AND discovery_id=? AND revision=? AND calendar_event_id IS NULL').run(priorCalendar.eventId,c.context,body.discovery_id,body.revision);
      row=inbox.get(c.context,body.discovery_id);
    }
    if (row.revision !== body.revision) throw new Error('stale_revision');
    const linked = inbox.linkedEvent(row);
    if (!linked && body.action==='publish') {
      const input=owner.inputFor(body.draft,c.actor,'duplicate-check');
      const possible=require('../db/sqlite').getDb().prepare("SELECT id,link FROM scheduled_events WHERE guild_id=? AND calendar_type='stray_kids' AND cancelled_at IS NULL AND title=? AND event_date=? AND event_at IS ? LIMIT 1").get(target.guildId,input.title,input.proposedEventDate,input.proposedEventAt);
      if(possible && possible.link!==input.sourceUrl) throw new Error('possible_duplicate_requires_verified_source');
    }
    if (linked && (linked.guild_id !== target.guildId || linked.calendar_type !== 'stray_kids')) throw new Error('calendar_target_mismatch');
    const outcome = await owner.publishTracker(client, c.context, c.actor, body.draft, 'stay',
      { discoveryId: body.discovery_id, revision: body.revision, eventHash: body.expectedEventHash, assertSourceCurrent }, body.action);
    const event = outcome.record;
    if (event && (event.guild_id !== target.guildId || event.calendar_type !== 'stray_kids')) throw new Error('calendar_target_mismatch');
    let refreshed=true;
    try { if (event) await require('./eventSchedulerService').publishMonthlyCalendar(client, target.guildId, 'stray_kids', event.event_date.slice(0, 7)); }
    catch { refreshed=false; }
    const receipt = { environment:c.environment, schema_version: protocol.VERSION, record_type: 'tracker_calendar_receipt', discovery_id: body.discovery_id,
      revision: body.revision, envelope_sha256: hash, outcome: !refreshed ? 'delivered' : body.action === 'cancel' ? 'cancelled' : body.action === 'keep' ? 'retained' : 'published',
      calendar_published: Boolean(refreshed && event && !event.cancelled_at), calendar_event_id: event?.id || null,
      calendar_event_hash: event ? radar.hash(inbox.linkedEvent(inbox.get(c.context, body.discovery_id))) : null,
      destination: target, processed_at: new Date().toISOString(), discord_refresh: refreshed ? 'confirmed' : 'pending' };
    const publicKey = require('node:crypto').createPublicKey(createPrivateKey(c.key)).export({ type: 'spki', format: 'pem' });
    receipt.signature = { algorithm: 'Ed25519', key_id: createHash('sha256').update(publicKey).digest('hex'),
      value_base64url: sign(null, Buffer.from(JSON.stringify(receipt)), createPrivateKey(c.key)).toString('base64url') };
    if (refreshed) inbox.savePollCursor(key, receipt); return receipt;
  })();
  publishing.set(key, { hash, job }); try { return await job; } finally { publishing.delete(key); }
}
function handler(client, { env = process.env, now=()=>new Date() } = {}) {
  let count = 0, minute = 0;
  return async (req, res) => {
    if (!['/tracker-calendar/approve', '/tracker-calendar/destination'].includes(req.url)) return false;
    try {
      const c = config(env,{preflight:req.url.endsWith('/destination')}); if (!c) { protocol.json(res, 503, { error: 'integration_disabled' }); return true; }
      const raw = await protocol.read(req);
      if (req.method !== 'POST' || !protocol.verify(c.secret, req.method, req.url, raw, req.headers)) { protocol.json(res, 401, { error: 'unauthorized' }); return true; }
      const m = Math.floor(Date.now()/60000); if (m !== minute) { count=0; minute=m; } if (++count > 30) { protocol.json(res,429,{error:'rate_limited'}); return true; }
      protocol.json(res, 200, req.url.endsWith('/destination') ? await destination(client, c,{preflight:true}) : await approve(client, raw, c,{now:now()}));
    } catch { protocol.json(res, 409, { error: 'tracker_approval_failed', message: 'Verify the current source revision, event details and pinned calendar destination before retrying.' }); }
    return true;
  };
}
function startPreflight(client) {
  if(process.env.HARMONY_VISUAL_TRACKER_PREFLIGHT_ENABLED!=='true') return;
  Promise.resolve().then(async()=>{
    const c=config(process.env,{preflight:true});const target=await destination(client,c,{preflight:true});
    const pub=require('node:crypto').createPublicKey(createPrivateKey(c.key)).export({type:'spki',format:'pem'});
    console.info('[visual-tracker-preflight] '+JSON.stringify({status:'PASS',publication_enabled:process.env.HARMONY_VISUAL_TRACKER_ENABLED==='true',destination:target,signing_fingerprint:protocol.hash(pub),writes:false}));
  }).catch(()=>console.warn('[visual-tracker-preflight] '+JSON.stringify({status:'BLOCKED',reason:'configuration_or_destination_unverified',writes:false})));
}
function status(guild) {
  const rows=require('../db/sqlite').getDb().prepare("SELECT cursor_json FROM tracker_bridge_poll_state WHERE receiver_id LIKE ? LIMIT 101").all(`visual-radar:${guild}:%`);
  const states=rows.slice(0,100).map(r=>JSON.parse(r.cursor_json));
  return `Visual Tracker: ${process.env.HARMONY_VISUAL_TRACKER_ENABLED==='true'?'enabled':'disabled'} · ${states.filter(s=>s.delivered).length} acknowledged · ${states.filter(s=>s.error).length} delivery failures${rows.length>100?' (first 100)':''}`;
}
module.exports = { hubManaged, hubUrl, requireHubReview, config, proposal, exportRadar, suppressDiscord, destination, approve, handler, status, startPreflight, currentHash, LABEL };
