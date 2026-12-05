const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moderator-events-'));
process.env.HARMONY_DB_PATH = path.join(root, 'test.sqlite');
const { getDb } = require('../src/db/sqlite');
const { saveMemberCountStaffRole } = require('../src/stores/memberCountStore');
const store = require('../src/stores/eventSchedulerStore');
const scheduler = require('../src/services/eventSchedulerService');
const command = require('../src/commands/eventSchedule');
const auth = require('../src/services/communityEventAuthorization');
test.after(() => { getDb().close(); fs.rmSync(root, { recursive: true, force: true }); });
let sequence = 0;
function fixture(actor = 'mod', role = 'mod') {
  const guildId = 'ownership-' + ++sequence, responses = [], sent = [], edited = [], native = new Map();
  saveMemberCountStaffRole(guildId, 'moderator', 'mod-role'); saveMemberCountStaffRole(guildId, 'admin', 'admin-role');
  const message = { id: 'existing-calendar-message', channelId: 'existing-calendar', edit: async p => { edited.push(p); return message; } };
  const channel = { id: 'existing-calendar', isTextBased: () => true, isSendable: () => true, permissionsFor: () => ({has:()=>true}), send: async p => { sent.push(p); return message; }, messages: { fetch: async () => message } };
  const guild = { id: guildId, ownerId: 'owner', members: {me:{}}, roles: { cache: new Map([['mod-role', { id: 'mod-role', name: 'Skijigi' }], ['admin-role', { id: 'admin-role', name: 'Topline' }]]) }, channels: { cache: new Map([[channel.id, channel]]), fetch: async id => id === channel.id ? channel : null }, scheduledEvents: { fetch: async id => id ? native.get(typeof id === 'object' ? id.guildScheduledEvent : id) : native } };
  channel.guild = guild;
  const i = { guildId, channelId: 'test-control', guild, user: { id: actor }, member: { roles: { cache: new Map(role === 'none' ? [] : [[role + '-role', {}]]) } }, memberPermissions: { has: () => false }, client: { user: { id: 'bot' }, guilds: { cache: new Map([[guildId, guild]]) } }, values: [], customId: '',
    isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false, isChannelSelectMenu: () => false,
    reply: async p => responses.push(p), update: async p => responses.push(p), editReply: async p => responses.push(p), followUp: async p => responses.push(p), deferReply: async () => {}, showModal: async p => responses.push(p.toJSON()) };
  return { i, responses, native, sent, edited, channel };
}
function event(f, creator = 'mod', extra = {}) {
  const id = store.createCalendarEvent({ guildId: f.i.guildId, calendarChannelId: f.channel.id, title: 'Watch party', eventDate: '2099-07-01', eventAt: '2099-07-01T20:00:00.000Z', eventTimezone: 'America/New_York', timezone: 'America/New_York', calendarType: 'community', category: 'other', createdBy: creator, ...extra });
  return store.getEvent(f.i.guildId, id);
}
function select(i, values) { i.values = values; i.isButton = () => false; i.isStringSelectMenu = () => true; }
function modal(i, fields) { i.isButton = () => false; i.isStringSelectMenu = () => false; i.isModalSubmit = () => true; i.fields = { getTextInputValue: n => fields[n] || '' }; }
function options(i, action, id, values = {}) { i.options = { getSubcommand: () => action, getInteger: () => id, getString: n => values[n] ?? null, getBoolean: n => values[n] ?? null, getChannel: n => values[n] ?? null }; }
function native(f, id, creatorId = 'mod') { const n = { id, guildId: f.i.guildId, creatorId, name: 'Native watch party', scheduledStartAt: new Date('2099-07-01T20:00:00Z'), scheduledEndAt: new Date('2099-07-01T21:00:00Z'), status: 1 }; f.native.set(id, n); return n; }
const denied = f => assert.match(JSON.stringify(f.responses.at(-1)), /only|admin|owned by someone else/i);

test('scheduler keeps the original subcommands and allows staff access without ManageGuild', () => {
  const d = command.data.toJSON();
  assert.equal(d.default_member_permissions, undefined); assert.equal(d.dm_permission, false);
  assert.deepEqual(d.options.map(o=>o.name), ['create','list','cancel','update','setup-calendar','calendar','setup-manager','setup-owner-workspace','event-titles']);
});
test('configured staff role IDs override matching names; raw interaction role arrays work', () => { const f=fixture(); assert.equal(auth.isCommunityModerator(f.i),true); f.i.member.roles=['mod-role']; assert.equal(auth.isCommunityModerator(f.i),true); f.i.member.roles=['spoof']; f.i.guild.roles.cache.set('spoof',{id:'spoof',name:'Skijigi'}); assert.equal(auth.isCommunityModerator(f.i),false); });
test('existing named staff roles are recognized only when unconfigured and unambiguous', () => { const f=fixture(); getDb().prepare('DELETE FROM member_count_accounting WHERE guild_id=?').run(f.i.guildId); assert.ok(auth.isCommunityModerator(f.i)); f.i.guild.roles.cache.set('duplicate',{id:'duplicate',name:'Skijigi'}); assert.equal(auth.isCommunityModerator(f.i),false); });
test('Topline and server owner retain scheduling oversight; generic event permission is not a staff role', () => { const f=fixture('admin','admin'); assert.ok(auth.canManageEvent(f.i,event(f,'other'))); f.i.user.id='owner'; f.i.member.roles={cache:new Map()}; assert.ok(auth.canManageEvent(f.i,event(f,'other'))); const m=fixture('member','none'); assert.equal(auth.canManageEvent(m.i,event(m,'member')),false); });
test('existing Find Discord Event button lists only the moderator events and admin lists all', async () => {
  const f=fixture(); native(f,'own'); native(f,'other','other');
  f.i.customId='harmony-manager:community:findnative';
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(JSON.stringify(f.responses.at(-1)), /"value":"own"/);
  assert.doesNotMatch(JSON.stringify(f.responses.at(-1)), /"value":"other"/);
  f.i.member.roles={cache:new Map([['admin-role',{}]])};
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(JSON.stringify(f.responses.at(-1)), /"value":"other"/);
});
test('own native review, approval and replay update existing calendar without duplicate rows/messages', async () => { const f=fixture(); native(f,'own'); store.setCalendarChannels(f.i.guildId,'existing-skz',f.channel.id); store.savePublishedCalendar(f.i.guildId,'community','2099-07',0,f.channel.id,'existing-calendar-message');
  f.i.customId='harmony-calendar:reconcile-select'; select(f.i,['own']); await scheduler.handleEventSchedulerInteraction(f.i); assert.match(JSON.stringify(f.responses.at(-1)),/Choose what Harmony/);
  f.i.customId='harmony-manager:community:nativeaddsinglemodal:own'; modal(f.i,{description:'Community review approved'}); await scheduler.handleEventSchedulerInteraction(f.i);
  const added=store.getEventByDiscordId(f.i.guildId,'own'); assert.ok(added); assert.equal(added.created_by,'mod'); assert.equal(added.calendar_type,'community'); assert.equal(f.edited.length,1); assert.equal(f.sent.length,0); assert.equal(store.getCalendarChannels(f.i.guildId).stray_kids_channel_id,'existing-skz');
  await scheduler.handleEventSchedulerInteraction(f.i); assert.equal(getDb().prepare('SELECT count(*) AS n FROM scheduled_events WHERE guild_id=?').get(f.i.guildId).n,1); assert.equal(f.edited.length,1); assert.equal(f.sent.length,0);
});
test('native service rejects another creator before any calendar rows or reconciliation writes', async () => { const f=fixture(); native(f,'other','other'); await assert.rejects(scheduler.addNativeEventToCalendar(f.i,'other'),/only review/); assert.equal(store.listEvents(f.i.guildId).length,0); assert.equal(store.getDiscordEventReconciliation(f.i.guildId,'other'),null); });
test('native ownership is fetched freshly and missing creator fails closed', async () => { const f=fixture(); const n=native(f,'own'); let seen; f.i.guild.scheduledEvents.fetch=async options => { seen=options; return n; }; await auth.assertNative(f.i,'own'); assert.deepEqual(seen,{guildScheduledEvent:'own',force:true}); delete n.creatorId; await assert.rejects(auth.assertNative(f.i,'own')); });
test('forged native approval and selection cannot review another moderator event', async () => { const f=fixture(); native(f,'other','other'); for(const id of ['harmony-calendar:reconcile-select','harmony-manager:community:findnativeselect','harmony-manager:community:nativeaddsinglemodal:other','harmony-manager:community:keepnative:other']) { f.i.customId=id; select(f.i,['other']); await scheduler.handleEventSchedulerInteraction(f.i); denied(f); } assert.equal(store.getDiscordEventReconciliation(f.i.guildId,'other'),null); });
test('same-title native adoption does not change another creator event', async () => { const f=fixture(); const other=event(f,'other',{title:'Native watch party'}); native(f,'own'); const before=store.getEvent(f.i.guildId,other.id); const added=await scheduler.addNativeEventToCalendar(f.i,'own'); assert.notEqual(added.id,other.id); assert.deepEqual(store.getEvent(f.i.guildId,other.id),before); });
test('own community slash update reschedules and cancel confirmation works', async () => { const f=fixture(); const e=event(f); options(f.i,'update',e.id,{'event-date':'2099-07-02','event-time':'18:00'}); await command.execute(f.i); assert.equal(store.getEvent(f.i.guildId,e.id).event_at,'2099-07-02T22:00:00.000Z'); options(f.i,'cancel',e.id); await command.execute(f.i); assert.ok(store.getEvent(f.i.guildId,e.id)); f.i.customId=`harmony-schedule:cancelconfirm:${e.id}`; await scheduler.handleEventSchedulerInteraction(f.i); assert.equal(store.getEvent(f.i.guildId,e.id),undefined); });
test('own details form edits and reschedules through manager; creator stays fixed', async () => { const f=fixture(); const e=event(f); f.i.customId=`harmony-manager:community:editdetailsmodal:${e.id}`; modal(f.i,{title:'Edited community party','event-date':'2099-07-03','event-time':'17:00',description:'Updated'}); await scheduler.handleEventSchedulerInteraction(f.i); const saved=store.getEvent(f.i.guildId,e.id); assert.equal(saved.title,'Edited community party'); assert.equal(saved.event_at,'2099-07-03T21:00:00.000Z'); assert.equal(saved.created_by,'mod'); });
test('moderator can create a community event via slash command', async () => { const f=fixture(); options(f.i,'create',null,{title:'New party',calendar:'community','event-date':'2099-07-01','event-time':'16:00',link:'https://example.com/watch',channel:f.channel,date:'2099-06-30',time:'12:00',message:'Join us'}); await command.execute(f.i); const rows=store.listEvents(f.i.guildId); assert.equal(rows.length,1); assert.equal(rows[0].created_by,'mod'); assert.equal(rows[0].calendar_type,'community'); });
test('forged slash update/cancel and reclassification cannot mutate another or official event', async () => { const f=fixture(); for(const e of [event(f,'other'),event(f,'mod',{calendarType:'stray_kids'})]) { const before=store.getEvent(f.i.guildId,e.id); for(const a of ['update','cancel']) { options(f.i,a,e.id,{title:'Attack'}); await command.execute(f.i); denied(f); assert.deepEqual(store.getEvent(f.i.guildId,e.id),before); } } const own=event(f); options(f.i,'update',own.id,{calendar:'stray_kids'}); await command.execute(f.i); assert.equal(store.getEvent(f.i.guildId,own.id).calendar_type,'community'); });
const forged=['publishown','editselect','cancelselect','editdetailsmodal','editmodal','edittimezone','edittype','editchannel','descriptionmodal','cancelconfirm','cancelscope','ysannouncetiming','editkeep','recurrencescope'];
for(const action of forged) test(`forged manager ${action} is denied server-side for another creator`,async()=>{ const f=fixture(); const e=event(f,'other'); const before=store.getEvent(f.i.guildId,e.id); f.i.customId=`harmony-manager:community:${action}:${['editkeep','recurrencescope','cancelscope'].includes(action)?(action==='cancelscope'?'series:':'details:')+e.id:e.id}:series`; select(f.i,[String(e.id)]); await scheduler.handleEventSchedulerInteraction(f.i); denied(f); assert.deepEqual(store.getEvent(f.i.guildId,e.id),before); });
test('mixed-owner recurring series is denied even if selected anchor is owned',async()=>{ const f=fixture(); const e=event(f,'mod',{recurrenceSeriesId:'mixed',recurrenceIndex:0}); event(f,'other',{recurrenceSeriesId:'mixed',recurrenceIndex:1}); assert.throws(()=>auth.assertEvent(f.i,e),/owned by someone else/); });
test('role removal, missing creator, wrong guild and ordinary members fail closed',async()=>{ const f=fixture(); const e=event(f); assert.equal(auth.ownsEvent(f.i,{...e,guild_id:'elsewhere'}),false); assert.equal(auth.ownsEvent(f.i,{...e,created_by:null}),false); f.i.member.roles={cache:new Map()}; f.i.customId=`harmony-manager:community:cancelconfirm:${e.id}`; await scheduler.handleEventSchedulerInteraction(f.i); denied(f); assert.ok(store.getEvent(f.i.guildId,e.id)); });
test('admin settings and official Radar/candidate/Owner Workspace controls remain denied to moderators',async()=>{ const f=fixture(); const before=store.getCalendarChannels(f.i.guildId); for(const a of ['setup-calendar','setup-manager','setup-owner-workspace','event-titles']) { options(f.i,a); await command.execute(f.i); denied(f); } for(const id of ['harmony-manager:community:birthdays','harmony-manager:stray_kids:add','harmony-manager:stray_kids:discovery-toggle','harmony-manager:candidate:add:1','harmony-manager:owner:home','harmony-calendar:review-select']) { f.i.customId=id; await scheduler.handleEventSchedulerInteraction(f.i); denied(f); } assert.deepEqual(store.getCalendarChannels(f.i.guildId),before); });
test('Topline can update and cancel another moderator event',async()=>{ const f=fixture('admin','admin'); const e=event(f,'other'); options(f.i,'update',e.id,{title:'Admin correction'}); await command.execute(f.i); assert.equal(store.getEvent(f.i.guildId,e.id).title,'Admin correction'); f.i.customId=`harmony-manager:community:cancelconfirm:${e.id}`; await scheduler.handleEventSchedulerInteraction(f.i); assert.equal(store.getEvent(f.i.guildId,e.id),undefined); });
test('existing Publish / Refresh button uses the unchanged community destination and preserves other events',async()=>{
  const f=fixture(), own=event(f), other=event(f,'other'), before=store.getEvent(f.i.guildId,other.id);
  store.setCalendarChannels(f.i.guildId,'unchanged-skz',f.channel.id);
  f.i.customId='harmony-manager:community:publish:2099-07';
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(f.sent.length,1);
  assert.equal(store.listPublishedCalendars(f.i.guildId,'community','2099-07')[0].channel_id,f.channel.id);
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(f.sent.length,1); assert.equal(f.edited.length,1);
  assert.deepEqual(store.getEvent(f.i.guildId,other.id),before);
  assert.equal(store.getCalendarChannels(f.i.guildId).stray_kids_channel_id,'unchanged-skz');
});
test('forged native links cannot attach an own Discord event to another moderator Harmony event',async()=>{ const f=fixture(); const other=event(f,'other'); native(f,'own'); const before=store.getEvent(f.i.guildId,other.id); for(const id of [`harmony-manager:community:linknative:${other.id}:own`,`harmony-manager:community:nativelinkmodal:${other.id}:own`,`harmony-manager:community:nativelinkselect:own`]) { f.i.customId=id; select(f.i,[String(other.id)]); await scheduler.handleEventSchedulerInteraction(f.i); denied(f); } assert.deepEqual(store.getEvent(f.i.guildId,other.id),before); assert.equal(store.getDiscordEventReconciliation(f.i.guildId,'own'),null); });
test('own recurring series cancellation leaves another moderator events and pending announcements intact',async()=>{ const f=fixture(); const a=event(f,'mod',{recurrenceSeriesId:'own-series',recurrenceIndex:0}), b=event(f,'mod',{recurrenceSeriesId:'own-series',recurrenceIndex:1}); const other=event(f,'other'); store.addAnnouncement(f.i.guildId,other.id,'2099-06-30T12:00:00Z','Preserve me'); f.i.customId=`harmony-manager:community:cancelscope:series:${a.id}`; await scheduler.handleEventSchedulerInteraction(f.i); assert.equal(store.getEvent(f.i.guildId,a.id),undefined); assert.equal(store.getEvent(f.i.guildId,b.id),undefined); assert.ok(store.getEvent(f.i.guildId,other.id)); assert.ok(getDb().prepare("SELECT 1 FROM scheduled_announcements WHERE event_id=? AND status='pending'").get(other.id)); });
test('admin adoption records the Discord creator so the creator can manage the approved event',async()=>{ const f=fixture('admin','admin'); native(f,'mod-native','mod'); const saved=await scheduler.addNativeEventToCalendar(f.i,'mod-native'); assert.equal(saved.created_by,'mod'); f.i.user.id='mod'; f.i.member.roles={cache:new Map([['mod-role',{}]])}; assert.doesNotThrow(()=>auth.assertEvent(f.i,saved)); });
test('bot-created Discord events are allowed only through an owned existing Harmony link',async()=>{ const f=fixture(); native(f,'bot-native','bot'); await assert.rejects(auth.assertNative(f.i,'bot-native')); event(f,'mod',{discordEventId:'bot-native'}); await auth.assertNative(f.i,'bot-native'); native(f,'other-bot-native','bot'); event(f,'other',{discordEventId:'other-bot-native'}); await assert.rejects(auth.assertNative(f.i,'other-bot-native')); });
test('native identity mismatch and Discord lookup failure cannot authorize or write',async()=>{ const f=fixture(); const n=native(f,'own'); n.guildId='another-server'; await assert.rejects(auth.assertNative(f.i,'own')); n.guildId=f.i.guildId; n.id='different-id'; await assert.rejects(auth.assertNative(f.i,'own')); f.i.guild.scheduledEvents.fetch=async()=>{throw Error('private provider detail');}; await assert.rejects(auth.assertNative(f.i,'own'),error=>!error.message.includes('private')); assert.equal(store.getDiscordEventReconciliation(f.i.guildId,'own'),null); });
test('guided community creation uses the existing dashboard Add Event button',async()=>{ const f=fixture(); f.i.customId='harmony-manager:community:add'; await scheduler.handleEventSchedulerInteraction(f.i); assert.match(JSON.stringify(f.responses.at(-1)),/Youtiful Stays event type/); f.i.customId='harmony-manager:community:ystype'; select(f.i,['other']); await scheduler.handleEventSchedulerInteraction(f.i); f.i.customId='harmony-manager:community:ystitle'; select(f.i,['other']); await scheduler.handleEventSchedulerInteraction(f.i); f.i.customId='harmony-manager:community:ysdetails'; modal(f.i,{title:'Guided own party','event-date':'2099-07-04','event-time':'16:00',description:'Party'}); await scheduler.handleEventSchedulerInteraction(f.i); f.i.isModalSubmit=()=>false; f.i.customId='harmony-manager:community:ystimezone'; select(f.i,['America/New_York']); await scheduler.handleEventSchedulerInteraction(f.i); f.i.customId='harmony-manager:community:yschannel'; f.i.isStringSelectMenu=()=>false; f.i.isChannelSelectMenu=()=>true; f.i.values=[f.channel.id]; await scheduler.handleEventSchedulerInteraction(f.i); f.i.isChannelSelectMenu=()=>false; f.i.customId='harmony-manager:community:ysrecurrence'; select(f.i,['none']); await scheduler.handleEventSchedulerInteraction(f.i); f.i.customId='harmony-manager:community:ysnative:no'; f.i.isStringSelectMenu=()=>false; f.i.isButton=()=>true; await scheduler.handleEventSchedulerInteraction(f.i); const saved=getDb().prepare('SELECT * FROM scheduled_events WHERE guild_id=?').get(f.i.guildId); assert.ok(saved,JSON.stringify(f.responses)); assert.equal(saved.created_by,'mod'); assert.equal(saved.title,'Guided own party'); assert.equal(saved.calendar_type,'community'); });
test('moderator event menus and existing announcement list exclude other owners',async()=>{ const f=fixture(); const start=new Date(Date.now()+86400000*7), at=start.toISOString(); const own=event(f,'mod',{title:'My event',eventAt:at,eventDate:at.slice(0,10)}), other=event(f,'other',{title:'Other private event',eventAt:at,eventDate:at.slice(0,10)}); f.i.customId='harmony-manager:community:edit'; await scheduler.handleEventSchedulerInteraction(f.i); const out=JSON.stringify(f.responses.at(-1)); assert.match(out,new RegExp('"value":"'+own.id+'"')); assert.doesNotMatch(out,new RegExp('"value":"'+other.id+'"')); store.addAnnouncement(f.i.guildId,own.id,'2099-06-30T12:00:00Z','Mine'); store.addAnnouncement(f.i.guildId,other.id,'2099-06-30T12:00:00Z','Other'); options(f.i,'list'); await command.execute(f.i); assert.match(f.responses.at(-1),/My event/); assert.doesNotMatch(f.responses.at(-1),/Other private event/); });
test('native review backend rejects missing actor context before any reconciliation mutation',async()=>{ const f=fixture(); native(f,'own'); await assert.rejects(scheduler.beginNativeEventReconciliation(f.i.guild,f.i.guildId,'own',f.i.client),/authorized server interaction/); assert.equal(store.getDiscordEventReconciliation(f.i.guildId,'own'),null); });

test('dashboard buttons and existing edit controls retain their original labels and IDs',async()=>{
  const buttons=scheduler.managerPanelComponents('community').flatMap(r=>r.toJSON().components);
  assert.deepEqual(buttons.map(b=>[b.custom_id,b.label]), [
    ['harmony-manager:community:add','➕ Add Event'],
    ['harmony-manager:community:view','👀 View / Preview'],
    ['harmony-manager:community:edit','✏️ Edit Event'],
    ['harmony-manager:community:cancel','❌ Cancel Event'],
    ['harmony-manager:community:findnative','🔎 Find Discord Event'],
    ['harmony-manager:community:birthdays','🎂 Birthdays'],
    ['harmony-room-links:open:community','Send Room Links by DM']
  ]);
  const f=fixture(), e=event(f); f.i.customId='harmony-manager:community:editselect'; select(f.i,[String(e.id)]);
  await scheduler.handleEventSchedulerInteraction(f.i);
  const mod=f.responses.at(-1).components.map(r=>r.toJSON());
  f.i.member.roles={cache:new Map([['admin-role',{}]])}; await scheduler.handleEventSchedulerInteraction(f.i);
  assert.deepEqual(f.responses.at(-1).components.map(r=>r.toJSON()),mod);
  assert.deepEqual(mod.flatMap(r=>r.components).map(b=>b.label),['📝 Details','🕐 Time Zone','🎨 Icon / Type','📍 Channel','📣 Announcements','Send Room Links by DM','Done']);
});
test('existing View / Preview is available and existing publication denies months without an owned event',async()=>{
  const f=fixture(); f.i.customId='harmony-manager:community:view'; await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(f.responses.at(-1).custom_id,'harmony-manager:community:viewmodal');
  event(f,'other'); f.i.customId='harmony-manager:community:publish:2099-07'; await scheduler.handleEventSchedulerInteraction(f.i); denied(f);
  assert.equal(f.sent.length,0);
  event(f,'mod',{calendarType:'stray_kids'}); await scheduler.handleEventSchedulerInteraction(f.i); denied(f);
  assert.equal(f.sent.length,0);
  f.i.customId='harmony-manager:community:publish:invalid'; await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(f.responses.at(-1).content,/^Choose a month containing a community event you created/);
  assert.equal(f.sent.length,0);
});
test('existing announcement buttons save timing, announce now and retain another moderator announcements',async()=>{
  const f=fixture(), own=event(f), other=event(f,'other');
  store.addAnnouncement(f.i.guildId,other.id,'2099-06-30T12:00:00Z','Keep this');
  const before=getDb().prepare('SELECT * FROM scheduled_announcements WHERE event_id=?').all(other.id);
  f.i.customId='harmony-manager:community:editannouncementpick:'+own.id; await scheduler.handleEventSchedulerInteraction(f.i);
  f.i.customId='harmony-manager:community:ysannounce:'+own.id; await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(f.responses.at(-1).custom_id,'harmony-manager:community:ysannouncemodal:'+own.id);
  f.i.customId='harmony-manager:community:ysannouncemodal:'+own.id; modal(f.i,{'announcement-message':'Join the watch party'});
  await scheduler.handleEventSchedulerInteraction(f.i);
  f.i.isModalSubmit=()=>false; f.i.isChannelSelectMenu=()=>true; f.i.customId='harmony-manager:community:ysannouncechannel:'+own.id; f.i.values=[f.channel.id];
  await scheduler.handleEventSchedulerInteraction(f.i);
  f.i.isChannelSelectMenu=()=>false; select(f.i,['3600','now']); f.i.customId='harmony-manager:community:ysannouncetiming:'+own.id;
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.equal(f.sent.length,1); assert.match(f.sent[0].content,/Join the watch party/);
  assert.deepEqual(f.sent[0].allowedMentions,{parse:['everyone']});
  assert.ok(getDb().prepare("SELECT 1 FROM scheduled_announcements WHERE event_id=? AND status='pending'").get(own.id));
  assert.deepEqual(getDb().prepare('SELECT * FROM scheduled_announcements WHERE event_id=?').all(other.id),before);
});

test('Discord-created own event uses the unchanged Harmony reconciliation notice and existing Add to Calendar flow',async()=>{
  const f=fixture(), n=native(f,'dashboard-native');
  // Reconciliation and calendar messages are distinct real Discord messages.
  const noticeEdits=[];
  const notice={id:'reconciliation-notice',channelId:f.channel.id,edit:async payload=>{noticeEdits.push(payload);return notice;}};
  const calendar={id:'existing-calendar-message',channelId:f.channel.id,edit:async payload=>{f.edited.push(payload);return calendar;}};
  f.channel.send=async payload=>{f.sent.push(payload);return notice;};
  f.channel.messages.fetch=async id=>id===notice.id?notice:id===calendar.id?calendar:null;

  store.setReconciliationChannel(f.i.guildId,f.channel.id);
  store.setCalendarChannels(f.i.guildId,'unchanged-official',f.channel.id);
  store.savePublishedCalendar(f.i.guildId,'community','2099-07',0,f.channel.id,'existing-calendar-message');
  await scheduler.handleGuildScheduledEventCreate(f.i.client,n);
  assert.equal(f.sent.length,1);
  assert.ok(store.getDiscordEventReconciliation(f.i.guildId,n.id));
  f.i.customId='harmony-manager:community:reviewnative:'+n.id;
  await scheduler.handleEventSchedulerInteraction(f.i);
  assert.match(JSON.stringify(f.responses.at(-1)),/Add to Calendar/);
  f.i.customId='harmony-manager:community:nativeaddsinglemodal:'+n.id;
  modal(f.i,{description:'Reviewed by creator'}); await scheduler.handleEventSchedulerInteraction(f.i);
  const saved=store.getEventByDiscordId(f.i.guildId,n.id);
  assert.ok(saved); assert.equal(saved.created_by,'mod'); assert.equal(f.edited.length,1);
  assert.equal(noticeEdits.length,1); assert.deepEqual(noticeEdits[0].components,[]);
  assert.equal(store.listPublishedCalendars(f.i.guildId,'community','2099-07')[0].message_id,calendar.id);
  assert.equal(store.getCalendarChannels(f.i.guildId).stray_kids_channel_id,'unchanged-official');
  assert.equal(f.sent.length,1);
});
