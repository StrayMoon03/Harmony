const { createHash } = require("node:crypto");
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle, MessageFlags,
} = require("discord.js");
const store = require("../stores/radarStore");
const { resolveAdminCapabilities } = require("./operationsStatusService");
const { submitCalendarCandidate, localToUtc, validTimezone, refreshConfiguredScheduleManagers } = require("./eventSchedulerService");
const calendarStore = require("../stores/eventSchedulerStore");
const { calendarPrefill, validDate } = require("./radarCalendarPrefill");

const { contentLabel } = require("./radarContent");
const presentation = require("./radarPresentation");
const { channelView, sourceUrl, compactTiming } = require("./radarChannelPresentation");
const translation = require("./radarTranslationService");
const { classifyObservation } = require("./radarClassification");
const { eligibility } = require("./radarInboxEligibility");
const deliveries = new Map();
const handoffs = new Map();
const entryReview = require("./radarEntryReview").createEntryReview({ syncRadarChannel, removeRadarCard });
const EXISTENCE_CHECK_MS = 60 * 60 * 1000;
function payload(discovery, sources, options = {}) {
  const source = presentation.primarySource(discovery, sources);
  const currentTranslation = options.translation || (source ? translation.current(source) : null);
  const view = presentation.cardView(discovery, source, currentTranslation, { translationConfigured: translation.azureProvider().available, translationUseful: options.translationUseful });
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("harmony-radar:ignore:" + discovery.id).setLabel("Ignore").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("harmony-radar:watch:" + discovery.id).setLabel("Watch for Details").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("harmony-radar:calendar:" + discovery.id).setLabel("Add to Calendar").setStyle(ButtonStyle.Primary)
      .setDisabled(Boolean(discovery.handoff_result) || !sourceUrl(source)),
  );
  if (source && view.needsTranslation && !view.translated) controls.addComponents(
    new ButtonBuilder().setCustomId("harmony-radar:translate:" + discovery.id).setLabel(
      view.language === "Translation pending" ? "Translating…" : "Translate to English")
      .setStyle(ButtonStyle.Secondary).setDisabled(view.language === "Translation pending"));
  const tracker=require('./visualTrackerService');
  if(tracker.hubManaged(discovery.guild_id)){
    controls.components.splice(0,3);
    controls.addComponents(new ButtonBuilder().setCustomId('harmony-radar:hub:'+discovery.id).setLabel('Event Hub Status').setStyle(ButtonStyle.Secondary));
    const url=tracker.hubUrl();if(url)controls.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Review in Event Hub').setURL(url));
  }
  const card = channelView(discovery, source, view, currentTranslation, options.now);
  if (card.url) controls.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Original Source").setURL(card.url));
  const embed = new EmbedBuilder().setTitle(card.title).setAuthor({ name: "🔎 RADAR" })
    .setColor(discovery.review_state === "Watching" ? 0xfee75c : 0x5865f2)
    .addFields(...compactTiming(discovery, source),
      { name: "Category", value: presentation.cardText(contentLabel(discovery, source), 80), inline: true },
      { name: "Source", value: card.source });
  if (discovery.handoff_result && !tracker.hubManaged(discovery.guild_id)) {
    // Keep a successfully handled card until the owner explicitly removes it.
    controls.components.splice(0, 3);
    controls.addComponents(new ButtonBuilder().setCustomId("harmony-radar:remove:" + discovery.id).setLabel("Remove from Radar").setStyle(ButtonStyle.Secondary));
  }
  if (card.url) embed.setURL(card.url);
  return { embeds: [embed], components: [controls], allowedMentions: { parse: [] } };
}
async function recoverMessage(channel, client, discovery, reference) {
  if (reference.message_id) {
    try { return await channel.messages.fetch({ message: reference.message_id, force: true }); }
    catch (error) {
      if (error.code !== 10008) throw error;
      Object.assign(reference, store.resetDeletedDelivery(discovery.id, channel.id));
    }
  }
  let before = reference.recovery_before;
  for (let page = 0; page < 2; page++) {
    const history = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    for (const message of history.values()) {
      // New cards retain immutable identity in their existing controls, without
      // displaying an internal ID. Keep legacy-footer recovery for old cards.
      const controlMatch = message.components?.some(row => row.components?.some(button =>
        ["ignore", "watch", "calendar", "translate", "remove", "hub"].some(action =>
          (button.customId || button.data?.custom_id || button.custom_id) === `harmony-radar:${action}:${discovery.id}`)));
      if (message.author?.id === client.user.id && (controlMatch || message.embeds?.[0]?.footer?.text === "SKZ Radar #" + discovery.id)) return message;
    }
    const oldest = [...history.values()].at(-1);
    if (!oldest || history.size < 100 || oldest.createdTimestamp < Date.parse(reference.started_at) - 60000) return null;
    before = oldest.id;
  }
  store.saveRecoveryProgress(discovery.id, channel.id, before);
  throw Object.assign(new Error("Radar message recovery is continuing through saved channel history."), { code: "RADAR_RECOVERY_PENDING" });
}
async function syncRadarChannel(client, guildId, { now = new Date(), priorityDiscoveryId = null } = {}) {
  if (deliveries.has(guildId)) return deliveries.get(guildId);
  const job = (async () => {
    const settings = store.getSettings(guildId);
    if (!settings?.enabled) return;
    try {
      const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId);
      const channel = guild.channels.cache.get(settings.channel_id) || await guild.channels.fetch(settings.channel_id);
      if (!channel?.isTextBased() || !channel.messages?.fetch) throw new Error("Radar destination is unavailable.");
      // Inbox eligibility is read-only: past items retain their owner state and
      // evidence. Remove only existing cards, with the same bounded recovery.
      const visible = discovery => eligibility(discovery, store.supportingSources(discovery.id), { now }).visible;
      let cleanupFailure = null;
      const hidden = store.listDiscoveries(guildId).filter(d => !visible(d))
        .map(d => ({ d, ref: store.existingDelivery(d.id, channel.id) })).filter(x => x.ref);
      for (const { d, ref } of hidden.slice(0, 20)) {
        try { await deleteRadarMessage(channel, client, d, ref); }
        catch (error) { cleanupFailure = deliveryError(error); }
      }
      const queue = (await Promise.all(store.listDiscoveries(guildId).map(async (saved) => {
        const sources = store.supportingSources(saved.id);
        const source = presentation.primarySource(saved, sources);
        const discovery = source ? store.saveClassification(guildId, saved.id, classifyObservation(source, { title: source.title, summary: source.summary, metadata: source.metadata, url: source.canonical_url })) : saved;
        if (!visible(discovery) || require("./visualTrackerService").suppressDiscord(discovery)) return null;
        const body = payload(discovery, sources, { translationUseful: source ? await translation.useful(source) : false, now });
        const fingerprint = store.hash(body);
        const reference = store.delivery(discovery.id, channel.id);
        const changed = reference.delivered_hash !== fingerprint || !reference.message_id;
        return { discovery, body, fingerprint, reference, changed };
      }))).filter(Boolean).filter(({ reference, changed }) => changed || !reference.checked_at ||
        now.getTime() - Date.parse(reference.checked_at) >= EXISTENCE_CHECK_MS)
        // New/edited cards first, then oldest existence checks: a busy room must
        // not permanently starve later cards behind the same first twenty.
        .sort((a, b) => Number(b.discovery.id === priorityDiscoveryId) - Number(a.discovery.id === priorityDiscoveryId) || Number(b.changed) - Number(a.changed) ||
          Date.parse(a.reference.checked_at || a.reference.started_at) - Date.parse(b.reference.checked_at || b.reference.started_at) || a.discovery.id - b.discovery.id);
      let failure = cleanupFailure;
      for (const { discovery, body, fingerprint, reference } of queue.slice(0, 20)) {
        try {
          if (!visible(store.getDiscovery(guildId, discovery.id))) continue;
          const existing = await recoverMessage(channel, client, discovery, reference);
          if (!visible(store.getDiscovery(guildId, discovery.id))) {
            if (existing?.author?.id === client.user.id) await existing.delete();
            store.deleteDelivery(discovery.id, channel.id); continue;
          }
          if (existing && existing.author?.id !== client.user.id) throw new Error("Saved Radar message belongs to another author.");
          // Restart from the head if a send succeeds but saving its ID crashes.
          if (!existing) store.saveRecoveryProgress(discovery.id, channel.id, null);
          const message = existing ? (reference.delivered_hash === fingerprint ? existing : await existing.edit(body)) : await channel.send({
            ...body, nonce: createHash("sha256").update(reference.token).digest("hex").slice(0, 24), enforceNonce: true,
          });
          if (!visible(store.getDiscovery(guildId, discovery.id))) {
            // Ignore or expiry may have removed the delivery row during an in-flight send.
            // Delete the actual returned message, without recreating an inbox delivery.
            if (message.author?.id === client.user.id) {
              try { await message.delete(); } catch (error) {
                if (error.code !== 10008) { store.delivery(discovery.id, channel.id); store.saveDelivery(discovery.id, channel.id, message.id, fingerprint, now.toISOString()); throw error; }
              }
            }
            store.deleteDelivery(discovery.id, channel.id);
          } else store.saveDelivery(discovery.id, channel.id, message.id, fingerprint, now.toISOString());
        } catch (error) { failure = deliveryError(error); }
      }
      store.setDeliveryError(guildId, failure);
    } catch (error) { store.setDeliveryError(guildId, deliveryError(error)); }
  })();
  deliveries.set(guildId, job);
  try { await job; } finally { deliveries.delete(guildId); }
}
async function deleteRadarMessage(channel, client, discovery, reference) {
  const message = await recoverMessage(channel, client, discovery, reference);
  if (message) {
    if (message.author?.id !== client.user.id) throw new Error("Saved Radar delivery is not Harmony's message.");
    try { await message.delete(); } catch (error) { if (error.code !== 10008) throw error; }
  }
  store.deleteDelivery(discovery.id, channel.id);
}
async function removeRadarCard(client, guildId, discoveryId) {
  const discovery = store.getDiscovery(guildId, discoveryId), settings = store.getSettings(guildId);
  if (!discovery || !settings?.enabled) throw new Error("This Radar inbox is unavailable.");
  store.dismissDiscovery(guildId, discoveryId); // Persist first; never resurrect after deletion failure.
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId);
  try {
    const channel = guild.channels.cache.get(settings.channel_id) || await guild.channels.fetch(settings.channel_id);
    if (!channel?.messages?.fetch) throw new Error("Decision saved. Harmony cannot remove the card until channel access is restored.");
    const ref = store.existingDelivery(discoveryId, channel.id);
    if (ref) await deleteRadarMessage(channel, client, discovery, ref);
  } finally {
    // Refresh existing panels only, including the cross-server Suggestions count.
    // A panel outage cannot undo the saved Ignore decision or recreate a card.
    const targets = new Set([guildId, settings.calendar_guild_id].filter(Boolean));
    await Promise.allSettled([...targets].map(async id => {
      const target = client.guilds.cache.get(id) || await client.guilds.fetch(id);
      await refreshConfiguredScheduleManagers(target);
    }));
  }
}
function deliveryError(error) {
  if (error.code === 50013 || error.code === 50001) return "Harmony cannot read or post in the Radar destination. Check its channel access.";
  if (error.code === "RADAR_RECOVERY_PENDING") return "Radar message recovery is continuing through saved channel history.";
  return "Radar delivery could not complete. Discoveries remain saved for review.";
}
function calendarModal(discovery) {
  const source = presentation.primarySource(discovery, store.supportingSources(discovery.id));
  const prefill = calendarPrefill(discovery, source);
  const modal = new ModalBuilder().setCustomId("harmony-radar:handoff:" + discovery.id).setTitle("Send to calendar review");
  for (const [id, label, value, required] of [
    ["date", "Calendar date YYYY-MM-DD", validDate(prefill.date) ? prefill.date : "", true],
    ["time", "Local time HH:MM (blank = date only)", prefill.time, false],
    ["timezone", "Time zone, such as America/New_York", prefill.timezone, false],
  ]) {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(id === "date" ? 10 : id === "time" ? 5 : 80);
    if (value) input.setValue(value);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}
async function performHandoff(client, guildId, discoveryId, actorId, details) {
  require('./visualTrackerService').requireHubReview(guildId);
  const discovery = store.getDiscovery(guildId, discoveryId);
  const settings = store.getSettings(guildId);
  if (!discovery || !settings?.enabled) throw new Error("This Radar discovery is unavailable.");
  if (!settings.calendar_guild_id) throw new Error("Configure a calendar server with /harmony-radar calendar-target before handoff.");
  const completed = discovery.handoff_result ? JSON.parse(discovery.handoff_result) : null;
  const pending = discovery.handoff_request ? JSON.parse(discovery.handoff_request) : null;
  const targetId = completed?.guildId || pending?.guildId || settings.calendar_guild_id;
  const target = client.guilds.cache.get(targetId) || await client.guilds.fetch(targetId);
  const actor = await target.members.fetch(actorId);
  const capabilities = await resolveAdminCapabilities({ guild: target, member: actor, userId: actorId });
  if (!capabilities.canDiagnose) throw new Error("Calendar handoff requires admin access in the selected calendar server.");
  if (completed) return { ...completed, replayed: true };
  if (pending) details = pending.details;
  const date = String(details.date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + "T00:00:00Z")) ||
      new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) {
    throw new Error("Provide a valid calendar date. The Radar discovery is still saved.");
  }
  const time = String(details.time || "").trim();
  const timezone = String(details.timezone || "").trim();
  if (timezone && !validTimezone(timezone)) throw new Error("Provide a valid time zone.");
  if (time && (!/^\d{2}:\d{2}$/.test(time) || !timezone)) throw new Error("A timed event needs HH:MM and a time zone.");
  const at = time ? localToUtc(date, time, timezone) : null;
  if (time && !at) throw new Error("The date or local time is invalid.");
  const title = details.title === undefined ? discovery.title : String(details.title).trim();
  const description = details.description === undefined ? discovery.summary : String(details.description).trim();
  if (details.title !== undefined && (!title || title.length > 120)) throw new Error("Provide a calendar title up to 120 characters.");
  if (details.description !== undefined && description.length > 500) throw new Error("Keep calendar notes within 500 characters.");
  const categories = require("./eventSchedulerService").CALENDAR_CATEGORIES;
  if (details.category !== undefined && !categories.includes(details.category)) throw new Error("Choose an existing calendar type.");
  const sources = store.supportingSources(discovery.id);
  const source = sources[0];
  if (!source) throw new Error("This discovery has no saved source evidence.");
  // Existing candidate identity makes a retry safe even after a crash before saving the Radar reference.
  const input = {
    guildId: target.id, title, proposedEventDate: date,
    proposedEventAt: at?.toISOString() || null, proposedEventTimezone: timezone || null,
    sourceUrl: source.canonical_url, sourceProvider: "skz-radar", discoveryKey: "radar:" + guildId + ":" + discovery.id,
    sourceType: "radar_handoff", skipEnrichment: true, submitterId: actorId, submittedNote: description,
    sourceMetadata: JSON.stringify({ allDay: !time, ...(details.category !== undefined ? { calendarCategory: details.category } : {}) }),
    sourceProvenance: sources.map((item) => ({
      provider: item.provider, sourceName: item.provider, sourceId: item.item_id,
      sourceUrl: item.canonical_url, originalTitle: item.title, retrievedAt: item.discovered_at,
    })),
  };
  // Freeze target, details and source across a crash between the calendar write and Radar save.
  const request = store.reserveHandoff(guildId, discovery.id, { guildId: target.id, details, input });
  if (request.guildId !== target.id) return performHandoff(client, guildId, discoveryId, actorId, details);
  const result = await submitCalendarCandidate(null, request.input);
  let outcome;
  if (result.candidate) outcome = { kind: "candidate", disposition: result.duplicate ? "existing_candidate" : "created_candidate",
    reason: result.duplicateReason || null, guildId: target.id, record: result.candidate };
  else if (result.canonicalEvent) {
    const event = store.calendarEvent(target.id, result.canonicalEvent.id);
    if (event) outcome = { kind: "event", disposition: "existing_event", reason: result.duplicateReason || null, guildId: target.id, record: event };
  }
  if (!outcome) throw new Error("Calendar did not return a candidate or existing event. The discovery remains saved.");
  store.saveHandoff(guildId, discovery.id, outcome);
  return outcome;
}
async function handoff(client, guildId, discoveryId, actorId, details) {
  // Serialize per discovery; each queued actor still passes its own target authorization.
  const key = guildId + ":" + discoveryId;
  const previous = handoffs.get(key) || Promise.resolve();
  const job = previous.catch(() => {}).then(() => performHandoff(client, guildId, discoveryId, actorId, details));
  handoffs.set(key, job);
  try {
    const outcome = await job;
    // Refresh existing review controls only: never install channels/panels or publish.
    const target = client.guilds.cache.get(outcome.guildId);
    if (target) await refreshConfiguredScheduleManagers(target).catch(() => {});
    return outcome;
  } finally { if (handoffs.get(key) === job) handoffs.delete(key); }
}
function handoffFeedback(outcome) {
  if (outcome.kind === "event") return "Linked to existing calendar event #" + outcome.record.id + ". No new event was published.";
  if (outcome.record.status !== "open") return "Linked to existing calendar candidate #" + outcome.record.id +
    " (" + outcome.record.status + "). Its existing decision was preserved; no new event was published.";
  const panel = calendarStore.getManagerPanel(outcome.guildId, "stray_kids");
  const location = panel?.channel_id && panel?.message_id
    ? `[Stray Kids Schedule Manager](https://discord.com/channels/${outcome.guildId}/${panel.channel_id}/${panel.message_id}) → **Review Discovered Events**`
    : "**Stray Kids Schedule Manager → Review Discovered Events**, or /harmony-calendar review in the configured calendar server";
  return `Saved calendar candidate #${outcome.record.id} for review (${outcome.record.proposed_event_date || "date pending"}).\nOpen ${location}.\n${panel ? "If the manager message is unavailable, use /harmony-calendar review in the configured calendar server.\n" : ""}It is awaiting explicit approval and will not appear on the published month calendar yet.`;
}
async function handleRadarInteraction(interaction) {
  if (await entryReview.handle(interaction)) return true;
  const match = /^harmony-radar:(ignore|watch|calendar|handoff|translate|remove|hub):(\d+)$/.exec(interaction.customId || "");
  if (!match) return false;
  const [, action, rawId] = match;
  const isModal = interaction.isModalSubmit?.();
  if ((action === "handoff") !== Boolean(isModal)) return false;
  if (isModal || action === "translate" || action === "calendar") await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  else await interaction.deferUpdate();
  const capabilities = await resolveAdminCapabilities({ guild: interaction.guild, member: interaction.member, userId: interaction.user?.id });
  const settings = store.getSettings(interaction.guildId);
  const discovery = store.getDiscovery(interaction.guildId, Number(rawId));
  if (!capabilities.canDiagnose || !settings?.enabled || !discovery ||
      interaction.channelId !== settings.channel_id) {
    const content = "Use Radar from its configured Harmony server channel with admin access.";
    if (interaction.deferred) {
      if (isModal || action === "translate" || action === "calendar") await interaction.editReply(content);
      else await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    return true;
  }
  if(require('./visualTrackerService').hubManaged(interaction.guildId) && ['hub','calendar','handoff','ignore','watch','remove'].includes(action)){
    const url=require('./visualTrackerService').hubUrl();
    const body={content:'Review, edit and approve this event in the Event Hub. '+(url||'Event Hub configuration is incomplete; the discovery remains saved.'),flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}};
    if(['calendar','handoff'].includes(action))await interaction.editReply(body);else await interaction.followUp(body);return true;
  }
  if (discovery.review_state === "Ignored") {
    const body = { content: "This item was removed from Radar. Its decision is preserved.", flags: MessageFlags.Ephemeral };
    if (["calendar", "translate", "handoff"].includes(action)) await interaction.editReply(body); else await interaction.followUp(body);
    return true;
  }
  if (action === "ignore" || action === "remove") {
    if (action === "remove" && !discovery.handoff_result) {
      await interaction.followUp({ content: "This item has not completed its calendar action.", flags: MessageFlags.Ephemeral }); return true;
    }
    try { await removeRadarCard(interaction.client, interaction.guildId, discovery.id); }
    catch (error) { await interaction.followUp({ content: error.message, flags: MessageFlags.Ephemeral }); }
    return true;
  }
  if (action === "translate") {
    if (!capabilities.isGuildOwner) {
      await interaction.editReply("Only the Harmony server owner can request translation.");
      return true;
    }
    const source = presentation.primarySource(discovery, store.supportingSources(discovery.id));
    if (!source) { await interaction.editReply("The original source is unavailable. Discovery remains saved."); return true; }
    await interaction.editReply("Translating to English…");
    const work = translation.request(source);
    await syncRadarChannel(interaction.client, interaction.guildId, { priorityDiscoveryId: discovery.id });
    const result = await work;
    const latest = presentation.primarySource(store.getDiscovery(interaction.guildId, discovery.id), store.supportingSources(discovery.id));
    const unchanged = latest && latest.id === source.id && store.hash([latest.title, latest.summary]) === store.hash([source.title, source.summary]);
    await syncRadarChannel(interaction.client, interaction.guildId, { priorityDiscoveryId: discovery.id });
    await interaction.editReply(!unchanged ? "Source changed during translation. No stale result was applied; request translation of the current source."
      : result.status === "ready" ? (store.getSettings(interaction.guildId)?.delivery_error
        ? "English translation saved; Discord card update unavailable. Cached result and discovery remain saved."
        : "English translation ready. Radar card refreshed.")
      : result.status === "skipped" ? "This source already appears to be English."
      : result.error === "translator_free_quota_exhausted" ? "Free translation allowance exhausted. No automatic retry or provider fallback."
      : result.status === "pending" ? "Translation is already in progress. No additional request was sent."
      : result.status === "unavailable" ? "Translation not configured. Discovery remains saved."
      : "Translation unavailable" + (result.error ? " (" + result.error + ")" : "") + ". Discovery remains saved; no automatic retry.");
    return true;
  }
  if (action === "calendar") {
    if (discovery.handoff_result) await interaction.editReply("This discovery has already completed its calendar handoff.");
    else await entryReview.open(interaction, discovery, capabilities);
    return true;
  }
  if (action === "handoff") {
    try {
      const outcome = await handoff(interaction.client, interaction.guildId, discovery.id, interaction.user.id, {
        date: interaction.fields.getTextInputValue("date"), time: interaction.fields.getTextInputValue("time"),
        timezone: interaction.fields.getTextInputValue("timezone"),
      });
      await interaction.editReply(handoffFeedback(outcome));
    } catch (error) {
      await interaction.editReply(error.message);
    }
  } else store.setReviewState(interaction.guildId, discovery.id, action === "ignore" ? "Ignored" : "Watching");
  await syncRadarChannel(interaction.client, interaction.guildId);
  return true;
}
module.exports = { entryReview, removeRadarCard, payload, recoverMessage, syncRadarChannel, calendarModal, handoff, handoffFeedback, handleRadarInteraction };
