const { randomBytes } = require('node:crypto');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');
const store = require('../stores/radarStore');
const calendar = require('../stores/eventSchedulerStore');
const p = require('./radarPresentation');
const { sourceUrl } = require('./radarChannelPresentation');
const { calendarPrefill } = require('./radarCalendarPrefill');
const translation = require('./radarTranslationService');
const { resolveAdminCapabilities } = require('./operationsStatusService');
const owner = require('./ownerCalendarService');
const scheduler = () => require('./eventSchedulerService');
const TTL = 30 * 60 * 1000;
function suggestedCategory(source, discovery) {
  const title = source?.title || discovery?.title || '';
  if (/merch|goods|グッズ|通信販売|pop[- ]?up|ポップアップ/i.test(title)) return 'shopping';
  if (source?.provider === 'youtube-uploads') return 'content';
  if (discovery?.confidence !== 'rule-based') return 'other';
  if (discovery.category === 'Release' && /\brelease\b|新曲|リリース|발매/i.test(title)) return 'release';
  if (discovery.category === 'Event' && /concert|コンサート|콘서트/i.test(title)) return 'concert';
  if (/livestream|live stream|生配信/i.test(title)) return 'stream';
  return discovery.category === 'Appearance' ? 'appearance' : 'other';
}
function eventDraft(e) {
  return { title: e.title, date: e.event_date || '', time: e.event_at && e.event_timezone && !e.all_day
    ? new Intl.DateTimeFormat('en-GB', { timeZone: e.event_timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(e.event_at)) : '',
  timezone: e.event_timezone || '', category: e.category || 'other', description: e.description || '', sourceUrl: e.link || '' };
}
function createEntryReview({ syncRadarChannel, removeRadarCard }) {
  const sessions = new Map();
  const key = i => `${i.guildId}:${i.user.id}`;
  const id = (s, action) => `harmony-radar:entry:${action}:${s.token}:${s.version}`;
  const button = (s, action, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id(s, action)).setLabel(label).setStyle(style);
  function prune() { for (const [token, s] of sessions) if (s.expires <= Date.now()) sessions.delete(token); }
  function payload(s, notice = '') {
    const d = s.draft, destination = s.destinations.find(t => t.key === s.destination);
    const label = s.outcome ? owner.label(s.outcome) : destination?.label || 'Choose a destination';
    const embed = new EmbedBuilder().setAuthor({ name: '📅 CALENDAR' })
      .setTitle(s.completed ? `✓ ${s.editEvent ? 'Updated' : 'Added to'} ${label}` : p.cardText(d.title, 256) || 'New event')
      .addFields({ name: 'Title', value: p.cardText(d.title, 240) || 'Title needed' },
        { name: 'Date', value: d.date ? p.formatDate(d.date) : 'Date needed', inline: true },
        { name: 'Time', value: d.time ? `${d.time} · ${d.timezone || 'Timezone needed'}` : 'All Day', inline: true },
        { name: 'Category', value: scheduler().CALENDAR_CATEGORY_LABELS[d.category] || 'Other', inline: true },
        { name: 'Calendar', value: label });
    if (d.description) embed.addFields({ name: 'Notes', value: p.cardText(d.description, 500) });
    if (notice) embed.setFooter({ text: p.clip(notice, 500) });
    const rows = [];
    if (s.trackerCancellation && !s.completed) {
      embed.setDescription('Tracker reports this event CANCELLED. The existing calendar event is unchanged until you explicitly confirm.');
      rows.push(new ActionRowBuilder().addComponents(
        button(s, s.confirmCancellation ? 'confirmcancel' : 'reviewcancel', s.confirmCancellation ? 'Confirm Calendar Cancellation' : 'Review Cancellation', ButtonStyle.Danger).setDisabled(s.busy),
        button(s, 'keeptracker', s.editEvent ? 'Keep Calendar Event' : 'Acknowledge Cancellation').setDisabled(s.busy), button(s, 'cancel', 'Close')));
    } else if (!s.completed) {
      if (!s.editEvent) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id(s, 'destination')).setPlaceholder('Destination calendar')
        .setDisabled(s.busy || s.frozen).addOptions(s.destinations.map(t => ({ label: t.label, value: t.key, default: t.key === s.destination })))));
      rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id(s, 'type')).setPlaceholder('Category')
        .setDisabled(s.busy || s.frozen).addOptions(scheduler().CALENDAR_CATEGORIES.map(value => ({ label: scheduler().CALENDAR_CATEGORY_LABELS[value], value, default: value === d.category })))));
      rows.push(new ActionRowBuilder().addComponents(button(s, 'edit', 'Edit Event').setDisabled(s.busy || s.frozen),
        button(s, 'send', s.editEvent ? 'Save Event Changes' : `Add to ${label}`, ButtonStyle.Primary).setDisabled(s.busy),
        ...(!s.source ? [button(s, 'source', 'Source / Notes').setDisabled(s.busy || s.frozen)] : []), button(s, 'cancel', 'Cancel')));
    } else {
      const target = s.outcome;
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`harmony-manager:owner:view:${target.guildId}:${target.record.id}`).setLabel('View Calendar Event').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`harmony-manager:owner:edit:${target.guildId}:${target.record.id}`).setLabel('Edit Event').setStyle(ButtonStyle.Secondary),
        ...(s.discovery ? [button(s, 'remove', 'Remove from Radar')] : []), button(s, 'cancel', 'Close')));
    }
    const sources = new ActionRowBuilder();
    if (s.source) {
      const current = translation.current(s.source);
      const view = p.cardView(s.discovery, s.source, current, { translationConfigured: translation.azureProvider().available, translationUseful: s.useful });
      if (!s.completed && s.owner && view.needsTranslation && !view.translated) sources.addComponents(button(s, 'translate', 'Translate to English').setDisabled(s.translating));
    }
    if (d.sourceUrl) sources.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Original Source').setURL(d.sourceUrl));
    if (sources.components.length) rows.push(sources);
    return { content: '', embeds: [embed], components: rows, allowedMentions: { parse: [] } };
  }
  async function create(i, extra) {
    prune();
    if (sessions.size >= 200) throw new Error('Close an old calendar draft before opening another.');
    const s = { token: randomBytes(12).toString('hex'), actorKey: key(i), channelId: i.channelId, version: 0,
      expires: Date.now() + TTL, busy: false, completed: false, frozen: false, destination: 'stay', ...extra };
    s.destinations ||= owner.destinations(i.guildId, s.discovery?.guild_id);
    if (!s.destinations.some(d => d.key === s.destination)) s.destination = s.destinations[0]?.key;
    if (!s.destinations.length) throw new Error('No calendar destination is configured.');
    sessions.set(s.token, s); return s;
  }
  async function open(i, discovery, capabilities) {
    if(require('./visualTrackerService').hubManaged(discovery.guild_id)){await i.editReply('Review this Radar event in the Event Hub.');return;}
    prune();
    let s = [...sessions.values()].find(s => s.actorKey === key(i) && s.discovery?.id === discovery.id && !s.completed);
    if (!s) {
      const source = p.primarySource(discovery, store.supportingSources(discovery.id));
      if (!source) { await i.editReply('The stored source is unavailable. Nothing was added.'); return; }
      const prefill = calendarPrefill(discovery, source), complete = translation.current(source);
      const pending = discovery.handoff_request ? JSON.parse(discovery.handoff_request) : null;
      const frozen = pending?.input;
      s = await create(i, { discovery, source, owner: capabilities.isGuildOwner, useful: await translation.useful(source),
        frozen: !!pending, destination: pending?.calendarType === 'community' ? 'harmony' : 'stay',
        draft: frozen ? { ...eventDraft({ title: frozen.title, event_date: frozen.proposedEventDate, event_at: frozen.proposedEventAt,
          event_timezone: frozen.proposedEventTimezone, category: JSON.parse(frozen.sourceMetadata || '{}').calendarCategory,
          description: frozen.submittedNote, link: frozen.sourceUrl }) } : {
          title: p.clip(p.cleanTitle(complete?.status === 'ready' ? complete.translated_title : source.title || discovery.title), 120),
          date: prefill.date, time: prefill.timezone ? prefill.time : '', timezone: prefill.timezone,
          description: '', sourceUrl: sourceUrl(source) || '', category: suggestedCategory(source, discovery) } });
    }
    s.expires = Date.now() + TTL;
    await i.editReply(payload(s, s.frozen ? 'A previous submission started. Retry keeps its original destination and values.' : 'Review the fields. The final Add button creates the event.'));
  }
  async function openManual(i, calendarType) {
    const s = await create(i, { destination: calendarType === 'community' ? 'harmony' : 'stay',
      draft: { title: '', date: '', time: '', timezone: '', category: 'other', sourceUrl: '', description: '' } });
    await i.editReply(payload(s));
  }
  async function openTracker(i, trackerRow) {
    const envelope = JSON.parse(trackerRow.envelope_json), event = envelope.event;
    const timing = event.original_timing || {}, viewing = event.viewing || {};
    const evidenceUrl = (envelope.evidence || []).find(item => item?.url)?.url || envelope.owner_input?.source_url || viewing.links?.[0] || "";
    const notes = [viewing.platform ? `Platform: ${viewing.platform}` : "", viewing.instructions || "", envelope.community?.recommendation || ""].filter(Boolean).join("\n");
    const categoryMap = { livestream: "stream", stream: "stream", television: "appearance", tv: "appearance", appearance: "appearance", release: "release", concert: "concert" };
    const inbox = require('../stores/trackerWorkspaceStore');
    const linked = inbox.linkedEvent(trackerRow);
    if (trackerRow.calendar_event_id && !linked) throw new Error('The linked event is missing. It was not recreated.');
    if (linked) await owner.authorize(i.client, linked.guild_id, i.user.id);
    const s = await create(i, {
      trackerCancellation: inbox.isCancellation(envelope), editEvent: linked,
      ...(linked ? { destinations: [{ key: 'stay', label: owner.label({ calendarType: linked.calendar_type }), guildId: linked.guild_id, calendarType: linked.calendar_type }] } : {}),
      tracker: { discoveryId: trackerRow.discovery_id, revision: trackerRow.revision, eventHash: linked ? store.hash(linked) : null },
      destination: "stay",
      draft: {
        title: p.clip(event.title || linked?.title || "Tracker cancellation", 120), date: timing.date || linked?.event_date || "", time: timing.start_time || "",
        timezone: timing.start_time ? (timing.timezone || "") : "", category: categoryMap[String(event.type || "").toLowerCase()] || "other",
        sourceUrl: evidenceUrl, description: p.clip(notes, 500)
      }
    });
    if (s.trackerCancellation && linked) s.draft = { ...eventDraft(linked), sourceUrl: evidenceUrl || linked.link || "" };
    await i.editReply(payload(s, `Approved in Event Tracker · revision ${trackerRow.revision}. Review here, then Add to Calendar when you are ready.`));
  }
  async function openEvent(i, event) {
    if (event.event_end_at || (event.description || "").length > 500 || (event.title || "").length > 120 || (event.link || "").length > 512 || event.discord_event_id || event.recurrence_series_id || event.recurrence_rule || event.announcement_count || event.announcement_channel_id) {
      const panel = calendar.getManagerPanel(event.guild_id, event.calendar_type);
      const link = panel?.channel_id && panel?.message_id ? `\nhttps://discord.com/channels/${event.guild_id}/${panel.channel_id}/${panel.message_id}` : '';
      await i.editReply('Use Calendar Settings → Edit Event for this event’s existing Discord, reminder or recurrence controls.' + link); return;
    }
    const s = await create(i, { editEvent: event, draft: eventDraft(event), destination: event.calendar_type === 'community' ? 'harmony' : 'stay',
      destinations: [{ key: event.calendar_type === 'community' ? 'harmony' : 'stay', label: owner.label({ calendarType: event.calendar_type }), guildId: event.guild_id, calendarType: event.calendar_type }] });
    await i.editReply(payload(s));
  }
  async function handle(i) {
    const match = /^harmony-radar:entry:(edit|save|type|destination|source|savesource|translate|send|remove|cancel|refresh|reviewcancel|confirmcancel|keeptracker):([a-f0-9]{24}):(\d+)$/.exec(i.customId || '');
    if (!match) return false;
    const [, action, token, version] = match;
    const fail = content => i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (['save', 'savesource'].includes(action) !== Boolean(i.isModalSubmit?.())) { await fail('Use the current calendar editor controls.'); return true; }
    prune(); const s = sessions.get(token);
    if (!s || s.actorKey !== key(i) || s.channelId !== i.channelId) { await fail('This private draft expired or Harmony restarted. Reopen the calendar entry.'); return true; }
    try {
      await owner.authorize(i.client, i.guildId, i.user.id);
      if (s.discovery) {
        require('./visualTrackerService').requireHubReview(s.discovery.guild_id);
        await owner.authorize(i.client, s.discovery.guild_id, i.user.id);
        if (!store.getSettings(s.discovery.guild_id)?.enabled) throw new Error('This Radar inbox is no longer enabled.');
      }
    } catch (error) { await fail(error.message); return true; }
    s.expires = Date.now() + TTL;
    if (['edit', 'save', 'type', 'destination', 'source', 'savesource', 'send', 'reviewcancel', 'confirmcancel', 'keeptracker'].includes(action) && Number(version) !== s.version) { await fail('This entry changed. Use its current controls.'); return true; }
    if (['edit', 'save', 'type', 'destination', 'source', 'savesource'].includes(action) && (s.busy || s.frozen || s.completed)) { await fail('This submission is already started or completed. Its saved values cannot be rewritten.'); return true; }
    if (action === 'edit' || action === 'source') {
      const modal = new ModalBuilder().setCustomId(id(s, action === 'edit' ? 'save' : 'savesource')).setTitle('Edit calendar event');
      const fields = action === 'edit' ? [['title', 'Title', true, 120], ['date', 'Date YYYY-MM-DD', false, 10],
        ['time', 'Time HH:MM (blank = All Day)', false, 5], ['timezone', 'Time Zone (required with time)', false, 80], ['description', 'Notes (optional)', false, 500]]
        : [['sourceUrl', 'Original Source URL (optional)', false, 512], ['description', 'Notes (optional)', false, 500]];
      for (const [field, label, required, max] of fields) {
        const input = new TextInputBuilder().setCustomId(field).setLabel(label).setRequired(required).setMaxLength(max)
          .setStyle(field === 'description' ? TextInputStyle.Paragraph : TextInputStyle.Short);
        if (s.draft[field]) input.setValue(p.clip(s.draft[field], max));
        modal.addComponents(new ActionRowBuilder().addComponents(input));
      }
      await i.showModal(modal); return true;
    }
    if (action === 'cancel') { sessions.delete(token); await i.update({ content: 'Calendar editor closed.', embeds: [], components: [] }); return true; }
    if (action === 'save' || action === 'savesource') {
      const draft = { ...s.draft };
      for (const field of action === 'save' ? ['title', 'date', 'time', 'timezone', 'description'] : ['sourceUrl', 'description']) draft[field] = i.fields.getTextInputValue(field).trim();
      try { owner.validateDraft(draft); } catch (error) { await fail(error.message); return true; }
      s.draft = draft; s.version++;
    }
    if (action === 'type' || action === 'destination') {
      const value = i.values?.[0];
      if (!(action === 'type' ? scheduler().CALENDAR_CATEGORIES.includes(value) : s.destinations.some(t => t.key === value))) { await fail('Choose a current calendar option.'); return true; }
      if (action === 'type') s.draft.category = value; else s.destination = value;
      s.version++;
    }
    if (action === 'remove') {
      if (!s.completed || !s.discovery) { await fail('Add the event before removing it from Radar.'); return true; }
      await i.deferUpdate(); await removeRadarCard(i.client, s.discovery.guild_id, s.discovery.id);
      await i.editReply(payload(s, 'Removed from Radar. The calendar event is unchanged.')); return true;
    }
    if (action === 'translate') {
      if (!s.source || !s.owner) { await fail('Only the Radar server owner can request translation.'); return true; }
      const guild = await owner.authorize(i.client, s.discovery.guild_id, i.user.id);
      if (guild.ownerId !== i.user.id) { await fail('Only the Radar server owner can request translation.'); return true; }
      await i.deferUpdate(); s.translating = true;
      try {
        await i.editReply(payload(s, 'Translating… Your calendar edits are unchanged.'));
        const result = await translation.request(s.source);
        if (sessions.has(token)) {
          await syncRadarChannel(i.client, s.discovery.guild_id, { priorityDiscoveryId: s.discovery.id });
          // A translation never overwrites the owner's draft, including title.
          s.translating = false;
          await i.editReply(payload(s, result.status === 'ready' ? 'Radar translated. Your calendar edits are unchanged.' : 'Translation unavailable. Your entry is unchanged.'));
        }
      } finally { s.translating = false; } return true;
    }
    if (['reviewcancel', 'confirmcancel', 'keeptracker'].includes(action)) {
      if (!s.trackerCancellation || s.completed || s.busy) { await fail('Use the current Tracker cancellation controls.'); return true; }
      if (action === 'reviewcancel') { s.confirmCancellation = true; s.version++; await i.update(payload(s)); return true; }
      if (action === 'confirmcancel' && !s.confirmCancellation) { await fail('Review cancellation before confirming.'); return true; }
      s.busy = true;
      try {
        await i.deferUpdate();
        await owner.publishTracker(i.client, i.guildId, i.user.id, s.draft, s.destination, s.tracker, action === 'confirmcancel' ? 'cancel' : 'keep');
        s.completed = true;
        await scheduler().refreshConfiguredOwnerEventWorkspace(i.guild).catch(() => {});
        await i.editReply({ content: action === 'confirmcancel' ? 'Calendar cancellation confirmed.' : 'Tracker cancellation reviewed. Calendar unchanged.', embeds: [], components: [] });
      } catch (error) { await i.editReply(payload(s, error.message)); } finally { s.busy = false; }
      return true;
    }
    if (action === 'send') {
      if (s.busy) { await fail('This event is being saved.'); return true; }
      if (s.completed) { await i.update(payload(s)); return true; }
      try { if (!s.frozen) owner.validateDraft(s.draft, true); } catch (error) { await fail(error.message); return true; }
      s.busy = true;
      try {
        await i.deferUpdate();
        if (s.tracker) {
          s.outcome = await owner.publishTracker(i.client, i.guildId, i.user.id, s.draft, s.destination, s.tracker);
        } else if (s.editEvent) {
          const target = await owner.authorize(i.client, s.editEvent.guild_id, i.user.id);
          const latest = calendar.getEvent(target.id, s.editEvent.id);
          if (!latest || store.hash(latest) !== store.hash(s.editEvent)) throw new Error('This event changed. Reopen it before editing.');
          const input = owner.inputFor(s.draft, i.user.id, 'edit');
          const e = calendar.updateEvent(target.id, latest.id, { title: input.title, event_date: input.proposedEventDate,
            event_at: input.proposedEventAt, event_timezone: input.proposedEventTimezone, timezone: input.proposedEventTimezone,
            all_day: !input.proposedEventAt ? 1 : 0, category: s.draft.category, description: input.submittedNote, link: input.sourceUrl || '' });
          s.outcome = { kind: 'event', guildId: target.id, calendarType: e.calendar_type, record: e };
          await owner.refresh(i.client, target, e, latest.event_date);
        } else s.outcome = await owner.publish(i.client, i.guildId, i.user.id, s.draft, s.destination, s.discovery?.guild_id, s.discovery?.id);
        s.draft = eventDraft(s.outcome.record); s.completed = true;
        const workspaceGuild = i.client.guilds.cache.get(i.guildId) || await i.client.guilds.fetch(i.guildId).catch(() => null);
        if (workspaceGuild) await scheduler().refreshConfiguredOwnerEventWorkspace(workspaceGuild).catch(() => {});
        if (s.discovery) await syncRadarChannel(i.client, s.discovery.guild_id, { priorityDiscoveryId: s.discovery.id });
      } catch (error) {
        s.frozen = !!(s.discovery && store.getDiscovery(s.discovery.guild_id, s.discovery.id)?.handoff_request);
        s.busy = false;
        if (!i.deferred) throw error;
        await i.editReply(payload(s, error.message)); return true;
      }
      s.busy = false; await i.editReply(payload(s)); return true;
    }
    await i.update(payload(s)); return true;
  }
  return { open, openManual, openTracker, openEvent, handle };
}
module.exports = { createEntryReview };
