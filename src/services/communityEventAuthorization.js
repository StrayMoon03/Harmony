// Scheduling-only capabilities. Never use these for Radar or global admin controls.
const { isAdminRoomAuthorized } = require('./adminAuthorization');
const { getMemberCountAccounting } = require('../stores/memberCountStore');
const store = () => require('../stores/eventSchedulerStore');
function hasStaffRole(i, kind, name) {
  if (!i.guildId || !i.user?.id) return false;
  const configured = getMemberCountAccounting(i.guildId)[`${kind}_role_id`];
  const roles = i.member?.roles;
  const has = id => Boolean(id && id !== i.guildId && (roles?.cache?.has(id) || (Array.isArray(roles) && roles.includes(id))));
  if (configured) return has(configured); // Configured IDs take precedence over names.
  const matches = [...(i.guild?.roles?.cache?.values?.() || [])].filter(r => r.id !== i.guildId && r.name === name);
  return matches.length === 1 && has(matches[0].id);
}
function isScheduleAdmin(i = {}) { return isAdminRoomAuthorized(i) || hasStaffRole(i, 'admin', 'Topline'); }
function isCommunityModerator(i = {}) { return hasStaffRole(i, 'moderator', 'Skijigi'); }
function ownsEvent(i, event) {
  return Boolean(i.user?.id && event?.guild_id === i.guildId && event.calendar_type === 'community' && event.created_by === i.user.id);
}
function canManageEvent(i, event) { return isScheduleAdmin(i) || (isCommunityModerator(i) && ownsEvent(i, event)); }
function assertEvent(i, event) {
  if (isScheduleAdmin(i)) return;
  if (!isCommunityModerator(i) || !ownsEvent(i, event)) throw new Error('You can only manage community events you created.');
  if (event.recurrence_series_id && store().listSeriesEvents(i.guildId, event.recurrence_series_id).some(e => !ownsEvent(i, e))) {
    throw new Error('This series contains events owned by someone else. Ask an admin to review it.');
  }
}
async function assertNative(i, id) {
  if (isScheduleAdmin(i)) return;
  if (!isCommunityModerator(i) || !id) throw new Error('Only your own community events are available.');
  let native;
  try { native = await i.guild?.scheduledEvents?.fetch({ guildScheduledEvent: id, force: true }); }
  catch { throw new Error('That Discord event could not be verified.'); }
  if (!native || native.id !== id || (native.guildId && native.guildId !== i.guildId)) throw new Error('That Discord event could not be verified.');
  const linked = store().getEventByDiscordId(i.guildId, id);
  if (linked) assertEvent(i, linked);
  const creator = native.creatorId || native.creator?.id;
  if (creator !== i.user.id && !(linked && creator === i.client?.user?.id)) throw new Error('You can only review Discord events you created.');
  return native;
}
const CREATE = new Set(['add','ystype','ystitle','ysdetails','ystimezone','yschannel','ysrecurrence','ysrecurrenceconfig','ysnative','addcategory','addmodal']);
const EVENT = new Set(['publishown','editselect','cancelselect','editkeep','recurrencescope','editannouncementpick','editdetails','editdetailsmodal','edittzpick','edittypepick','edittype','editchannelpick','editchannel','editmodal','edittimezone','description','descriptionmodal','done','cancelconfirm','cancelscope','cancelno','ysannounce','ysannouncepage','ysannounce-no','ysannouncemodal','ysannouncechannel','ysannouncetiming']);
const NATIVE = new Set(['reviewnative','nativechoose','nativeadd','nativeaddscope','nativeaddtimezone','nativeaddcutoff','nativeaddcutoffcontinue','nativeaddseriescontinue','nativeaddseriesmodal','nativeaddsinglemodal','nativeaddmodal','keepnative','nativedismiss','linknative','nativelinkselect','nativelinkscope','nativelinktimezone','nativelinkcutoff','nativelinkcutoffcontinue','nativelinkseriescontinue','nativelinkseriesmodal','nativelinkmodal']);
async function authorizeManager(i) {
  const p = i.customId.split(':'), action = p[2];
  if (p[1] !== 'community') {
    if (isAdminRoomAuthorized(i)) return;
    throw new Error('Only server admins can use these controls.');
  }
  if (isScheduleAdmin(i)) return;
  if (!isCommunityModerator(i) || p[1] !== 'community') throw new Error('Only server admins can use these controls.');
  if (CREATE.has(action) || ['edit','cancel','findnative','cancelno'].includes(action)) return;
  if (action === 'findnativeselect') { await assertNative(i, i.values?.[0]); return; }
  if (NATIVE.has(action)) {
    const linking = (action.startsWith('nativelink') && action !== 'nativelinkselect') || action === 'linknative';
    await assertNative(i, linking ? p[4] : p[3]);
    if (linking || action === 'linknative') assertEvent(i, store().getEvent(i.guildId, Number(p[3])));
    if (action === 'nativelinkselect') assertEvent(i, store().getEvent(i.guildId, Number(i.values?.[0])));
    return;
  }
  if (!EVENT.has(action)) throw new Error('Only server admins can use these controls.');
  const id = ['editselect','cancelselect'].includes(action) ? i.values?.[0] : ['editkeep','recurrencescope','cancelscope'].includes(action) ? p[4] : p[3];
  assertEvent(i, store().getEvent(i.guildId, Number(id)));
}
module.exports = { isScheduleAdmin, isCommunityModerator, ownsEvent, canManageEvent, assertEvent, assertNative, authorizeManager };
