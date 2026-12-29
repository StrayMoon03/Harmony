const test = require("node:test");
const assert = require("node:assert/strict");
const { ChannelType, GuildScheduledEventEntityType, GuildScheduledEventStatus } = require("discord.js");
const {
  parseEvent, localToUtc, buildCalendarMessages, parseManagerDraft,
  managerPanelContent, managerPanelComponents, managerCalendarType,
  managerModal, handleEventSchedulerInteraction, isEventSchedulerInteraction,
  installScheduleManagers, refreshConfiguredScheduleManagers, managerPanelPayload, publishMonthlyCalendar, refreshPublishedCalendar,
  buildYoutifulCalendarMessages, YOUTIFUL_EVENT_TYPES, YOUTIFUL_EVENT_TYPE_ICONS, YOUTIFUL_TIMEZONE_OPTIONS,
  SKZ_TIMEZONE_OPTIONS,
  applyRecurringChanges,
  interestedStateSupport,
  handleReminderInteraction,
  nativeEventEndTime,
  syncNativeScheduledEvent,
  reconciliationPayload,
  reconciliationReviewPayload,
  handleGuildScheduledEventCreate,
  handleGuildScheduledEventUpdate,
  handleGuildScheduledEventDelete,
  registerScheduledEventListeners,
  markPendingNativeCreate,
  clearPendingNativeCreate,
  markPendingNativeDelete,
  announcementChannelMenu,
  announcementEventIds,
  announcementEditorModal,
  sendImmediateCalendarAnnouncement,
  addNativeEventToCalendar,
  upcomingCalendarEvents,
  nativeSeriesOccurrences,
  syncDiscordRecurringSeries,
  normalizeCalendarAnnouncementBody,
  processScheduledAnnouncements,
  formatAnnouncementCountdown,
  calendarDateInTimezone,
  calendarCutoffBoundary,
  nativeCutoffDate,
  nativeDescriptionOccurrences,
} = require("../src/services/eventSchedulerService");
const store = require("../src/stores/eventSchedulerStore");
const { getDb } = require("../src/db/sqlite");
const { normalizeRecurrenceRule, generateRecurringOccurrences, generateDiscordRecurringOccurrences, MAX_RECURRENCE_OCCURRENCES } = require("../src/services/recurrenceService");

test("Youtiful Stays event types use the approved custom emoji set", () => {
  assert.deepEqual(YOUTIFUL_EVENT_TYPES, ["kdrama", "chans_room", "skz_code", "chat_only", "concert_stream", "games", "birthday", "other"]);
  assert.equal(YOUTIFUL_EVENT_TYPE_ICONS.kdrama, "<:Harmony_Kdramas:1555094992475791400>");
  assert.equal(YOUTIFUL_EVENT_TYPE_ICONS.birthday, "<:Harmony_Birthdays:1555095112218972170>");
  assert.deepEqual(Object.keys(YOUTIFUL_EVENT_TYPE_ICONS), YOUTIFUL_EVENT_TYPES);
});

test("Youtiful Stays calendar renders compact channel rows and native links", () => {
  const [part] = buildYoutifulCalendarMessages("2026-10", [{
    guild_id: "guild", calendar_event_type: "kdrama", event_date: "2026-10-03", all_day: 1,
    title: "K-Drama With Us", description: "Watch together", event_channel_id: "123", discord_event_id: "456",
  }], Date.parse("2026-10-01T00:00:00Z"));
  const text = part.embeds[0].description;
  assert.match(text, /Harmony_Kdramas/);
  assert.match(text, /<#[0-9]+>/);
  assert.match(text, /View Discord Event/);
  assert.match(text, /Oct 3/);
  assert.doesNotMatch(text, /2026/);
  assert.equal(part.embeds[0].title, "📅 YOUTIFUL STAYS • OCTOBER 2026");
});

test("Youtiful birthday calendar entries are informational and never mention members", () => {
  const [part] = buildYoutifulCalendarMessages("2026-10", [{
    category: "birthday", calendar_event_type: "birthday", event_date: "2026-10-08", all_day: 1,
    title: "Happy Birthday, Mina!", description: null, event_at: null,
  }], Date.parse("2026-10-01T00:00:00Z"));
  const payload = part.embeds[0].description;
  assert.match(payload, /Happy Birthday, Mina/);
  assert.doesNotMatch(payload, /<@\d+>/);
  assert.deepEqual(part.allowedMentions, { parse: [] });
});

test("published Youtiful dates use the event instant in the local presentation timezone", () => {
  const friday = [
    ["2026-10-17T01:00:00.000Z", "Oct 16", "9:00 PM"],
    ["2026-10-24T01:00:00.000Z", "Oct 23", "9:00 PM"],
    ["2026-10-31T01:00:00.000Z", "Oct 30", "9:00 PM"],
    ["2026-11-07T01:00:00.000Z", "Nov 6", "8:00 PM"],
  ].map(([eventAt]) => ({
    calendar_event_type: "kdrama", event_at: eventAt,
    event_date: eventAt.slice(0, 10), event_timezone: "UTC", timezone: "UTC",
    discord_event_origin: "adopted", all_day: 0, title: "Friday series",
  }));
  const october = buildYoutifulCalendarMessages("2026-10", friday.slice(0, 3), Date.parse("2026-10-01T00:00:00Z"))[0].embeds[0];
  const november = buildYoutifulCalendarMessages("2026-11", friday.slice(3), Date.parse("2026-11-01T00:00:00Z"))[0].embeds[0];
  assert.match(october.description, /Oct 16/);
  assert.match(october.description, /Oct 23/);
  assert.match(october.description, /Oct 30/);
  assert.doesNotMatch(october.description, /Oct 17|Oct 24|Oct 31/);
  assert.match(october.description, /<t:1792198800:t>/);
  assert.match(november.description, /Nov 6/);
  assert.match(november.description, /<t:1794013200:t>/);
  assert.doesNotMatch(november.description, /<t:.*:R>/);
  assert.match(november.footer.text, /Last updated/);
  assert.doesNotMatch(november.footer.text, /<t:\d+:R>/);
});

test("published Youtiful month selection uses local dates without mutating event_at", () => {
  const guildId = `calendar-local-month-${Date.now()}`;
  const control = fakeChannel("control-local-month");
  const community = fakeChannel("community-local-month");
  store.setCalendarChannels(guildId, "stray-local-month", community.id);
  const guild = fakeGuild(guildId, [control, community]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  const eventAt = "2026-10-17T01:00:00.000Z";
  const id = store.createCalendarEvent({
    guildId, calendarChannelId: community.id, title: "Friday series", eventDate: "2026-10-17",
    eventAt, eventTimezone: "UTC", calendarType: "community", category: "kdrama",
    createdBy: "admin", discordEventOrigin: "adopted", allDay: false,
  });
  return publishMonthlyCalendar(client, guildId, "community", "2026-10")
    .then(() => community.messages.fetch("community-local-month-message-1"))
    .then((message) => {
      assert.match(message.payload.embeds[0].description, /Oct 16/);
      assert.doesNotMatch(message.payload.embeds[0].description, /Oct 17/);
      assert.equal(store.getEvent(guildId, id).event_at, eventAt);
    });
});

test("Interested state uses Discord Scheduled Event subscriber capabilities", () => {
  const support = interestedStateSupport();
  assert.equal(support.supported, true);
  assert.match(support.reason, /fetchSubscribers|UserAdd/i);
});

test("saved Youtiful Stays titles support add, rename, remove, defaults, and guild isolation", () => {
  const first = `guild-title-${Date.now()}`;
  const second = `${first}-other`;
  assert.equal(store.ensureDefaultCalendarEventTitles(first, "community").length, 7);
  assert.equal(store.ensureDefaultCalendarEventTitles(first, "community").length, 7);
  store.addCalendarEventTitle(first, "community", "Fan Meeting");
  assert.equal(store.renameCalendarEventTitle(first, "community", "Fan Meeting", "Stay Meeting"), true);
  assert.equal(store.removeCalendarEventTitle(first, "community", "Stay Meeting"), true);
  assert.equal(store.listCalendarEventTitles(second, "community").length, 0);
  assert.throws(() => store.addCalendarEventTitle(first, "community", "Other / Custom"));
});

test("reminder selection persists and removal cancels it", async () => {
  const id = `native-${Date.now()}`;
  const userId = `user-${Date.now()}`;
  const interaction = {
    customId: `harmony-reminder:${id}:3600`, user: { id: userId },
    client: { guilds: { cache: new Map([
      ["g", { scheduledEvents: { cache: new Map([[id, { scheduledStartAt: new Date(Date.now() + 7200000), guildId: "g" }]]) } }],
    ]) } },
    update: async (payload) => { interaction.payload = payload; },
  };
  await handleReminderInteraction(interaction);
  assert.equal(store.dueDiscordEventReminders(new Date(Date.now() + 7200000).toISOString(), 100).some((row) => row.discord_event_id === id), true);
  assert.equal(store.cancelDiscordEventReminder(id, userId), true);
  assert.equal(store.dueDiscordEventReminders(new Date(Date.now() + 7200000).toISOString(), 100).some((row) => row.discord_event_id === id), false);
});

test("Interested reminder selection supports multiple offsets without duplicates", async () => {
  const guildId = `multi-reminder-${Date.now()}`;
  const id = `native-${Date.now()}`;
  const userId = `user-${Date.now()}`;
  const start = new Date(Date.now() + 10 * 86400000);
  const guild = { scheduledEvents: { cache: new Map([[id, { scheduledStartAt: start, guildId }]]) } };
  const interaction = fakeInteraction({
    customId: `harmony-reminders:${id}`, kind: "select", guildId, userId,
    values: ["259200", "86400"],
    client: { guilds: { cache: new Map([[guildId, guild]]) } },
  });
  await handleReminderInteraction(interaction);
  const due = store.dueDiscordEventReminders(new Date(start.getTime()).toISOString(), 20).filter((row) => row.discord_event_id === id && row.user_id === userId);
  assert.equal(due.length, 2);
  assert.deepEqual(due.map((row) => row.reminder_offset_seconds).sort((a, b) => a - b), [86400, 259200]);
  await handleReminderInteraction(fakeInteraction({ customId: `harmony-reminders:${id}`, kind: "select", guildId, userId, values: ["259200", "86400"], client: { guilds: { cache: new Map([[guildId, guild]]) } } }));
  assert.equal(store.dueDiscordEventReminders(new Date(start.getTime()).toISOString(), 20).filter((row) => row.discord_event_id === id && row.user_id === userId).length, 2);
  await handleReminderInteraction(fakeInteraction({ customId: `harmony-reminders:${id}`, kind: "select", guildId, userId, values: ["none"], client: { guilds: { cache: new Map([[guildId, guild]]) } } }));
  assert.equal(store.dueDiscordEventReminders(new Date(start.getTime()).toISOString(), 20).some((row) => row.discord_event_id === id && row.user_id === userId), false);
});

test("parses several announcements for one event and one link", () => {
  const event = parseEvent([
    "Harmony event",
    "Title: Rock in Rio Replay",
    "Link: https://example.com/replay",
    "Post in: <#123456789012345678>",
    "Timezone: America/New_York",
    "Announcements:",
    "2099-01-07 20:00 | The replay is one week away!",
    "2099-01-14 20:00 | The replay is starting now!",
  ].join("\n"));

  assert.equal(event.title, "Rock in Rio Replay");
  assert.equal(event.destinationChannelId, "123456789012345678");
  assert.equal(event.announcements.length, 2);
  assert.equal(event.announcements[0].scheduledFor, "2099-01-08T01:00:00.000Z");
});

test("converts Eastern standard and daylight times correctly", () => {
  assert.equal(
    localToUtc("2099-01-14", "20:00", "America/New_York").toISOString(),
    "2099-01-15T01:00:00.000Z"
  );
  assert.equal(
    localToUtc("2099-07-14", "20:00", "America/New_York").toISOString(),
    "2099-07-15T00:00:00.000Z"
  );
});

test("rejects impossible local dates and malformed schedule lines", () => {
  assert.equal(localToUtc("2099-02-31", "20:00", "America/New_York"), null);
  assert.throws(
    () => parseEvent([
      "Harmony event",
      "Title: Replay",
      "Link: https://example.com/replay",
      "Post in: <#123456789012345678>",
      "Announcements:",
      "tomorrow | Starting soon",
    ].join("\n")),
    /YYYY-MM-DD HH:MM/
  );
});

test("renders categorized timed and all-day events without fake midnight times", () => {
  const parts = buildCalendarMessages("stray_kids", "2099-01", [
    { title: "SKZ CODE", category: "content", event_date: "2099-01-04", event_at: "2099-01-04T20:00:00.000Z", event_timezone: "America/New_York", link: "https://example.com/skz" },
    { title: "Birthday", category: "birthday", event_date: "2099-01-05", event_at: null, all_day: 1, event_timezone: "America/New_York", link: "https://example.com/bday" },
  ], 0);
  assert.equal(parts.length, 1);
  const embed = parts[0].embeds[0];
  assert.match(embed.description, /🎬 Jan 4 • <t:4071240000:t> • \*\*SKZ CODE\*\*/);
  assert.match(embed.description, /<t:4071240000:t>/);
  assert.match(embed.description, /🎂 Jan 5 • All Day • \*\*Birthday\*\*/);
  assert.doesNotMatch(embed.description, /🎂 \*\*Birthday\*\* • All Day\n<t:/);
  assert.equal(embed.color, 0xE53935);
  assert.match(embed.footer.text, /Times display in your local timezone/);
});

test("splits busy calendars below Discord's content limit", () => {
  const events = Array.from({ length: 80 }, (_, index) => ({
    title: `Event ${index} ${"x".repeat(80)}`,
    category: "other",
    event_date: "2099-01-01",
    all_day: 1,
    link: `https://example.com/${index}`,
  }));
  const parts = buildCalendarMessages("community", "2099-01", events, 0);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.embeds[0].description.length <= 3900));
  assert.match(parts.at(-1).embeds[0].footer.text, /Last updated/);
});

test("calendar cards keep title primary, optional metadata secondary, and add Shopping / Pop-Up", () => {
  const parts = buildCalendarMessages("stray_kids", "2026-10", [{
    title: "RUN IT JAPAN Pop-Up", category: "shopping", event_date: "2026-10-16", all_day: true,
    description: "Limited goods", event_location: "Fukuoka, Japan", link: "https://example.com/popup",
  }], 0);
  const embed = parts[0].embeds[0];
  assert.match(embed.description, /Oct 16 • All Day/);
  assert.match(embed.description, /🛍️ Oct 16 • All Day • \*\*RUN IT JAPAN Pop-Up\*\*/);
  assert.ok(embed.description.indexOf("**RUN IT JAPAN Pop-Up**") < embed.description.indexOf("Limited goods"));
  assert.match(embed.description, /📍 Fukuoka, Japan/);
  assert.match(embed.description, /\[Open event link\]\(https:\/\/example\.com\/popup\)/);
});

test("timed calendar cards use one localized date token and a time-only token", () => {
  const parts = buildCalendarMessages("stray_kids", "2026-10", [{
    title: "SKZ CODE", category: "content", event_date: "2026-10-01", event_at: "2026-10-01T11:00:00.000Z", all_day: 0,
  }], 0);
  const description = parts[0].embeds[0].description;
  assert.match(description, /🎬 Oct 1 • <t:1790852400:t> • \*\*SKZ CODE\*\*/);
  assert.doesNotMatch(description, /<t:1790852400:[DFf]> /);
  assert.equal((description.match(/Oct 1/g) || []).length, 1);
});

test("manager drafts support optional links and all-day events without midnight", () => {
  const draft = parseManagerDraft({
    title: "SKZ CODE",
    eventDate: "2099-01-04",
    eventTime: "",
    location: "Seoul, South Korea",
    description: "New episode",
  }, "stray_kids");
  assert.equal(draft.calendarType, "stray_kids");
  assert.equal(draft.link, "");
  assert.equal(draft.allDay, true);
  assert.equal(draft.eventAt, null);
  assert.equal(draft.eventTimezone, "Asia/Seoul");
});

test("Stray Kids uses explicit IANA timezone choices, optional location, and preserves all-day compatibility", () => {
  assert.equal(SKZ_TIMEZONE_OPTIONS.find((option) => option.label.includes("China"))?.value, "Asia/Shanghai");
  const timed = parseManagerDraft({
    title: "SKZ Video Call", eventDate: "2026-10-30", eventTime: "20:00",
    timezone: "Asia/Seoul", location: "", description: "",
  }, "stray_kids");
  assert.equal(timed.eventTimezone, "Asia/Seoul");
  assert.equal(timed.eventLocation, "");
  assert.equal(timed.eventAt, "2026-10-30T11:00:00.000Z");
  const allDay = parseManagerDraft({
    title: "SKZ Birthday", eventDate: "2026-10-25", eventTime: "",
    timezone: "", location: "", description: "",
  }, "stray_kids");
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.eventAt, null);
  assert.equal(allDay.eventTimezone, null);
});

test("calendar-only all-day events with blank location save without a timezone", () => {
  const guildId = `all-day-no-location-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar-community",
    title: "Unlocated birthday",
    eventDate: "2099-01-04",
    timezone: null,
    eventTimezone: null,
    eventLocation: "",
    calendarType: "community",
    category: "birthday",
    allDay: true,
    createdBy: "admin",
  });
  const saved = store.getEvent(guildId, eventId);
  assert.equal(saved.all_day, 1);
  assert.equal(saved.event_at, null);
  assert.equal(saved.event_timezone, null);
  assert.equal(saved.event_location, null);
});

test("manager drafts use explicit Youtiful timezones and separate description plus link", () => {
  const draft = parseManagerDraft({ title: "Concert", eventDate: "2099-07-14", eventTime: "20:00", timezone: "Asia/Tokyo", description: "Live show\nhttps://example.com/concert" }, "community");
  assert.equal(draft.allDay, false);
  assert.equal(draft.eventTimezone, "Asia/Tokyo");
  assert.equal(draft.link, "https://example.com/concert");
  assert.equal(draft.description, "Live show");
  const allDayWithoutTimezone = parseManagerDraft({ title: "Birthday", eventDate: "2099-01-01", eventTime: "", timezone: "", description: "" }, "community");
  assert.equal(allDayWithoutTimezone.allDay, true);
  assert.equal(allDayWithoutTimezone.eventAt, null);
  assert.equal(allDayWithoutTimezone.eventTimezone, null);
  assert.equal(allDayWithoutTimezone.eventLocation, "");
  assert.throws(() => parseManagerDraft({ title: "Timed", eventDate: "2099-01-01", eventTime: "18:00", timezone: "", description: "" }, "community"), /time zone/);
});

test("Youtiful timed drafts persist an explicit end time", () => {
  const draft = parseManagerDraft({
    title: "Fukuoka concert", eventDate: "2026-10-24", eventTime: "18:30", endTime: "21:30",
    timezone: "Asia/Tokyo", description: "",
  }, "community");
  assert.equal(draft.eventAt, "2026-10-24T09:30:00.000Z");
  assert.equal(draft.eventEndAt, "2026-10-24T12:30:00.000Z");
  assert.equal(nativeEventEndTime(draft).toISOString(), draft.eventEndAt);
});

test("explicit end time survives scheduled event storage", () => {
  const guildId = `end-time-storage-${Date.now()}`;
  const id = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar-community", title: "Stored event",
    eventDate: "2026-10-24", eventAt: "2026-10-24T09:30:00.000Z", eventEndAt: "2026-10-24T12:30:00.000Z",
    eventTimezone: "Asia/Tokyo", timezone: "Asia/Tokyo", calendarType: "community", category: "concert", createdBy: "admin",
  });
  assert.equal(store.getEvent(guildId, id).event_end_at, "2026-10-24T12:30:00.000Z");
});

test("blank end time retains the safe one-hour native default", () => {
  const draft = parseManagerDraft({
    title: "Seoul stream", eventDate: "2026-10-03", eventTime: "18:00", endTime: "",
    timezone: "Asia/Seoul", description: "",
  }, "community");
  assert.equal(draft.eventEndAt, null);
  assert.equal(nativeEventEndTime(draft).toISOString(), "2026-10-03T10:00:00.000Z");
});

test("end times crossing midnight use the following local calendar date", () => {
  const draft = parseManagerDraft({
    title: "Late event", eventDate: "2026-10-24", eventTime: "23:30", endTime: "01:00",
    timezone: "America/New_York", description: "",
  }, "community");
  assert.equal(draft.eventAt, "2026-10-25T03:30:00.000Z");
  assert.equal(draft.eventEndAt, "2026-10-25T05:00:00.000Z");
  assert.ok(new Date(draft.eventEndAt) > new Date(draft.eventAt));
});

test("an end time cannot be supplied for an all-day event", () => {
  assert.throws(() => parseManagerDraft({
    title: "Birthday", eventDate: "2026-10-03", eventTime: "", endTime: "01:00",
    timezone: "Asia/Seoul", description: "",
  }, "community"), /requires a Start Time/);
});

test("editing a linked event synchronizes its explicit native end time", async () => {
  const calls = [];
  const native = { entityType: GuildScheduledEventEntityType.External, edit: async (payload) => { calls.push(payload); } };
  const client = { guilds: { cache: new Map([["g", { scheduledEvents: { cache: new Map([["native-edit", native]]) } }]]) } };
  const event = {
    guild_id: "g", discord_event_id: "native-edit", event_at: "2026-10-24T09:30:00.000Z",
    event_end_at: "2026-10-24T12:30:00.000Z", title: "Updated concert", description: "Updated",
  };
  assert.equal(await syncNativeScheduledEvent(client, event), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].scheduledEndTime.toISOString(), event.event_end_at);
  assert.equal(calls[0].description, event.description);
});

test("adopted native description edits stay Harmony-only", async () => {
  const calls = [];
  const native = { entityType: GuildScheduledEventEntityType.External, edit: async (payload) => { calls.push(payload); } };
  const client = { guilds: { cache: new Map([["g", { scheduledEvents: { cache: new Map([["native-adopted", native]]) } }]]) } };
  await syncNativeScheduledEvent(client, {
    guild_id: "g", discord_event_id: "native-adopted", discord_event_origin: "adopted",
    event_at: "2026-10-24T09:30:00.000Z", title: "Adopted event", description: "Harmony-only details",
  });
  assert.equal(Object.hasOwn(calls[0], "description"), false);
});

test("native sync includes entity metadata for External scheduled events", async () => {
  const calls = [];
  const native = { entityType: GuildScheduledEventEntityType.External, edit: async (payload) => { calls.push(payload); } };
  const client = { guilds: { cache: new Map([["g", {
    scheduledEvents: { cache: new Map([["native-external", native]]) },
    channels: { cache: new Map([["text-channel", { name: "event-chat" }]]) },
  }]]) } };
  await syncNativeScheduledEvent(client, {
    guild_id: "g", discord_event_id: "native-external", event_at: "2026-10-24T09:30:00.000Z",
    event_channel_id: "text-channel", title: "External event", description: "Details",
  });
  assert.deepEqual(calls[0].entityMetadata, { location: "#event-chat" });
});

test("native sync omits unsupported entity metadata for Voice scheduled events", async () => {
  const calls = [];
  const native = { entityType: GuildScheduledEventEntityType.Voice, edit: async (payload) => { calls.push(payload); } };
  const client = { guilds: { cache: new Map([["g", {
    scheduledEvents: { cache: new Map([["native-voice", native]]) },
    channels: { cache: new Map([["voice-channel", { name: "watch-room" }]]) },
  }]]) } };
  await syncNativeScheduledEvent(client, {
    guild_id: "g", discord_event_id: "native-voice", event_at: "2026-10-24T09:30:00.000Z",
    event_channel_id: "voice-channel", title: "Voice event", description: "Details",
  });
  assert.equal(Object.hasOwn(calls[0], "entityMetadata"), false);
});

test("manager drafts resolve common worldwide city and country locations deterministically", () => {
  const examples = [
    ["Sydney, Australia", "Australia/Sydney"],
    ["Osaka, Japan", "Asia/Tokyo"],
    ["Mexico City, Mexico", "America/Mexico_City"],
    ["Berlin, Germany", "Europe/Berlin"],
    ["Toronto, Canada", "America/Toronto"],
    ["Singapore, Singapore", "Asia/Singapore"],
  ];
  for (const [location, timezone] of examples) {
    const draft = parseManagerDraft({ title: "Event", eventDate: "2099-01-01", eventTime: "12:00", location, description: "" }, "community");
    assert.equal(draft.eventTimezone, timezone, location);
  }
});

test("manager description input supports description-only, link-only, and legacy timezone events", () => {
  const descriptionOnly = parseManagerDraft({ title: "Talk", eventDate: "2099-01-01", eventTime: "", location: "Paris, France", description: "Doors open" }, "community");
  assert.equal(descriptionOnly.description, "Doors open");
  assert.equal(descriptionOnly.link, "");
  const linkOnly = parseManagerDraft({ title: "Live", eventDate: "2099-01-01", eventTime: "18:00", location: "New York, USA", description: "https://example.com/live" }, "community");
  assert.equal(linkOnly.description, null);
  assert.equal(linkOnly.link, "https://example.com/live");
  const legacy = parseManagerDraft({ title: "Legacy", eventDate: "2099-01-01", eventTime: "", location: "", fallbackTimezone: "Asia/Seoul", description: "Existing" }, "community");
  assert.equal(legacy.eventTimezone, "Asia/Seoul");
});

test("manager panels stay scoped to their calendar", () => {
  assert.equal(managerCalendarType("stray_kids"), "stray_kids");
  assert.equal(managerCalendarType("other"), null);
  assert.match(managerPanelContent("stray_kids"), /STRAY KIDS SCHEDULE MANAGER/);
  assert.match(managerPanelContent("community"), /YOUTIFUL STAYS SCHEDULE MANAGER/);
  const strayRows = managerPanelComponents("stray_kids", "manager-panel-test").flatMap((row) => row.toJSON().components);
  const ids = strayRows.slice(0, 4).map((button) => button.custom_id);
  assert.deepEqual(ids, [
    "harmony-manager:stray_kids:add",
    "harmony-manager:stray_kids:view",
    "harmony-manager:stray_kids:edit",
    "harmony-manager:stray_kids:cancel",
  ]);
  assert.ok(strayRows.some((button) => button.custom_id === "harmony-manager:stray_kids:discovery-check"));
  assert.ok(strayRows.some((button) => button.custom_id === "harmony-manager:stray_kids:discovery-toggle"));
  assert.ok(strayRows.some((button) => button.custom_id === "harmony-manager:stray_kids:discovery-status"));
  const communityRows = managerPanelComponents("community").flatMap((row) => row.toJSON().components);
  assert.ok(communityRows.some((button) => button.custom_id === "harmony-manager:community:findnative"));
  assert.ok(communityRows.some((button) => button.custom_id === "harmony-manager:community:birthdays"));
  assert.ok(!communityRows.some((button) => button.custom_id.includes(":discovery-")));
  assert.ok(!strayRows.some((button) => button.custom_id === "harmony-manager:owner:open:stray_kids"));
  assert.ok(!communityRows.some((button) => button.custom_id === "harmony-manager:owner:open:community"));
  assert.match(managerPanelContent("community"), /Discord Scheduled Event reconciliation/);
  assert.deepEqual(managerPanelPayload("community", "manager-panel-test").allowedMentions, { parse: [] });
  assert.equal(managerPanelPayload("community", "manager-panel-test").content, managerPanelContent("community"));
  assert.deepEqual(managerPanelPayload("community", "manager-panel-test").embeds, []);
  const toggle = strayRows.find((button) => button.custom_id === "harmony-manager:stray_kids:discovery-toggle");
  assert.equal(toggle.label, "⏱️ Turn Discovery On");
});

test("calendar discovery controls persist toggle state and report status", async () => {
  const guildId = `discovery-controls-${Date.now()}`;
  const replies = [];
  const makeInteraction = (customId) => ({
    customId,
    guildId,
    user: { id: "admin" },
    memberPermissions: { has: () => true },
    isButton: () => true,
    reply: async (payload) => replies.push(payload),
  });
  await handleEventSchedulerInteraction(makeInteraction("harmony-manager:stray_kids:discovery-toggle"));
  await handleEventSchedulerInteraction(makeInteraction("harmony-manager:stray_kids:discovery-status"));
  assert.match(replies[0].content, /now \*\*on\*\*/);
  assert.match(replies[1].content, /discovery is \*\*enabled\*\*/);
  const toggle = managerPanelComponents("stray_kids", guildId).flatMap((row) => row.toJSON().components)
    .find((button) => button.custom_id === "harmony-manager:stray_kids:discovery-toggle");
  assert.equal(toggle.label, "⏸️ Turn Discovery Off");
});

test("manager modals allow blank optional fields", () => {
  const json = managerModal("manager:test", "Add event", [
    { id: "title", label: "Title", required: true, value: "Event" },
    { id: "link", label: "Link", value: "" },
  ]).toJSON();
  assert.equal(json.components.length, 2);
  assert.equal(json.components[1].components[0].value, undefined);
});

function fakeInteraction({ customId, kind, guildId, userId = "admin", values = [], fields = {}, client = {}, guild = null, failUpdate = false }) {
  const interaction = {
    customId,
    guildId,
    user: { id: userId },
    client,
    guild,
    memberPermissions: { has: () => true },
    values,
    fields: { getTextInputValue: (name) => fields[name] || "" },
    responses: [],
    acknowledgments: [],
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "select",
    isChannelSelectMenu: () => kind === "channel",
    isRoleSelectMenu: () => kind === "role",
    isUserSelectMenu: () => kind === "user",
    isModalSubmit: () => kind === "modal",
    reply: async (payload) => { interaction.responses.push({ type: "reply", payload }); },
    deferReply: async (payload) => {
      interaction.deferred = true;
      const nativeModal = kind === "modal" && /^harmony-manager:community:native/.test(customId);
      (nativeModal ? interaction.acknowledgments : interaction.responses).push({ type: "deferReply", payload });
    },
    followUp: async (payload) => { interaction.responses.push({ type: "followUp", payload }); },
    editReply: async (payload) => { interaction.responses.push({ type: "editReply", payload }); },
    showModal: async (modal) => { interaction.responses.push({ type: "modal", modal }); },
    update: async (payload) => { if (failUpdate) throw new Error("simulated Discord update failure"); interaction.responses.push({ type: "update", payload }); },
  };
  return interaction;
}

test("outer scheduler routing accepts Birthday Manager user and role selectors", async () => {
  const guildId = `birthday-router-${Date.now()}`;
  const modes = ["add", "customize", "clear", "preview", "matchmember"];
  for (const mode of modes) {
    const interaction = fakeInteraction({
      customId: `harmony-manager:community:birthdaymember:${mode}`,
      kind: "user",
      guildId,
      values: ["100001"],
    });
    assert.equal(isEventSchedulerInteraction(interaction), true);
    await handleEventSchedulerInteraction(interaction);
    assert.equal(interaction.responses.length, 1);
    assert.ok(["update", "modal"].includes(interaction.responses[0].type));
  }

  const role = fakeInteraction({
    customId: "harmony-manager:community:birthdaysettingsrole",
    kind: "role",
    guildId,
    values: ["role-100001"],
  });
  assert.equal(isEventSchedulerInteraction(role), true);
  await handleEventSchedulerInteraction(role);
  assert.equal(role.responses[0].type, "update");
});

async function nativeAdoptionModal({ add, nativeId, scope, guildId, guild, client, userId = "admin", timezone = "America/New_York" }) {
  const scopeMenu = add.responses.at(-1).payload.components[0].toJSON().components[0];
  if (scopeMenu.custom_id.includes(":nativeaddtimezone:")) {
    const chooseTimezone = fakeInteraction({ customId: scopeMenu.custom_id, kind: "select", guildId, guild, client, userId, values: [timezone] });
    await handleEventSchedulerInteraction(chooseTimezone);
    return chooseTimezone.responses.at(-1).modal;
  }
  const chooseScope = fakeInteraction({ customId: scopeMenu.custom_id, kind: "select", guildId, guild, client, userId, values: [scope] });
  await handleEventSchedulerInteraction(chooseScope);
  const timezoneMenu = chooseScope.responses.at(-1).payload.components[0].toJSON().components[0];
  const chooseTimezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, userId, values: [timezone] });
  await handleEventSchedulerInteraction(chooseTimezone);
  return chooseTimezone.responses.at(-1).modal;
}

test("timed calendar dates preserve the entered year through storage and rendering", () => {
  const guildId = `calendar-year-${Date.now()}`;
  const eventAt = localToUtc("2026-10-01", "07:00", "America/New_York");
  assert.equal(eventAt.toISOString(), "2026-10-01T11:00:00.000Z");
  const eventId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar-stray-kids",
    title: "SKZ CODE EP. 104",
    eventDate: "2026-10-01",
    eventAt: eventAt.toISOString(),
    eventTimezone: "America/New_York",
    calendarType: "stray_kids",
    category: "content",
    createdBy: "admin",
  });
  const saved = store.getEvent(guildId, eventId);
  assert.equal(saved.event_date, "2026-10-01");
  assert.equal(saved.event_at, "2026-10-01T11:00:00.000Z");
  const upcoming = store.listCalendarEvents(guildId, "stray_kids", "2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z");
  assert.equal(upcoming.some((event) => event.id === eventId), true);
  const rendered = buildCalendarMessages("stray_kids", "2026-10", [saved])[0].embeds[0].description;
  assert.match(rendered, /Oct 1 • <t:1790852400:t>/);
  assert.match(rendered, /<t:1790852400:t>/);
  assert.doesNotMatch(rendered, /2006/);
});

test("add event follows category-first interaction flow and saves without a second category step", async () => {
  const guildId = `manager-add-flow-${Date.now()}`;
  store.setCalendarChannels(guildId, "calendar-stray-kids", "calendar-community");

  const add = fakeInteraction({ customId: "harmony-manager:stray_kids:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  assert.equal(add.responses[0].type, "reply");
  const categoryMenuJson = add.responses[0].payload.components[0].toJSON().components[0];
  assert.deepEqual(categoryMenuJson.options.map((option) => option.label), [
    "🎂 Birthday", "🎬 Content / Video", "🎤 Concert", "📺 Stream / Watch", "💿 Release",
    "📱 Video Call", "✨ Appearance", "🎮 Community / Game", "🛍️ Shopping / Pop-Up", "📌 Other",
  ]);
  assert.equal(categoryMenuJson.options.some((option) => option.label === "content"), false);

  const category = fakeInteraction({
    customId: "harmony-manager:stray_kids:addcategory:new", kind: "select", guildId, values: ["content"],
  });
  await handleEventSchedulerInteraction(category);
  assert.equal(category.responses[0].type, "update");
  assert.match(category.responses[0].payload.content, /optional Stray Kids member/);
  const member = fakeInteraction({
    customId: "harmony-manager:stray_kids:addmember:new", kind: "select", guildId, values: ["none"],
  });
  await handleEventSchedulerInteraction(member);
  assert.equal(member.responses[0].type, "modal");
  assert.equal(member.responses[0].modal.toJSON().custom_id, "harmony-manager:stray_kids:addmodal");
  assert.equal(member.responses[0].modal.toJSON().components.length, 5);

  const details = fakeInteraction({
    customId: "harmony-manager:stray_kids:addmodal", kind: "modal", guildId,
    fields: {
      title: "SKZ CODE", "event-date": "2099-01-04", "event-time": "",
      location: "Paris, France", description: "Episode details\nhttps://example.com/skz",
    },
  });
  await handleEventSchedulerInteraction(details);
  assert.equal(details.responses[0].type, "reply");
  assert.match(details.responses[0].payload.content, /Choose the event time zone/);
  const timezone = fakeInteraction({ customId: "harmony-manager:stray_kids:sktimezone", kind: "select", guildId, values: ["none"] });
  await handleEventSchedulerInteraction(timezone);
  assert.equal(timezone.responses[0].type, "update");
  assert.match(timezone.responses[0].payload.content, /Event saved/);
  const eventId = store.listCalendarEvents(guildId, "stray_kids", "2099-01-01T00:00:00.000Z", "2099-02-01T00:00:00.000Z")[0].id;
  const saved = store.getEvent(guildId, eventId);
  assert.equal(saved.category, "content");
  assert.equal(saved.link, "https://example.com/skz");
  assert.equal(saved.description, "Episode details");
  assert.equal(saved.event_location, "Paris, France");
  assert.equal(saved.all_day, 1);
  assert.equal(saved.event_at, null);
  assert.equal(saved.member, null);

});

test("Stray Kids member selection persists and renders exact Harmony emoji, while community stays undecorated", () => {
  const guildId = `member-emoji-${Date.now()}`;
  const members = [
    ["bang_chan", "<:Harmony_Wolfchan:1555008944127221861>"],
    ["lee_know", "<:Harmony_LeeBit:1555012112571433074>"],
    ["changbin", "<:Harmony_Dwaekki:1555012505103892590>"],
    ["hyunjin", "<:Harmony_Jiniret:1555012684510924800>"],
    ["han", "<:Harmony_Qoukka:1555012780732588062>"],
    ["felix", "<:Harmony_bbokari:1555014305194184834>"],
    ["seungmin", "<:Harmony_puppym:1555013392098525215>"],
    ["i_n", "<:Harmony_Foxlny:1555014818983977101>"],
  ];
  for (const [member, emoji] of members) {
    const description = buildCalendarMessages("stray_kids", "2099-01", [{ title: "Event", category: "content", member, event_date: "2099-01-01", all_day: 1 }], 0)[0].embeds[0].description;
    assert.match(description, new RegExp(`${emoji} 🎬 Jan 1 • All Day • \\*\\*Event\\*\\*`));
  }
  const ot8 = buildCalendarMessages("stray_kids", "2099-01", [{ title: "OT8", category: "content", member: null, event_date: "2099-01-01", all_day: 1 }], 0)[0].embeds[0].description;
  assert.match(ot8, /🎬 Jan 1 • All Day • \*\*OT8\*\*/);
  assert.doesNotMatch(ot8, /Harmony_/);
  const community = buildCalendarMessages("community", "2099-01", [{ title: "Community", category: "content", member: "felix", event_date: "2099-01-01", all_day: 1 }], 0)[0].embeds[0].description;
  assert.doesNotMatch(community, /Harmony_bbokari/);
});

test("edit event keeps friendly category changes and editable links", async () => {
  const guildId = `manager-edit-flow-${Date.now()}`;
  store.setCalendarChannels(guildId, "calendar-stray-kids", "calendar-community");
  const eventId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar-stray-kids",
    title: "Concert",
    eventDate: "2099-07-14",
    eventAt: "2099-07-15T00:00:00.000Z",
    eventTimezone: "America/New_York",
    calendarType: "stray_kids",
    category: "concert",
    link: "https://example.com/old",
    createdBy: "admin",
  });
  const edit = fakeInteraction({ customId: "harmony-manager:stray_kids:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  assert.equal(edit.responses[0].type, "deferReply");

  const select = fakeInteraction({ customId: "harmony-manager:stray_kids:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  assert.equal(select.responses[0].type, "modal");
  const editModal = select.responses[0].modal.toJSON();
  assert.equal(editModal.components.length, 5);
  assert.equal(editModal.components.at(-1).components[0].custom_id, "description");
  assert.equal(editModal.components[2].components[0].value, "20:00");

  const editDetails = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmodal:${eventId}`, kind: "modal", guildId,
    fields: {
      title: "Updated Concert", "event-date": "2099-08-14", "event-time": "18:30",
      location: "Tokyo, Japan", description: "Updated details\nhttps://example.com/new",
    },
  });
  await handleEventSchedulerInteraction(editDetails);
  assert.equal(editDetails.responses[0].type, "reply");
  assert.match(editDetails.responses[0].payload.content, /Choose the event time zone/);
  const editTimezone = fakeInteraction({ customId: `harmony-manager:stray_kids:skzedittimezone:${eventId}`, kind: "select", guildId, values: ["Asia/Tokyo"] });
  await handleEventSchedulerInteraction(editTimezone);
  const immediatelySaved = store.getEvent(guildId, eventId);
  assert.equal(immediatelySaved.title, "Updated Concert");
  assert.equal(immediatelySaved.event_date, "2099-08-14");
  const editCategoryMenu = editTimezone.responses[0].payload.components[0].toJSON().components[0];
  assert.ok(editCategoryMenu.options.some((option) => option.label === "🎤 Concert" && option.default));
  assert.equal(editCategoryMenu.options.some((option) => option.label === "concert"), false);

  const changedCategory = fakeInteraction({
    customId: `harmony-manager:stray_kids:editcategory:${eventId}`, kind: "select", guildId, values: ["content"],
  });
  await handleEventSchedulerInteraction(changedCategory);
  assert.equal(changedCategory.responses[0].type, "update");
  const memberChange = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmember:${eventId}`, kind: "select", guildId, values: ["felix"],
  });
  await handleEventSchedulerInteraction(memberChange);
  assert.equal(memberChange.responses[0].type, "update");
  const updated = store.getEvent(guildId, eventId);
  assert.equal(updated.category, "content");
  assert.equal(updated.title, "Updated Concert");
  assert.equal(updated.event_date, "2099-08-14");
  assert.equal(updated.event_location, "Tokyo, Japan");
  assert.equal(updated.event_timezone, "Asia/Tokyo");
  assert.equal(updated.timezone, "Asia/Tokyo");
  assert.equal(updated.all_day, 0);
  assert.equal(updated.link, "https://example.com/new");
  assert.equal(updated.description, "Updated details");
  assert.equal(updated.member, "felix");

  const reopened = fakeInteraction({ customId: "harmony-manager:stray_kids:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(reopened);
  const reopenedSelect = fakeInteraction({ customId: "harmony-manager:stray_kids:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(reopenedSelect);
  const reopenedModal = reopenedSelect.responses[0].modal.toJSON();
  assert.equal(reopenedModal.components[0].components[0].value, "Updated Concert");
  assert.equal(reopenedModal.components[1].components[0].value, "2099-08-14");
  assert.equal(reopenedModal.components[2].components[0].value, "18:30");
  assert.equal(reopenedModal.components[3].components[0].value, "Tokyo, Japan");
  assert.match(reopenedModal.components[4].components[0].value, /https:\/\/example\.com\/new/);

  const clearMemberModal = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmodal:${eventId}`, kind: "modal", guildId,
    fields: {
      title: "Updated Concert", "event-date": "2099-08-14", "event-time": "18:30",
      location: "Tokyo, Japan", description: "Updated details\nhttps://example.com/new",
    },
  });
  await handleEventSchedulerInteraction(clearMemberModal);
  const clearTimezone = fakeInteraction({ customId: `harmony-manager:stray_kids:skzedittimezone:${eventId}`, kind: "select", guildId, values: ["Asia/Tokyo"] });
  await handleEventSchedulerInteraction(clearTimezone);
  const keepCategory = fakeInteraction({
    customId: `harmony-manager:stray_kids:editcategory:${eventId}`, kind: "select", guildId, values: ["content"],
  });
  await handleEventSchedulerInteraction(keepCategory);
  const clearMember = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmember:${eventId}`, kind: "select", guildId, values: ["none"],
  });
  await handleEventSchedulerInteraction(clearMember);
  assert.equal(store.getEvent(guildId, eventId).member, null);
});

test("preselected Stray Kids edit values can be kept through every selector", async () => {
  const guildId = `manager-edit-keep-${Date.now()}`;
  store.setCalendarChannels(guildId, "calendar-stray-kids", "calendar-community");
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar-stray-kids", title: "Keep Me",
    eventDate: "2099-06-01", eventAt: "2099-06-01T16:00:00.000Z", eventTimezone: "America/New_York",
    timezone: "America/New_York", calendarType: "stray_kids", category: "content", member: "han",
    createdBy: "admin",
  });
  const edit = fakeInteraction({ customId: "harmony-manager:stray_kids:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  const select = fakeInteraction({ customId: "harmony-manager:stray_kids:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  const details = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmodal:${eventId}`, kind: "modal", guildId,
    fields: { title: "Keep Me", "event-date": "2099-06-01", "event-time": "12:00", location: "New York, USA", description: "" },
  });
  await handleEventSchedulerInteraction(details);
  // Reproduce the live regression: do not touch the preselected timezone menu.
  const continueTimezone = fakeInteraction({ customId: `harmony-manager:stray_kids:editkeep:timezone:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(continueTimezone);
  assert.equal(continueTimezone.responses[0].type, "update");
  assert.match(continueTimezone.responses[0].payload.content, /category/i);
  const categoryOptions = continueTimezone.responses[0].payload.components[0].toJSON().components[0].options;
  assert.equal(categoryOptions.find((option) => option.default).value, "content");

  const continueCategory = fakeInteraction({ customId: `harmony-manager:stray_kids:editkeep:category:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(continueCategory);
  assert.match(continueCategory.responses[0].payload.content, /member/i);
  const memberOptions = continueCategory.responses[0].payload.components[0].toJSON().components[0].options;
  assert.equal(memberOptions.find((option) => option.default).value, "han");

  const continueMember = fakeInteraction({ customId: `harmony-manager:stray_kids:editkeep:member:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(continueMember);
  assert.equal(continueMember.responses[0].type, "update");
  assert.equal(store.getEvent(guildId, eventId).category, "content");
  assert.equal(store.getEvent(guildId, eventId).member, "han");
  assert.equal(store.getEvent(guildId, eventId).title, "Keep Me");
  assert.equal(store.getEvent(guildId, eventId).event_timezone, "America/New_York");
  assert.equal(store.getEvent(guildId, eventId).timezone, "America/New_York");
});

test("preselected Youtiful edit values can be kept without changing the event", async () => {
  const guildId = `community-edit-keep-${Date.now()}`;
  store.setCalendarChannels(guildId, "calendar-stray-kids", "calendar-community");
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar-community", title: "Community Event", eventDate: "2099-06-02",
    eventAt: "2099-06-02T16:00:00.000Z", eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", calendarEventType: "kdrama", category: "community", eventChannelId: "cinema", createdBy: "admin",
  });
  const edit = fakeInteraction({ customId: "harmony-manager:community:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  const select = fakeInteraction({ customId: "harmony-manager:community:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  const timezoneButton = fakeInteraction({ customId: `harmony-manager:community:edittzpick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(timezoneButton);
  const timezoneOptions = timezoneButton.responses[0].payload.components[0].toJSON().components[0].options;
  assert.equal(timezoneOptions.find((option) => option.default).value, "America/New_York");
  const keepTimezone = fakeInteraction({ customId: `harmony-manager:community:editkeep:timezone:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(keepTimezone);
  assert.match(keepTimezone.responses[0].payload.content, /EDIT EVENT/);

  const typeButton = fakeInteraction({ customId: `harmony-manager:community:edittypepick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(typeButton);
  const keepType = fakeInteraction({ customId: `harmony-manager:community:editkeep:type:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(keepType);
  assert.match(keepType.responses[0].payload.content, /EDIT EVENT/);

  const channelButton = fakeInteraction({ customId: `harmony-manager:community:editchannelpick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(channelButton);
  const keepChannel = fakeInteraction({ customId: `harmony-manager:community:editkeep:channel:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(keepChannel);
  assert.match(keepChannel.responses[0].payload.content, /EDIT EVENT/);
  const saved = store.getEvent(guildId, eventId);
  assert.equal(saved.event_timezone, "America/New_York");
  assert.equal(saved.calendar_event_type, "kdrama");
  assert.equal(saved.event_channel_id, "cinema");
});

test("expired Keep Current edit controls fail safely", async () => {
  const interaction = fakeInteraction({ customId: "harmony-manager:stray_kids:editkeep:member:999999", kind: "button", guildId: `expired-edit-${Date.now()}` });
  await handleEventSchedulerInteraction(interaction);
  assert.match(interaction.responses[0].payload.content, /expired|available/i);
});

function fakeChannel(id) {
  const messages = new Map();
  let sequence = 0;
  return {
    id,
    sent: [],
    messages: {
      fetch: async (messageId) => {
        const message = messages.get(messageId);
        if (!message) throw new Error("missing message");
        return message;
      },
    },
    isTextBased: () => true,
    send: async (payload) => {
      const message = {
        id: `${id}-message-${++sequence}`,
        payload,
        edit: async (next) => { message.payload = next; return message; },
        delete: async () => { messages.delete(message.id); },
      };
      messages.set(message.id, message);
      return message;
    },
    messageCount: () => messages.size,
  };
}

function fakeGuild(id, channels) {
  const cache = new Map(channels.map((channel) => [channel.id, channel]));
  return { id, channels: { cache, fetch: async (channelId) => cache.get(channelId) || null } };
}

test("both managers use one control channel, reuse panels, and recreate deleted panels", async () => {
  const guildId = `manager-location-${Date.now()}`;
  const control = fakeChannel("control");
  const strayKids = fakeChannel("public-stray-kids");
  const community = fakeChannel("public-community");
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, strayKids, community]);

  const first = await installScheduleManagers(guild);
  assert.deepEqual(first.map((item) => item.channelId), [control.id, control.id]);
  assert.equal(control.messageCount(), 2);
  assert.equal(strayKids.messageCount(), 0);
  assert.equal(community.messageCount(), 0);

  const ids = first.map((item) => item.messageId);
  const second = await installScheduleManagers(guild);
  assert.deepEqual(second.map((item) => item.messageId), ids);
  assert.equal(control.messageCount(), 2);

  await control.messages.fetch(ids[0]).then((message) => message.delete());
  const third = await installScheduleManagers(guild);
  assert.notEqual(third[0].messageId, ids[0]);
  assert.equal(control.messageCount(), 2);
  assert.equal(strayKids.messageCount(), 0);
  assert.equal(community.messageCount(), 0);
});

test("startup refresh updates only already-configured manager panels", async () => {
  const guildId = `manager-startup-refresh-${Date.now()}`;
  const control = fakeChannel("startup-refresh-control");
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control]);
  const installed = await installScheduleManagers(guild);
  const beforeIds = installed.map(({ messageId }) => messageId);
  const stale = await control.messages.fetch(beforeIds[0]);
  stale.payload = { content: "stale", components: [] };

  const refreshed = await refreshConfiguredScheduleManagers(guild);
  assert.deepEqual(refreshed.map(({ messageId }) => messageId), beforeIds);
  assert.equal(control.messageCount(), 2);
  const updated = await control.messages.fetch(beforeIds[0]);
  assert.match(updated.payload.content, /STRAY KIDS SCHEDULE MANAGER/);
  assert.deepEqual(updated.payload.embeds, []);
  assert.ok(!updated.payload.components.flatMap((row) => row.toJSON().components)
    .some((button) => button.custom_id === "harmony-manager:owner:open:stray_kids"));
  assert.ok(updated.payload.components.flatMap((row) => row.toJSON().components)
    .some((button) => button.custom_id === "harmony-manager:stray_kids:candidate-inbox"));
  assert.ok(updated.payload.components.flatMap((row) => row.toJSON().components)
    .some((button) => button.custom_id === "harmony-manager:stray_kids:add"));
});

test("manager setup and startup refresh clear stale Owner Calendar embeds without replacing panels or publications", async () => {
  const guildId = `manager-clear-stale-embeds-${Date.now()}`;
  const control = fakeChannel("stale-embeds-control");
  const strayKids = fakeChannel("stale-embeds-stray-kids-calendar");
  const community = fakeChannel("stale-embeds-community-calendar");
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, strayKids, community]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };

  const managerRefs = await installScheduleManagers(guild);
  const managerMessageIds = managerRefs.map(({ messageId }) => messageId);
  await publishMonthlyCalendar(client, guildId, "stray_kids", "2099-12");
  await publishMonthlyCalendar(client, guildId, "community", "2099-12");
  const publishedRefs = ["stray_kids", "community"].map((calendarType) =>
    store.listPublishedCalendars(guildId, calendarType, "2099-12")[0]);

  const seedStaleEmbed = async (calendarType, staleTitle) => {
    const ref = store.getManagerPanel(guildId, calendarType);
    const message = await control.messages.fetch(ref.message_id);
    message.payload = { content: "old Owner Calendar", embeds: [{ title: staleTitle }], components: [] };
    // Match Discord's PATCH behavior: omitted properties remain on the message.
    message.edit = async (next) => {
      message.payload = { ...message.payload, ...next };
      return message;
    };
  };
  const assertRestoredManager = async (calendarType) => {
    const ref = store.getManagerPanel(guildId, calendarType);
    const message = await control.messages.fetch(ref.message_id);
    assert.deepEqual(message.payload.embeds, []);
    assert.match(message.payload.content, new RegExp(calendarType === "stray_kids" ? "STRAY KIDS SCHEDULE MANAGER" : "YOUTIFUL STAYS SCHEDULE MANAGER"));
    const ids = message.payload.components.flatMap((row) => row.toJSON().components.map((button) => button.custom_id));
    for (const action of ["add", "view", "edit", "cancel"]) {
      const customId = action.startsWith("owner:") ? `harmony-manager:${action}` : `harmony-manager:${calendarType}:${action}`;
      assert.ok(ids.includes(customId), `missing ${customId}`);
    }
    if (calendarType === "community") {
      assert.ok(ids.includes("harmony-manager:community:birthdays"));
      assert.ok(ids.includes("harmony-manager:community:findnative"));
    } else {
      for (const action of ["discovery-check", "discovery-toggle", "candidate-inbox", "discovery-status"]) {
        assert.ok(ids.includes(`harmony-manager:stray_kids:${action}`));
      }
    }
  };

  await seedStaleEmbed("stray_kids", "📅 YOUTIFUL STAY CALENDAR");
  await seedStaleEmbed("community", "📅 COMMUNITY CALENDAR");
  const setupRefresh = await installScheduleManagers(guild);
  assert.deepEqual(setupRefresh.map(({ messageId }) => messageId), managerMessageIds);
  assert.equal(control.messageCount(), 2);
  await assertRestoredManager("stray_kids");
  await assertRestoredManager("community");

  await seedStaleEmbed("stray_kids", "📅 YOUTIFUL STAY CALENDAR");
  await seedStaleEmbed("community", "📅 COMMUNITY CALENDAR");
  const startupRefresh = await refreshConfiguredScheduleManagers(guild);
  assert.deepEqual(startupRefresh.map(({ messageId }) => messageId), managerMessageIds);
  assert.equal(control.messageCount(), 2);
  await assertRestoredManager("stray_kids");
  await assertRestoredManager("community");

  for (let i = 0; i < publishedRefs.length; i += 1) {
    const ref = publishedRefs[i];
    const channel = i === 0 ? strayKids : community;
    assert.deepEqual(store.listPublishedCalendars(guildId, ref.calendar_type, "2099-12").map((item) => item.message_id), [ref.message_id]);
    const publicMessage = await channel.messages.fetch(ref.message_id);
    assert.equal(publicMessage.payload.embeds.length, 1);
    assert.match(publicMessage.payload.embeds[0].title, /YOUTIFUL STAYS|STRAY KIDS/);
  }
  assert.deepEqual(managerRefs.map(({ messageId }) => messageId), managerMessageIds);
});

test("startup refresh does not create panels for an unconfigured manager", async () => {
  const guildId = `manager-startup-unconfigured-${Date.now()}`;
  const control = fakeChannel("startup-unconfigured-control");
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control]);
  assert.deepEqual(await refreshConfiguredScheduleManagers(guild), []);
  assert.equal(control.messageCount(), 0);
});

test("startup refresh skips stale references without creating messages", async () => {
  const guildId = `manager-startup-stale-${Date.now()}`;
  const control = fakeChannel("startup-stale-control");
  store.saveManagerPanel(guildId, "stray_kids", "missing-channel", "missing-message");
  const guild = fakeGuild(guildId, [control]);
  assert.deepEqual(await refreshConfiguredScheduleManagers(guild), []);
  assert.equal(control.messageCount(), 0);
});

test("startup refresh edit failures are nonfatal", async () => {
  const guildId = `manager-startup-failure-${Date.now()}`;
  const control = fakeChannel("startup-failure-control");
  store.saveManagerPanel(guildId, "community", control.id, "message-1");
  control.messages.fetch = async () => ({ edit: async () => { throw new Error("edit denied"); } });
  const guild = fakeGuild(guildId, [control]);
  await assert.doesNotReject(() => refreshConfiguredScheduleManagers(guild));
});

test("published calendars still target public calendar channels", async () => {
  const guildId = `publication-target-${Date.now()}`;
  const control = fakeChannel("control-publication");
  const strayKids = fakeChannel("calendar-stray-kids");
  const community = fakeChannel("calendar-community");
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, strayKids, community]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  await publishMonthlyCalendar(client, guildId, "stray_kids", "2099-12");
  assert.equal(strayKids.messageCount(), 1);
  assert.equal(community.messageCount(), 0);
  assert.equal(control.messageCount(), 0);
});

test("adding events refreshes the existing published calendar without duplicating it", async () => {
  const guildId = `calendar-refresh-${Date.now()}`;
  const control = fakeChannel("control-refresh");
  const strayKids = fakeChannel("calendar-refresh-stray-kids");
  const community = fakeChannel("calendar-refresh-community");
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, strayKids, community]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };

  const [managerRef] = await installScheduleManagers(guild);
  const originalManager = await control.messages.fetch(managerRef.messageId);
  const originalManagerContent = originalManager.payload.content;

  await publishMonthlyCalendar(client, guildId, "stray_kids", "2026-10");
  assert.equal(strayKids.messageCount(), 1);
  assert.equal(control.messageCount(), 2);
  const originalMessage = await strayKids.messages.fetch("calendar-refresh-stray-kids-message-1");

  const allDayId = store.createCalendarEvent({
    guildId, calendarChannelId: strayKids.id, title: "Bang Chan's 29th Birthday!",
    eventDate: "2026-10-03", eventTimezone: "Asia/Seoul", calendarType: "stray_kids",
    category: "birthday", createdBy: "admin", allDay: true,
  });
  assert.equal(await refreshPublishedCalendar(client, guildId, "stray_kids", "2026-10-03"), true);
  assert.equal(strayKids.messageCount(), 1);
  const afterAllDay = await strayKids.messages.fetch(originalMessage.id);
  assert.match(afterAllDay.payload.embeds[0].description, /Bang Chan's 29th Birthday/);
  assert.ok(store.getEvent(guildId, allDayId));
  assert.equal((await control.messages.fetch(managerRef.messageId)).payload.content, originalManagerContent);
  assert.equal(store.getManagerPanel(guildId, "stray_kids").message_id, managerRef.messageId);

  const timedAt = localToUtc("2026-10-04", "07:00", "America/New_York");
  store.createCalendarEvent({
    guildId, calendarChannelId: strayKids.id, title: "Timed event", eventDate: "2026-10-04",
    eventAt: timedAt.toISOString(), eventTimezone: "America/New_York", calendarType: "stray_kids",
    category: "content", createdBy: "admin",
  });
  assert.equal(await refreshPublishedCalendar(client, guildId, "stray_kids", "2026-10-04"), true);
  assert.equal(strayKids.messageCount(), 1);
  const afterTimed = await strayKids.messages.fetch(originalMessage.id);
  assert.match(afterTimed.payload.embeds[0].description, /Timed event/);
});

test("manager Add Event refreshes publication and View Preview uses one acknowledged interaction", async (t) => {
  // These fixtures describe early November; keep their visibility independent of the wall clock.
  const guildId = `manager-live-flow-${Date.now()}`;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-01T12:00:00Z") });
  const control = fakeChannel("control-live-flow");
  const strayKids = fakeChannel("calendar-live-flow-stray-kids");
  const community = fakeChannel("calendar-live-flow-community");
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  const guild = fakeGuild(guildId, [control, strayKids, community]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  await publishMonthlyCalendar(client, guildId, "stray_kids", "2026-11");
  const originalMessage = await strayKids.messages.fetch("calendar-live-flow-stray-kids-message-1");

  const add = fakeInteraction({ customId: "harmony-manager:stray_kids:add", kind: "button", guildId, client });
  await handleEventSchedulerInteraction(add);
  const category = fakeInteraction({ customId: "harmony-manager:stray_kids:addcategory:new", kind: "select", guildId, client, values: ["birthday"] });
  await handleEventSchedulerInteraction(category);
  const details = fakeInteraction({
    customId: "harmony-manager:stray_kids:addmodal", kind: "modal", guildId, client,
    fields: { title: "Bang Chan's 29th Birthday!", "event-date": "2026-11-03", "event-time": "", location: "Seoul, South Korea", description: "" },
  });
  await handleEventSchedulerInteraction(details);
  assert.equal(details.responses[0].type, "reply");
  const birthdayTimezone = fakeInteraction({ customId: "harmony-manager:stray_kids:sktimezone", kind: "select", guildId, client, values: ["none"] });
  await handleEventSchedulerInteraction(birthdayTimezone);
  assert.equal(birthdayTimezone.responses[0].type, "update");
  assert.equal(strayKids.messageCount(), 1);
  assert.match((await strayKids.messages.fetch(originalMessage.id)).payload.embeds[0].description, /Bang Chan's 29th Birthday/);

  const timedAdd = fakeInteraction({ customId: "harmony-manager:stray_kids:add", kind: "button", guildId, client });
  await handleEventSchedulerInteraction(timedAdd);
  const timedCategory = fakeInteraction({ customId: "harmony-manager:stray_kids:addcategory:new", kind: "select", guildId, client, values: ["content"] });
  await handleEventSchedulerInteraction(timedCategory);
  const timedDetails = fakeInteraction({
    customId: "harmony-manager:stray_kids:addmodal", kind: "modal", guildId, client,
    fields: { title: "SKZ CODE EP. 104", "event-date": "2026-11-01", "event-time": "07:00", location: "New York, USA", description: "" },
  });
  await handleEventSchedulerInteraction(timedDetails);
  const timedTimezone = fakeInteraction({ customId: "harmony-manager:stray_kids:sktimezone", kind: "select", guildId, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timedTimezone);
  assert.equal(timedDetails.responses[0].type, "reply");
  assert.match((await strayKids.messages.fetch(originalMessage.id)).payload.embeds[0].description, /SKZ CODE EP\. 104/);

  const view = fakeInteraction({ customId: "harmony-manager:stray_kids:view", kind: "button", guildId, client });
  await handleEventSchedulerInteraction(view);
  const viewModal = fakeInteraction({
    customId: "harmony-manager:stray_kids:viewmodal", kind: "modal", guildId, client,
    fields: { month: "2026-11" },
  });
  await handleEventSchedulerInteraction(viewModal);
  assert.equal(viewModal.responses[0].type, "deferReply");
  assert.equal(viewModal.responses.some((response) => response.type === "reply"), false);
  const previewContent = viewModal.responses.find((response) => response.type === "editReply").payload.embeds[0].description;
  assert.match(previewContent, /Bang Chan's 29th Birthday/);
  assert.match(previewContent, /SKZ CODE EP\. 104/);

  const edit = fakeInteraction({ customId: "harmony-manager:stray_kids:edit", kind: "button", guildId, client });
  await handleEventSchedulerInteraction(edit);
  const editOptions = edit.responses.find(response => ["reply", "editReply"].includes(response.type)).payload.components[0].toJSON().components[0].options;
  const editOption = editOptions.find((option) => option.label.includes("Bang Chan's 29th Birthday"));
  assert.ok(editOption);
  assert.match(editOption.label, /Bang Chan's 29th Birthday/);
  assert.doesNotMatch(editOption.label, /#\d+/);
  assert.match(editOption.description, /2026-11-03/);

  const cancel = fakeInteraction({ customId: "harmony-manager:stray_kids:cancel", kind: "button", guildId, client });
  await handleEventSchedulerInteraction(cancel);
  const cancelOptions = cancel.responses.find(response => ["reply", "editReply"].includes(response.type)).payload.components[0].toJSON().components[0].options;
  const cancelOption = cancelOptions.find((option) => option.label.includes("Bang Chan's 29th Birthday"));
  assert.ok(cancelOption);
  assert.match(cancelOption.label, /Bang Chan's 29th Birthday/);
  assert.doesNotMatch(cancelOption.label, /#\d+/);
});


test("Youtiful create and edit modals use a timezone step instead of Location or End Time", async () => {
  const guildId = "youtiful-timezone-ui-" + Date.now();
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  const type = fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["kdrama"] });
  await handleEventSchedulerInteraction(type);
  const title = fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["title:K-Drama With Us"] });
  await handleEventSchedulerInteraction(title);
  const addModal = title.responses[0].modal.toJSON();
  const addIds = addModal.components.map((row) => row.components[0].custom_id);
  assert.deepEqual(addIds, ["event-date", "event-time", "description"]);
  assert.equal(addIds.includes("location"), false);
  assert.equal(addIds.includes("event-end-time"), false);

  const eventDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const eventId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar-community", title: "K-Drama With Us", eventDate, allDay: true, eventTimezone: null, timezone: null, calendarType: "community", category: "kdrama", calendarEventType: "kdrama", createdBy: "admin" });
  const edit = fakeInteraction({ customId: "harmony-manager:community:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  const select = fakeInteraction({ customId: "harmony-manager:community:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  assert.equal(select.responses[0].type, "update");
  const panelButtons = select.responses[0].payload.components.flatMap((row) => row.toJSON().components);
  const details = fakeInteraction({ customId: `harmony-manager:community:editdetails:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(details);
  const editModal = details.responses[0].modal.toJSON();
  const editIds = editModal.components.map((row) => row.components[0].custom_id);
  assert.deepEqual(editIds, ["title", "event-date", "event-time", "description"]);
  assert.equal(editIds.includes("location"), false);
  assert.equal(editIds.includes("event-end-time"), false);
  assert.ok(panelButtons.some((button) => button.custom_id === `harmony-manager:community:edittzpick:${eventId}`));
});

test("Youtiful timezone choices store IANA zones and enforce timed/all-day rules", () => {
  assert.equal(YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.label === "Eastern Time").value, "America/New_York");
  assert.equal(YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.label === "Korea Time").value, "Asia/Seoul");
  assert.equal(YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.label === "Japan Time").value, "Asia/Tokyo");
  assert.equal(YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.label === "Mexico City Time").value, "America/Mexico_City");
  const timed = parseManagerDraft({ title: "Community event", eventDate: "2026-10-24", eventTime: "18:30", timezone: "America/New_York", description: "" }, "community");
  assert.equal(timed.eventTimezone, "America/New_York");
  assert.equal(timed.eventLocation, "");
  assert.throws(() => parseManagerDraft({ title: "Missing timezone", eventDate: "2026-10-24", eventTime: "18:30", timezone: "", description: "" }, "community"), /time zone/i);
  const allDay = parseManagerDraft({ title: "Birthday", eventDate: "2026-10-03", eventTime: "", timezone: "", description: "" }, "community");
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.eventAt, null);
  assert.equal(allDay.eventTimezone, null);
});

test("Youtiful recurrence rules generate bounded occurrences with DST-safe wall-clock times", () => {
  const weekly = normalizeRecurrenceRule({ type: "weekly", endDate: "2026-11-13" }, "2026-10-02");
  const weeklyOccurrences = generateRecurringOccurrences({ startDate: "2026-10-02", startTime: "20:00", timezone: "America/New_York", rule: weekly, localToUtc });
  assert.deepEqual(weeklyOccurrences.map((item) => item.eventDate), ["2026-10-02", "2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13"]);
  assert.equal(new Date(weeklyOccurrences[0].eventAt).getUTCHours(), 0);
  assert.equal(new Date(weeklyOccurrences.at(-1).eventAt).getUTCHours(), 1, "wall-clock time remains 8 PM after DST ends");

  const biweekly = normalizeRecurrenceRule({ type: "biweekly", count: 3 }, "2026-10-02");
  assert.deepEqual(generateRecurringOccurrences({ startDate: "2026-10-02", rule: biweekly, localToUtc }).map((item) => item.eventDate), ["2026-10-02", "2026-10-16", "2026-10-30"]);
  const monthly = normalizeRecurrenceRule({ type: "monthly", endDate: "2026-05-31" }, "2026-01-31");
  assert.deepEqual(generateRecurringOccurrences({ startDate: "2026-01-31", rule: monthly, localToUtc }).map((item) => item.eventDate), ["2026-01-31", "2026-03-31", "2026-05-31"]);
  const custom = normalizeRecurrenceRule({ type: "custom", interval: 2, weekdays: [2, 4], count: 5 }, "2026-10-06");
  assert.deepEqual(generateRecurringOccurrences({ startDate: "2026-10-06", rule: custom, localToUtc }).map((item) => item.eventDate), ["2026-10-06", "2026-10-08", "2026-10-20", "2026-10-22", "2026-11-03"]);
  const allDay = generateRecurringOccurrences({ startDate: "2026-10-03", startTime: "", timezone: null, rule: normalizeRecurrenceRule({ type: "weekly", count: 2 }, "2026-10-03"), localToUtc });
  assert.deepEqual(allDay.map((item) => item.eventAt), [null, null]);
  assert.throws(() => normalizeRecurrenceRule({ type: "weekly", count: MAX_RECURRENCE_OCCURRENCES + 1 }, "2026-10-02"), /between/);
});

test("Youtiful channel selection advances to native-event choice and remains acknowledged", async () => {
  const guildId = `youtiful-channel-flow-${Date.now()}`;
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  const type = fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["kdrama"] });
  await handleEventSchedulerInteraction(type);
  const title = fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["title:K-Drama With Us"] });
  await handleEventSchedulerInteraction(title);
  const details = fakeInteraction({
    customId: "harmony-manager:community:ysdetails", kind: "modal", guildId,
    fields: { "event-date": "2099-10-03", "event-time": "19:00", description: "Watch together" },
  });
  await handleEventSchedulerInteraction(details);
  const timezone = fakeInteraction({ customId: "harmony-manager:community:ystimezone", kind: "select", guildId, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const channelTypes = timezone.responses[0].payload.components[0].toJSON().components[0].channel_types;
  assert.ok(channelTypes.includes(ChannelType.GuildText));
  assert.ok(channelTypes.includes(ChannelType.GuildAnnouncement));
  assert.ok(channelTypes.includes(ChannelType.GuildVoice));
  assert.ok(channelTypes.includes(ChannelType.GuildStageVoice));
  const channel = fakeInteraction({ customId: "harmony-manager:community:yschannel", kind: "channel", guildId, values: ["event-channel"] });
  await handleEventSchedulerInteraction(channel);
  assert.equal(channel.responses.length, 1);
  assert.equal(channel.responses[0].type, "update");
  assert.match(channel.responses[0].payload.content, /repeat/);
  const recurrence = fakeInteraction({ customId: "harmony-manager:community:ysrecurrence", kind: "select", guildId, values: ["none"] });
  await handleEventSchedulerInteraction(recurrence);
  assert.match(recurrence.responses[0].payload.content, /native Discord Scheduled Event/);
  assert.equal(recurrence.responses[0].payload.components[0].toJSON().components.length, 2);
});

test("Youtiful Add offers announcements exactly once, only after native-event choice", async () => {
  const guildId = `youtiful-announcement-order-${Date.now()}`;
  store.setCalendarChannels(guildId, "calendar-stray-kids", "calendar-community");
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["kdrama"] }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["title:K-Drama With Us"] }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:ysdetails", kind: "modal", guildId, fields: { "event-date": "2099-10-03", "event-time": "19:00", description: "Watch together" } }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:ystimezone", kind: "select", guildId, values: ["America/New_York"] }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:yschannel", kind: "channel", guildId, values: ["cinema"] }));
  const recurrence = fakeInteraction({ customId: "harmony-manager:community:ysrecurrence", kind: "select", guildId, values: ["none"] });
  await handleEventSchedulerInteraction(recurrence);
  assert.doesNotMatch(recurrence.responses[0].payload.content, /announcement/i);
  assert.match(recurrence.responses[0].payload.content, /native Discord Scheduled Event/);

  const save = fakeInteraction({ customId: "harmony-manager:community:ysnative:no", kind: "button", guildId });
  await handleEventSchedulerInteraction(save);
  assert.equal(save.responses.length, 1);
  assert.match(save.responses[0].payload.content, /schedule announcements/i);
  const created = store.listCalendarEvents(guildId, "community", "2099-10-01T00:00:00.000Z", "2099-11-01T00:00:00.000Z")[0];
  assert.ok(created);

  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannounce:${created.id}`, kind: "button", guildId }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncemodal:${created.id}`, kind: "modal", guildId, fields: { "announcement-message": "Watch together!" } }));
  const blockedChannel = { isTextBased: () => true, isSendable: () => true, send: async () => { throw new Error("missing Send Messages"); } };
  const guild = { channels: { cache: new Map([["server-updates", blockedChannel]]), fetch: async () => blockedChannel } };
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncechannel:${created.id}`, kind: "channel", guildId, values: ["server-updates"] }));
  const timing = fakeInteraction({ customId: `harmony-manager:community:ysannouncetiming:${created.id}`, kind: "select", guildId, values: ["now", "86400"], guild });
  await handleEventSchedulerInteraction(timing);
  assert.match(timing.responses[0].payload.content, /future announcements were scheduled, but Harmony could not post the announcement now/i);
  assert.deepEqual(JSON.parse(store.getEvent(guildId, created.id).announcement_offsets), [86400]);
});

test("Youtiful edit panel persists details, timezone, type, and channel independently", async () => {
  const guildId = `youtiful-edit-panel-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "community-calendar", title: "Original title",
    eventDate: "2099-10-03", eventAt: localToUtc("2099-10-03", "11:00", "Asia/Seoul").toISOString(),
    eventTimezone: "Asia/Seoul", timezone: "Asia/Seoul", calendarType: "community", category: "kdrama",
    calendarEventType: "kdrama", eventChannelId: "old-channel", description: "Original description", createdBy: "admin",
  });
  const edit = fakeInteraction({ customId: "harmony-manager:community:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  const select = fakeInteraction({ customId: "harmony-manager:community:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  const detailsButton = fakeInteraction({ customId: `harmony-manager:community:editdetails:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(detailsButton);
  const details = fakeInteraction({
    customId: `harmony-manager:community:editdetailsmodal:${eventId}`, kind: "modal", guildId,
    fields: { title: "Updated title", "event-date": "2099-11-04", "event-time": "20:30", description: "Updated description" },
  });
  await handleEventSchedulerInteraction(details);
  let saved = store.getEvent(guildId, eventId);
  assert.equal(saved.title, "Updated title");
  assert.equal(saved.event_date, "2099-11-04");
  assert.equal(saved.description, "Updated description");
  assert.equal(details.responses[0].type, "reply");

  const timezoneButton = fakeInteraction({ customId: `harmony-manager:community:edittzpick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(timezoneButton);
  const timezone = fakeInteraction({ customId: `harmony-manager:community:edittimezone:${eventId}`, kind: "select", guildId, values: ["America/Mexico_City"] });
  await handleEventSchedulerInteraction(timezone);
  saved = store.getEvent(guildId, eventId);
  assert.equal(saved.event_timezone, "America/Mexico_City");
  assert.equal(saved.event_at, localToUtc("2099-11-04", "20:30", "America/Mexico_City").toISOString());

  const typeButton = fakeInteraction({ customId: `harmony-manager:community:edittypepick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(typeButton);
  const type = fakeInteraction({ customId: `harmony-manager:community:edittype:${eventId}`, kind: "select", guildId, values: ["games"] });
  await handleEventSchedulerInteraction(type);
  assert.equal(store.getEvent(guildId, eventId).calendar_event_type, "games");

  const channelButton = fakeInteraction({ customId: `harmony-manager:community:editchannelpick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(channelButton);
  const channel = fakeInteraction({ customId: `harmony-manager:community:editchannel:${eventId}`, kind: "channel", guildId, values: ["new-voice-channel"] });
  await handleEventSchedulerInteraction(channel);
  assert.equal(store.getEvent(guildId, eventId).event_channel_id, "new-voice-channel");
  assert.equal(channel.responses[0].type, "update");
});

test("past linked Discord occurrences are excluded from the normal Edit selector", async () => {
  const guildId = `adopted-edit-visibility-${Date.now()}`;
  const nativeId = "adopted-recurring-native";
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: null, title: "K-Drama with Us! US PST & Asia Friendly",
    eventDate: "2020-10-01", eventAt: "2020-10-01T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC",
    calendarType: "community", category: "kdrama", calendarEventType: "kdrama", discordEventId: nativeId,
    createdBy: "admin",
  });
  const edit = fakeInteraction({ customId: "harmony-manager:community:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  assert.match(edit.responses[0].payload.content, /no active events in this calendar from this month onward/);
});

test("Youtiful edit announcements enter the canonical timing flow and deliver Announce Now to Cinema", async () => {
  const guildId = `youtiful-edit-announcements-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "community-calendar", title: "Existing Cinema Event",
    eventDate: "2099-12-10", eventAt: "2099-12-10T20:00:00.000Z", eventTimezone: "UTC", timezone: "UTC",
    calendarType: "community", category: "kdrama", eventChannelId: "event-channel", createdBy: "admin",
  });
  const immediate = [];
  const cinema = {
    id: "cinema", isTextBased: () => true, isSendable: () => true,
    send: async (payload) => { immediate.push(payload); return { id: "cinema-announcement", channelId: "cinema" }; },
  };
  const guild = { channels: { cache: new Map([["cinema", cinema]]), fetch: async (id) => guild.channels.cache.get(id) } };

  const edit = fakeInteraction({ customId: "harmony-manager:community:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  assert.equal(edit.responses[0].payload.flags, 64);
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-manager:community:editselect", kind: "select", guildId, values: [String(eventId)] }));

  const announcementButton = fakeInteraction({ customId: `harmony-manager:community:editannouncementpick:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(announcementButton);
  assert.match(announcementButton.responses[0].payload.content, /Would you like to schedule announcements/);
  const promptButton = announcementButton.responses[0].payload.components[0].toJSON().components[0];
  assert.match(promptButton.custom_id, /:ysannounce:/);
  assert.doesNotMatch(announcementButton.responses[0].payload.content, /Calendar event changes saved\.$/);

  const announce = fakeInteraction({ customId: `harmony-manager:community:ysannounce:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(announce);
  assert.equal(announce.responses[0].type, "modal");
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncemodal:${eventId}`, kind: "modal", guildId, fields: { "announcement-message": "Meet us in Cinema chat!" } }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncechannel:${eventId}`, kind: "channel", guildId, guild, values: ["cinema"] }));

  const timing = fakeInteraction({
    customId: `harmony-manager:community:ysannouncetiming:${eventId}`, kind: "select", guildId, guild,
    values: ["now", "604800", "259200", "86400", "3600"],
  });
  await handleEventSchedulerInteraction(timing);

  const saved = store.getEvent(guildId, eventId);
  assert.equal(immediate.length, 1);
  assert.match(immediate[0].content, /Meet us in Cinema chat/);
  assert.equal(saved.announcement_channel_id, "cinema");
  assert.equal(saved.announcement_message, "Meet us in Cinema chat!");
  assert.deepEqual(JSON.parse(saved.announcement_offsets), [604800, 259200, 86400, 3600]);
  assert.match(timing.responses[0].payload.content, /Calendar event changes saved and announcements scheduled/);
  assert.doesNotMatch(timing.responses[0].payload.content, /^✅ Calendar event changes saved\.$/);
});

test("Youtiful Other / Custom remains a one-off title", async () => {
  const guildId = `youtiful-custom-title-${Date.now()}`;
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  const type = fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["other"] });
  await handleEventSchedulerInteraction(type);
  const title = fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["other"] });
  await handleEventSchedulerInteraction(title);
  assert.equal(title.responses[0].modal.toJSON().components[0].components[0].custom_id, "title");
  const details = fakeInteraction({
    customId: "harmony-manager:community:ysdetails", kind: "modal", guildId,
    fields: { title: "One-off community night", "event-date": "2099-12-01", "event-time": "", description: "" },
  });
  await handleEventSchedulerInteraction(details);
  const timezone = fakeInteraction({ customId: "harmony-manager:community:ystimezone", kind: "select", guildId, values: ["none"] });
  await handleEventSchedulerInteraction(timezone);
  const channel = fakeInteraction({ customId: "harmony-manager:community:yschannel", kind: "channel", guildId, values: ["community-room"] });
  await handleEventSchedulerInteraction(channel);
  const recurrence = fakeInteraction({ customId: "harmony-manager:community:ysrecurrence", kind: "select", guildId, values: ["none"] });
  await handleEventSchedulerInteraction(recurrence);
  const save = fakeInteraction({ customId: "harmony-manager:community:ysnative:no", kind: "button", guildId });
  await handleEventSchedulerInteraction(save);
  assert.equal(store.listCalendarEventTitles(guildId, "community").some((row) => row.title === "One-off community night"), false);
});

test("Youtiful recurring Add Event stores a bounded series of occurrences", async () => {
  const guildId = `youtiful-recurring-add-${Date.now()}`;
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  const type = fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["kdrama"] });
  await handleEventSchedulerInteraction(type);
  const title = fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["title:K-Drama With Us"] });
  await handleEventSchedulerInteraction(title);
  const details = fakeInteraction({ customId: "harmony-manager:community:ysdetails", kind: "modal", guildId, fields: { "event-date": "2099-10-02", "event-time": "20:00", description: "Weekly watch" } });
  await handleEventSchedulerInteraction(details);
  const timezone = fakeInteraction({ customId: "harmony-manager:community:ystimezone", kind: "select", guildId, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const channel = fakeInteraction({ customId: "harmony-manager:community:yschannel", kind: "channel", guildId, values: ["cinema"] });
  await handleEventSchedulerInteraction(channel);
  const recurrence = fakeInteraction({ customId: "harmony-manager:community:ysrecurrence", kind: "select", guildId, values: ["weekly"] });
  await handleEventSchedulerInteraction(recurrence);
  const configValues = { "recurrence-end-date": "2099-10-30", "recurrence-end-count": "" };
  const config = fakeInteraction({ customId: "harmony-manager:community:ysrecurrenceconfig", kind: "modal", guildId, fields: configValues });
  config.fields = {
    fields: new Set(Object.keys(configValues)),
    getTextInputValue: (name) => {
      if (!Object.prototype.hasOwnProperty.call(configValues, name)) throw new Error(`Required field with custom id "${name}" not found.`);
      return configValues[name];
    },
  };
  await handleEventSchedulerInteraction(config);
  const save = fakeInteraction({ customId: "harmony-manager:community:ysnative:no", kind: "button", guildId });
  await handleEventSchedulerInteraction(save);
  const rows = store.listCalendarEvents(guildId, "community", "2099-10-01T00:00:00.000Z", "2099-11-01T00:00:00.000Z");
  assert.equal(rows.length, 5);
  assert.equal(new Set(rows.map((row) => row.recurrence_series_id)).size, 1);
  assert.deepEqual(rows.map((row) => row.event_date), ["2099-10-02", "2099-10-09", "2099-10-16", "2099-10-23", "2099-10-30"]);
});

test("Youtiful recurring edits support this, future, and entire-series scopes", () => {
  const guildId = `youtiful-recurring-edit-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const ids = ["2099-10-02", "2099-10-09", "2099-10-16"].map((date, index) => store.createCalendarEvent({
    guildId, calendarChannelId: "community-calendar", title: "Weekly", eventDate: date,
    eventAt: localToUtc(date, "20:00", "America/New_York").toISOString(), eventTimezone: "America/New_York",
    timezone: "America/New_York", calendarType: "community", category: "kdrama", calendarEventType: "kdrama",
    recurrenceSeriesId: seriesId, recurrenceRule: JSON.stringify({ type: "weekly", count: 3 }), recurrenceIndex: index, createdBy: "admin",
  }));
  const first = store.getEvent(guildId, ids[0]);
  applyRecurringChanges(guildId, first, "this", { title: "Only first" });
  assert.equal(store.getEvent(guildId, ids[0]).title, "Only first");
  assert.equal(store.getEvent(guildId, ids[1]).title, "Weekly");
  applyRecurringChanges(guildId, first, "future", { description: "Future description" });
  assert.equal(store.getEvent(guildId, ids[0]).description, "Future description");
  assert.equal(store.getEvent(guildId, ids[2]).description, "Future description");
  applyRecurringChanges(guildId, first, "series", { calendar_event_type: "games", category: "games" });
  assert.deepEqual(ids.map((id) => store.getEvent(guildId, id).calendar_event_type), ["games", "games", "games"]);
});

test("announcement setup carries the original recurring edit scope without a second scope prompt", async () => {
  const guildId = `announcement-scope-ux-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const ids = ["2099-10-02", "2099-10-09", "2099-10-16"].map((date, index) => store.createCalendarEvent({
    guildId, calendarChannelId: "community-calendar", title: "Weekly", eventDate: date,
    eventAt: `${date}T23:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "kdrama", calendarEventType: "kdrama", recurrenceSeriesId: seriesId,
    recurrenceRule: JSON.stringify({ source: "discord", frequency: 2, interval: 1, count: 3 }),
    recurrenceIndex: index, recurrenceNativeEnabled: 2, createdBy: "admin",
  }));
  const pick = fakeInteraction({ customId: `harmony-manager:community:editannouncementpick:${ids[1]}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(pick);
  const scope = fakeInteraction({ customId: `harmony-manager:community:recurrencescope:announcements:${ids[1]}`, kind: "select", guildId, values: ["this"] });
  await handleEventSchedulerInteraction(scope);
  const start = scope.responses.at(-1).payload;
  assert.match(start.content, /Would you like to schedule announcements/);
  const open = fakeInteraction({ customId: `harmony-manager:community:ysannounce:${ids[1]}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(open);
  const modal = open.responses.at(-1).modal.toJSON();
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].components[0].custom_id, "announcement-message");
});

test("recurring announcement UX offers only event/series scopes and uses separate paged occurrence fields", async () => {
  const guildId = `announcement-series-ux-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const dates = ["2099-10-02", "2099-10-09", "2099-10-16", "2099-10-23", "2099-10-30", "2099-11-06"];
  const ids = dates.map((date, index) => store.createCalendarEvent({
    guildId, calendarChannelId: "community-calendar", title: "Weekly", eventDate: date,
    eventAt: `${date}T23:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "kdrama", calendarEventType: "kdrama", recurrenceSeriesId: seriesId,
    recurrenceRule: JSON.stringify({ source: "discord", frequency: 2, interval: 1, count: 3 }),
    recurrenceIndex: index, recurrenceNativeEnabled: index === 0 ? 2 : 0, createdBy: "admin",
  }));
  store.updateEvent(guildId, ids[2], { announcement_message_override: "Existing October 16 override" });
  const pick = fakeInteraction({ customId: `harmony-manager:community:editannouncementpick:${ids[2]}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(pick);
  const scopeOptions = pick.responses[0].payload.components[0].toJSON().components[0].options;
  assert.deepEqual(scopeOptions.map((option) => option.label), ["This event", "Entire series"]);
  assert.equal(scopeOptions.some((option) => option.label === "This and future events"), false);
  const scope = fakeInteraction({ customId: `harmony-manager:community:recurrencescope:announcements:${ids[2]}`, kind: "select", guildId, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const open = fakeInteraction({ customId: `harmony-manager:community:ysannounce:${ids[2]}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(open);
  const firstPage = open.responses.at(-1).modal.toJSON();
  assert.equal(firstPage.components.length, 5);
  assert.equal(firstPage.components[0].components[0].custom_id, "announcement-message");
  assert.equal(firstPage.components[0].components[0].label, "Message for all dates");
  assert.equal(firstPage.components[0].components[0].required, false);
  assert.equal(firstPage.components[0].components[0].placeholder, "Used for every occurrence unless you enter a different message for a specific date.");
  assert.deepEqual(firstPage.components.slice(1).map((row) => row.components[0].custom_id), ids.slice(0, 4).map((id) => `announcement-override-${id}`));
  assert.match(firstPage.components[3].components[0].label, /Friday, October 16/);
  assert.equal(firstPage.components[3].components[0].placeholder, "Optional — replace the message for this date");
  assert.equal(firstPage.components[3].components[0].value, "Existing October 16 override");
  const submitFirst = fakeInteraction({
    customId: `harmony-manager:community:ysannouncemodal:${ids[2]}`, kind: "modal", guildId,
    fields: {
      "announcement-message": "Series default",
      [`announcement-override-${ids[0]}`]: "October 2 special",
      [`announcement-override-${ids[1]}`]: "",
      [`announcement-override-${ids[2]}`]: "October 16 special",
      [`announcement-override-${ids[3]}`]: "",
    },
  });
  await handleEventSchedulerInteraction(submitFirst);
  assert.match(submitFirst.responses[0].payload.content, /Continue/);
  const next = fakeInteraction({ customId: `harmony-manager:community:ysannouncepage:${ids[2]}:1`, kind: "button", guildId });
  await handleEventSchedulerInteraction(next);
  const secondPage = next.responses.at(-1).modal.toJSON();
  assert.deepEqual(secondPage.components.map((row) => row.components[0].custom_id), ids.slice(4).map((id) => `announcement-override-${id}`));
  const submitSecond = fakeInteraction({
    customId: `harmony-manager:community:ysannouncemodal:${ids[2]}`, kind: "modal", guildId,
    fields: { [`announcement-override-${ids[4]}`]: "", [`announcement-override-${ids[5]}`]: "November 6 special" },
  });
  await handleEventSchedulerInteraction(submitSecond);
  const channel = fakeInteraction({ customId: `harmony-manager:community:ysannouncechannel:${ids[2]}`, kind: "channel", guildId, values: ["cinema"] });
  await handleEventSchedulerInteraction(channel);
  const timing = fakeInteraction({ customId: `harmony-manager:community:ysannouncetiming:${ids[2]}`, kind: "select", guildId, values: ["86400"] });
  await handleEventSchedulerInteraction(timing);
  assert.equal(store.getEvent(guildId, ids[0]).announcement_message_override, "October 2 special");
  assert.equal(store.getEvent(guildId, ids[1]).announcement_message_override, null);
  assert.equal(store.getEvent(guildId, ids[2]).announcement_message_override, "October 16 special");
  assert.equal(store.getEvent(guildId, ids[3]).announcement_message_override, null);
  assert.equal(store.getEvent(guildId, ids[4]).announcement_message_override, null);
  assert.equal(store.getEvent(guildId, ids[5]).announcement_message_override, "November 6 special");
  assert.match(store.listAnnouncements(ids[1])[0].message, /Series default/);
  assert.match(store.listAnnouncements(ids[4])[0].message, /Series default/);
  assert.match(store.listAnnouncements(ids[5])[0].message, /November 6 special/);
});

test("series announcements allow all individual messages without a generic fallback and reject uncovered dates", async () => {
  const startSeriesFlow = async (guildId, suffix) => {
    const seriesId = `series-${guildId}`;
    const ids = ["2099-12-05", "2099-12-12"].map((date, index) => store.createCalendarEvent({
      guildId, calendarChannelId: "community-calendar", title: `Weekly ${suffix}`, eventDate: date,
      eventAt: `${date}T23:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
      category: "kdrama", calendarEventType: "kdrama", recurrenceSeriesId: seriesId,
      recurrenceRule: JSON.stringify({ source: "discord", frequency: 2, interval: 1, count: 2 }),
      recurrenceIndex: index, recurrenceNativeEnabled: index === 0 ? 2 : 0, createdBy: "admin",
    }));
    const pick = fakeInteraction({ customId: `harmony-manager:community:editannouncementpick:${ids[0]}`, kind: "button", guildId });
    await handleEventSchedulerInteraction(pick);
    const scope = fakeInteraction({ customId: `harmony-manager:community:recurrencescope:announcements:${ids[0]}`, kind: "select", guildId, values: ["series"] });
    await handleEventSchedulerInteraction(scope);
    const open = fakeInteraction({ customId: `harmony-manager:community:ysannounce:${ids[0]}`, kind: "button", guildId });
    await handleEventSchedulerInteraction(open);
    return { ids, modalId: `harmony-manager:community:ysannouncemodal:${ids[0]}` };
  };

  const allIndividualGuild = `announcement-all-individual-${Date.now()}`;
  const allIndividual = await startSeriesFlow(allIndividualGuild, "all individual");
  const allIndividualSubmit = fakeInteraction({
    customId: allIndividual.modalId, kind: "modal", guildId: allIndividualGuild,
    fields: {
      "announcement-message": "",
      [`announcement-override-${allIndividual.ids[0]}`]: "December 5 special",
      [`announcement-override-${allIndividual.ids[1]}`]: "December 12 special",
    },
  });
  await handleEventSchedulerInteraction(allIndividualSubmit);
  assert.match(allIndividualSubmit.responses[0].payload.content, /separate announcement channel/i);

  const uncoveredGuild = `announcement-uncovered-${Date.now()}`;
  const uncovered = await startSeriesFlow(uncoveredGuild, "uncovered");
  const uncoveredSubmit = fakeInteraction({
    customId: uncovered.modalId, kind: "modal", guildId: uncoveredGuild,
    fields: {
      "announcement-message": "",
      [`announcement-override-${uncovered.ids[0]}`]: "December 5 special",
      [`announcement-override-${uncovered.ids[1]}`]: "",
    },
  });
  await handleEventSchedulerInteraction(uncoveredSubmit);
  assert.match(uncoveredSubmit.responses[0].payload.content, /message for every occurrence/i);
});

test("unexpected Schedule Manager interaction failures are logged and acknowledged", async () => {
  const guildId = `manager-error-flow-${Date.now()}`;
  const add = fakeInteraction({ customId: "harmony-manager:community:add", kind: "button", guildId });
  await handleEventSchedulerInteraction(add);
  const type = fakeInteraction({ customId: "harmony-manager:community:ystype", kind: "select", guildId, values: ["kdrama"] });
  await handleEventSchedulerInteraction(type);
  const title = fakeInteraction({ customId: "harmony-manager:community:ystitle", kind: "select", guildId, values: ["title:K-Drama With Us"] });
  await handleEventSchedulerInteraction(title);
  const details = fakeInteraction({ customId: "harmony-manager:community:ysdetails", kind: "modal", guildId, fields: { "event-date": "2099-10-03", "event-time": "19:00", description: "" } });
  await handleEventSchedulerInteraction(details);
  const timezone = fakeInteraction({ customId: "harmony-manager:community:ystimezone", kind: "select", guildId, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const failedChannel = fakeInteraction({ customId: "harmony-manager:community:yschannel", kind: "channel", guildId, values: ["event-channel"], failUpdate: true });
  await handleEventSchedulerInteraction(failedChannel);
  assert.equal(failedChannel.responses.some((response) => response.type === "reply"), true);
  assert.match(failedChannel.responses.at(-1).payload.content, /could not complete/i);
});

test("explicit Youtiful edit timezone cannot fall back to legacy data", () => {
  assert.throws(() => parseManagerDraft({
    title: "Edited timed event",
    eventDate: "2026-10-24",
    eventTime: "18:30",
    timezone: "",
    fallbackTimezone: "America/New_York",
    description: "",
  }, "community"), /time zone/i);

  assert.throws(() => parseManagerDraft({
    title: "Edited timed event",
    eventDate: "2026-10-24",
    eventTime: "18:30",
    timezone: "not-an-iana-zone",
    fallbackTimezone: "Asia/Seoul",
    description: "",
  }, "community"), /time zone/i);

  const explicitAllDay = parseManagerDraft({
    title: "Edited all-day event",
    eventDate: "2026-10-03",
    eventTime: "",
    timezone: "",
    fallbackTimezone: "Asia/Seoul",
    description: "",
  }, "community");
  assert.equal(explicitAllDay.allDay, true);
  assert.equal(explicitAllDay.eventTimezone, null);
});

test("legacy Youtiful location/timezone data remains editable without changing Stray Kids location behavior", () => {
  const legacy = parseManagerDraft({ title: "Legacy event", eventDate: "2026-10-24", eventTime: "18:30", location: "Fukuoka, Japan", fallbackTimezone: "Asia/Tokyo", description: "" }, "community");
  assert.equal(legacy.eventTimezone, "Asia/Tokyo");
  const skz = parseManagerDraft({ title: "Stray Kids event", eventDate: "2026-10-24", eventTime: "18:30", location: "Fukuoka, Japan", description: "" }, "stray_kids");
  assert.equal(skz.eventTimezone, "Asia/Tokyo");
});

test("Harmony-created native events are ignored by inbound reconciliation", async () => {
  const guildId = `native-race-${Date.now()}`;
  const eventId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Harmony-created", eventDate: "2099-10-03", eventAt: "2099-10-03T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", discordEventId: "native-race-event", createdBy: "admin" });
  assert.ok(eventId);
  const sent = [];
  const channel = { isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: "notice" }; } };
  const client = { guilds: { cache: new Map([[guildId, { channels: { cache: new Map([["control", channel]]), fetch: async () => channel } }]]) } };
  store.setReconciliationChannel(guildId, "control");
  await handleGuildScheduledEventCreate(client, { guildId, id: "native-race-event", name: "Harmony-created", scheduledStartAt: new Date("2099-10-03T23:00:00Z") });
  assert.equal(sent.length, 0);

  const pendingId = markPendingNativeCreate(guildId, "Pending event", new Date("2099-10-04T23:00:00Z"));
  assert.equal(pendingId, `${guildId}:Pending event:${Date.parse("2099-10-04T23:00:00Z")}`);
  await handleGuildScheduledEventCreate(client, { guildId, id: "native-pending-event", name: "Pending event", scheduledStartAt: new Date("2099-10-04T23:00:00Z") });
  assert.equal(sent.length, 0);
  clearPendingNativeCreate(guildId, "Pending event", new Date("2099-10-04T23:00:00Z"));
});

test("Discord-first reconciliation is informative, deduplicated, and distinguishes repeated titles", async () => {
  const guildId = `native-first-${Date.now()}`;
  const first = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Bang Chan & Chaos", eventDate: "2099-10-18", eventAt: "2099-10-18T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin" });
  const second = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Bang Chan & Chaos", eventDate: "2099-10-25", eventAt: "2099-10-25T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin" });
  const sent = [];
  const channel = { isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: `notice-${sent.length}` }; } };
  const client = { guilds: { cache: new Map([[guildId, { channels: { cache: new Map([["control", channel]]), fetch: async () => channel } }]]) } };
  store.setReconciliationChannel(guildId, "control");
  const native = { guildId, id: "discord-first-event", name: "Bang Chan & Chaos", creator: { tag: "creator#1234" }, scheduledStartAt: new Date("2099-10-18T23:00:00Z") };
  await handleGuildScheduledEventCreate(client, native);
  await handleGuildScheduledEventCreate(client, native);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /creator#1234/);
  assert.match(sent[0].content, /When: <t:/);
  const json = reconciliationPayload(native);
  assert.equal(json.components[0].toJSON().components[0].label, "Review Event");
  assert.equal(json.components[0].toJSON().components.length, 1);
  const jsonReview = reconciliationReviewPayload(native, [store.getEvent(guildId, first), store.getEvent(guildId, second)]);
  const initialLabels = jsonReview.components[0].toJSON().components.map((component) => component.label);
  assert.deepEqual(initialLabels, ["Link Existing", "Add to Calendar", "Ignore"]);
  assert.equal(jsonReview.components.length, 1);
});

test("registered Discord Scheduled Event listener reconciles manual events and suppresses linked events", async () => {
  const guildId = `native-listener-${Date.now()}`;
  const sent = [];
  const channel = { isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: `notice-${sent.length}` }; } };
  const guild = { channels: { cache: new Map([["control", channel]]), fetch: async () => channel } };
  const client = {
    guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild },
    listeners: new Map(),
    on(name, handler) { this.listeners.set(name, handler); return this; },
  };
  store.setReconciliationChannel(guildId, "control");
  registerScheduledEventListeners(client);

  const manual = { guildId, id: "manual-native", name: "Manual watch party", scheduledStartAt: new Date("2099-10-18T23:00:00Z") };
  await client.listeners.get("guildScheduledEventCreate")(manual);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Manual watch party/);
  assert.equal(store.getDiscordEventReconciliation(guildId, manual.id).status, "open");

  const linkedId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Harmony event", eventDate: "2099-10-19", eventAt: "2099-10-19T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", discordEventId: "linked-native", createdBy: "admin" });
  assert.ok(linkedId);
  await client.listeners.get("guildScheduledEventCreate")({ guildId, id: "linked-native", name: "Harmony event", scheduledStartAt: new Date("2099-10-19T23:00:00Z") });
  assert.equal(sent.length, 1);
});

test("Find Discord Event lists existing native events and opens the existing reconciliation review", async () => {
  const guildId = `find-native-${Date.now()}`;
  const native = {
    guildId,
    id: "existing-recurring-native",
    name: "Recurring Watch Party",
    description: "Existing Discord event",
    scheduledStartAt: new Date("2099-10-18T23:00:00Z"),
    recurrenceRule: { frequency: 2, interval: 1 },
  };
  let createCalls = 0;
  const nativeEvents = new Map([[native.id, native]]);
  const guild = {
    scheduledEvents: {
      fetch: async (id) => id ? nativeEvents.get(id) : nativeEvents,
      create: async () => { createCalls += 1; throw new Error("native creation must not be called"); },
    },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };

  const find = fakeInteraction({ customId: "harmony-manager:community:findnative", kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(find);
  assert.equal(find.responses[0].type, "reply");
  assert.equal(find.responses[0].payload.flags, 64);
  const selector = find.responses[0].payload.components[0].toJSON().components[0];
  assert.equal(selector.custom_id, "harmony-manager:community:findnativeselect");
  assert.equal(selector.options[0].value, native.id);
  assert.match(selector.options[0].label, /Recurring Watch Party/);

  const choose = fakeInteraction({ customId: selector.custom_id, kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(choose);
  assert.equal(choose.responses[0].type, "reply");
  assert.equal(choose.responses[0].payload.flags, 64);
  assert.deepEqual(choose.responses[0].payload.components[0].toJSON().components.map((component) => component.label), ["Add to Calendar", "Ignore"]);
  assert.equal(store.getDiscordEventReconciliation(guildId, native.id).status, "open");
  assert.equal(native.id, "existing-recurring-native");
  assert.deepEqual(native.recurrenceRule, { frequency: 2, interval: 1 });
  assert.equal(createCalls, 0);
});

test("Find Discord Event routes Add to Calendar into canonical announcements without replacing the native event", async () => {
  const guildId = `find-native-add-${Date.now()}`;
  const native = { guildId, id: "existing-native-add", name: "Existing Event", scheduledStartAt: new Date("2099-10-19T23:00:00Z") };
  const nativeEvents = new Map([[native.id, native]]);
  let createCalls = 0;
  const guild = {
    channels: { cache: new Map(), fetch: async () => null },
    scheduledEvents: {
      fetch: async (id) => id ? nativeEvents.get(id) : nativeEvents,
      create: async () => { createCalls += 1; throw new Error("native creation must not be called"); },
    },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const find = fakeInteraction({ customId: "harmony-manager:community:findnative", kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(find);
  const selector = find.responses[0].payload.components[0].toJSON().components[0];
  const choose = fakeInteraction({ customId: selector.custom_id, kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(choose);
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const addModal = await nativeAdoptionModal({ add, nativeId: native.id, scope: "this", guildId, guild, client });
  const submit = fakeInteraction({ customId: addModal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "" } });
  await handleEventSchedulerInteraction(submit);

  const linked = store.getEventByDiscordId(guildId, native.id);
  assert.ok(linked);
  assert.equal(linked.discord_event_id, native.id);
  assert.match(submit.responses[0].payload.content, /Would you like to schedule announcements/);
  assert.equal(createCalls, 0);
  assert.deepEqual(native, { guildId, id: "existing-native-add", name: "Existing Event", scheduledStartAt: native.scheduledStartAt });
});

test("Find Discord Event keeps the already linked response for a genuine one-off event", async () => {
  const guildId = `find-native-duplicate-${Date.now()}`;
  const native = { guildId, id: "already-linked-native", name: "Already Linked", scheduledStartAt: new Date("2099-10-20T23:00:00Z") };
  const eventId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: native.name, eventDate: "2099-10-20", eventAt: native.scheduledStartAt.toISOString(), eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", discordEventId: native.id, createdBy: "admin" });
  const nativeEvents = new Map([[native.id, native]]);
  const guild = { scheduledEvents: { fetch: async (id) => id ? nativeEvents.get(id) : nativeEvents } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const find = fakeInteraction({ customId: "harmony-manager:community:findnative", kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(find);
  const selector = find.responses[0].payload.components[0].toJSON().components[0];
  const choose = fakeInteraction({ customId: selector.custom_id, kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(choose);
  assert.match(choose.responses[0].payload.content, /already linked/);
  assert.equal(store.getEvent(guildId, eventId).discord_event_id, native.id);
  assert.equal(store.getDiscordEventReconciliation(guildId, native.id), null);
});

test("Find Discord Event upgrades a linked legacy one-off into a native recurring series and repairs it idempotently", async () => {
  const guildId = `find-native-upgrade-${Date.now()}`;
  const native = {
    guildId, id: "linked-weekly-native", name: "Saturday K-Drama",
    scheduledStartAt: new Date("2099-11-14T20:00:00.000Z"),
    scheduledEndAt: new Date("2099-11-14T22:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-11-14T20:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [6], count: 4 },
  };
  let discordCreates = 0;
  const nativeEvents = new Map([[native.id, native]]);
  const community = fakeChannel("native-repair-calendar");
  store.setCalendarChannels(guildId, "stray-native-repair", community.id);
  const guild = fakeGuild(guildId, [community]);
  guild.scheduledEvents = { fetch: async (id) => id ? nativeEvents.get(id) : nativeEvents, create: async () => { discordCreates += 1; throw new Error("must not create a Discord event"); } };
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  await publishMonthlyCalendar(client, guildId, "community", "2099-11");
  await publishMonthlyCalendar(client, guildId, "community", "2099-12");
  const oldDate = "2099-11-07";
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: community.id, title: native.name, eventDate: oldDate,
    eventAt: "2099-11-07T20:00:00.000Z", eventEndAt: "2099-11-07T22:00:00.000Z",
    eventTimezone: "America/New_York", timezone: "America/New_York", calendarType: "community",
    category: "kdrama", calendarEventType: "kdrama", description: "Keep this Harmony description",
    eventLocation: "Watch room", link: "https://example.test/details", discordEventId: native.id,
    discordEventOrigin: "adopted", recurrenceEndDate: "2099-10-31",
    announcementChannelId: "announcements", announcementOffsets: [86400], createdBy: "owner",
  });
  const original = store.getEvent(guildId, eventId);
  const staleProjection = nativeSeriesOccurrences({
    ...original,
    recurrence_series_id: "would-have-been-adopted",
    recurrence_native_enabled: 2,
    recurrence_rule: JSON.stringify({
      source: "discord", anchorAt: native.scheduledStartAt.toISOString(),
      startAt: native.recurrenceRule.startAt.toISOString(), endAt: null,
      frequency: 2, interval: 1, byWeekday: [6], byNWeekday: null,
      byMonth: null, byMonthDay: null, byYearDay: null, count: 4,
    }),
    recurrence_index: 0,
  });
  assert.deepEqual(staleProjection, [], "preserving the pre-series Harmony cutoff would reproduce production's zero-occurrence failure");

  const reconcile = async () => {
    const select = fakeInteraction({ customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [native.id] });
    await handleEventSchedulerInteraction(select);
    return select.responses[0].payload.content;
  };
  const firstMessage = await reconcile();
  assert.match(firstMessage, /Repaired the existing Harmony event/);
  let anchor = store.getEventByDiscordId(guildId, native.id);
  assert.equal(anchor.id, eventId);
  assert.equal(anchor.recurrence_native_enabled, 2);
  assert.ok(anchor.recurrence_series_id);
  assert.equal(anchor.recurrence_index, 0);
  assert.equal(anchor.event_at, native.scheduledStartAt.toISOString());
  assert.equal(anchor.event_date, "2099-11-14");
  assert.equal(anchor.recurrence_end_date, null);
  assert.equal(anchor.description, original.description);
  assert.equal(anchor.category, original.category);
  assert.equal(anchor.calendar_event_type, original.calendar_event_type);
  assert.equal(anchor.event_location, original.event_location);
  assert.equal(anchor.link, original.link);
  let rows = store.listSeriesEvents(guildId, anchor.recurrence_series_id);
  assert.deepEqual(rows.map((row) => row.event_date), ["2099-11-14", "2099-11-21", "2099-11-28", "2099-12-05"]);
  assert.equal(rows.length, 4);
  const announcementsBefore = rows.flatMap((row) => store.listAnnouncements(row.id).filter((item) => item.status === "pending").map((item) => `${row.id}:${item.scheduled_for}`));
  assert.equal(new Set(announcementsBefore).size, announcementsBefore.length);
  assert.equal(discordCreates, 0);
  const november = await community.messages.fetch("native-repair-calendar-message-1");
  const december = await community.messages.fetch("native-repair-calendar-message-2");
  assert.match(november.payload.embeds[0].description, /Nov 14|Nov 21|Nov 28/);
  assert.match(december.payload.embeds[0].description, /Dec 5/);

  const secondMessage = await reconcile();
  assert.match(secondMessage, /Reconciled/);
  anchor = store.getEventByDiscordId(guildId, native.id);
  rows = store.listSeriesEvents(guildId, anchor.recurrence_series_id);
  assert.equal(rows.length, 4);
  const announcementsAfter = rows.flatMap((row) => store.listAnnouncements(row.id).filter((item) => item.status === "pending").map((item) => `${row.id}:${item.scheduled_for}`));
  assert.deepEqual(announcementsAfter, announcementsBefore);
  assert.equal(getDb().prepare("SELECT COUNT(*) AS count FROM scheduled_events WHERE guild_id = ? AND discord_event_id = ?").get(guildId, native.id).count, 1);
  assert.equal(discordCreates, 0);
});

test("Find Discord Event repairs stale projected calendar rows and publishes visible K-Drama occurrences", async (t) => {
  // These fixtures describe early November; keep their visibility independent of the wall clock.
  const guildId = `find-native-calendar-visible-${Date.now()}`;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-01T12:00:00Z") });
  const nativeId = "kdrama-saturday-discord-series";
  const native = {
    guildId,
    id: nativeId,
    name: "Kdrama with Us! Europe and US EST friendly",
    scheduledStartAt: new Date("2026-11-07T19:00:00.000Z"),
    scheduledEndAt: new Date("2026-11-07T21:00:00.000Z"),
    recurrenceRule: {
      startAt: new Date("2026-10-31T18:00:00.000Z"),
      frequency: 2,
      interval: 1,
      byWeekday: [6],
      count: 6,
    },
  };
  let discordCreates = 0;
  const community = fakeChannel(`community-${guildId}`);
  const strayKids = fakeChannel(`stray-kids-${guildId}`);
  store.setCalendarChannels(guildId, strayKids.id, community.id);
  const guild = fakeGuild(guildId, [community, strayKids]);
  guild.scheduledEvents = {
    fetch: async (id) => id ? native : new Map([[native.id, native]]),
    create: async () => { discordCreates += 1; throw new Error("reconciliation must not create a Discord event"); },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  const seriesId = `stale-native-series-${guildId}`;
  const oldRule = JSON.stringify({
    source: "discord", anchorAt: "2026-10-31T18:00:00.000Z", startAt: "2026-10-31T18:00:00.000Z",
    endAt: null, frequency: 2, interval: 1, byWeekday: [6], byNWeekday: null,
    byMonth: null, byMonthDay: null, byYearDay: null, count: 6,
  });
  const anchorId = store.createCalendarEvent({
    guildId, title: native.name, eventDate: "2026-10-31", eventAt: "2026-10-31T18:00:00.000Z",
    eventEndAt: "2026-10-31T20:00:00.000Z", eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", category: "kdrama", calendarEventType: "kdrama",
    description: "Keep the existing series description", discordEventId: nativeId, discordEventOrigin: "adopted",
    recurrenceSeriesId: seriesId, recurrenceRule: oldRule, recurrenceIndex: 0,
    recurrenceEndDate: "2026-10-26", recurrenceNativeEnabled: 2, createdBy: "owner",
  });

  // Reproduce the stale historical rows: projection indices exist, but the
  // wrong calendar_type excludes them from the Youtiful Stays SQL query, and
  // their old date/time fields would keep them out of their actual months.
  for (let index = 1; index < 6; index += 1) {
    store.createCalendarEvent({
      guildId, title: native.name, eventDate: "2026-10-31", eventAt: "2026-10-31T18:00:00.000Z",
      eventEndAt: "2026-10-31T20:00:00.000Z", eventTimezone: "America/New_York", timezone: "America/New_York",
      calendarType: "stray_kids", category: "kdrama", calendarEventType: "kdrama",
      description: "Occurrence-specific details remain intact", recurrenceSeriesId: seriesId,
      recurrenceRule: oldRule, recurrenceIndex: index, recurrenceNativeEnabled: 0, createdBy: "owner",
    });
  }

  // Publish the same monthly messages the repair is expected to refresh.
  await publishMonthlyCalendar(client, guildId, "community", "2026-11");
  await publishMonthlyCalendar(client, guildId, "community", "2026-12");
  assert.equal(upcomingCalendarEvents(guildId, "community", new Date("2026-11-03T12:00:00.000Z"))
    .filter((event) => event.recurrence_series_id === seriesId).length, 0);

  const reconcile = async () => {
    const select = fakeInteraction({
      customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [nativeId],
    });
    await handleEventSchedulerInteraction(select);
    return select.responses[0].payload.content;
  };
  const firstResult = await reconcile();
  assert.match(firstResult, /Generated 6; persisted 6; upcoming-calendar visible 6; refreshed 2 published month/);

  const anchor = store.getEventByDiscordId(guildId, nativeId);
  assert.equal(anchor.id, anchorId, "repair must retain the existing linked anchor");
  assert.equal(anchor.recurrence_end_date, null, "the stale pre-anchor cutoff must not hide Discord's current series");
  assert.equal(anchor.description, "Keep the existing series description");
  let rows = store.listSeriesEvents(guildId, seriesId);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map((row) => row.event_date), [
    "2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12",
  ]);
  for (const row of rows) {
    assert.equal(row.calendar_type, "community");
    assert.equal(row.cancelled_at, null);
    assert.equal(row.recurrence_series_id, seriesId);
    assert.ok(Number.isInteger(Number(row.recurrence_index)));
  }
  assert.equal(rows[1].description, "Occurrence-specific details remain intact");

  const upcoming = upcomingCalendarEvents(guildId, "community", new Date("2026-11-03T12:00:00.000Z"))
    .filter((event) => event.recurrence_series_id === seriesId);
  assert.equal(upcoming.length, 6);
  assert.deepEqual(upcoming.map((event) => event.event_date), rows.map((row) => row.event_date));
  const novemberOutput = buildYoutifulCalendarMessages("2026-11", upcoming.filter((event) => event.event_date.startsWith("2026-11")), Date.parse("2026-11-03T12:00:00Z"))[0].embeds[0].description;
  const decemberOutput = buildYoutifulCalendarMessages("2026-12", upcoming.filter((event) => event.event_date.startsWith("2026-12")), Date.parse("2026-11-03T12:00:00Z"))[0].embeds[0].description;
  assert.match(novemberOutput, /Nov 7/);
  assert.match(novemberOutput, /Nov 14/);
  assert.match(novemberOutput, /Nov 21/);
  assert.match(novemberOutput, /Nov 28/);
  assert.match(decemberOutput, /Dec 5/);
  assert.match(decemberOutput, /Dec 12/);

  const publishedNovember = await community.messages.fetch(`community-${guildId}-message-1`);
  const publishedDecember = await community.messages.fetch(`community-${guildId}-message-2`);
  assert.match(publishedNovember.payload.embeds[0].description, /Nov 14/);
  assert.match(publishedDecember.payload.embeds[0].description, /Dec 12/);

  const oneOffId = store.createCalendarEvent({
    guildId, title: "Unrelated one-off", eventDate: "2026-11-10", eventAt: "2026-11-10T20:00:00.000Z",
    eventTimezone: "America/New_York", timezone: "America/New_York", calendarType: "community", category: "chat_only", createdBy: "owner",
  });
  const oneOffBefore = store.getEvent(guildId, oneOffId);
  const secondResult = await reconcile();
  assert.match(secondResult, /Reconciled/);
  rows = store.listSeriesEvents(guildId, seriesId);
  assert.equal(rows.length, 6, "repeated reconciliation must not duplicate Harmony occurrence rows");
  assert.equal(getDb().prepare("SELECT COUNT(*) AS count FROM scheduled_events WHERE guild_id = ? AND discord_event_id = ?").get(guildId, nativeId).count, 1);
  assert.equal(discordCreates, 0);
  assert.deepEqual(store.getEvent(guildId, oneOffId), oneOffBefore, "unrelated one-off events remain unchanged");
});

test("Find Discord Event reports an error instead of success when Discord recurrence projects zero occurrences", async () => {
  const guildId = `find-native-empty-projection-${Date.now()}`;
  const native = {
    guildId, id: "native-invalid-window", name: "Recurring event with invalid window",
    scheduledStartAt: new Date("2099-12-04T20:00:00.000Z"),
    scheduledEndAt: new Date("2099-12-04T22:00:00.000Z"),
    recurrenceRule: {
      startAt: new Date("2099-12-04T20:00:00.000Z"),
      endAt: new Date("2099-11-01T00:00:00.000Z"),
      frequency: 2, interval: 1, byWeekday: [5], count: null,
    },
  };
  const guild = fakeGuild(guildId, []);
  guild.scheduledEvents = { fetch: async (id) => id ? native : new Map([[native.id, native]]) };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.createCalendarEvent({
    guildId, title: native.name, eventDate: "2099-11-27", eventAt: "2099-11-27T20:00:00.000Z",
    eventEndAt: "2099-11-27T22:00:00.000Z", eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", category: "kdrama", discordEventId: native.id, discordEventOrigin: "adopted", createdBy: "owner",
  });
  const select = fakeInteraction({ customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(select);
  assert.match(select.responses[0].payload.content, /could not project any occurrences/i);
  assert.doesNotMatch(select.responses[0].payload.content, /repaired|projected in Harmony/i);
});

test("native repair preserves a Harmony cutoff that still includes the Discord anchor", async () => {
  const guildId = `find-native-current-cutoff-${Date.now()}`;
  const native = {
    guildId, id: "native-current-cutoff", name: "Bounded weekly K-Drama",
    scheduledStartAt: new Date("2099-12-04T20:00:00.000Z"),
    scheduledEndAt: new Date("2099-12-04T22:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T20:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 4 },
  };
  const guild = fakeGuild(guildId, []);
  guild.scheduledEvents = { fetch: async (id) => id ? native : new Map([[native.id, native]]) };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.createCalendarEvent({
    guildId, title: native.name, eventDate: "2099-12-04", eventAt: native.scheduledStartAt.toISOString(),
    eventEndAt: native.scheduledEndAt.toISOString(), eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", category: "kdrama", discordEventId: native.id, discordEventOrigin: "adopted",
    recurrenceEndDate: "2099-12-11", createdBy: "owner",
  });
  const select = fakeInteraction({ customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(select);
  assert.match(select.responses[0].payload.content, /Generated 2; persisted 2; upcoming-calendar visible 1/);
  const anchor = store.getEventByDiscordId(guildId, native.id);
  assert.equal(anchor.recurrence_end_date, "2099-12-11");
  assert.deepEqual(store.listSeriesEvents(guildId, anchor.recurrence_series_id).map((event) => event.event_date), ["2099-12-04", "2099-12-11"]);
});

test("Find Discord Event repairs missing projections on an already linked native series", async () => {
  const guildId = `find-native-project-${Date.now()}`;
  const native = {
    guildId, id: "linked-native-projection", name: "Linked Friday K-Drama",
    scheduledStartAt: new Date("2099-12-04T20:00:00.000Z"),
    scheduledEndAt: new Date("2099-12-04T22:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T20:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 4 },
  };
  const guild = fakeGuild(guildId, []);
  guild.scheduledEvents = { fetch: async (id) => id ? native : new Map([[native.id, native]]) };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const anchorId = await store.createCalendarEvent({
    guildId, title: native.name, eventDate: "2099-12-04", eventAt: native.scheduledStartAt.toISOString(),
    eventEndAt: native.scheduledEndAt.toISOString(), eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", category: "kdrama", discordEventId: native.id, discordEventOrigin: "adopted",
    recurrenceSeriesId: `existing-native-series-${guildId}`,
    recurrenceRule: JSON.stringify({ source: "discord", anchorAt: native.scheduledStartAt.toISOString(), startAt: native.scheduledStartAt.toISOString(), endAt: null, frequency: 2, interval: 1, byWeekday: [5], byNWeekday: null, byMonth: null, byMonthDay: null, byYearDay: null, count: 4 }),
    recurrenceIndex: 0, recurrenceNativeEnabled: 2, createdBy: "owner",
  });
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchorId));
  const anchor = store.getEvent(guildId, anchorId);
  getDb().prepare("DELETE FROM scheduled_events WHERE guild_id = ? AND recurrence_series_id = ? AND recurrence_index = 2").run(guildId, anchor.recurrence_series_id);
  assert.equal(store.listSeriesEvents(guildId, anchor.recurrence_series_id).length, 3);
  const select = fakeInteraction({ customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(select);
  assert.match(select.responses[0].payload.content, /Reconciled/);
  let rows = store.listSeriesEvents(guildId, anchor.recurrence_series_id);
  assert.deepEqual(rows.map((row) => row.recurrence_index), [0, 1, 2, 3]);
  await handleEventSchedulerInteraction(fakeInteraction({ customId: "harmony-calendar:reconcile-select", kind: "select", guildId, guild, client, values: [native.id] }));
  rows = store.listSeriesEvents(guildId, anchor.recurrence_series_id);
  assert.deepEqual(rows.map((row) => row.recurrence_index), [0, 1, 2, 3]);
  assert.equal(store.getEventByDiscordId(guildId, native.id).id, anchorId);
});

test("Find Discord Event reopens a previously reviewed but unlinked native event", async () => {
  const guildId = `find-native-reopen-${Date.now()}`;
  const native = { guildId, id: "previously-reviewed-native", name: "Previously Reviewed", scheduledStartAt: new Date("2099-10-21T23:00:00Z") };
  store.saveDiscordEventReconciliation(guildId, native.id, "old-review-notice", "dismissed");
  const nativeEvents = new Map([[native.id, native]]);
  const guild = { scheduledEvents: { fetch: async (id) => id ? nativeEvents.get(id) : nativeEvents } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const find = fakeInteraction({ customId: "harmony-manager:community:findnative", kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(find);
  const selector = find.responses[0].payload.components[0].toJSON().components[0];
  const choose = fakeInteraction({ customId: selector.custom_id, kind: "select", guildId, guild, client, values: [native.id] });
  await handleEventSchedulerInteraction(choose);

  assert.equal(store.getDiscordEventReconciliation(guildId, native.id).status, "open");
  assert.deepEqual(choose.responses[0].payload.components[0].toJSON().components.map((component) => component.label), ["Add to Calendar", "Ignore"]);
  assert.match(choose.responses[0].payload.content, /Choose what Harmony should do with this event/);
});

test("Discord cancellation of a linked one-off cancels Harmony work and leaves unrelated reminders untouched", async () => {
  const guildId = `discord-cancel-oneoff-${Date.now()}`;
  const client = { guilds: { cache: new Map(), fetch: async () => null } };
  const canceledDiscordId = `${guildId}-canceled`;
  const unrelatedDiscordId = `${guildId}-unrelated`;
  const createLinked = (title, discordEventId, date) => store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title, eventDate: date,
    eventAt: `${date}T20:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", discordEventId, createdBy: "admin",
  });
  const canceledId = createLinked("Discord canceled event", canceledDiscordId, "2099-11-02");
  const unrelatedId = createLinked("Unrelated event", unrelatedDiscordId, "2099-11-03");
  const db = getDb();
  for (const eventId of [canceledId, unrelatedId]) {
    assert.equal(store.addAnnouncement(guildId, eventId, "2099-11-01T20:00:00.000Z", `Reminder ${eventId}`).ok, true);
  }
  store.saveDiscordEventReminder(guildId, canceledDiscordId, "user-canceled", 3600, "2099-11-02T19:00:00.000Z");
  store.saveDiscordEventReminder(guildId, canceledDiscordId, "user-canceled-2", 86400, "2099-11-01T20:00:00.000Z");
  store.saveDiscordEventReminder(guildId, unrelatedDiscordId, "user-unrelated", 3600, "2099-11-03T19:00:00.000Z");

  const oldEvent = { guildId, id: canceledDiscordId, status: GuildScheduledEventStatus.Scheduled };
  const canceledNative = { ...oldEvent, status: GuildScheduledEventStatus.Canceled };
  await handleGuildScheduledEventUpdate(client, oldEvent, canceledNative);

  assert.equal(store.getEvent(guildId, canceledId), undefined);
  const canceledHistory = store.getEventByDiscordIdIncludingCancelled(guildId, canceledDiscordId);
  assert.ok(canceledHistory.cancelled_at);
  assert.equal(canceledHistory.discord_event_id, canceledDiscordId);
  assert.equal(db.prepare("SELECT status FROM scheduled_announcements WHERE event_id = ?").get(canceledId).status, "cancelled");
  assert.equal(db.prepare("SELECT status FROM scheduled_announcements WHERE event_id = ?").get(unrelatedId).status, "pending");
  assert.equal(db.prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ?").get(guildId, canceledDiscordId).status, "cancelled");
  assert.equal(db.prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ? AND user_id = ?").get(guildId, canceledDiscordId, "user-canceled-2").status, "cancelled");
  assert.equal(db.prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ?").get(guildId, unrelatedDiscordId).status, "pending");
  assert.equal(db.prepare("SELECT status FROM discord_event_reminders WHERE guild_id = ? AND discord_event_id = ?").get(guildId, canceledDiscordId).status, "cancelled");
  assert.equal(db.prepare("SELECT status FROM discord_event_reminders WHERE guild_id = ? AND discord_event_id = ?").get(guildId, unrelatedDiscordId).status, "pending");

  await handleGuildScheduledEventUpdate(client, oldEvent, canceledNative);
  assert.equal(store.getEventByDiscordIdIncludingCancelled(guildId, canceledDiscordId).discord_event_id, canceledDiscordId);
});

test("Discord deletion cancels a linked one-off idempotently without a notice or replacement", async () => {
  const guildId = `discord-delete-oneoff-${Date.now()}`;
  const notices = [];
  const channel = { isTextBased: () => true, send: async (payload) => { notices.push(payload); return { id: `notice-${notices.length}` }; } };
  const guild = { channels: { cache: new Map([["control", channel]]), fetch: async () => channel } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  const discordEventId = `${guildId}-external-native-delete`;
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "External deletion", eventDate: "2099-11-03",
    eventAt: "2099-11-03T20:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", discordEventId, createdBy: "admin",
  });
  assert.equal(store.addAnnouncement(guildId, eventId, "2099-11-02T20:00:00.000Z", "Pending notice").ok, true);
  store.saveDiscordEventReminder(guildId, discordEventId, "interested-user", 3600, "2099-11-03T19:00:00.000Z");

  await handleGuildScheduledEventDelete(client, { guildId, id: discordEventId });
  await handleGuildScheduledEventDelete(client, { guildId, id: discordEventId });

  assert.equal(store.getEvent(guildId, eventId), undefined);
  assert.equal(store.getEventByDiscordId(guildId, discordEventId), null);
  assert.equal(store.getEventByDiscordIdIncludingCancelled(guildId, discordEventId).cancelled_at != null, true);
  assert.equal(getDb().prepare("SELECT status FROM scheduled_announcements WHERE event_id = ?").get(eventId).status, "cancelled");
  assert.equal(getDb().prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ?").get(guildId, discordEventId).status, "cancelled");
  assert.equal(notices.length, 0);
});

test("Harmony-originated cancellation keeps its linkage and produces no duplicate lifecycle behavior", async () => {
  const guildId = `harmony-native-cancel-${Date.now()}`;
  const notices = [];
  const channel = { isTextBased: () => true, send: async (payload) => { notices.push(payload); return { id: `notice-${notices.length}` }; } };
  const guild = { channels: { cache: new Map([["control", channel]]), fetch: async () => channel } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  const discordEventId = "harmony-native-delete-oneoff";
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "Harmony cancellation", eventDate: "2099-11-04",
    eventAt: "2099-11-04T20:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", discordEventId, createdBy: "admin",
  });
  store.cancelEvent(guildId, eventId, "admin");
  store.saveDiscordEventReminder(guildId, discordEventId, `${guildId}-interested`, 3600, "2099-11-04T19:00:00.000Z");
  markPendingNativeDelete(guildId, discordEventId);
  await handleGuildScheduledEventDelete(client, { guildId, id: discordEventId });
  await handleGuildScheduledEventDelete(client, { guildId, id: discordEventId });

  assert.equal(notices.length, 0);
  assert.equal(store.getEventByDiscordIdIncludingCancelled(guildId, discordEventId).discord_event_id, discordEventId);
  assert.ok(store.getEventByDiscordIdIncludingCancelled(guildId, discordEventId).cancelled_at);
  assert.equal(store.getEvent(guildId, eventId), undefined);
  assert.equal(getDb().prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ?").get(guildId, discordEventId).status, "cancelled");
});

test("one-off lifecycle cancellation does not affect Discord recurring series", async () => {
  const guildId = `discord-recurring-cancel-out-of-scope-${Date.now()}`;
  const client = { guilds: { cache: new Map(), fetch: async () => null } };
  const discordEventId = `${guildId}-discord-recurring`;
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "Recurring event", eventDate: "2099-11-06",
    eventAt: "2099-11-06T20:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", discordEventId, recurrenceSeriesId: "recurring-series-oneoff-scope",
    recurrenceRule: JSON.stringify({ source: "discord", anchorAt: "2099-11-06T20:00:00.000Z" }),
    recurrenceIndex: 0, recurrenceNativeEnabled: 2, createdBy: "admin",
  });
  store.saveDiscordEventReminder(guildId, discordEventId, "recurring-user", 3600, "2099-11-06T19:00:00.000Z");
  const oldNative = { guildId, id: discordEventId, status: GuildScheduledEventStatus.Scheduled, recurrenceRule: { frequency: 3 } };
  await handleGuildScheduledEventUpdate(client, oldNative, { ...oldNative, status: GuildScheduledEventStatus.Canceled });
  await handleGuildScheduledEventDelete(client, oldNative);

  assert.ok(store.getEvent(guildId, eventId));
  assert.equal(store.getEventByDiscordId(guildId, discordEventId), null);
  assert.equal(store.getEvent(guildId, eventId).discord_event_id, null);
  assert.equal(getDb().prepare("SELECT status FROM discord_event_reminder_schedules WHERE guild_id = ? AND discord_event_id = ?").get(guildId, discordEventId).status, "pending");
});

test("current Schedule Manager cancellation stays private and suppresses its native deletion notice", async () => {
  const guildId = `manager-cancel-privacy-${Date.now()}`;
  const notices = [];
  const control = { isTextBased: () => true, send: async (payload) => { notices.push(payload); return { id: `notice-${notices.length}` }; } };
  let nativeEdits = 0;
  const native = { id: "manager-cancel-native", edit: async () => { nativeEdits += 1; } };
  const guild = {
    channels: { cache: new Map([["control", control]]), fetch: async () => control },
    scheduledEvents: { cache: new Map([[native.id, native]]), fetch: async () => native },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "Private cancellation", eventDate: "2099-11-05",
    eventAt: "2099-11-05T20:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", discordEventId: native.id, createdBy: "admin",
  });

  const start = fakeInteraction({ customId: "harmony-manager:community:cancel", kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(start);
  assert.equal(start.responses[0].type, "reply");
  assert.equal(start.responses[0].payload.flags, 64);

  const choose = fakeInteraction({ customId: "harmony-manager:community:cancelselect", kind: "select", guildId, guild, client, values: [String(eventId)] });
  await handleEventSchedulerInteraction(choose);
  assert.equal(choose.responses[0].type, "update");
  assert.match(choose.responses[0].payload.content, /Cancel/);

  const confirm = fakeInteraction({ customId: `harmony-manager:community:cancelconfirm:${eventId}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(confirm);
  assert.equal(confirm.responses[0].type, "update");
  assert.match(confirm.responses[0].payload.content, /Cancelled calendar event/);
  assert.equal(nativeEdits, 1);

  await handleGuildScheduledEventDelete(client, { guildId, id: native.id });
  assert.equal(notices.length, 0);
  assert.equal(store.getEventByDiscordId(guildId, native.id), null);
});

test("announcement destination picker allows GuildVoice but not Stage, and immediate delivery reports failures", async () => {
  const picker = announcementChannelMenu("ysannouncechannel", 42)[0].toJSON().components[0];
  assert.deepEqual(picker.channel_types, [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice]);
  assert.equal(picker.channel_types.includes(ChannelType.GuildStageVoice), false);

  const event = { id: 42, event_channel_id: "cinema", discord_event_id: null };
  const sent = [];
  const voiceChat = { id: "cinema", isTextBased: () => true, isSendable: () => true, send: async (payload) => { sent.push(payload); return { id: "announcement", channelId: "cinema" }; } };
  assert.equal(await sendImmediateCalendarAnnouncement(voiceChat, event, "guild", "Watch with us!"), true);
  assert.equal(sent.length, 1);

  const failed = { isTextBased: () => true, isSendable: () => true, send: async () => { throw new Error("missing Send Messages"); } };
  assert.equal(await sendImmediateCalendarAnnouncement(failed, event, "guild", "Watch with us!"), false);
  const unavailable = { isTextBased: () => false, isSendable: () => false };
  assert.equal(await sendImmediateCalendarAnnouncement(unavailable, event, "guild", "Watch with us!"), false);

  const guildId = `voice-scheduled-${Date.now()}`;
  const futureSent = [];
  const scheduledVoice = { isTextBased: () => true, send: async (payload) => { futureSent.push(payload); return { id: "future-announcement" }; } };
  const guild = { channels: { cache: new Map([["cinema", scheduledVoice]]), fetch: async () => scheduledVoice } };
  const eventId = store.createEvent({
    guildId, sourceChannelId: "calendar", destinationChannelId: "calendar", title: "Voice chat reminder", link: "",
    timezone: "UTC", eventAt: "2099-11-04T20:00:00.000Z", eventDate: "2099-11-04", eventTimezone: "UTC",
    calendarType: "community", category: "community", announcementChannelId: "cinema",
    announcements: [{ scheduledFor: new Date(Date.now() - 1000).toISOString(), message: "@everyone\n✨ 1 hour to go!\nJoin us!" }], createdBy: "admin",
  });
  store.createEvent({
    guildId, sourceChannelId: "calendar", destinationChannelId: "calendar", title: "Legacy announcement", link: "",
    timezone: "UTC", eventAt: "2099-11-05T20:00:00.000Z", eventDate: "2099-11-05", eventTimezone: "UTC",
    calendarType: "community", announcementChannelId: "cinema",
    announcements: [{ scheduledFor: new Date(Date.now() - 500).toISOString(), message: "Legacy message" }], createdBy: "admin",
  });
  await processScheduledAnnouncements({ guilds: { cache: new Map([[guildId, guild]]) } });
  assert.equal(futureSent.length, 2);
  assert.equal(futureSent[0].content, "@everyone\n✨ 1 hour to go!\nJoin us!");
  assert.deepEqual(futureSent[0].allowedMentions, { parse: ["everyone"] });
  assert.equal(futureSent[1].content, "Legacy message");
  assert.deepEqual(futureSent[1].allowedMentions, { parse: [] });
  assert.equal(store.dueAnnouncements(new Date().toISOString()).some((item) => item.event_id === eventId), false);
});

test("immediate announcement requires positive delivery evidence in the selected channel", async () => {
  const event = { id: 43, event_channel_id: "cinema", discord_event_id: null };
  const delivered = { id: "target", isTextBased: () => true, isSendable: () => true, send: async () => ({ id: "message-1", channelId: "target" }) };
  assert.equal(await sendImmediateCalendarAnnouncement(delivered, event, "guild", "Delivered"), true);

  const wrongDestination = { id: "target", isTextBased: () => true, isSendable: () => true, send: async () => ({ id: "message-2", channelId: "other" }) };
  assert.equal(await sendImmediateCalendarAnnouncement(wrongDestination, event, "guild", "Wrong destination"), false);

  const unconfirmed = { id: "target", isTextBased: () => true, isSendable: () => true, send: async () => ({}) };
  assert.equal(await sendImmediateCalendarAnnouncement(unconfirmed, event, "guild", "Unconfirmed"), false);
});

test("Review Event keeps reconciliation controls private and stale reviewers are blocked", async () => {
  const guildId = `native-review-${Date.now()}`;
  const sent = [];
  const channel = { isTextBased: () => true, send: async (payload) => { sent.push(payload); return { id: "review-notice" }; } };
  const candidateId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Private review", eventDate: "2099-10-20", eventAt: "2099-10-20T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin" });
  const native = { guildId, id: "private-review-event", name: "Private review", scheduledStartAt: new Date("2099-10-20T23:00:00Z") };
  const guild = {
    channels: { cache: new Map([["control", channel]]), fetch: async () => channel },
    scheduledEvents: { fetch: async () => native },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  await handleGuildScheduledEventCreate(client, native);
  assert.equal(sent[0].components[0].toJSON().components[0].label, "Review Event");

  const review = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(review);
  assert.equal(review.responses[0].type, "reply");
  assert.equal(review.responses[0].payload.flags, 64);
  const linkId = review.responses[0].payload.components[0].toJSON().components[0].custom_id;
  assert.match(linkId, /linknative/);

  const link = fakeInteraction({ customId: linkId, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(link);
  assert.equal(link.responses[0].type, "modal");
  const linkSubmit = fakeInteraction({ customId: link.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "" } });
  await handleEventSchedulerInteraction(linkSubmit);
  assert.deepEqual(linkSubmit.acknowledgments, [{ type: "deferReply", payload: { flags: 64 } }]);
  assert.equal(linkSubmit.responses[0].type, "editReply");
  assert.match(linkSubmit.responses[0].payload.content, /Linked/);
  assert.ok(store.getEvent(guildId, candidateId).discord_event_id);

  const stale = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(stale);
  assert.equal(stale.responses[0].payload.flags, 64);
  assert.match(stale.responses[0].payload.content, /already been reviewed/);

  const missingGuild = { ...guild, scheduledEvents: { fetch: async () => null } };
  const missing = fakeInteraction({ customId: `harmony-manager:community:reviewnative:missing-event`, kind: "button", guildId, guild: missingGuild, client });
  store.saveDiscordEventReconciliation(guildId, "missing-event", "missing-notice", "open");
  await handleEventSchedulerInteraction(missing);
  assert.equal(missing.responses[0].payload.flags, 64);
  assert.match(missing.responses[0].payload.content, /no longer available/);
});

test("Review Event Add to Calendar and Ignore remain private and durable", async () => {
  const guildId = `native-review-actions-${Date.now()}`;
  const notices = [];
  const channel = { isTextBased: () => true, send: async (payload) => { notices.push(payload); return { id: `notice-${notices.length}` }; } };
  const native = { guildId, id: "private-add-event", name: "Unmatched event", description: "From Discord", scheduledStartAt: new Date("2099-10-21T23:00:00Z") };
  const ignored = { guildId, id: "private-ignore-event", name: "Ignored event", scheduledStartAt: new Date("2099-10-22T23:00:00Z") };
  const guild = { channels: { cache: new Map([["control", channel]]), fetch: async () => channel }, scheduledEvents: { fetch: async (id) => id === native.id ? native : ignored } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");

  await handleGuildScheduledEventCreate(client, native);
  const review = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(review);
  const reviewLabels = review.responses[0].payload.components.flatMap((row) => row.toJSON().components.map((component) => component.label || component.placeholder));
  assert.deepEqual(reviewLabels, ["Add to Calendar", "Ignore"]);
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const addModal = await nativeAdoptionModal({ add, nativeId: native.id, scope: "this", guildId, guild, client });
  const addSubmit = fakeInteraction({ customId: addModal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "From Discord" } });
  await handleEventSchedulerInteraction(addSubmit);
  assert.match(addSubmit.responses[0].payload.content, /Would you like to schedule announcements/);
  assert.equal(store.getDiscordEventReconciliation(guildId, native.id).status, "added");

  await handleGuildScheduledEventCreate(client, ignored);
  const ignore = fakeInteraction({ customId: `harmony-manager:community:nativedismiss:${ignored.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(ignore);
  assert.equal(ignore.responses[0].type, "update");
  assert.match(ignore.responses[0].payload.content, /left unchanged/);
  assert.equal(store.getDiscordEventReconciliation(guildId, ignored.id).status, "dismissed");
});

test("reconciliation Add to Calendar enters the canonical announcement flow", async () => {
  const guildId = `native-add-announcements-${Date.now()}`;
  const notices = [];
  const noticeEdits = [];
  const immediate = [];
  const control = {
    isTextBased: () => true,
    send: async (payload) => { notices.push(payload); return { id: "reconciliation-notice" }; },
    messages: { fetch: async () => ({ edit: async (payload) => { noticeEdits.push(payload); } }) },
  };
  const voice = {
    isTextBased: () => true,
    isSendable: () => true,
    send: async (payload) => { immediate.push(payload); return { id: "immediate-announcement" }; },
  };
  const native = { guildId, id: "native-add-announcements", name: "Canonical Add", description: "Watch together", scheduledStartAt: new Date("2099-11-20T23:00:00Z") };
  const guild = {
    channels: { cache: new Map([["control", control], ["cinema", voice]]), fetch: async (id) => guild.channels.cache.get(id) },
    scheduledEvents: { fetch: async () => native },
  };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  await handleGuildScheduledEventCreate(client, native);

  const review = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(review);
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const addModal = await nativeAdoptionModal({ add, nativeId: native.id, scope: "this", guildId, guild, client });
  const addSubmit = fakeInteraction({ customId: addModal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "Watch together" } });
  await handleEventSchedulerInteraction(addSubmit);
  assert.match(addSubmit.responses[0].payload.content, /Would you like to schedule announcements/);

  const added = store.getEventByDiscordId(guildId, native.id);
  assert.ok(added);
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannounce:${added.id}`, kind: "button", guildId, guild, client }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncemodal:${added.id}`, kind: "modal", guildId, guild, client, fields: { "announcement-message": "Canonical announcement" } }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncechannel:${added.id}`, kind: "channel", guildId, guild, client, values: ["cinema"] }));
  const timing = fakeInteraction({ customId: `harmony-manager:community:ysannouncetiming:${added.id}`, kind: "select", guildId, guild, client, values: ["now", "604800", "259200", "86400", "3600"] });
  await handleEventSchedulerInteraction(timing);

  const saved = store.getEvent(guildId, added.id);
  assert.equal(immediate.length, 1);
  assert.match(immediate[0].content, /Canonical announcement/);
  assert.equal(saved.announcement_channel_id, "cinema");
  assert.deepEqual(JSON.parse(saved.announcement_offsets), [604800, 259200, 86400, 3600]);
  assert.match(timing.responses[0].payload.content, /Event created and announcements scheduled/);
  assert.match(noticeEdits[0].content, /has been reviewed/);
  assert.equal(notices.length, 1);
});

test("reconciliation Link Existing enters the canonical flow and preserves future schedules on Announce Now failure", async () => {
  const guildId = `native-link-announcements-${Date.now()}`;
  const noticeEdits = [];
  const candidateId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Canonical Link", eventDate: "2099-11-21", eventAt: "2099-11-21T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin" });
  const control = {
    isTextBased: () => true,
    send: async () => ({ id: "reconciliation-notice" }),
    messages: { fetch: async () => ({ edit: async (payload) => { noticeEdits.push(payload); } }) },
  };
  const blocked = { isTextBased: () => true, isSendable: () => true, send: async () => { throw new Error("missing Send Messages"); } };
  const native = { guildId, id: "native-link-announcements", name: "Canonical Link", scheduledStartAt: new Date("2099-11-21T23:00:00Z") };
  const guild = { channels: { cache: new Map([["control", control], ["server-updates", blocked]]), fetch: async (id) => guild.channels.cache.get(id) }, scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  await handleGuildScheduledEventCreate(client, native);

  const review = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(review);
  const linkId = review.responses[0].payload.components[0].toJSON().components[0].custom_id;
  const link = fakeInteraction({ customId: linkId, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(link);
  const linkSubmit = fakeInteraction({ customId: link.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "Link announcement" } });
  await handleEventSchedulerInteraction(linkSubmit);
  assert.match(linkSubmit.responses[0].payload.content, /Would you like to schedule announcements/);

  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannounce:${candidateId}`, kind: "button", guildId, guild, client }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncemodal:${candidateId}`, kind: "modal", guildId, guild, client, fields: { "announcement-message": "Link announcement" } }));
  await handleEventSchedulerInteraction(fakeInteraction({ customId: `harmony-manager:community:ysannouncechannel:${candidateId}`, kind: "channel", guildId, guild, client, values: ["server-updates"] }));
  const timing = fakeInteraction({ customId: `harmony-manager:community:ysannouncetiming:${candidateId}`, kind: "select", guildId, guild, client, values: ["now", "604800", "259200", "86400", "3600"] });
  await handleEventSchedulerInteraction(timing);

  const saved = store.getEvent(guildId, candidateId);
  assert.equal(saved.announcement_channel_id, "server-updates");
  assert.deepEqual(JSON.parse(saved.announcement_offsets), [604800, 259200, 86400, 3600]);
  assert.match(timing.responses[0].payload.content, /future announcements were scheduled, but Harmony could not post the announcement now/);
  assert.match(noticeEdits[0].content, /has been reviewed/);
});

test("multiple Review Event matches open the private candidate selector only after Link Existing", async () => {
  const guildId = `native-review-multiple-${Date.now()}`;
  const channel = { isTextBased: () => true, send: async () => ({ id: "multiple-review-notice" }) };
  for (const eventDate of ["2099-10-23", "2099-10-24"]) {
    store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Repeated title", eventDate, eventAt: `${eventDate}T23:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin" });
  }
  const native = { guildId, id: "multiple-review-event", name: "Repeated title", scheduledStartAt: new Date("2099-10-25T23:00:00Z") };
  const guild = { channels: { cache: new Map([["control", channel]]), fetch: async () => channel }, scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.setReconciliationChannel(guildId, "control");
  await handleGuildScheduledEventCreate(client, native);

  const review = fakeInteraction({ customId: `harmony-manager:community:reviewnative:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(review);
  const initial = review.responses[0].payload.components[0].toJSON().components;
  assert.deepEqual(initial.map((component) => component.label), ["Link Existing", "Add to Calendar", "Ignore"]);
  assert.equal(initial.some((component) => component.options), false);

  const choose = fakeInteraction({ customId: `harmony-manager:community:nativechoose:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(choose);
  assert.equal(choose.responses[0].type, "update");
  const selector = choose.responses[0].payload.components[0].toJSON().components[0];
  assert.equal(selector.type, 3);
  assert.equal(selector.options.length, 2);

  const selected = fakeInteraction({ customId: selector.custom_id, kind: "select", guildId, guild, client, values: [selector.options[0].value] });
  await handleEventSchedulerInteraction(selected);
  assert.equal(selected.responses[0].type, "update");
  const timezoneMenu = selected.responses[0].payload.components[0].toJSON().components[0];
  const chooseTimezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(chooseTimezone);
  assert.equal(chooseTimezone.responses[0].type, "modal");
  const selectedSubmit = fakeInteraction({ customId: chooseTimezone.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "" } });
  await handleEventSchedulerInteraction(selectedSubmit);
  assert.match(selectedSubmit.responses[0].payload.content, /Linked/);
  assert.equal(store.getDiscordEventReconciliation(guildId, native.id).status, "linked");
});

test("linking an existing one-off Harmony event requires timezone confirmation", async () => {
  const guildId = `native-link-timezone-${Date.now()}`;
  const native = {
    id: "native-link-timezone",
    name: "One-off native event",
    description: "Native description",
    scheduledStartAt: new Date("2099-10-18T23:00:00Z"),
  };
  const linkedId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar",
    title: native.name,
    eventDate: "2099-10-18",
    eventAt: native.scheduledStartAt.toISOString(),
    eventTimezone: "America/New_York",
    timezone: "America/New_York",
    calendarType: "community",
    category: "other",
    createdBy: "admin",
  });
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const selected = fakeInteraction({
    customId: `harmony-manager:community:nativelinkselect:${native.id}`,
    kind: "select",
    guildId,
    guild,
    client,
    values: [String(linkedId)],
  });
  await handleEventSchedulerInteraction(selected);
  assert.equal(selected.responses[0].type, "update");
  const timezoneMenu = selected.responses[0].payload.components[0].toJSON().components[0];
  assert.match(timezoneMenu.custom_id, new RegExp(`nativelinktimezone:${linkedId}:${native.id}:this$`));
  assert.equal(timezoneMenu.options.find((option) => option.default).value, "America/New_York");

  const chooseTimezone = fakeInteraction({
    customId: timezoneMenu.custom_id,
    kind: "select",
    guildId,
    guild,
    client,
    values: ["America/Mexico_City"],
  });
  await handleEventSchedulerInteraction(chooseTimezone);
  const descriptionModal = chooseTimezone.responses[0].modal.toJSON();
  assert.match(descriptionModal.custom_id, /nativelinkmodal/);

  const submit = fakeInteraction({
    customId: descriptionModal.custom_id,
    kind: "modal",
    guildId,
    guild,
    client,
    fields: { description: "Harmony-only details" },
  });
  await handleEventSchedulerInteraction(submit);
  const saved = store.getEvent(guildId, linkedId);
  assert.equal(saved.event_timezone, "America/Mexico_City");
  assert.equal(saved.timezone, "America/Mexico_City");
  assert.equal(saved.event_at, native.scheduledStartAt.toISOString());
  assert.equal(saved.description, "Harmony-only details");
  assert.equal(native.description, "Native description");
});

test("Discord-first reconciliation uses only the configured channel and fails closed when unset", async () => {
  const guildId = `native-config-${Date.now()}`;
  const firstSent = [];
  const secondSent = [];
  const first = { isTextBased: () => true, send: async (payload) => { firstSent.push(payload); return { id: "first-notice" }; } };
  const second = { isTextBased: () => true, send: async (payload) => { secondSent.push(payload); return { id: "second-notice" }; } };
  const guild = { channels: { cache: new Map([["first", first], ["second", second]]), fetch: async (id) => guild.channels.cache.get(id) } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  const event = { guildId, id: "manual-config-event", name: "Configured destination", scheduledStartAt: new Date("2099-11-01T20:00:00Z") };

  await handleGuildScheduledEventCreate(client, event);
  assert.equal(firstSent.length + secondSent.length, 0);

  store.setReconciliationChannel(guildId, "first");
  await handleGuildScheduledEventCreate(client, { ...event, id: "manual-config-event-1" });
  assert.equal(firstSent.length, 1);
  assert.equal(secondSent.length, 0);

  store.setReconciliationChannel(guildId, "second");
  await handleGuildScheduledEventCreate(client, { ...event, id: "manual-config-event-2" });
  assert.equal(firstSent.length, 1);
  assert.equal(secondSent.length, 1);
});

test("Youtiful announcement schedules are independent, multi-selectable, and cancelled safely", () => {
  const guildId = `calendar-announcements-${Date.now()}`;
  const eventId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Watch party", eventDate: "2099-10-18", eventAt: "2099-10-18T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "community", eventChannelId: "cinema", createdBy: "admin" });
  const event = store.getEvent(guildId, eventId);
  const items = [604800, 259200, 86400, 3600, 0].filter((offset) => offset > 0).map((offset) => ({ scheduledFor: new Date(new Date(event.event_at).getTime() - offset * 1000).toISOString(), message: `Reminder ${offset}` }));
  const saved = store.saveEventAnnouncements(guildId, eventId, "announcements", [604800, 259200, 86400, 3600, 0], items, "Custom reminder copy");
  assert.equal(saved.announcement_channel_id, "announcements");
  assert.deepEqual(JSON.parse(saved.announcement_offsets), [604800, 259200, 86400, 3600]);
  assert.equal(saved.announcement_message, "Custom reminder copy");
  assert.equal(store.dueAnnouncements("2099-01-01T00:00:00.000Z").some((item) => item.event_id === eventId), false);
  assert.equal(store.cancelEvent(guildId, eventId, "admin"), true);
  assert.equal(store.dueAnnouncements("2100-01-01T00:00:00.000Z").some((item) => item.event_id === eventId), false);
});

test("legacy offset zero never becomes an automatic starting-now announcement and custom copy survives rebuild", () => {
  const guildId = `announcement-legacy-${Date.now()}`;
  const eventId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Watch party", eventDate: "2099-10-18", eventAt: "2099-10-18T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "community", createdBy: "admin" });
  store.updateEvent(guildId, eventId, { announcement_offsets: JSON.stringify([0, 86400]), announcement_message: "Come watch together!", announcement_channel_id: "announcements" });
  const legacy = store.getEvent(guildId, eventId);
  const future = [86400, 0].map((offset) => ({ scheduledFor: new Date(new Date(legacy.event_at).getTime() - offset * 1000).toISOString(), message: "Come watch together!" }));
  store.saveEventAnnouncements(guildId, eventId, "announcements", [0, 86400], future, legacy.announcement_message);
  const saved = store.getEvent(guildId, eventId);
  assert.deepEqual(JSON.parse(saved.announcement_offsets), [86400]);
  assert.equal(saved.announcement_message, "Come watch together!");
  const dueAtStart = store.dueAnnouncements("2099-10-18T23:00:00.000Z").filter((item) => item.event_id === eventId);
  assert.equal(dueAtStart.some((item) => item.scheduled_for === legacy.event_at), false);
  const legacyPendingId = store.createEvent({ guildId, sourceChannelId: "calendar", destinationChannelId: "calendar", title: "Legacy starting-now", link: "", timezone: "UTC", eventAt: legacy.event_at, eventDate: legacy.event_date, eventTimezone: "UTC", calendarType: "community", category: "community", createdBy: "admin", announcements: [{ scheduledFor: legacy.event_at, message: "Legacy start notice" }] });
  assert.equal(store.dueAnnouncements(legacy.event_at).some((item) => item.event_id === legacyPendingId), false);
});

test("Add to Calendar links the existing Discord event without creating another native event", async () => {
  const guildId = `native-add-${Date.now()}`;
  const native = { id: "native-existing", name: "Discord watch party", description: "From Discord", scheduledStartAt: new Date("2099-10-18T23:00:00Z"), scheduledEndAt: new Date("2099-10-19T00:00:00Z") };
  let creates = 0;
  const guild = { scheduledEvents: { fetch: async () => native, create: async () => { creates += 1; return { id: "should-not-create" }; } } };
  const interaction = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild });
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  interaction.client = client;
  store.setCalendarChannels(guildId, "skz", "community");
  store.setManagerChannel(guildId, "control");
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  await handleEventSchedulerInteraction(interaction);
  const modal = await nativeAdoptionModal({ add: interaction, nativeId: native.id, scope: "this", guildId, guild, client });
  const submit = fakeInteraction({ customId: modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { description: "Episodes 5 & 6" } });
  await handleEventSchedulerInteraction(submit);
  const linked = store.getEventByDiscordId(guildId, native.id);
  assert.ok(linked);
  assert.equal(linked.description, "Episodes 5 & 6");
  assert.equal(creates, 0);
  assert.match(submit.responses[0].payload.content, /Would you like to schedule announcements/);
});

test("Discord adoption starts with a blank Harmony-only description without editing Discord", async () => {
  const guildId = `native-description-${Date.now()}`;
  const native = {
    id: "native-description-event",
    name: "Doom at Your Service",
    description: "Hello! Bring snacks and tissues!",
    scheduledStartAt: new Date("2099-12-10T23:00:00Z"),
  };
  let nativeEdits = 0;
  native.edit = async () => { nativeEdits += 1; };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const modal = (await nativeAdoptionModal({ add, nativeId: native.id, scope: "this", guildId, guild, client })).toJSON();
  assert.equal(modal.title, "Harmony calendar description");
  assert.equal(modal.components[0].components[0].value, undefined);
  const submit = fakeInteraction({ customId: modal.custom_id, kind: "modal", guildId, guild, client, fields: { description: "Episodes 5 & 6" } });
  await handleEventSchedulerInteraction(submit);
  assert.equal(store.getEventByDiscordId(guildId, native.id).description, "Episodes 5 & 6");
  assert.equal(native.description, "Hello! Bring snacks and tissues!");
  assert.equal(nativeEdits, 0);
});

test("recurring Discord adoption first offers only this event or entire series", async () => {
  const guildId = `native-adoption-scope-${Date.now()}`;
  const native = {
    id: "native-adoption-scope", name: "Weekly K-Drama", description: "Native details",
    scheduledStartAt: new Date("2099-12-04T23:00:00Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T23:00:00Z"), frequency: 2, interval: 1, byWeekday: [4], count: 3 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const menu = add.responses[0].payload.components[0].components[0].toJSON();
  assert.deepEqual(menu.options.map((option) => option.label), ["This event", "Entire series"]);
  const choose = fakeInteraction({ customId: menu.custom_id, kind: "select", guildId, guild, client, values: ["this"] });
  await handleEventSchedulerInteraction(choose);
  const timezoneMenu = choose.responses[0].payload.components[0].toJSON().components[0];
  const timezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const modal = timezone.responses[0].modal.toJSON();
  assert.match(modal.custom_id, /nativeaddsinglemodal/);
  assert.equal(modal.components[0].components[0].value, undefined);
  const submit = fakeInteraction({ customId: modal.custom_id, kind: "modal", guildId, guild, client, fields: { description: "Only this Friday" } });
  await handleEventSchedulerInteraction(submit);
  const adopted = store.getEventByDiscordId(guildId, native.id);
  assert.equal(adopted.description, "Only this Friday");
  assert.equal(adopted.recurrence_series_id, null);
  assert.equal(store.listCalendarEvents(guildId, "community", "2099-12-01T00:00:00Z", "2100-01-01T00:00:00Z").length, 1);
});

test("recurring Discord adoption uses separate paged Harmony descriptions for each occurrence", async () => {
  const guildId = `native-description-series-${Date.now()}`;
  const native = {
    id: "native-description-series",
    name: "Friday K-Drama",
    description: "Native recurring description",
    scheduledStartAt: new Date("2099-12-04T23:00:00Z"),
    scheduledEndAt: new Date("2099-12-05T01:00:00Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T23:00:00Z"), frequency: 2, interval: 1, byWeekday: [4], count: 6 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const scopeId = add.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const scope = fakeInteraction({ customId: scopeId, kind: "select", guildId, guild, client, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const timezoneMenu = scope.responses[0].payload.components[0].toJSON().components[0];
  const timezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const cutoffModal = timezone.responses[0].modal.toJSON();
  assert.match(cutoffModal.custom_id, /nativeaddcutoff/);
  const cutoff = fakeInteraction({ customId: cutoffModal.custom_id, kind: "modal", guildId, guild, client, fields: { "last-date": "2100-01-31" } });
  await handleEventSchedulerInteraction(cutoff);
  const cutoffContinue = cutoff.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const startDescriptions = fakeInteraction({ customId: cutoffContinue, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(startDescriptions);
  const firstModal = startDescriptions.responses[0].modal.toJSON();
  assert.match(firstModal.custom_id, /nativeaddseriesmodal/);
  assert.equal(firstModal.components.length, 5);
  assert.equal(firstModal.components[0].components[0].label, "Message for all dates");
  assert.equal(firstModal.components[1].components[0].custom_id, "description-0");

  const pageOne = fakeInteraction({ customId: firstModal.custom_id, kind: "modal", guildId, guild, client, fields: {
    "description-0": "Episodes 1 & 2", "description-1": "Episodes 3 & 4",
    "description-2": "Episodes 5 & 6", "description-3": "Episodes 7 & 8",
  } });
  await handleEventSchedulerInteraction(pageOne);
  assert.deepEqual(pageOne.acknowledgments, [{ type: "deferReply", payload: { flags: 64 } }]);
  assert.equal(pageOne.responses[0].type, "editReply");
  assert.match(pageOne.responses[0].payload.content, /Continue to the next occurrence descriptions/);
  const continueId = pageOne.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const continuePage = fakeInteraction({ customId: continueId, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(continuePage);
  const secondModal = continuePage.responses[0].modal.toJSON();
  assert.match(secondModal.custom_id, /nativeaddseriesmodal/);
  assert.equal(secondModal.components.length, 2);
  assert.equal(secondModal.components[0].components[0].value, undefined);

  const pageTwo = fakeInteraction({ customId: secondModal.custom_id, kind: "modal", guildId, guild, client, fields: {
    "description-4": "Episodes 9 & 10", "description-5": "Episodes 11 & 12",
  } });
  await handleEventSchedulerInteraction(pageTwo);
  const rows = store.listSeriesEvents(guildId, store.getEventByDiscordId(guildId, native.id).recurrence_series_id);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.sort((left, right) => left.recurrence_index - right.recurrence_index).map((row) => row.description), [
    "Episodes 1 & 2", "Episodes 3 & 4", "Episodes 5 & 6", "Episodes 7 & 8", "Episodes 9 & 10", "Episodes 11 & 12",
  ]);
  const anchor = store.getEventByDiscordId(guildId, native.id);
  assert.equal(anchor.recurrence_exception, 1);
  assert.equal(anchor.recurrence_default_description, "");
  // A later recurrence sync may discover dates that were not present when
  // the import modal was submitted. The occurrence-specific anchor text must
  // never become the template for those newly projected dates.
  store.updateEvent(guildId, anchor.id, {
    recurrence_rule: JSON.stringify({ source: "discord", startAt: "2099-12-04T23:00:00.000Z", frequency: 2, interval: 1, byWeekday: [4], count: 7 }),
  });
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchor.id));
  const future = store.getSeriesEvent(guildId, anchor.recurrence_series_id, 6);
  assert.ok(future);
  assert.equal(future.description, null);
  assert.equal(native.description, "Native recurring description");
  assert.equal(store.getEventByDiscordId(guildId, native.id).discord_event_id, native.id);
});

test("native recurring import cutoff bounds projection and can be extended without duplicates", async () => {
  const guildId = `native-cutoff-${Date.now()}`;
  const native = {
    id: "native-cutoff-series", name: "Cutoff K-Drama", description: "Native description",
    scheduledStartAt: new Date("2099-12-04T23:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T23:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [4], count: 7 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const interaction = fakeInteraction({ customId: "harmony-manager:community:nativeadd", kind: "button", guildId, guild });
  const descriptions = { 0: "Episodes 1 & 2", 1: "Episodes 3 & 4" };
  const added = await addNativeEventToCalendar(interaction, native.id, descriptions[0], descriptions, "2099-12-11");
  let rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.deepEqual(rows.map((row) => row.recurrence_index), [0, 1]);
  assert.equal(added.recurrence_end_date, "2099-12-11");
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  assert.equal(store.listSeriesEvents(guildId, added.recurrence_series_id).length, 2);
  store.updateEvent(guildId, added.id, { recurrence_end_date: "2099-12-18" });
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.deepEqual(rows.map((row) => row.recurrence_index), [0, 1, 2]);
  assert.equal(rows.filter((row) => row.recurrence_index === 2).length, 1);
  assert.equal(native.description, "Native description");
});

test("recurring import description pages stop at the selected Harmony cutoff", async () => {
  const guildId = `native-cutoff-modal-${Date.now()}`;
  const native = {
    id: "native-cutoff-modal", name: "Cutoff modal series", description: "Native details",
    scheduledStartAt: new Date("2099-12-04T23:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-12-04T23:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [4], count: 6 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const scope = fakeInteraction({ customId: add.responses[0].payload.components[0].components[0].toJSON().custom_id, kind: "select", guildId, guild, client, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const timezoneMenu = scope.responses[0].payload.components[0].toJSON().components[0];
  const timezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const cutoff = fakeInteraction({ customId: timezone.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { "last-date": "2099-12-11" } });
  await handleEventSchedulerInteraction(cutoff);
  const continueId = cutoff.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const next = fakeInteraction({ customId: continueId, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(next);
  const descriptionModal = next.responses[0].modal.toJSON();
  assert.equal(descriptionModal.components.length, 3);
  assert.equal(descriptionModal.components[0].components[0].custom_id, "calendar-generic");
  assert.match(descriptionModal.components[1].components[0].label, /Friday/);
  assert.match(descriptionModal.components[2].components[0].label, /Friday/);
});

test("native recurring cutoff uses the local calendar date across the DST boundary", async () => {
  const guildId = `native-cutoff-dst-${Date.now()}`;
  const native = {
    id: "native-cutoff-dst-series", name: "DST K-Drama", description: "Native details",
    scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2026-08-22T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 12 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");

  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const scope = fakeInteraction({ customId: add.responses[0].payload.components[0].components[0].toJSON().custom_id, kind: "select", guildId, guild, client, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const timezoneMenu = scope.responses[0].payload.components[0].toJSON().components[0];
  const timezone = fakeInteraction({ customId: timezoneMenu.custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const cutoff = fakeInteraction({ customId: timezone.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { "last-date": "2026-11-06" } });
  await handleEventSchedulerInteraction(cutoff);
  const start = fakeInteraction({ customId: cutoff.responses[0].payload.components[0].components[0].toJSON().custom_id, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(start);
  const descriptionModal = start.responses[0].modal.toJSON();
  assert.deepEqual(descriptionModal.components.slice(1).map((row) => row.components[0].label), [
    "Friday, October 16, 2026", "Friday, October 23, 2026", "Friday, October 30, 2026", "Friday, November 6, 2026",
  ]);

  const submit = fakeInteraction({ customId: descriptionModal.custom_id, kind: "modal", guildId, guild, client, fields: {
    "calendar-generic": "DST series", "description-0": "One", "description-1": "Two", "description-2": "Three", "description-3": "Four",
  } });
  await handleEventSchedulerInteraction(submit);
  const added = store.getEventByDiscordId(guildId, native.id);
  assert.ok(added);
  const persisted = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.deepEqual(persisted.map((row) => row.event_at), [
    "2026-10-17T01:00:00.000Z", "2026-10-24T01:00:00.000Z", "2026-10-31T01:00:00.000Z", "2026-11-07T01:00:00.000Z",
  ]);
  assert.deepEqual(announcementEventIds(guildId, added), persisted.map((row) => row.id));
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  assert.equal(store.listSeriesEvents(guildId, added.recurrence_series_id).length, 4);
  assert.equal(native.scheduledStartAt.toISOString(), "2026-10-17T01:00:00.000Z");
});

test("native cutoff comparisons use localized dates and preserve UTC instants", () => {
  const native = {
    scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2026-08-22T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 12 },
  };
  assert.equal(calendarDateInTimezone("2026-11-07T01:00:00.000Z", "America/New_York"), "2026-11-06");
  assert.equal(calendarDateInTimezone("2026-11-08T05:30:00.000Z", "America/New_York"), "2026-11-08");
  assert.equal(nativeCutoffDate("2026-10-16", native, "America/New_York"), "2026-10-16");
  assert.equal(nativeCutoffDate("2026-11-06", native, "America/New_York"), "2026-11-06");
  assert.equal(nativeDescriptionOccurrences(native, "2026-11-05", "America/New_York").length, 3);
  assert.equal(nativeDescriptionOccurrences(native, "2026-11-06", "America/New_York").at(-1).eventAt, "2026-11-07T01:00:00.000Z");
  assert.equal(calendarCutoffBoundary("2026-11-06", "America/New_York").toISOString(), "2026-11-07T04:59:59.999Z");
  assert.equal(calendarCutoffBoundary("2026-11-08", "America/New_York").toISOString(), "2026-11-09T04:59:59.999Z");
});

test("recurring native import hands the complete bounded series to announcements", async () => {
  const guildId = `native-announcement-scope-${Date.now()}`;
  const native = {
    guildId,
    id: "native-announcement-scope", name: "October K-Drama", description: "Native details",
    scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
    // Discord can retain the historical series start while exposing the
    // currently selected/upcoming occurrence through scheduledStartAt.
    recurrenceRule: { startAt: new Date("2026-08-22T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 12 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, "notice", "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const scope = fakeInteraction({ customId: add.responses[0].payload.components[0].components[0].toJSON().custom_id, kind: "select", guildId, guild, client, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const timezone = fakeInteraction({ customId: scope.responses[0].payload.components[0].toJSON().components[0].custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const cutoff = fakeInteraction({ customId: timezone.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, fields: { "last-date": "2026-10-31" } });
  await handleEventSchedulerInteraction(cutoff);
  const start = fakeInteraction({ customId: cutoff.responses[0].payload.components[0].components[0].toJSON().custom_id, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(start);
  const descriptions = start.responses[0].modal.toJSON();
  assert.equal(descriptions.components.length, 4);
  assert.deepEqual(descriptions.components.slice(1).map((row) => row.components[0].label), ["Friday, October 16, 2026", "Friday, October 23, 2026", "Friday, October 30, 2026"]);
  const submit = fakeInteraction({ customId: descriptions.custom_id, kind: "modal", guildId, guild, client, fields: {
    "calendar-generic": "K-Drama with Us", "description-0": "Episodes 1 & 2", "description-1": "Episodes 3 & 4", "description-2": "",
  } });
  await handleEventSchedulerInteraction(submit);
  const added = store.getEventByDiscordId(guildId, native.id);
  assert.ok(added);
  const storedRule = JSON.parse(added.recurrence_rule);
  assert.equal(storedRule.anchorAt, "2026-10-17T01:00:00.000Z");
  assert.equal(storedRule.startAt, "2026-08-22T01:00:00.000Z");
  const persisted = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.deepEqual(persisted.map((row) => row.event_date), ["2026-10-16", "2026-10-23", "2026-10-30"]);
  assert.deepEqual(persisted.map((row) => row.event_at), ["2026-10-17T01:00:00.000Z", "2026-10-24T01:00:00.000Z", "2026-10-31T01:00:00.000Z"]);
  assert.deepEqual(persisted.map((row) => row.recurrence_index), [0, 1, 2]);
  assert.deepEqual(persisted.map((row) => row.description), ["Episodes 1 & 2", "Episodes 3 & 4", "K-Drama with Us"]);
  assert.equal(persisted.some((row) => row.event_date < "2026-10-16"), false);
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  assert.deepEqual(store.listSeriesEvents(guildId, added.recurrence_series_id).map((row) => row.event_date), ["2026-10-16", "2026-10-23", "2026-10-30"]);
  const nextNativeOccurrence = {
    ...native,
    scheduledStartAt: new Date("2026-10-24T01:00:00.000Z"),
  };
  await handleGuildScheduledEventUpdate(client, native, nextNativeOccurrence);
  assert.equal(store.getEvent(guildId, added.id).event_at, "2026-10-17T01:00:00.000Z");
  assert.deepEqual(store.listSeriesEvents(guildId, added.recurrence_series_id).map((row) => row.event_date), ["2026-10-16", "2026-10-23", "2026-10-30"]);
  assert.equal(added.recurrence_default_description, "K-Drama with Us");
  const prompt = submit.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const announce = fakeInteraction({ customId: prompt, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(announce);
  const modal = announce.responses[0].modal.toJSON();
  assert.deepEqual(modal.components.slice(1).map((row) => row.components[0].label), ["Friday, October 16", "Friday, October 23", "Friday, October 30"]);
  assert.doesNotMatch(JSON.stringify(modal), /November 7/);

  const modalFields = Object.fromEntries(modal.components.slice(1).map((row) => [row.components[0].custom_id, ""]));
  modalFields["announcement-message"] = "K-Drama announcements";
  const announcementSubmit = fakeInteraction({ customId: modal.custom_id, kind: "modal", guildId, guild, client, fields: modalFields });
  await handleEventSchedulerInteraction(announcementSubmit);
  assert.match(announcementSubmit.responses[0].payload.content, /Choose the separate announcement channel/);
  const channel = fakeInteraction({
    customId: "harmony-manager:community:ysannouncechannel:" + added.id,
    kind: "channel", guildId, guild, client, values: ["announcements"],
  });
  await handleEventSchedulerInteraction(channel);
  const timing = fakeInteraction({
    customId: "harmony-manager:community:ysannouncetiming:" + added.id,
    kind: "select", guildId, guild, client, values: ["86400"],
  });
  await handleEventSchedulerInteraction(timing);
  assert.match(timing.responses[0].payload.content, /announcements scheduled/);
});

test("native series announcements use only the bounded persisted recurrence timeline", () => {
  const guildId = `native-announcement-cutoff-${Date.now()}`;
  const seriesId = `native-series-${Date.now()}`;
  const rule = JSON.stringify({ source: "discord", startAt: "2026-10-17T01:00:00.000Z", frequency: 2, interval: 1, byWeekday: [5], count: 8 });
  const anchorId = store.createCalendarEvent({
    guildId, title: "K-Drama", eventDate: "2026-10-17", eventAt: "2026-10-17T01:00:00.000Z", eventTimezone: "UTC", timezone: "UTC",
    calendarType: "community", category: "other", createdBy: "admin", recurrenceSeriesId: seriesId, recurrenceRule: rule,
    recurrenceIndex: 0, recurrenceEndDate: "2026-10-31", recurrenceNativeEnabled: 2,
  });
  const anchor = store.getEvent(guildId, anchorId);
  for (const [index, date] of [[1, "2026-08-29"], [2, "2026-09-05"], [3, "2026-10-24"], [4, "2026-10-31"], [5, "2026-11-07"]]) {
    store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: index, eventAt: `${date}T01:00:00.000Z`, eventEndAt: null }, anchor);
  }
  return syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchorId)).then(() => {
  const ids = announcementEventIds(guildId, store.getEvent(guildId, anchorId));
  assert.deepEqual(ids.map((id) => store.getEvent(guildId, id).event_date), ["2026-10-17", "2026-10-24", "2026-10-31"]);
  });
});

test("native recurring evening occurrence keeps its Eastern local calendar date", async () => {
  const guildId = `native-evening-date-${Date.now()}`;
  const seriesId = `native-evening-series-${Date.now()}`;
  const anchorAt = "2026-10-24T00:00:00.000Z"; // October 23 at 8 PM in New York
  const rule = JSON.stringify({
    source: "discord", anchorAt, startAt: anchorAt, frequency: 2, interval: 1, byWeekday: [5], count: 2,
  });
  const anchorId = store.createCalendarEvent({
    guildId, title: "Friday K-Drama", eventDate: "2026-10-24", eventAt: anchorAt,
    eventTimezone: "America/New_York", timezone: "America/New_York", calendarType: "community",
    category: "kdrama", createdBy: "admin", recurrenceSeriesId: seriesId, recurrenceRule: rule,
    recurrenceIndex: 0, recurrenceNativeEnabled: 2,
  });

  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchorId), new Date("2026-10-31T23:59:59.000Z"));

  assert.equal(store.getEvent(guildId, anchorId).event_date, "2026-10-23");
  const next = store.getSeriesEvent(guildId, seriesId, 1);
  assert.equal(next.event_at, "2026-10-31T00:00:00.000Z");
  assert.equal(next.event_date, "2026-10-30");
});

test("native recurrence projection never regenerates a canceled occurrence", async () => {
  const guildId = `native-canceled-occurrence-${Date.now()}`;
  const seriesId = `native-canceled-series-${Date.now()}`;
  const anchorAt = "2026-10-18T00:00:00.000Z"; // October 17 at 8 PM in New York
  const rule = JSON.stringify({
    source: "discord", anchorAt, startAt: anchorAt, frequency: 2, interval: 1, byWeekday: [5], count: 3,
  });
  const anchorId = store.createCalendarEvent({
    guildId, title: "Friday K-Drama", eventDate: "2026-10-17", eventAt: anchorAt,
    eventTimezone: "America/New_York", timezone: "America/New_York", calendarType: "community",
    category: "kdrama", createdBy: "admin", recurrenceSeriesId: seriesId, recurrenceRule: rule,
    recurrenceIndex: 0, recurrenceNativeEnabled: 2,
  });
  const anchor = store.getEvent(guildId, anchorId);
  const canceled = store.createSeriesOccurrence(guildId, seriesId, {
    occurrenceIndex: 1, eventAt: "2026-10-25T00:00:00.000Z", eventDate: "2026-10-24", eventEndAt: null,
  }, anchor);
  assert.equal(store.cancelEvent(guildId, canceled.id, "admin"), true);

  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchorId), new Date("2026-10-27T00:00:00.000Z"));
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchorId), new Date("2026-10-27T00:00:00.000Z"));

  const rows = store.listSeriesEvents(guildId, seriesId).filter((event) => Number(event.recurrence_index) === 1);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].cancelled_at);
  assert.equal(store.getSeriesEvent(guildId, seriesId, 1), null);
});

test("Choose an upcoming event excludes past linked occurrences but keeps current and future events", () => {
  const guildId = `manager-upcoming-filter-${Date.now()}`;
  const make = (title, eventDate, eventAt, discordEventId = null) => store.createCalendarEvent({
    guildId, title, eventDate, eventAt, eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "community", category: "kdrama", discordEventId, createdBy: "admin",
  });
  const oct17 = make("Past October 17", "2026-10-17", "2026-10-18T01:00:00.000Z", "past-17");
  const oct18 = make("Past October 18", "2026-10-18", "2026-10-19T01:00:00.000Z", "past-18");
  const tonight = make("Tonight October 23", "2026-10-24", "2026-10-24T01:00:00.000Z", "tonight");
  const seriesId = `manager-upcoming-series-${Date.now()}`;
  const seriesAnchorId = store.createCalendarEvent({
    guildId, title: "Future K-Drama", eventDate: "2026-10-17", eventAt: "2026-10-18T01:00:00.000Z",
    eventTimezone: "America/New_York", timezone: "America/New_York", calendarType: "community",
    category: "kdrama", discordEventId: "native-series", recurrenceSeriesId: seriesId,
    recurrenceIndex: 0, recurrenceNativeEnabled: 2, createdBy: "admin",
  });
  const tomorrow = store.createSeriesOccurrence(guildId, seriesId, {
    occurrenceIndex: 1, eventAt: "2026-10-25T01:00:00.000Z", eventDate: "2026-10-24", eventEndAt: null,
  }, store.getEvent(guildId, seriesAnchorId)).id;

  const upcoming = upcomingCalendarEvents(guildId, "community", new Date("2026-10-23T16:00:00.000Z"));
  const ids = upcoming.map((event) => event.id);
  assert.equal(ids.includes(oct17), false);
  assert.equal(ids.includes(oct18), false);
  assert.equal(ids.includes(tonight), true);
  assert.equal(ids.includes(tomorrow), true);
});

test("series announcement modal rebuilds occurrence fields from the persisted adopted series", () => {
  const guildId = `native-announcement-modal-refresh-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const anchorId = store.createCalendarEvent({
    guildId, calendarChannelId: null, title: "October K-Drama", eventDate: "2026-10-17",
    eventAt: "2026-10-17T01:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "other", createdBy: "admin", recurrenceSeriesId: seriesId, recurrenceIndex: 0,
  });
  const anchor = store.getEvent(guildId, anchorId);
  const oct24 = store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 1, eventAt: "2026-10-24T01:00:00.000Z", eventEndAt: null }, anchor);
  store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 2, eventAt: "2026-10-31T01:00:00.000Z", eventEndAt: null }, anchor);
  const unrelatedAug = store.createCalendarEvent({
    guildId, calendarChannelId: null, title: "Old K-Drama", eventDate: "2026-08-22", eventAt: "2026-08-22T01:00:00.000Z",
    eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin",
  });
  const modal = announcementEditorModal(anchorId, {
    guildId, eventIds: [unrelatedAug, oct24.id], announcementScope: "series", announcementPage: 0,
  }, store.getEvent(guildId, anchorId), guildId).toJSON();
  const labels = modal.components.slice(1).map((row) => row.components[0].label);
  assert.deepEqual(labels, ["Saturday, October 17", "Saturday, October 24", "Saturday, October 31"]);
  assert.doesNotMatch(JSON.stringify(modal), /August|September/);
});

test("native recurring labels use the community IANA timezone across the DST transition", () => {
  const guildId = `native-label-dst-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const anchorId = store.createCalendarEvent({
    guildId, calendarChannelId: null, title: "DST Watch Party", eventDate: "2026-11-01",
    eventAt: "2026-11-01T03:30:00.000Z", eventTimezone: "UTC", timezone: "UTC",
    discordEventOrigin: "adopted", calendarType: "community", category: "other", createdBy: "admin",
    recurrenceSeriesId: seriesId, recurrenceIndex: 0,
  });
  const anchor = store.getEvent(guildId, anchorId);
  store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 1, eventAt: "2026-11-08T05:30:00.000Z", eventEndAt: null }, anchor);
  const modal = announcementEditorModal(anchorId, { guildId, announcementScope: "series" }, anchor, guildId).toJSON();
  assert.deepEqual(modal.components.slice(1).map((row) => row.components[0].label), ["Saturday, October 31", "Sunday, November 8"]);
});

test("fresh recurring adoption canonicalizes a stale series and hands only its bounded IDs to announcements", async () => {
  const guildId = `native-fresh-adoption-${Date.now()}`;
  const native = {
    id: "native-fresh-adoption", name: "Kdrama with Us! Europe and US EST friendly", description: "Native details",
    scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2026-10-17T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 3 },
  };
  const staleRule = JSON.stringify({ source: "discord", startAt: "2026-10-17T01:00:00.000Z", frequency: 2, interval: 1, byWeekday: [5], count: 3 });
  const seriesId = `stale-series-${Date.now()}`;
  const anchorId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: native.name, eventDate: "2026-10-17", eventAt: native.scheduledStartAt.toISOString(),
    eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin",
    recurrenceSeriesId: seriesId, recurrenceRule: staleRule, recurrenceIndex: 0,
  });
  const anchor = store.getEvent(guildId, anchorId);
  store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 1, eventAt: "2026-08-29T01:00:00.000Z", eventEndAt: null }, anchor);
  store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 2, eventAt: "2026-09-05T01:00:00.000Z", eventEndAt: null }, anchor);
  const guild = { scheduledEvents: { fetch: async () => native } };
  const added = await addNativeEventToCalendar({ guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild }, native.id, "Episodes 1 & 2", { 0: "Episodes 1 & 2", 1: "Episodes 3 & 4", 2: "Episodes 5 & 6" }, "2026-10-31", true, "Kdrama default");
  const rows = store.listSeriesEvents(guildId, seriesId);
  assert.equal(added.id, anchorId);
  assert.deepEqual(rows.map((row) => row.event_date), ["2026-10-16", "2026-10-23", "2026-10-30"]);
  assert.deepEqual(rows.map((row) => row.recurrence_index), [0, 1, 2]);
  assert.equal(rows.filter((row) => row.event_date === "2026-10-16").length, 1);
  assert.equal(store.getEventByDiscordId(guildId, native.id).id, anchorId);
  const handoffIds = announcementEventIds(guildId, added);
  assert.deepEqual(handoffIds, rows.map((row) => row.id));
  assert.deepEqual(handoffIds.map((id) => store.getEvent(guildId, id).event_date), ["2026-10-16", "2026-10-23", "2026-10-30"]);
});

test("recurring adoption converts a prior adopted one-off instead of creating a duplicate anchor", async () => {
  const guildId = `native-adopted-oneoff-${Date.now()}`;
  const native = {
    id: "native-adopted-oneoff", name: "Kdrama with Us! Europe and US EST friendly", description: "Native details",
    scheduledStartAt: new Date("2099-10-17T01:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-10-17T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 3 },
  };
  const existingId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: native.name, eventDate: "2099-10-17", eventAt: native.scheduledStartAt.toISOString(),
    eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "other", createdBy: "admin", discordEventOrigin: "adopted",
  });
  const guild = { scheduledEvents: { fetch: async () => native } };
  const added = await addNativeEventToCalendar({ guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild }, native.id, "Episodes 1 & 2");
  const rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.equal(added.id, existingId);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((row) => row.event_date === "2099-10-16").length, 1);
  assert.equal(store.listCalendarEvents(guildId, "community", "2099-10-16T00:00:00.000Z", "2099-10-17T00:00:00.000Z").length, 1);
  assert.equal(store.getEventByDiscordId(guildId, native.id).id, existingId);
});

test("monthly publication filters events to the requested month", async () => {
  const guildId = `calendar-month-boundary-${Date.now()}`;
  const control = fakeChannel("month-control");
  const calendar = fakeChannel("month-calendar");
  store.setCalendarChannels(guildId, calendar.id, null);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, calendar]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  store.createCalendarEvent({ guildId, calendarChannelId: calendar.id, title: "October event", eventDate: "2026-10-31", calendarType: "stray_kids", category: "content", createdBy: "admin" });
  store.createCalendarEvent({ guildId, calendarChannelId: calendar.id, title: "November event", eventDate: "2026-11-01", calendarType: "stray_kids", category: "content", createdBy: "admin" });
  await publishMonthlyCalendar(client, guildId, "stray_kids", "2026-10");
  const message = await calendar.messages.fetch("month-calendar-message-1");
  assert.match(message.payload.embeds[0].description, /October event/);
  assert.doesNotMatch(message.payload.embeds[0].description, /November event/);
});

test("editing recurring events updates existing rows and refreshes one published month", async () => {
  const guildId = `calendar-edit-idempotent-${Date.now()}`;
  const control = fakeChannel("edit-idempotent-control");
  const calendar = fakeChannel("edit-idempotent-calendar");
  store.setCalendarChannels(guildId, null, calendar.id);
  store.setManagerChannel(guildId, control.id);
  const guild = fakeGuild(guildId, [control, calendar]);
  const client = { guilds: { cache: new Map([[guildId, guild]]), fetch: async () => guild } };
  const seriesId = `edit-idempotent-series-${Date.now()}`;
  const eventValues = (index, date) => ({
    guildId, calendarChannelId: calendar.id, title: "Friday K-Drama", eventDate: date,
    eventAt: `${date}T23:00:00.000Z`, eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "kdrama", recurrenceSeriesId: seriesId, recurrenceIndex: index,
    recurrenceRule: JSON.stringify({ source: "discord" }), createdBy: "admin",
  });
  const firstId = store.createCalendarEvent(eventValues(0, "2026-10-17"));
  store.createCalendarEvent(eventValues(1, "2026-10-24"));
  store.createCalendarEvent(eventValues(2, "2026-10-31"));
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);

  applyRecurringChanges(guildId, store.getEvent(guildId, firstId), "this", { description: "Updated first occurrence" });
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);
  applyRecurringChanges(guildId, store.getEvent(guildId, firstId), "series", { category: "games", calendar_event_type: "games" });
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);
  assert.equal(store.listSeriesEvents(guildId, seriesId).filter((event) => event.category === "games").length, 3);

  await publishMonthlyCalendar(client, guildId, "community", "2026-10");
  const firstMessage = await calendar.messages.fetch("edit-idempotent-calendar-message-1");
  await refreshPublishedCalendar(client, guildId, "community", "2026-10-17");
  await refreshPublishedCalendar(client, guildId, "community", "2026-10-24");
  assert.equal(calendar.messageCount(), 1);
  assert.deepEqual(store.listPublishedCalendars(guildId, "community", "2026-10").map((row) => row.message_id), [firstMessage.id]);
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);
});

test("adopting a recurring occurrence already projected in Harmony reuses its series anchor", async () => {
  const guildId = `native-dedupe-series-${Date.now()}`;
  const seriesId = `existing-series-${Date.now()}`;
  const anchorId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "Friday K-Drama", eventDate: "2099-12-03",
    eventAt: "2099-12-03T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community",
    category: "community", createdBy: "admin", recurrenceSeriesId: seriesId,
    recurrenceRule: JSON.stringify({ source: "discord", startAt: "2099-12-03T23:00:00.000Z", frequency: 2, interval: 1, byWeekday: [4], count: 3 }), recurrenceIndex: 0,
  });
  const anchor = store.getEvent(guildId, anchorId);
  const projected = store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 1, eventAt: "2099-12-10T23:00:00.000Z", eventEndAt: null }, anchor);
  const native = { id: "native-recurring-dedupe", name: "Friday K-Drama", description: "Native details", scheduledStartAt: new Date(projected.event_at), recurrenceRule: { startAt: new Date("2099-12-03T23:00:00Z"), frequency: 2, interval: 1, byWeekday: [4], count: 3 } };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const interaction = { guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild };
  const adopted = await addNativeEventToCalendar(interaction, native.id, "Episodes 3 & 4");
  assert.equal(adopted.id, anchor.id);
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);
  assert.equal(store.getEventByDiscordId(guildId, native.id).id, anchor.id);
  assert.equal(store.getEvent(guildId, anchor.id).description, "Episodes 3 & 4");
  const repeated = await addNativeEventToCalendar(interaction, native.id, "Different text");
  assert.equal(repeated.id, anchor.id);
  assert.equal(store.listSeriesEvents(guildId, seriesId).length, 3);
});

test("native adoption does not hijack an unrelated one-off event with the same title and time", async () => {
  const guildId = `native-dedupe-one-off-${Date.now()}`;
  const native = {
    id: "native-one-off-identity",
    name: "Friday K-Drama",
    description: "Native details",
    scheduledStartAt: new Date("2099-12-10T23:00:00.000Z"),
  };
  const ordinaryId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: native.name, eventDate: "2099-12-10",
    eventAt: native.scheduledStartAt.toISOString(), eventTimezone: "UTC", timezone: "UTC",
    calendarType: "community", category: "community", createdBy: "admin",
  });
  const guild = { scheduledEvents: { fetch: async () => native } };
  const adopted = await addNativeEventToCalendar({ guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild }, native.id, "Episodes 5 & 6");
  assert.notEqual(adopted.id, ordinaryId);
  assert.equal(store.getEvent(guildId, ordinaryId).discord_event_id, null);
  assert.equal(store.getEventByDiscordId(guildId, native.id).id, adopted.id);
  assert.equal(adopted.description, "Episodes 5 & 6");
});


test("all-day Stray Kids edit keeps the legacy timezone and reaches Shopping category", async () => {
  const guildId = `all-day-edit-timezone-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar-stray-kids",
    title: "ODD&FRESH POP-UP",
    eventDate: "2026-10-22",
    eventAt: null,
    eventTimezone: null,
    timezone: "Asia/Seoul",
    calendarType: "stray_kids",
    category: "other",
    allDay: true,
    createdBy: "admin",
  });

  const edit = fakeInteraction({ customId: "harmony-manager:stray_kids:edit", kind: "button", guildId });
  await handleEventSchedulerInteraction(edit);
  const select = fakeInteraction({ customId: "harmony-manager:stray_kids:editselect", kind: "select", guildId, values: [String(eventId)] });
  await handleEventSchedulerInteraction(select);
  const modal = fakeInteraction({
    customId: `harmony-manager:stray_kids:editmodal:${eventId}`, kind: "modal", guildId,
    fields: { title: "ODD&FRESH POP-UP", "event-date": "2026-10-22", "event-time": "", location: "", description: "" },
  });
  await handleEventSchedulerInteraction(modal);
  const keep = fakeInteraction({ customId: `harmony-manager:stray_kids:editkeep:timezone:${eventId}`, kind: "button", guildId });
  await handleEventSchedulerInteraction(keep);

  const saved = store.getEvent(guildId, eventId);
  assert.equal(saved.event_timezone, null);
  assert.equal(saved.timezone, "Asia/Seoul");
  assert.equal(keep.responses[0].type, "update");
  const categoryMenu = keep.responses[0].payload.components[0].toJSON().components[0];
  assert.ok(categoryMenu.options.some((option) => option.label === "🛍️ Shopping / Pop-Up"));

  const category = fakeInteraction({ customId: `harmony-manager:stray_kids:editcategory:${eventId}`, kind: "select", guildId, values: ["shopping"] });
  await handleEventSchedulerInteraction(category);
  assert.equal(store.getEvent(guildId, eventId).category, "shopping");

  const timedId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar-stray-kids", title: "Timed event", eventDate: "2026-10-23",
    eventAt: "2026-10-23T16:00:00.000Z", eventTimezone: "America/New_York", timezone: "America/New_York",
    calendarType: "stray_kids", category: "content", createdBy: "admin",
  });
  store.updateEvent(guildId, timedId, { timezone: "Asia/Tokyo", event_timezone: "Asia/Tokyo" });
  const timed = store.getEvent(guildId, timedId);
  assert.equal(timed.timezone, "Asia/Tokyo");
  assert.equal(timed.event_timezone, "Asia/Tokyo");
});


test("scheduled announcement countdown labels use the configured offset and preserve the announcement body", () => {
  assert.equal(formatAnnouncementCountdown(259200), "✨ 3 days to go!");
  assert.equal(formatAnnouncementCountdown(86400), "✨ Tomorrow!");
  assert.equal(formatAnnouncementCountdown(7200), "✨ 2 hours to go!");
  assert.equal(formatAnnouncementCountdown(3600), "✨ 1 hour to go!");
  assert.equal(formatAnnouncementCountdown(0), "✨ Today!");

  const event = {
    title: "Bang Chan & CHAOS",
    event_at: "2099-10-18T23:00:00.000Z",
    announcement_message: "Bring your lightstick!",
    event_channel_id: "cinema",
  };
  const source = require("../src/services/eventSchedulerService");
  const items = source.calendarAnnouncementItems(event, [259200, 86400, 3600]);
  assert.equal(items.length, 3);
  assert.equal(items[0].message, "@everyone\n✨ 3 days to go!\n🗓️ <t:4096047600:F>\nBring your lightstick!");
  assert.equal(items[1].message, "@everyone\n✨ Tomorrow!\n🗓️ <t:4096047600:F>\nBring your lightstick!");
  assert.equal(items[2].message, "@everyone\n✨ 1 hour to go!\n🗓️ <t:4096047600:F>\nBring your lightstick!");
});

test("scheduled announcement offsets remain unchanged when countdown labels are generated", () => {
  const guildId = `countdown-offsets-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId,
    calendarChannelId: "calendar",
    title: "Countdown event",
    eventDate: "2099-10-18",
    eventAt: "2099-10-18T23:00:00.000Z",
    eventTimezone: "UTC",
    timezone: "UTC",
    calendarType: "community",
    category: "community",
    createdBy: "admin",
  });
  const event = store.getEvent(guildId, eventId);
  event.announcement_message = "Countdown event details";
  const source = require("../src/services/eventSchedulerService");
  const offsets = [259200, 86400, 3600];
  const items = source.calendarAnnouncementItems(event, offsets);
  const saved = store.saveEventAnnouncements(guildId, eventId, "announcements", offsets, items, "Countdown event details");
  assert.deepEqual(JSON.parse(saved.announcement_offsets), offsets);
  assert.deepEqual(store.listAnnouncements(eventId).map((item) => item.message), [
    "@everyone\n✨ 3 days to go!\n🗓️ <t:4096047600:F>\nCountdown event details",
    "@everyone\n✨ Tomorrow!\n🗓️ <t:4096047600:F>\nCountdown event details",
    "@everyone\n✨ 1 hour to go!\n🗓️ <t:4096047600:F>\nCountdown event details",
  ]);
});

test("Discord recurrence rules expand into deterministic Harmony occurrences without native writes", () => {
  const occurrences = generateDiscordRecurringOccurrences({
    startAt: "2099-10-02T23:00:00.000Z",
    endAt: "2099-10-03T00:00:00.000Z",
    recurrenceRule: { frequency: 2, interval: 1, byWeekday: [4], count: 3 },
  });
  assert.deepEqual(occurrences.map((item) => item.eventAt), [
    "2099-10-02T23:00:00.000Z", "2099-10-09T23:00:00.000Z", "2099-10-16T23:00:00.000Z",
  ]);
});

test("Discord recurrence projection re-anchors arbitrary patterns to the selected occurrence", () => {
  const cases = [
    {
      name: "weekly Friday with stale Saturday selector",
      startAt: "2026-10-16T01:00:00.000Z",
      rule: { frequency: 2, interval: 1, byWeekday: [5], count: 4 },
      until: "2026-11-06T23:59:59.999Z",
      expected: ["2026-10-16", "2026-10-23", "2026-10-30", "2026-11-06"],
    },
    {
      name: "weekly Saturday with stale Friday selector",
      startAt: "2026-10-17T19:00:00.000Z",
      rule: { frequency: 2, interval: 1, byWeekday: [4], count: 4 },
      until: "2026-11-07T23:59:59.999Z",
      expected: ["2026-10-17", "2026-10-24", "2026-10-31", "2026-11-07"],
    },
    {
      name: "weekly Tuesday with historical selector",
      startAt: "2026-10-20T19:00:00.000Z",
      rule: { frequency: 2, interval: 1, byWeekday: [0], count: 3 },
      until: "2026-11-03T23:59:59.999Z",
      expected: ["2026-10-20", "2026-10-27", "2026-11-03"],
    },
    {
      name: "biweekly Friday with historical selector",
      startAt: "2026-10-16T01:00:00.000Z",
      rule: { frequency: 2, interval: 2, byWeekday: [5], count: 3 },
      until: "2026-11-30T23:59:59.999Z",
      expected: ["2026-10-16", "2026-10-30", "2026-11-13"],
    },
  ];
  for (const scenario of cases) {
    const occurrences = generateDiscordRecurringOccurrences({ startAt: scenario.startAt, recurrenceRule: scenario.rule, until: scenario.until });
    assert.deepEqual(occurrences.map((item) => item.eventAt.slice(0, 10)), scenario.expected, scenario.name);
    assert.equal(occurrences[0].eventAt, scenario.startAt, `${scenario.name} must begin at the selected occurrence`);
    assert.ok(occurrences.every((item) => item.eventAt >= scenario.startAt), `${scenario.name} projected before the anchor`);
  }
});

test("native recurring cutoff modal uses the approved series-end wording", async () => {
  const guildId = `native-cutoff-wording-${Date.now()}`;
  const native = {
    id: `native-${guildId}`,
    name: "Weekly event",
    scheduledStartAt: new Date("2026-10-16T01:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2026-08-21T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 3 },
  };
  const guild = { scheduledEvents: { fetch: async () => native } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  store.saveDiscordEventReconciliation(guildId, native.id, null, "open");
  const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client });
  await handleEventSchedulerInteraction(add);
  const scopeId = add.responses[0].payload.components[0].components[0].toJSON().custom_id;
  const scope = fakeInteraction({ customId: scopeId, kind: "select", guildId, guild, client, values: ["series"] });
  await handleEventSchedulerInteraction(scope);
  const timezone = fakeInteraction({ customId: scope.responses[0].payload.components[0].toJSON().components[0].custom_id, kind: "select", guildId, guild, client, values: ["America/New_York"] });
  await handleEventSchedulerInteraction(timezone);
  const modal = timezone.responses[0].modal.toJSON();
  assert.equal(modal.title, "When should this series end?");
  assert.equal(modal.components[0].components[0].label, "Last event date (YYYY-MM-DD)");
});

test("independent native recurring intake workflows keep their own date timelines", async () => {
  const guildId = `native-independent-series-${Date.now()}`;
  const events = {
    A: {
      id: `native-a-${guildId}`, name: "Saturday series",
      scheduledStartAt: new Date("2026-10-17T19:00:00.000Z"),
      recurrenceRule: { startAt: new Date("2026-08-22T19:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [4], count: 4 },
    },
    B: {
      id: `native-b-${guildId}`, name: "Friday series",
      scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
      recurrenceRule: { startAt: new Date("2026-08-22T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 4 },
    },
  };
  const guild = { scheduledEvents: { fetch: async (id) => Object.values(events).find((event) => event.id === id) } };
  const client = { guilds: { cache: new Map([[guildId, guild]]) } };
  for (const native of Object.values(events)) store.saveDiscordEventReconciliation(guildId, native.id, null, "open");

  async function startCutoff(native, userId) {
    const add = fakeInteraction({ customId: `harmony-manager:community:nativeadd:${native.id}`, kind: "button", guildId, guild, client, userId });
    await handleEventSchedulerInteraction(add);
    const scopeId = add.responses[0].payload.components[0].components[0].toJSON().custom_id;
    const scope = fakeInteraction({ customId: scopeId, kind: "select", guildId, guild, client, userId, values: ["series"] });
    await handleEventSchedulerInteraction(scope);
    const timezone = fakeInteraction({ customId: scope.responses[0].payload.components[0].toJSON().components[0].custom_id, kind: "select", guildId, guild, client, userId, values: ["America/New_York"] });
    await handleEventSchedulerInteraction(timezone);
    const cutoff = fakeInteraction({ customId: timezone.responses[0].modal.toJSON().custom_id, kind: "modal", guildId, guild, client, userId, fields: { "last-date": "2026-10-31" } });
    await handleEventSchedulerInteraction(cutoff);
    return cutoff.responses[0].payload.components[0].components[0].toJSON().custom_id;
  }

  const aContinue = await startCutoff(events.A, "admin-a");
  const bContinue = await startCutoff(events.B, "admin-b");
  const aButton = fakeInteraction({ customId: aContinue, kind: "button", guildId, guild, client, userId: "admin-a" });
  const bButton = fakeInteraction({ customId: bContinue, kind: "button", guildId, guild, client, userId: "admin-b" });
  await handleEventSchedulerInteraction(aButton);
  await handleEventSchedulerInteraction(bButton);
  const assertDates = (interaction, expected) => assert.deepEqual(interaction.responses[0].modal.toJSON().components.slice(1).map((row) => row.components[0].label), expected);
  const saturdayDates = [
    "Saturday, October 17, 2026", "Saturday, October 24, 2026", "Saturday, October 31, 2026",
  ];
  const fridayDates = [
    "Friday, October 16, 2026", "Friday, October 23, 2026", "Friday, October 30, 2026",
  ];
  assertDates(aButton, saturdayDates);
  assertDates(bButton, fridayDates);

  const sameAdminA = await startCutoff(events.A, "same-admin");
  const sameAdminB = await startCutoff(events.B, "same-admin");
  const sameAdminBButton = fakeInteraction({ customId: sameAdminB, kind: "button", guildId, guild, client, userId: "same-admin" });
  const sameAdminAButton = fakeInteraction({ customId: sameAdminA, kind: "button", guildId, guild, client, userId: "same-admin" });
  await handleEventSchedulerInteraction(sameAdminBButton);
  await handleEventSchedulerInteraction(sameAdminAButton);
  assertDates(sameAdminBButton, fridayDates);
  assertDates(sameAdminAButton, saturdayDates);
});

test("adopted Discord recurring events project future calendar rows and reminders idempotently", async () => {
  const guildId = `native-series-${Date.now()}`;
  const native = {
    guildId,
    id: "native-recurring-series",
    name: "Recurring Watch Party",
    description: "Series description",
    scheduledStartAt: new Date("2099-10-02T23:00:00.000Z"),
    scheduledEndAt: new Date("2099-10-03T00:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2099-10-02T23:00:00.000Z"), endAt: null, frequency: 2, interval: 1, byWeekday: [4], byNWeekday: null, byMonth: null, byMonthDay: null, byYearDay: null, count: 3 },
  };
  let nativeCreates = 0;
  const guild = { scheduledEvents: { fetch: async () => native, create: async () => { nativeCreates += 1; throw new Error("must not create native events"); } } };
  const interaction = { guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild };
  const anchorId = await addNativeEventToCalendar(interaction, native.id);
  const anchor = store.getEvent(guildId, anchorId.id);
  assert.equal(anchor.discord_event_id, native.id);
  assert.equal(Number(anchor.recurrence_native_enabled), 2);
  assert.equal(JSON.parse(anchor.recurrence_rule).source, "discord");
  assert.equal(store.listSeriesEvents(guildId, anchor.recurrence_series_id).length, 3);
  assert.deepEqual(store.listSeriesEvents(guildId, anchor.recurrence_series_id).map((row) => row.event_at), [
    "2099-10-02T23:00:00.000Z", "2099-10-09T23:00:00.000Z", "2099-10-16T23:00:00.000Z",
  ]);

  const firstReminder = store.saveEventAnnouncements(guildId, anchor.id, "cinema", [86400], [
    { scheduledFor: "2099-10-01T23:00:00.000Z", message: "@everyone\n✨ Tomorrow!\nWatch together" },
  ], "Watch together");
  const firstRow = store.listAnnouncements(anchor.id)[0];
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchor.id));
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchor.id));
  const rows = store.listSeriesEvents(guildId, anchor.recurrence_series_id);
  assert.equal(rows.length, 3);
  assert.equal(store.listAnnouncements(anchor.id)[0].id, firstRow.id);
  assert.equal(store.listAnnouncements(anchor.id)[0].scheduled_for, firstRow.scheduled_for);
  assert.equal(store.listAnnouncements(rows[1].id).length, 1);
  assert.equal(store.listAnnouncements(rows[2].id).length, 1);
  assert.equal(nativeCreates, 0);
  assert.ok(firstReminder);
});

test("Announce Now automatically sends exactly one real everyone mention", async () => {
  const sent = [];
  const channel = {
    id: "cinema",
    isTextBased: () => true,
    isSendable: () => true,
    send: async (payload) => { sent.push(payload); return { id: "msg", channelId: "cinema" }; },
  };
  const event = { id: 1, title: "K-Drama", event_at: "2099-10-03T19:00:00.000Z", event_channel_id: null, discord_event_id: null };
  assert.equal(normalizeCalendarAnnouncementBody("@everyone\nDon't forget!"), "Don't forget!");
  assert.equal(await sendImmediateCalendarAnnouncement(channel, event, "guild", "@everyone\nDon't forget!"), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /^@everyone\n🗓️ <t:4094737200:F>\nDon't forget!/);
  assert.equal((sent[0].content.match(/@everyone/g) || []).length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: ["everyone"] });
});

test("announcement timing keeps the event's non-midnight instant when subtracting offsets", () => {
  const event = { event_at: "2099-10-03T19:00:00.000Z", title: "Timed event", announcement_message: "Details" };
  const items = require("../src/services/eventSchedulerService").calendarAnnouncementItems(event, [259200, 86400, 3600]);
  assert.deepEqual(items.map((item) => item.scheduledFor), [
    "2099-09-30T19:00:00.000Z", "2099-10-02T19:00:00.000Z", "2099-10-03T18:00:00.000Z",
  ]);
});


test("calendar announcements include each event's localized timestamp", () => {
  const source = require("../src/services/eventSchedulerService");
  const event = { event_at: "2099-10-03T19:00:00.000Z", title: "Timed event", announcement_message: "Details" };
  const items = source.calendarAnnouncementItems(event, [86400]);
  assert.equal(items[0].message, "@everyone\n✨ Tomorrow!\n🗓️ <t:4094737200:F>\nDetails");
  assert.equal((items[0].message.match(/@everyone/g) || []).length, 1);
});

test("recurring occurrence message overrides survive projection and can return to the series default", async () => {
  const guildId = `native-override-${Date.now()}`;
  const seriesId = `series-${Date.now()}`;
  const anchorId = store.createCalendarEvent({ guildId, calendarChannelId: "calendar", title: "Recurring Watch Party", eventDate: "2099-10-02", eventAt: "2099-10-02T23:00:00.000Z", eventTimezone: "UTC", timezone: "UTC", calendarType: "community", category: "community", createdBy: "admin", discordEventId: "native-override-series", recurrenceSeriesId: seriesId, recurrenceRule: JSON.stringify({ source: "discord", startAt: "2099-10-02T23:00:00.000Z", frequency: 2, interval: 1, byWeekday: [4], count: 3 }), recurrenceIndex: 0, recurrenceNativeEnabled: 2 });
  const anchor = store.getEvent(guildId, anchorId);
  const occurrence = store.createSeriesOccurrence(guildId, seriesId, { occurrenceIndex: 1, eventAt: "2099-10-09T23:00:00.000Z", eventEndAt: "2099-10-10T00:00:00.000Z" }, anchor);
  store.saveEventAnnouncements(guildId, anchor.id, "cinema", [86400], [], "Series default");
  store.saveEventAnnouncements(guildId, occurrence.id, "cinema", [86400], [{ scheduledFor: "2099-10-08T23:00:00.000Z", message: "old default" }], "Series default");
  store.updateEvent(guildId, occurrence.id, { announcement_message_override: "Episodes 1 & 2!" });
  store.refreshPendingAnnouncementMessages(occurrence.id, [{ scheduledFor: "2099-10-08T23:00:00.000Z", message: "Episodes 1 & 2!" }]);
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchor.id));
  assert.equal(store.getEvent(guildId, occurrence.id).announcement_message_override, "Episodes 1 & 2!");
  assert.match(store.listAnnouncements(occurrence.id)[0].message, /Episodes 1 & 2!/);
  store.updateEvent(guildId, occurrence.id, { announcement_message_override: null });
  store.refreshPendingAnnouncementMessages(occurrence.id, [{ scheduledFor: "2099-10-08T23:00:00.000Z", message: "Series default" }]);
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, anchor.id));
  assert.equal(store.getEvent(guildId, occurrence.id).announcement_message_override, null);
  assert.equal(store.listAnnouncements(occurrence.id)[0].message, "Series default");
});


test("occurrence override refreshes only pending reminder messages", () => {
  const guildId = `override-pending-${Date.now()}`;
  const eventId = store.createCalendarEvent({
    guildId, calendarChannelId: "calendar", title: "Override event", eventDate: "2099-10-03",
    eventAt: "2099-10-03T19:00:00.000Z", eventTimezone: "UTC", timezone: "UTC",
    calendarType: "community", category: "community", createdBy: "admin",
  });
  const pendingAt = "2099-10-02T19:00:00.000Z";
  const sentAt = "2099-10-01T19:00:00.000Z";
  store.saveEventAnnouncements(guildId, eventId, "cinema", [86400, 172800], [
    { scheduledFor: pendingAt, message: "old pending" },
    { scheduledFor: sentAt, message: "old sent" },
  ], "Series default");
  const sent = getDb().prepare("SELECT * FROM scheduled_announcements WHERE event_id = ? AND scheduled_for = ?").get(eventId, sentAt);
  store.markSending(sent.id);
  store.markSent(sent.id, "discord-message");
  store.refreshPendingAnnouncementMessages(eventId, [
    { scheduledFor: pendingAt, message: "occurrence override" },
    { scheduledFor: sentAt, message: "should not replace" },
  ]);
  const rows = getDb().prepare("SELECT * FROM scheduled_announcements WHERE event_id = ? ORDER BY scheduled_for").all(eventId);
  assert.equal(rows.find((row) => row.scheduled_for === pendingAt).message, "occurrence override");
  const sentRow = rows.find((row) => row.scheduled_for === sentAt);
  assert.equal(sentRow.message, "old sent");
  assert.equal(sentRow.status, "sent");
  assert.equal(rows.length, 2);
});

test("adopted native presentation timezone persists across recurrence sync and series edits", async () => {
  const guildId = `native-timezone-persistence-${Date.now()}`;
  const native = {
    id: "native-mexico-series", name: "Mexico watch party",
    scheduledStartAt: new Date("2026-10-17T01:00:00.000Z"),
    scheduledEndAt: new Date("2026-10-17T02:00:00.000Z"),
    recurrenceRule: { startAt: new Date("2026-08-22T01:00:00.000Z"), frequency: 2, interval: 1, byWeekday: [5], count: 3 },
  };
  const interaction = { guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild: { scheduledEvents: { fetch: async () => native } } };
  const added = await addNativeEventToCalendar(interaction, native.id, "", { 0: "One", 1: "Two" }, "2026-10-24", true, "Default", "America/Mexico_City");
  let rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.ok(rows.length >= 2);
  assert.ok(rows.every((row) => row.event_timezone === "America/Mexico_City" && row.timezone === "America/Mexico_City"));
  assert.equal(rows[0].event_at, "2026-10-17T01:00:00.000Z");
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.ok(rows.every((row) => row.event_timezone === "America/Mexico_City"));
  const before = Object.fromEntries(rows.map((row) => [row.id, row.event_at]));
  const changed = applyRecurringChanges(guildId, store.getEvent(guildId, added.id), "series", {
    event_timezone: "America/New_York", timezone: "America/New_York", event_at: "2099-01-01T00:00:00.000Z",
  });
  assert.ok(changed.length >= 2);
  rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.ok(rows.every((row) => row.event_timezone === "America/New_York"));
  for (const row of rows) assert.equal(row.event_at, before[row.id]);
  await syncDiscordRecurringSeries(guildId, store.getEvent(guildId, added.id));
  rows = store.listSeriesEvents(guildId, added.recurrence_series_id);
  assert.ok(rows.every((row) => row.event_timezone === "America/New_York"));
});

test("one-off adopted native event persists the selected presentation timezone without changing its instant", async () => {
  const guildId = `native-timezone-oneoff-${Date.now()}`;
  const native = { id: "native-mexico-oneoff", name: "One-off", scheduledStartAt: new Date("2026-10-17T01:00:00.000Z") };
  const interaction = { guildId, memberPermissions: { has: () => true }, user: { id: "admin" }, guild: { scheduledEvents: { fetch: async () => native } } };
  const added = await addNativeEventToCalendar(interaction, native.id, "Details", null, null, false, null, "America/Mexico_City");
  assert.equal(added.event_at, "2026-10-17T01:00:00.000Z");
  assert.equal(added.event_timezone, "America/Mexico_City");
  assert.equal(added.timezone, "America/Mexico_City");
});

