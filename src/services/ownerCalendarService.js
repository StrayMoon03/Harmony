// Owner workflow over the existing scheduler and Radar stores. No new queue or schema.
const { createHash } = require('node:crypto');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const calendar = require('../stores/eventSchedulerStore');
const radar = require('../stores/radarStore');
const { resolveAdminCapabilities } = require('./operationsStatusService');
const p = require('./radarPresentation');
const { eligibility, operatingDay } = require('./radarInboxEligibility');
const { contentIdentity, hasScheduledTiming } = require('./radarContent');
const scheduler = () => require('./eventSchedulerService');
const emptyMentions = { parse: [] };
const LABELS = { stay: 'Stray Kids Calendar — Youtiful STAY Discord', harmony: 'Community Calendar — Harmony Discord' };
async function authorize(client, guildId, actorId) {
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId);
  const member = await guild.members.fetch(actorId);
  if (!(await resolveAdminCapabilities({ guild, member, userId: actorId })).canDiagnose) throw new Error('Admin access is required in the selected server.');
  return guild;
}
function radarContext(guildId) {
  const direct = radar.getSettings(guildId);
  if (direct?.enabled) return direct;
  const matches = radar.listSettings().filter(s => s.calendar_guild_id === guildId);
  return matches.length === 1 ? matches[0] : null; // Never guess between multiple inboxes.
}
function destinations(contextGuildId, radarGuildId = null) {
  const settings = radarGuildId ? radar.getSettings(radarGuildId) : radarContext(contextGuildId);
  if (settings?.enabled) return [
    ...(settings.calendar_guild_id ? [{ key: 'stay', label: LABELS.stay, guildId: settings.calendar_guild_id, calendarType: 'stray_kids' }] : []),
    { key: 'harmony', label: LABELS.harmony, guildId: settings.guild_id, calendarType: 'community' },
  ];
  // Manual calendars also work without a Radar installation. Label local scope explicitly.
  return [{ key: 'stay', label: 'This server · Stray Kids Calendar', guildId: contextGuildId, calendarType: 'stray_kids' },
    { key: 'harmony', label: 'This server · Community Calendar', guildId: contextGuildId, calendarType: 'community' }];
}
function validateDraft(d, final = false) {
  const { validDate } = require('./radarCalendarPrefill');
  if (!d.title || d.title.length > 120) throw new Error('Enter a title (up to 120 characters).');
  if ((final || d.date) && !validDate(d.date)) throw new Error('Enter a complete date as YYYY-MM-DD.');
  if (d.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time)) throw new Error('Use HH:MM, or leave Time blank for All Day.');
  if (d.timezone && !scheduler().validTimezone(d.timezone)) throw new Error('Enter a valid timezone, such as Asia/Seoul.');
  if (final && d.time && !d.timezone) throw new Error('An exact time requires a timezone.');
  if (!scheduler().CALENDAR_CATEGORIES.includes(d.category)) throw new Error('Choose an existing calendar category.');
  if ((d.description || '').length > 500) throw new Error('Keep optional notes within 500 characters.');
  if (d.sourceUrl) { let u; try { u = new URL(d.sourceUrl); } catch { /* Safe validation below. */ }
    if (!u || !['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.href.length > 512) throw new Error('Use a complete http(s) original source URL.'); }
}
function inputFor(d, actorId, identity, provenance = []) {
  validateDraft(d, true);
  const at = d.time ? scheduler().localToUtc(d.date, d.time, d.timezone) : null;
  if (d.time && !at) throw new Error('This local date/time does not exist in that timezone. Correct it before adding.');
  return { title: d.title, proposedEventDate: d.date, proposedEventAt: at?.toISOString() || null,
    proposedEventTimezone: d.timezone || null, sourceUrl: d.sourceUrl || null, submittedNote: d.description || '',
    sourceProvider: 'owner-calendar', discoveryKey: identity, submitterId: actorId,
    sourceMetadata: JSON.stringify({ allDay: !d.time, calendarCategory: d.category }), sourceProvenance: provenance };
}
async function publish(client, contextGuildId, actorId, draft, destination, radarGuildId = null, discoveryId = null) {
  if(radarGuildId && discoveryId)require('./visualTrackerService').requireHubReview(radarGuildId);
  await authorize(client, contextGuildId, actorId);
  if (radarGuildId) await authorize(client, radarGuildId, actorId);
  const discovery = discoveryId ? radar.getDiscovery(radarGuildId, discoveryId) : null;
  if (discoveryId && (!discovery || discovery.review_state === 'Ignored')) throw new Error('This Radar item is no longer actionable.');
  let completed = discovery?.handoff_result ? JSON.parse(discovery.handoff_result) : null;
  const pending = discovery?.handoff_request ? JSON.parse(discovery.handoff_request) : null;
  const options = destinations(contextGuildId, radarGuildId);
  let target = completed ? { guildId: completed.guildId, calendarType: completed.calendarType || 'stray_kids' }
    : pending ? { guildId: pending.guildId, calendarType: pending.calendarType || 'stray_kids' } : options.find(t => t.key === destination);
  if (!target) throw new Error('Select a configured calendar destination.');
  await authorize(client, target.guildId, actorId);
  if (completed) {
    if (completed.kind !== 'event') throw new Error('This item is already in the existing calendar review workflow. Open Settings → Review Discovered Events to finish it.');
    const event = calendar.getEvent(target.guildId, completed.record.id);
    if (!event) throw new Error('The linked event is no longer available. It was not recreated.');
    return { ...completed, calendarType: event.calendar_type, record: event, replayed: true };
  }
  const sources = discovery ? radar.supportingSources(discovery.id) : [];
  const provenance = sources.map(s => ({ provider: s.provider, sourceId: s.item_id, sourceUrl: s.canonical_url, originalTitle: s.title, retrievedAt: s.discovered_at }));
  const identity = discovery ? `radar:${radarGuildId}:${discovery.id}` : 'manual:' + createHash('sha256').update(JSON.stringify([target.guildId, target.calendarType, draft])).digest('hex');
  let request = { guildId: target.guildId, calendarType: target.calendarType, destinationLabel: target.label || label(target),
    input: pending?.input || inputFor(draft, actorId, identity, provenance) };
  if (discovery) request = radar.reserveHandoff(radarGuildId, discovery.id, request);
  target = { guildId: request.guildId, calendarType: request.calendarType || 'stray_kids' };
  const resolvedGuild = await authorize(client, target.guildId, actorId);
  // No await between receipt, event creation and Radar outcome; all use the same SQLite transaction.
  const result = calendar.publishOwnerEntry({ ...target, destinationLabel: request.destinationLabel || label(target), input: request.input, actorId,
    onSaved: outcome => { if (discovery) radar.saveHandoff(radarGuildId, discovery.id, outcome); } });
  await refresh(client, resolvedGuild, result.record);
  return result;
}
// Tracker identity/revision is the durable publication key, never editable draft text.
async function publishTracker(client, context, actor, draft, destination, tracker, action = 'publish') {
  const inbox = require('../stores/trackerWorkspaceStore');
  await authorize(client, context, actor);
  let row = inbox.get(context, tracker.discoveryId);
  if (!row || row.revision !== tracker.revision) throw new Error('Tracker revision changed. Reopen it before saving.');
  let linked = inbox.linkedEvent(row);
  if (row.calendar_event_id && !linked) throw new Error('The linked event is missing. It was not recreated.');
  const target = linked ? { guildId: linked.guild_id, calendarType: linked.calendar_type } : destinations(context).find(t => t.key === destination);
  if (!target) throw new Error('Choose a configured calendar.');
  const guild = await authorize(client, target.guildId, actor);
  const current = () => {
    tracker.assertSourceCurrent?.();
    const value = inbox.get(context, tracker.discoveryId);
    if (!value || value.revision !== tracker.revision) throw new Error('Tracker revision changed. Reopen it before saving.');
    if (value.status !== 'published' && tracker.eventHash && radar.hash(inbox.linkedEvent(value)) !== tracker.eventHash) throw new Error('The calendar event changed. Reopen it before saving.');
    return value;
  };
  row = current();
  linked = inbox.linkedEvent(row);
  if (linked && (linked.guild_id !== target.guildId || linked.calendar_type !== target.calendarType)) throw new Error('The calendar destination changed. Reopen this Tracker item.');
  if (row.status === 'published') return { kind: 'event', ...target, record: linked, replayed: true };
  const cancelled = inbox.isCancellation(JSON.parse(row.envelope_json));
  if (cancelled !== (action !== 'publish')) throw new Error('This Tracker cancellation needs an explicit cancellation decision.');
  if (linked && tracker.eventHash && radar.hash(linked) !== tracker.eventHash) throw new Error('The calendar event changed. Reopen it before saving.');
  // Complex linked events keep their established Settings/recurrence workflow.
  if (action !== 'keep' && linked && (linked.discord_event_id || linked.recurrence_series_id || linked.recurrence_rule || linked.event_end_at || linked.announcement_count || linked.announcement_channel_id)) throw new Error('Use Calendar Settings for this linked event’s Discord, recurrence or reminder controls. The Tracker item remains waiting.');
  let result;
  const finish = outcome => inbox.markPublished(context, tracker.discoveryId, outcome.record?.id || null, tracker.revision);
  if (cancelled) {
    if (!['cancel', 'keep'].includes(action)) throw new Error('Confirm cancellation or keep the event.');
    result = inbox.transaction(() => {
      current();
      if (action === 'cancel' && linked && !linked.cancelled_at) calendar.cancelOneOffEvent(target.guildId, linked.id, actor, { withinTransaction: true });
      const outcome = { kind: 'event', ...target, record: linked ? inbox.linkedEvent(row) : null };
      finish(outcome); return outcome;
    });
  } else {
    const input = inputFor(draft, actor, `tracker:${context}:${tracker.discoveryId}:${tracker.revision}`);
    if (linked) {
      if (linked.cancelled_at) throw new Error('This calendar event was cancelled. It was not recreated.');
      result = inbox.transaction(() => {
        current();
        const event = calendar.updateEvent(target.guildId, linked.id, { title: input.title, event_date: input.proposedEventDate,
          event_at: input.proposedEventAt, event_timezone: input.proposedEventTimezone, timezone: input.proposedEventTimezone,
          all_day: input.proposedEventAt ? 0 : 1, category: draft.category, description: input.submittedNote, link: input.sourceUrl || '' });
        const outcome = { kind: 'event', ...target, record: event }; finish(outcome); return outcome;
      });
    } else {
      result = calendar.publishOwnerEntry({ ...target, input, actorId: actor, onSaved: outcome => { current(); finish(outcome); } });
    }
  }
  if (result.record) await refresh(client, guild, result.record, linked?.event_date);
  return result;
}
async function refresh(client, guild, event, previousDate = null) {
  const tasks = [scheduler().refreshConfiguredScheduleManagers(guild), scheduler().refreshPublishedCalendar(client, guild.id, event.calendar_type, event.event_date)];
  if (previousDate && previousDate !== event.event_date) tasks.push(scheduler().refreshPublishedCalendar(client, guild.id, event.calendar_type, previousDate));
  await Promise.allSettled(tasks); // Durable success is not undone by a Discord refresh outage.
}
function label(outcome) { return outcome.destinationLabel || (outcome.calendarType === 'community' ? LABELS.harmony : LABELS.stay); }
function time(event) {
  if (event.all_day || !event.event_at) return 'All Day';
  if (!event.event_timezone || !scheduler().validTimezone(event.event_timezone) || !Number.isFinite(Date.parse(event.event_at))) return 'Time / zone not known';
  return new Intl.DateTimeFormat('en-US', { timeZone: event.event_timezone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(event.event_at)) + ` · ${event.event_timezone}`;
}
function eventDate(event) {
  const { validDate, validInstant } = require('./radarCalendarPrefill');
  if (validDate(event.event_date)) return event.event_date;
  if (!validInstant(event.event_at)) return null;
  const zone = scheduler().calendarPresentationTimezone(event);
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(event.event_at));
}
function eventPayload(event, prefix = 'harmony-manager:owner') {
  const embed = new EmbedBuilder().setTitle(p.cardText(event.title, 256)).addFields(
    { name: 'Date', value: p.formatDate(eventDate(event)) || 'Not known', inline: true }, { name: 'Time', value: time(event), inline: true },
    { name: 'Category', value: scheduler().CALENDAR_CATEGORY_LABELS[event.category] || 'Other' });
  const buttons = new ActionRowBuilder();
  if (event.link && /^https?:\/\//.test(event.link) && event.link.length <= 512) buttons.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Original Source').setURL(event.link));
  buttons.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setLabel('Edit Event').setCustomId(`${prefix}:edit:${event.guild_id}:${event.id}`),
    new ButtonBuilder().setStyle(ButtonStyle.Danger).setLabel('Delete Event').setCustomId(`${prefix}:delete:${event.guild_id}:${event.id}`));
  return { content: '', embeds: [embed], components: [buttons], allowedMentions: emptyMentions };
}
function suggestions(guildId, { now = new Date() } = {}) {
  const settings = radarContext(guildId);
  return settings ? radar.listDiscoveries(settings.guild_id).filter(d => {
    if (!['Needs Review', 'Watching'].includes(d.review_state) || d.handoff_result) return false;
    const sources = radar.supportingSources(d.id);
    if (!eligibility(d, sources, { now }).visible) return false;
    // Surprise content remains in Radar with its manual Add action, but is not
    // a calendar suggestion merely because a platform published a video.
    return !sources.some(s => contentIdentity(s).isContent) || Boolean(d.event_date || d.event_at) || sources.some(hasScheduledTiming);
  }) : [];
}
function home(calendarType, guildId, { now = new Date(), past = false, page = 0 } = {}) {
  const today = operatingDay(now);
  const tomorrow = new Date(today + 'T00:00:00Z'); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const next = tomorrow.toISOString().slice(0, 10);
  const all = calendar.listCalendarEvents(guildId, calendarType, '0001-01-01', '9999-12-31').filter(e => eventDate(e) && (past ? eventDate(e) < today : eventDate(e) >= today)).sort((a, b) => eventDate(a).localeCompare(eventDate(b)) || a.id - b.id);
  if (past) all.reverse();
  page = Math.min(Math.max(0, page), Math.max(0, Math.ceil(all.length / 10) - 1));
  const rows = all.slice(page * 10, page * 10 + 10), groups = new Map();
  for (const e of rows) {
    const heading = past ? 'PAST EVENTS' : eventDate(e) === today ? 'TODAY' : eventDate(e) === next ? 'TOMORROW' : 'UPCOMING';
    if (!groups.has(heading)) groups.set(heading, []);
    groups.get(heading).push(`**${p.formatDate(eventDate(e))} · ${p.cardText(e.title, 100)}**\n${time(e)} · ${scheduler().CALENDAR_CATEGORY_LABELS[e.category] || 'Other'}`);
  }
  const embed = new EmbedBuilder().setTitle('📅 ' + (calendarType === 'stray_kids' ? (radarContext(guildId)?.calendar_guild_id === guildId ? 'YOUTIFUL STAY CALENDAR' : 'STRAY KIDS CALENDAR') : (radar.getSettings(guildId)?.enabled ? 'HARMONY SERVER CALENDAR' : 'COMMUNITY CALENDAR')))
    .setDescription([...groups].map(([h, entries]) => `**${h}**\n${entries.join('\n\n')}`).join('\n\n') || (past ? 'No past events.' : 'No upcoming events. Use + Add Event.'));
  const prefix = `harmony-manager:owner`;
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}:add:${calendarType}`).setLabel('+ Add Event').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`${prefix}:suggestions:${calendarType}`).setLabel('Radar Suggestions' + (suggestions(guildId, { now }).length ? ` (${suggestions(guildId, { now }).length})` : '')).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${prefix}:${past ? 'home' : 'past'}:${calendarType}`).setLabel(past ? 'Upcoming Events' : 'Past Events').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`${prefix}:settings:${calendarType}`).setLabel('Settings').setStyle(ButtonStyle.Secondary));
  const components = [controls];
  if (rows.length) components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`${prefix}:view:${guildId}`)
    .setPlaceholder('Open an event').addOptions(rows.map(e => ({ label: p.clip(e.title, 80), description: `${eventDate(e)} · ${p.clip(time(e), 60)}`, value: String(e.id) })))));
  if (all.length > 10) components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}:${past ? 'past' : 'home'}:${calendarType}:${page - 1}`).setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`${prefix}:${past ? 'past' : 'home'}:${calendarType}:${page + 1}`).setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled((page + 1) * 10 >= all.length)));
  return { content: '', embeds: [embed], components, allowedMentions: emptyMentions };
}

function workspaceHome(contextGuildId, targetGuildId, { now = new Date(), past = false, page = 0 } = {}) {
  const base = home("stray_kids", targetGuildId, { now, past, page });
  const trackerInbox = require("../stores/trackerWorkspaceStore");
  const trackerWaiting = trackerInbox.waitingCount(contextGuildId);
  const embed = new EmbedBuilder(base.embeds[0].toJSON()).setTitle("📅 OWNER EVENT WORKSPACE · STRAY KIDS CALENDAR");
  if (trackerWaiting) embed.setDescription(`**TRACKER APPROVALS WAITING · ${trackerWaiting}**\nApproved in the Event Tracker and waiting for your final calendar review. Nothing here is published automatically.\n\n${embed.data.description || ""}`);
  const components = [];
  const primary = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("harmony-manager:owner:add:stray_kids").setLabel("+ Add Event").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("harmony-manager:owner:suggestions:stray_kids").setLabel("Radar Suggestions" + (suggestions(contextGuildId, { now }).length ? ` (${suggestions(contextGuildId, { now }).length})` : "")).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`harmony-manager:owner:workspace${past ? "home" : "past"}:${targetGuildId}:${page}`).setLabel(past ? "Upcoming Events" : "Past Events").setStyle(ButtonStyle.Secondary)
  );
  components.push(primary);
  const trackerRows = trackerInbox.waiting(contextGuildId).slice(0, 25);
  if (trackerRows.length) components.push(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(`harmony-manager:owner:tracker:${targetGuildId}`).setPlaceholder("Tracker approvals waiting")
      .addOptions(trackerRows.map(row => {
        const event = JSON.parse(row.event_json);
        return { label: p.clip((trackerInbox.isCancellation(JSON.parse(row.envelope_json)) ? "CANCELLED · " : "") + (event.title || row.discovery_id), 100), description: p.clip(`${event.original_timing?.date || "Date needed"} · Tracker rev ${row.revision}`, 100), value: row.discovery_id };
      }))
  ));
  const eventSelect = base.components.find(row => row.components?.some(component => component.data?.custom_id?.startsWith("harmony-manager:owner:view:")));
  if (eventSelect) components.push(eventSelect);
  if (base.components.length > 2) {
    const nav = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`harmony-manager:owner:workspace${past ? "past" : "home"}:${targetGuildId}:${Math.max(0, page - 1)}`).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`harmony-manager:owner:workspace${past ? "past" : "home"}:${targetGuildId}:${page + 1}`).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(base.components.at(-1)?.components?.[1]?.data?.disabled === true)
    );
    components.push(nav);
  }
  return { content: "", embeds: [embed], components, allowedMentions: emptyMentions };
}

async function handle(i) {
  const parts = (i.customId || '').split(':');
  if (parts[0] !== 'harmony-manager' || parts[1] !== 'owner') return false;
  try {
    await authorize(i.client, i.guildId, i.user.id);
    const [, , action, arg, value] = parts;
    if (["workspacehome", "workspacepast"].includes(action)) {
      await authorize(i.client, arg, i.user.id);
      await i.update(workspaceHome(i.guildId, arg, { past: action === "workspacepast", page: Number(value) || 0 }));
      return true;
    }
    const editor = () => require('./radarDiscord').entryReview;
    if (action === 'open') { await i.reply({ ...home(arg, i.guildId), flags: MessageFlags.Ephemeral }); return true; }
    if (['home', 'past'].includes(action)) { await i.update(home(arg, i.guildId, { past: action === 'past', page: Number(value) || 0 })); return true; }
    if (action === 'settings') { await i.update({ content: 'Calendar Settings and existing discovery review', embeds: [], components: [...scheduler().managerPanelComponents(arg, i.guildId), new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`harmony-manager:owner:home:${arg}`).setLabel('Calendar').setStyle(ButtonStyle.Secondary))], allowedMentions: emptyMentions }); return true; }
    if (action === 'add') { await i.deferReply({ flags: MessageFlags.Ephemeral }); await editor().openManual(i, arg); return true; }
    if (action === 'tracker') {
      const trackerInbox = require("../stores/trackerWorkspaceStore");
      const row = trackerInbox.get(i.guildId, i.values?.[0]);
      if (!row || !["waiting", "cancelled"].includes(row.status)) throw new Error("That Tracker approval is no longer waiting.");
      await authorize(i.client, arg, i.user.id);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await editor().openTracker(i, row); return true;
    }
    if (['suggestions', 'suggestionspage', 'suggestion'].includes(action)) {
      const settings = radarContext(i.guildId);
      if (!settings) throw new Error('No unique Radar inbox is connected to this calendar.');
      const sourceGuild = await authorize(i.client, settings.guild_id, i.user.id);
      if (action === 'suggestion') {
        const d = suggestions(i.guildId).find(d => String(d.id) === i.values?.[0]);
        if (!d) throw new Error('This Radar item was already handled.');
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        const cap = await resolveAdminCapabilities({ guild: sourceGuild, member: await sourceGuild.members.fetch(i.user.id), userId: i.user.id });
        await editor().open(i, d, cap); return true;
      }
      const list = suggestions(i.guildId), page = Math.max(0, Number(value) || 0), rows = list.slice(page * 25, page * 25 + 25);
      const controls = [];
      if (rows.length) controls.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`harmony-manager:owner:suggestion:${arg}`)
        .setPlaceholder('Choose a Radar suggestion').addOptions(rows.map(d => ({ label: p.clip(d.title, 100), value: String(d.id) })))));
      controls.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`harmony-manager:owner:suggestionspage:${arg}:${Math.max(0, page - 1)}`).setLabel('Previous').setDisabled(page === 0).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`harmony-manager:owner:suggestionspage:${arg}:${page + 1}`).setLabel('Next').setDisabled((page + 1) * 25 >= list.length).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`harmony-manager:owner:home:${arg}`).setLabel('Calendar').setStyle(ButtonStyle.Secondary)));
      const body = { content: rows.length ? 'Radar Suggestions' : 'No Radar suggestions need action.', components: controls, allowedMentions: emptyMentions };
      if (action === 'suggestionspage') await i.update(body); else await i.reply({ ...body, flags: MessageFlags.Ephemeral }); return true;
    }
    if (['view', 'edit', 'delete', 'confirmdelete'].includes(action)) {
      const eventId = Number(value || i.values?.[0]);
      const guild = await authorize(i.client, arg, i.user.id);
      const event = calendar.getEvent(arg, eventId);
      if (!event) throw new Error('That event is no longer available.');
      if (action === 'view') { await i.reply({ ...eventPayload(event), flags: MessageFlags.Ephemeral }); return true; }
      if (action === 'edit') { await i.deferReply({ flags: MessageFlags.Ephemeral }); await editor().openEvent(i, event); return true; }
      if (action === 'delete') { await i.reply({ content: `Delete ${p.cardText(event.title, 150)}? This cancels the calendar event.`, flags: MessageFlags.Ephemeral,
        allowedMentions: emptyMentions, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`harmony-manager:owner:confirmdelete:${arg}:${event.id}`).setLabel('Delete Event').setStyle(ButtonStyle.Danger))] }); return true; }
      if (event.recurrence_series_id || event.recurrence_rule) throw new Error('Use Settings → Cancel Event for recurring-event scope controls.');
      await i.deferUpdate();
      const removed = await scheduler().cancelHarmonyOneOffEvent({ guildId: arg, eventId, cancelledBy: i.user.id, client: i.client, guild });
      if (!removed.handled) throw new Error('Use Settings → Cancel Event for this event’s existing recurrence controls.');
      await scheduler().refreshConfiguredScheduleManagers(guild).catch(() => {});
      await scheduler().refreshConfiguredOwnerEventWorkspace(i.guild).catch(() => {});
      await i.editReply({ content: 'Event deleted.', embeds: [], components: [] }); return true;
    }
    throw new Error('This calendar control is unavailable.');
  } catch (error) {
    const body = { content: error.message, flags: MessageFlags.Ephemeral, allowedMentions: emptyMentions };
    if (i.deferred || i.replied) await i.editReply(body); else await i.reply(body);
    return true;
  }
}
module.exports = { authorize, radarContext, destinations, validateDraft, inputFor, publish, publishTracker, refresh, label, time, eventPayload, suggestions, home, workspaceHome, handle };
