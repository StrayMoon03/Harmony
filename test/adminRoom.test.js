const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EmbedBuilder, ChannelType, GatewayRateLimitError, PermissionFlagsBits } = require("discord.js");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "harmony-admin-room-test-"));
process.env.HARMONY_DB_PATH = path.join(tempDir, "admin-room.sqlite");

const { getDb, closeDb } = require("../src/db/sqlite");
const roomStore = require("../src/stores/adminRoomStore");
const guardStore = require("../src/stores/communityGuardStore");
const welcomePassStore = require("../src/stores/welcomePassStore");
const greetingStore = require("../src/stores/greetingStore");
const memberCountStore = require("../src/stores/memberCountStore");
const messageLogStore = require("../src/stores/messageLogStore");
const { renderGreetingMessage } = greetingStore;
const { renderWelcomePassReleaseMessage } = welcomePassStore;
const room = require("../src/services/adminRoomService");
const { resolveWelcomePassEntryChannelId, resolveWelcomePassEntryMessage } = require("../src/services/welcomePassService");
const { managerPanelComponents } = require("../src/services/eventSchedulerService");

getDb();

function permissionSet(allowed = true) {
  return { has: (permission) => allowed && [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.Administrator].includes(permission) };
}

function createGuild(guildId = "admin-room-guild") {
  const channelsById = new Map();
  const rolesById = new Map();
  let nextMessage = BigInt(Date.now()) << 22n;
  const guild = {
    id: guildId,
    ownerId: "owner-id",
    members: {
      me: { id: "bot-id", permissions: { has: () => true }, roles: { highest: { comparePositionTo: () => 1 } } },
      fetch: async () => new Map(),
    },
    roles: { cache: rolesById, everyone: { id: guildId }, fetch: async (id) => id ? rolesById.get(id) || null : new Map(rolesById) },
    channels: {
      cache: channelsById,
      fetch: async (id) => id ? channelsById.get(id) || null : new Map(channelsById),
      create: async (options) => {
        const channel = addChannel(`created-${channelsById.size + 1}`);
        channel.name = options.name;
        channel.type = options.type;
        channel.parentId = options.parent || null;
        return channel;
      },
    },
  };
  function addChannel(id) {
    const sent = [];
    const channel = {
      id,
      guildId: guild.id,
      name: id,
      parentId: null,
      type: ChannelType.GuildText,
      isTextBased: () => true,
      permissionsFor: (target) => ({ has: (bit) =>
        !(target === guild.roles.everyone && bit === PermissionFlagsBits.ViewChannel && channel.private) }),
      messages: { fetch: async (options) => {
        if (typeof options === "string") return sent.find((item) => item.id === options && !item.deleted) || null;
        if (options.message) {
          const message = sent.find((item) => item.id === options.message && !item.deleted);
          if (!message) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
          return message;
        }
        return new Map(sent.filter((item) => !item.deleted && (!options.before || BigInt(item.id) < BigInt(options.before)))
          .slice(-options.limit).map((item) => [item.id, item]));
      } },
      send: async (payload) => {
        const message = {
          id: String(++nextMessage),
          author: { id: guild.members.me.id },
          createdTimestamp: Date.now(),
          get content() { return message.payload.content || ""; },
          get embeds() { return (message.payload.embeds || []).map((embed) => embed.data); },
          delete: async () => { message.deleted = true; },
          channelId: id,
          payload,
          editCalls: [],
          edit: async (next) => { message.editCalls.push(next); message.payload = next; return message; },
        };
        sent.push(message);
        return message;
      },
      setName: async (name) => { channel.name = name; return channel; },
      setParent: async (parent) => { channel.parentId = parent.id; return channel; },
      setPosition: async () => channel,
      sent,
    };
    channelsById.set(id, channel);
    return channel;
  }
  function addRole(id, name = id, extra = {}) {
    const role = { id, name, managed: false, ...extra };
    rolesById.set(id, role);
    return role;
  }
  return { guild, addChannel, addRole };
}

function client(guild = null) {
  const cache = new Map(guild ? [[guild.id, guild]] : []);
  return { isReady: () => true, user: { id: "bot-id" }, ws: { ping: 25 }, listenerCount: () => 1, guilds: { cache, fetch: async (id) => cache.get(id) || null } };
}

function setupInteraction({ guild, channel, action = "install" }) {
  const output = { deferred: false, edited: null };
  return {
    ...output,
    guild,
    guildId: guild.id,
    user: { id: "admin-id" },
    memberPermissions: permissionSet(true),
    client: client(guild),
    options: {
      getSubcommand: () => action,
      getChannel: () => channel,
    },
    deferReply: async () => { output.deferred = true; },
    editReply: async (value) => { output.edited = value; return value; },
    get deferred() { return output.deferred; },
    get edited() { return output.edited; },
  };
}

test("Admin Room install, persistence, refresh, move, and off lifecycle", async () => {
  const { guild, addChannel } = createGuild("lifecycle-guild");
  const first = addChannel("room-one");
  const second = addChannel("room-two");

  await room.execute(setupInteraction({ guild, channel: first, action: "install" }));
  let saved = roomStore.getPanel(guild.id);
  assert.equal(saved.channel_id, first.id);
  assert.equal(saved.enabled, 1);
  assert.equal(first.sent.length, 1);
  assert.match(first.sent[0].content, /\*\*🤖 HARMONY \| CONTROL CENTER\*\*/);
  assert.deepEqual(first.sent[0].embeds, []);
  const initialEdits = first.sent[0].editCalls.length;

  await room.execute(setupInteraction({ guild, action: "refresh" }));
  assert.equal(first.sent[0].editCalls.length, initialEdits + 1);
  assert.equal(roomStore.getEnabledPanels().filter((panel) => panel.guild_id === guild.id).length, 1);
  assert.equal(first.sent.length, 1, "refresh edits the persisted panel instead of posting a duplicate");
  const refreshedControls = first.sent[0].payload.components.flatMap((row) => row.components).map((item) => item.data.custom_id);
  assert.equal(refreshedControls.length, 9);
  assert.equal(new Set(refreshedControls).size, 9);

  await room.execute(setupInteraction({ guild, channel: second, action: "move" }));
  saved = roomStore.getPanel(guild.id);
  assert.equal(saved.channel_id, second.id);
  assert.equal(second.sent.length, 1);
  assert.deepEqual(first.sent[0].editCalls.at(-1).components, []);
  assert.equal(roomStore.getEnabledPanels().filter((panel) => panel.guild_id === guild.id).length, 1);

  await room.execute(setupInteraction({ guild, action: "off" }));
  assert.equal(roomStore.getPanel(guild.id).enabled, 0);
  assert.equal(roomStore.getEnabledPanels().some((panel) => panel.guild_id === guild.id), false);
  assert.deepEqual(second.sent[0].editCalls.at(-1).components, []);
});

test("startup restores a missing panel message at its saved location", async () => {
  const { guild, addChannel } = createGuild("restore-guild");
  const channel = addChannel("saved-room");
  roomStore.savePanel({ guildId: guild.id, channelId: channel.id, messageId: "deleted-panel-message", enabled: true });
  await room.refreshConfiguredAdminRooms({ guilds: { cache: new Map([[guild.id, guild]]) } });
  const saved = roomStore.getPanel(guild.id);
  assert.equal(saved.channel_id, channel.id);
  assert.equal(saved.enabled, 1);
  assert.equal(channel.sent.length, 1);
  assert.notEqual(saved.message_id, "deleted-panel-message");
  assert.equal(roomStore.getEnabledPanels().filter((panel) => panel.guild_id === guild.id).length, 1);
});

test("unauthorized Admin Room component interactions are rejected server-side", async () => {
  let response = null;
  const interaction = {
    customId: "harmony-admin-room:category",
    guild: { id: "auth-guild", ownerId: "owner-id" },
    user: { id: "ordinary-member" },
    memberPermissions: permissionSet(false),
    isStringSelectMenu: () => true,
    values: ["calendar"],
    reply: async (payload) => { response = payload; },
  };
  assert.equal(await room.handleAdminRoomInteraction(interaction), true);
  assert.match(response.content, /authorized server admins/i);
  assert.equal(response.flags, 64);
});

test("the persistent panel exposes direct non-schedule admin controls only", async () => {
  const { guild } = createGuild("direct-controls-guild");
  const payload = await room.buildHomePayload(guild, client());
  assert.deepEqual(payload.embeds, []);
  const controls = payload.components.flatMap((row) => row.components);
  const ids = controls.map((item) => item.data.custom_id);

  assert.equal(payload.content, "**🤖 HARMONY | CONTROL CENTER**\nCommunity management and system tools");
  assert.doesNotMatch(JSON.stringify(payload), /Calendar & Events|Open Stray Kids Schedule Manager|Open Youtiful Stays Schedule Manager|Choose an Admin Room section/);
  assert.equal(payload.components.length, 2);
  assert.deepEqual(payload.components.map((row) => row.components.length), [5, 4]);
  assert.equal(new Set(ids).size, ids.length);
  for (const action of ["guard", "moderation-history", "welcome", "greetings", "members", "collections", "status", "media", "countdown"]) {
    assert.ok(ids.includes(`harmony-admin-room:${action}`), `missing direct control for ${action}`);
  }
  assert.ok(ids.every((id) => !/calendar|schedule|category|home/.test(id)));
});

test("authorized controls open the existing Guard, moderation history, and community workflows", async () => {
  const { guild } = createGuild("navigation-guild");
  roomStore.savePanel({ guildId: guild.id, channelId: "active-room", messageId: "active-panel", enabled: true });
  const base = {
    guild, guildId: guild.id, channelId: "active-room", message: { id: "active-panel" },
    user: { id: "admin-id" }, memberPermissions: permissionSet(true), client: client(),
    reply: async (payload) => { base.response = payload; },
  };
  await room.handleAdminRoomInteraction({ ...base, customId: "harmony-admin-room:guard" });
  assert.match(base.response.embeds[0].data.title, /Harmony Guard/);
  assert.equal(base.response.flags, 64);

  await room.handleAdminRoomInteraction({ ...base, customId: "harmony-admin-room:moderation-history" });
  assert.equal(base.response.embeds[0].data.title, "Moderation History");
  assert.equal(base.response.flags, 64);
  const [guardLogs, messageLogs] = base.response.components.flatMap((row) => row.components);
  assert.equal(guardLogs.data.label, "Guard Logs");
  assert.equal(messageLogs.data.label, "Message Logs");
  for (const [button, title] of [[guardLogs, /Guard Moderation History/], [messageLogs, /Message Logs Manager/]]) {
    const route = guardInteraction(guild, button.data.custom_id, { channelId: base.channelId, user: base.user });
    await room.handleAdminRoomInteraction(route);
    assert.match(route.response.embeds[0].data.title, title);
  }
  const logsClose = guardInteraction(guild, "harmony-admin-room:logs-close", { channelId: base.channelId, user: base.user });
  await room.handleAdminRoomInteraction(logsClose);
  assert.match(logsClose.response.content, /closed/i);

  roomStore.savePanel({ guildId: guild.id, channelId: base.channelId, messageId: "moved-panel" });
  const stale = guardInteraction(guild, guardLogs.data.custom_id, { channelId: base.channelId });
  await room.handleAdminRoomInteraction(stale);
  assert.match(stale.response.content, /no longer active/i);
  roomStore.savePanel({ guildId: guild.id, channelId: base.channelId, messageId: base.message.id });

  await room.handleAdminRoomInteraction({ ...base, customId: "harmony-admin-room:welcome" });
  assert.match(base.response.embeds[0].data.title, /Welcome Pass/);
  for (const [action, title] of [["greetings", "Greetings"], ["members", "Member Counts"], ["collections", "Collections"], ["media", "Media & Errors Manager"]]) {
    await room.handleAdminRoomInteraction({ ...base, customId: `harmony-admin-room:${action}` });
    assert.match(base.response.embeds[0].data.title, new RegExp(title));
  }
});

test("Greetings Manager exposes current settings and edits only the selected setting", async () => {
  const { guild, addChannel } = createGuild("greetings-manager-controls");
  const panel = addChannel("greetings-admin-panel");
  const oldChannel = addChannel("old-greeting-room");
  const nextChannel = addChannel("new-greeting-room");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "greetings-panel-message", enabled: true });
  greetingStore.saveGreetingSettings({
    guildId: guild.id,
    channelId: oldChannel.id,
    entranceMessage: "Hello {member} in {server}.",
    exitMessage: "Goodbye {name} from {server}.",
  });
  greetingStore.disableGreetingSettings(guild.id);

  const open = guardInteraction(guild, "harmony-admin-room:greetings", { channelId: panel.id, message: { id: "greetings-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  const payload = open.response;
  assert.match(payload.embeds[0].data.title, /Greetings Manager/);
  assert.match(payload.embeds[0].data.description, /Current Status:\*\* Off/);
  assert.ok(payload.embeds[0].data.description.includes(`Greeting Channel:** <#${oldChannel.id}>`));
  assert.match(payload.embeds[0].data.description, /Hello \{member\} in \{server\}/);
  assert.match(payload.embeds[0].data.description, /Goodbye \{name\} from \{server\}/);
  assert.ok(payload.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:greetings-channel-select"));
  assert.ok(payload.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:greetings-preview"));
  assert.ok(payload.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:greetings-test"));

  const select = guardInteraction(guild, "harmony-admin-room:greetings-channel-select", { values: [nextChannel.id] });
  await room.handleAdminRoomInteraction(select);
  const saved = greetingStore.getGreetingSettings(guild.id);
  assert.equal(saved.channel_id, nextChannel.id);
  assert.equal(saved.enabled, 0, "changing the channel does not silently turn existing Off settings On");
  assert.equal(saved.entrance_message, "Hello {member} in {server}.");
  assert.equal(saved.exit_message, "Goodbye {name} from {server}.");
});

test("Greetings Manager configures a new channel, edits both message fields, and On/Off preserves configuration", async () => {
  const { guild, addChannel } = createGuild("greetings-manager-enable");
  const panel = addChannel("greetings-enable-panel");
  const channel = addChannel("greetings-enable-room");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "greetings-enable-panel-message", enabled: true });

  const open = guardInteraction(guild, "harmony-admin-room:greetings", { channelId: panel.id, message: { id: "greetings-enable-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.description, /Current Status:\*\* Not configured/);
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:greetings-channel-select", { values: [channel.id] }));
  let saved = greetingStore.getGreetingSettings(guild.id);
  assert.equal(saved.channel_id, channel.id);
  assert.equal(saved.enabled, 1);

  const entranceEdit = guardInteraction(guild, "harmony-admin-room:greetings-entrance-edit");
  await room.handleAdminRoomInteraction(entranceEdit);
  assert.match(entranceEdit.modal.data.title, /Entrance Message/);
  const exitEdit = guardInteraction(guild, "harmony-admin-room:greetings-exit-edit");
  await room.handleAdminRoomInteraction(exitEdit);
  assert.match(exitEdit.modal.data.title, /Exit Message/);

  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:greetings-entrance-submit", {
    fields: { getTextInputValue: () => "Welcome {member} — {name} at {server}" },
  }));
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:greetings-exit-submit", {
    fields: { getTextInputValue: () => "Farewell {name}, from {server}" },
  }));
  saved = greetingStore.getGreetingSettings(guild.id);
  assert.equal(saved.entrance_message, "Welcome {member} — {name} at {server}");
  assert.equal(saved.exit_message, "Farewell {name}, from {server}");
  assert.equal(saved.channel_id, channel.id);
  assert.equal(saved.enabled, 1);

  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:greetings-toggle"));
  saved = greetingStore.getGreetingSettings(guild.id);
  assert.equal(saved.enabled, 0);
  assert.equal(saved.channel_id, channel.id);
  assert.equal(saved.entrance_message, "Welcome {member} — {name} at {server}");
  assert.equal(saved.exit_message, "Farewell {name}, from {server}");
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:greetings-toggle"));
  assert.equal(greetingStore.getGreetingSettings(guild.id).enabled, 1);
  assert.equal(greetingStore.getGreetingSettings(guild.id).channel_id, channel.id);
});

test("Greetings preview is private and non-pinging; Send Test keeps Administrator permission parity", async () => {
  const { guild, addChannel } = createGuild("greetings-manager-preview");
  guild.name = "Youtiful Stay";
  const panel = addChannel("greetings-preview-panel");
  const channel = addChannel("greetings-preview-room");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "greetings-preview-panel-message", enabled: true });
  greetingStore.saveGreetingSettings({
    guildId: guild.id,
    channelId: channel.id,
    entranceMessage: "Welcome {member} ({name}) to {server}!",
    exitMessage: "Goodbye {name} from {server}.",
  });

  const open = guardInteraction(guild, "harmony-admin-room:greetings", { channelId: panel.id, message: { id: "greetings-preview-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  const preview = guardInteraction(guild, "harmony-admin-room:greetings-preview", { member: { displayName: "Test Admin" } });
  await room.handleAdminRoomInteraction(preview);
  assert.equal(preview.response.flags, 64);
  assert.match(preview.response.content, /Welcome <@guard-admin> \(Test Admin\) to Youtiful Stay/);
  assert.equal(preview.response.allowedMentions.parse.length, 0);

  const sendTest = guardInteraction(guild, "harmony-admin-room:greetings-test", {
    memberPermissions: { has: (permission) => permission === PermissionFlagsBits.Administrator },
    member: { displayName: "Test Admin" },
  });
  await room.handleAdminRoomInteraction(sendTest);
  assert.equal(channel.sent.length, 1);
  assert.equal(channel.sent[0].payload.content, "Welcome <@guard-admin> (Test Admin) to Youtiful Stay!");
  assert.deepEqual(channel.sent[0].payload.allowedMentions, { users: ["guard-admin"] });
  assert.match(sendTest.response.content, /Test delivered successfully/);

  const manageGuildOnly = { has: (permission) => permission === PermissionFlagsBits.ManageGuild };
  const managerOpen = guardInteraction(guild, "harmony-admin-room:greetings", {
    channelId: panel.id,
    message: { id: "greetings-preview-panel-message" },
    memberPermissions: manageGuildOnly,
  });
  await room.handleAdminRoomInteraction(managerOpen);
  assert.ok(!managerOpen.response.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:greetings-test"));
  const forgedTest = guardInteraction(guild, "harmony-admin-room:greetings-test", { memberPermissions: manageGuildOnly });
  await room.handleAdminRoomInteraction(forgedTest);
  assert.match(forgedTest.response.content, /server owner or an Administrator/);
  assert.equal(channel.sent.length, 1);
});

test("Greetings controls reject stale Admin Controls sessions and leave slash command definition intact", async () => {
  const { guild, addChannel } = createGuild("greetings-manager-stale");
  const panel = addChannel("greetings-stale-panel");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "greetings-current-panel", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:greetings", { channelId: panel.id, message: { id: "greetings-current-panel" } });
  await room.handleAdminRoomInteraction(open);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "greetings-replaced-panel", enabled: true });
  const stale = guardInteraction(guild, "harmony-admin-room:greetings-toggle");
  await room.handleAdminRoomInteraction(stale);
  assert.match(stale.response.content, /panel that is no longer active/i);

  const greetingsCommand = require("../src/commands/greetings");
  const schema = greetingsCommand.data.toJSON();
  assert.equal(schema.name, "harmony-greetings");
  assert.deepEqual(schema.options.map((option) => option.name), ["setup", "preview", "test", "off"]);
  assert.equal(schema.default_member_permissions, String(PermissionFlagsBits.Administrator));
});

function openMemberCounts(guild, panel) {
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "member-count-panel-message" });
  const interaction = guardInteraction(guild, "harmony-admin-room:members", {
    channelId: panel.id, message: { id: "member-count-panel-message" },
  });
  return room.handleAdminRoomInteraction(interaction).then(() => interaction.response);
}

async function useMemberCounts(guild, action, extra = {}) {
  const interaction = guardInteraction(guild, `harmony-admin-room:members-${action}`, extra);
  await room.handleAdminRoomInteraction(interaction);
  return interaction;
}

function saveApprovedRole(guild, role) {
  welcomePassStore.saveWelcomePassSettings({
    guildId: guild.id, roleId: role.id, channelId: "welcome-private", releaseChannelId: "welcome-public",
  });
}

test("Member Counts Manager reads Welcome Pass automatically and opens with no role picker or side effects", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-manager-read-only-open");
  const panel = addChannel("member-count-admin-panel");
  const role = addRole("approved", "Welcome Pass STAY");
  saveApprovedRole(guild, role);
  guild.members.fetch = async () => assert.fail("opening the manager should not refresh");
  const payload = await openMemberCounts(guild, panel);
  assert.equal(payload.flags, 64);
  assert.match(payload.embeds[0].data.title, /Member Counts Manager/);
  assert.match(payload.embeds[0].data.description, /STAY Role:\*\* <@&approved> \(Welcome Pass Approved Role\)/);
  assert.match(payload.embeds[0].data.description, /Admin Role:\*\* Not configured/);
  assert.match(payload.embeds[0].data.description, /Moderator Role:\*\* Not configured/);
  assert.doesNotMatch(payload.embeds[0].data.description, /Exclude staff from STAY count/);
  assert.equal(guild.channels.cache.size, 1);
  assert.equal(memberCountStore.getMemberCountSettings(guild.id), null);
  const controls = payload.components.flatMap((row) => row.components);
  assert.ok(controls.every((item) => item.data.custom_id !== "harmony-admin-room:members-exclusion"));
  assert.ok(controls.every((item) => item.toJSON().type === 2));
  assert.ok(controls.some((item) => item.data.custom_id === "harmony-admin-room:members-pick-admin"));
  assert.ok(controls.some((item) => item.data.custom_id === "harmony-admin-room:members-pick-moderator"));
});

test("Member Counts configures and persists one Admin and Moderator role", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { guild, addChannel, addRole } = createGuild("member-count-staff-setup");
  const stay = addRole("approved", "STAY");
  const admin = addRole("staff-admin", "Z Admin", { position: 100, editable: false });
  const moderator = addRole("staff-mod", "Z Moderator", { position: 99, editable: false });
  const everyone = addRole(guild.id, "@everyone");
  const bias = addRole("mapped-skzoo", "Quokka");
  const managed = addRole("managed-role", "External", { managed: true });
  const harmony = addRole("harmony-role", "Harmony", { tags: { botId: guild.members.me.id } });
  const otherBot = addRole("other-bot", "Other Bot", { tags: { botId: "another-bot" } });
  const integration = addRole("integration", "Integration", { tags: { integrationId: "service-id" } });
  for (let index = 0; index < 30; index++) addRole(`regular-${index}`, `Community Role ${index}`);
  welcomePassStore.setWelcomePassBiasRole(guild.id, "Han", bias.id);
  let fullFetches = 0;
  const fetchRoles = guild.roles.fetch;
  guild.roles.fetch = async (id) => {
    assert.equal(id, undefined, "Harmony fetches the whole guild role list");
    fullFetches++;
    return fetchRoles();
  };
  guild.members.me.roles.highest.comparePositionTo = () => -1;
  guild.members.me.permissions.has = () => false;
  saveApprovedRole(guild, stay);
  await openMemberCounts(guild, addChannel("controls"));

  const excludedIds = [everyone, stay, bias, managed, harmony, otherBot, integration].map(({ id }) => id);
  for (const [kind, role] of [["admin", admin], ["moderator", moderator]]) {
    const first = await useMemberCounts(guild, `pick-${kind}`);
    const select = first.response.components[0].components[0].toJSON();
    assert.equal(select.type, 3);
    assert.equal(select.custom_id, `harmony-admin-room:members-save-${kind}`);
    assert.equal(select.min_values, 1);
    assert.equal(select.max_values, 1);
    assert.equal(select.options.length, 25);
    assert.match(first.response.embeds[0].data.description, /Page 1 of 2/);
    assert.ok(!select.options.some(({ value }) => value === role.id));

    const next = first.response.components[1].components.find(({ data }) => data.label === "Next");
    const second = await useMemberCounts(guild, next.data.custom_id.split(":").slice(1).join(":").replace(/^members-/, ""));
    assert.match(second.response.embeds[0].data.description, /Page 2 of 2/);
    const options = [...select.options, ...second.response.components[0].components[0].toJSON().options];
    assert.equal(options.length, kind === "admin" ? 32 : 31);
    assert.ok(options.some(({ value }) => value === role.id), "staff above Harmony are selectable on later pages");
    assert.ok(options.every(({ value }) => !excludedIds.includes(value)));
    if (kind === "moderator") assert.ok(options.every(({ value }) => value !== admin.id));

    const saved = await useMemberCounts(guild, `save-${kind}`, { values: [role.id] });
    assert.match(saved.response.embeds[0].data.description, new RegExp(`<@&${role.id}>`));
  }
  for (const invalidRole of [...excludedIds, moderator.id]) {
    const denied = await useMemberCounts(guild, "save-admin", { values: [invalidRole] });
    assert.match(denied.response.embeds[0].data.description, /no longer an eligible choice/);
  }
  assert.ok(fullFetches >= 6);
  closeDb();
  const saved = memberCountStore.getMemberCountAccounting(guild.id);
  assert.equal(saved.admin_role_id, admin.id);
  assert.equal(saved.moderator_role_id, moderator.id);
  assert.equal(memberCountStore.getMemberCountSettings(guild.id), null);
  t.mock.timers.tick(0);
  await new Promise(setImmediate);
});

test("Member Counts refresh gives setup guidance until both staff roles exist", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-incomplete-refresh");
  saveApprovedRole(guild, addRole("approved", "STAY"));
  const admin = addRole("staff-admin", "Admin");
  guild.members.fetch = async () => assert.fail("incomplete setup should not trigger a counts refresh");
  await openMemberCounts(guild, addChannel("controls"));

  for (const onlyAdmin of [false, true]) {
    if (onlyAdmin) memberCountStore.saveMemberCountStaffRole(guild.id, "admin", admin.id);
    const refresh = await useMemberCounts(guild, "refresh");
    const description = refresh.response.embeds[0].data.description;
    assert.match(description, /Complete Member Counts setup by selecting distinct Admin and Moderator roles/);
    assert.doesNotMatch(description, /permissions|could not complete/);
  }
});

test("Member Counts public setup uses Welcome Pass and refreshes existing voice channels in place", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-manager-setup");
  const panel = addChannel("controls");
  const stay = addRole("approved", "STAY");
  const legacy = addRole("legacy-stay", "Former STAY");
  saveApprovedRole(guild, stay);
  guild.members.fetch = async () => new Map([
    ["approved-one", { user: { bot: false }, roles: { cache: new Set([stay.id]) } }],
    ["approved-two", { user: { bot: false }, roles: { cache: new Set([stay.id]) } }],
    ["legacy-only", { user: { bot: false }, roles: { cache: new Set([legacy.id]) } }],
    ["bot", { user: { bot: true }, roles: { cache: new Set([stay.id]) } }],
  ]);
  await openMemberCounts(guild, panel);
  const setup = await useMemberCounts(guild, "public-setup");
  assert.match(setup.response.embeds[0].data.description, /public SERVER STATS counters are ready/);
  const saved = memberCountStore.getMemberCountSettings(guild.id);
  assert.equal(saved.role_id, stay.id);
  assert.equal(guild.channels.cache.size, 5);
  const ids = [saved.total_channel_id, saved.stay_channel_id, saved.no_role_channel_id];
  const names = () => ids.map((id) => guild.channels.cache.get(id).name);
  assert.deepEqual(names(), ["👥 Total Members: 3", "💜 Stay Role: 2", "⚠️ No Stay Role: 1"]);

  saveApprovedRole(guild, legacy);
  memberCountStore.saveMemberCountStaffRole(guild.id, "admin", addRole("staff-admin", "Admin").id);
  memberCountStore.saveMemberCountStaffRole(guild.id, "moderator", addRole("staff-mod", "Moderator").id);
  await useMemberCounts(guild, "refresh");
  assert.deepEqual(names(), ["👥 Total Members: 3", "💜 Stay Role: 1", "⚠️ No Stay Role: 2"]);
  assert.equal(guild.channels.cache.size, 5);
  assert.deepEqual(memberCountStore.getMemberCountSettings(guild.id), saved);
});

test("Member Counts public setup reuses intact untracked counters and shares concurrent setup", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-reuse-public");
  saveApprovedRole(guild, addRole("stay", "STAY"));
  const category = addChannel("existing-stats");
  category.type = ChannelType.GuildCategory;
  category.name = "📊 SERVER STATS";
  const channels = ["👥 Total Members: 430", "💜 Stay Role: 421", "⚠️ No Stay Role: 9"].map((name, index) => {
    const channel = addChannel(`existing-voice-${index}`);
    channel.name = name;
    channel.type = ChannelType.GuildVoice;
    channel.parentId = category.id;
    return channel;
  });
  guild.channels.create = async () => assert.fail("existing counters should be reused");
  const before = guild.channels.cache.size;
  await Promise.all([countsService.setupMemberCounts(guild), countsService.setupMemberCounts(guild)]);
  assert.equal(guild.channels.cache.size, before);
  const saved = memberCountStore.getMemberCountSettings(guild.id);
  assert.equal(saved.category_id, category.id);
  assert.deepEqual([saved.total_channel_id, saved.stay_channel_id, saved.no_role_channel_id], channels.map(({ id }) => id));
  await countsService.setupMemberCounts(guild);
  assert.equal(guild.channels.cache.size, before);
});

test("Member Counts public setup stops before creating channels when existing stats are ambiguous", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-ambiguous-public");
  saveApprovedRole(guild, addRole("stay", "STAY"));
  for (const id of ["stats-a", "stats-b"]) {
    const category = addChannel(id);
    category.type = ChannelType.GuildCategory;
    category.name = "📊 SERVER STATS";
  }
  guild.channels.create = async () => assert.fail("ambiguous server stats cannot be replaced automatically");
  await assert.rejects(countsService.setupMemberCounts(guild), { code: "AMBIGUOUS_SERVER_STATS" });
  assert.equal(memberCountStore.getMemberCountSettings(guild.id), null);
});

test("Member Counts On/Off preserves setup and re-enables saved counters without recreation", async () => {
  const { guild, addChannel } = createGuild("member-count-manager-toggle");
  const panel = addChannel("member-count-toggle-panel");
  const channels = [addChannel("count-category"), addChannel("count-total"), addChannel("count-stay"), addChannel("count-no-role")];
  memberCountStore.saveMemberCountSettings({ guildId: guild.id, roleId: "stay-role-toggle", categoryId: channels[0].id, totalChannelId: channels[1].id, stayChannelId: channels[2].id, noRoleChannelId: channels[3].id });
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "member-count-toggle-panel-message", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:members", { channelId: panel.id, message: { id: "member-count-toggle-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.description, /Public SERVER STATS:\*\* On/);
  const before = guild.channels.cache.size;

  const off = guardInteraction(guild, "harmony-admin-room:members-toggle");
  await room.handleAdminRoomInteraction(off);
  let saved = memberCountStore.getMemberCountSettings(guild.id);
  assert.equal(saved.enabled, 0);
  assert.deepEqual([saved.category_id, saved.total_channel_id, saved.stay_channel_id, saved.no_role_channel_id], channels.map((channel) => channel.id));
  assert.equal(guild.channels.cache.size, before);

  const on = guardInteraction(guild, "harmony-admin-room:members-toggle");
  await room.handleAdminRoomInteraction(on);
  saved = memberCountStore.getMemberCountSettings(guild.id);
  assert.equal(saved.enabled, 1);
  assert.deepEqual([saved.category_id, saved.total_channel_id, saved.stay_channel_id, saved.no_role_channel_id], channels.map((channel) => channel.id));
  assert.equal(guild.channels.cache.size, before, "re-enabling changes only the saved enabled flag");
});

test("Member Counts setup preserves the bot Manage Channels permission check and stale Admin panel protection", async () => {
  const { guild, addChannel, addRole } = createGuild("member-count-manager-protection");
  const panel = addChannel("member-count-protection-panel");
  saveApprovedRole(guild, addRole("stay-role-protection", "STAY"));
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "member-count-protection-panel-message", enabled: true });
  const noPermission = guardInteraction(guild, "harmony-admin-room:members", { channelId: panel.id, message: { id: "member-count-protection-panel-message" } });
  await room.handleAdminRoomInteraction(noPermission);
  guild.members.me.permissions.has = (permission) => permission !== PermissionFlagsBits.ManageChannels;
  const denied = guardInteraction(guild, "harmony-admin-room:members-public-setup");
  await room.handleAdminRoomInteraction(denied);
  assert.match(denied.response.content, /needs \*\*Manage Channels\*\*/);
  assert.equal(memberCountStore.getMemberCountSettings(guild.id), null);

  guild.members.me.permissions.has = () => true;
  const staleOpen = guardInteraction(guild, "harmony-admin-room:members", { channelId: panel.id, message: { id: "member-count-protection-panel-message" } });
  await room.handleAdminRoomInteraction(staleOpen);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "member-count-replaced-panel", enabled: true });
  const stale = guardInteraction(guild, "harmony-admin-room:members-toggle");
  await room.handleAdminRoomInteraction(stale);
  assert.match(stale.response.content, /panel that is no longer active/i);
});

test("/harmony-member-counts slash command remains registered with its existing subcommands and permissions", () => {
  const command = require("../src/commands/memberCounts");
  const schema = command.data.toJSON();
  assert.equal(schema.name, "harmony-member-counts");
  assert.deepEqual(schema.options.map((option) => option.name), ["setup", "refresh", "status", "off"]);
  assert.deepEqual(schema.options[0].options, []);
  assert.equal(schema.default_member_permissions, String(PermissionFlagsBits.Administrator));
});

test("Message Logs Manager opens read-only and displays configured status, channel, retention, and exclusions", async () => {
  const { guild, addChannel } = createGuild("message-logs-manager-read-only");
  const panel = addChannel("message-logs-admin-panel");
  const logChannel = addChannel("trusted-log-room");
  const excluded = addChannel("excluded-chat");
  messageLogStore.saveLogSettings(guild.id, logChannel.id);
  messageLogStore.addExcludedChannel(guild.id, excluded.id);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "message-logs-panel-message", enabled: true });
  const before = { settings: messageLogStore.getLogSettings(guild.id), excluded: messageLogStore.listExcludedChannels(guild.id), channelCount: guild.channels.cache.size };

  const open = guardInteraction(guild, "harmony-admin-room:logs", { channelId: panel.id, message: { id: "message-logs-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  const description = open.response.embeds[0].data.description;
  assert.equal(open.response.flags, 64);
  assert.match(open.response.embeds[0].data.title, /Message Logs Manager/);
  assert.match(description, /Status:\*\* On/);
  assert.ok(description.includes(`Log channel:** <#${logChannel.id}>`));
  assert.match(description, /Retention:\*\* 3 days/);
  assert.ok(description.includes(`<#${excluded.id}>`));
  assert.match(description, /private log channel.*trusted admins/i);
  assert.equal(messageLogStore.getLogSettings(guild.id).channel_id, before.settings.channel_id);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), before.excluded);
  assert.equal(guild.channels.cache.size, before.channelCount);
  const controls = open.response.components.flatMap((row) => row.components);
  assert.ok(controls.some((item) => item.data.custom_id === "harmony-admin-room:logs-channel-select"));
  assert.ok(controls.some((item) => item.data.custom_id === "harmony-admin-room:logs-exclude-channel-select"));
  assert.ok(controls.some((item) => item.data.custom_id === "harmony-admin-room:logs-include-channel-select:0"));
});

test("Message Logs channel selector configures or changes the channel without touching exclusions", async () => {
  const { guild, addChannel } = createGuild("message-logs-manager-setup");
  const panel = addChannel("message-logs-setup-panel");
  const first = addChannel("first-log-room");
  const next = addChannel("next-log-room");
  const excluded = addChannel("preserved-exclusion");
  messageLogStore.addExcludedChannel(guild.id, excluded.id);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "message-logs-setup-panel-message", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:logs", { channelId: panel.id, message: { id: "message-logs-setup-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.description, /Status:\*\* Not configured/);

  const configure = guardInteraction(guild, "harmony-admin-room:logs-channel-select", { values: [first.id] });
  await room.handleAdminRoomInteraction(configure);
  assert.equal(messageLogStore.getLogSettings(guild.id).channel_id, first.id);
  assert.equal(messageLogStore.getLogSettings(guild.id).enabled, 1);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [excluded.id]);

  const change = guardInteraction(guild, "harmony-admin-room:logs-channel-select", { values: [next.id] });
  await room.handleAdminRoomInteraction(change);
  assert.equal(messageLogStore.getLogSettings(guild.id).channel_id, next.id);
  assert.equal(messageLogStore.getLogSettings(guild.id).enabled, 1);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [excluded.id]);
  assert.ok(change.response.embeds[0].data.description.includes(`<#${next.id}>`));
});

test("Message Logs can exclude and include only explicitly selected channels, never the current log channel", async () => {
  const { guild, addChannel } = createGuild("message-logs-manager-exclusions");
  const panel = addChannel("message-logs-exclusion-panel");
  const logChannel = addChannel("message-logs-target");
  const another = addChannel("another-channel");
  const alreadyExcluded = addChannel("already-excluded");
  messageLogStore.saveLogSettings(guild.id, logChannel.id);
  messageLogStore.addExcludedChannel(guild.id, alreadyExcluded.id);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "message-logs-exclusion-panel-message", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:logs", { channelId: panel.id, message: { id: "message-logs-exclusion-panel-message" } });
  await room.handleAdminRoomInteraction(open);

  const denyLogRoom = guardInteraction(guild, "harmony-admin-room:logs-exclude-channel-select", { values: [logChannel.id] });
  await room.handleAdminRoomInteraction(denyLogRoom);
  assert.match(denyLogRoom.response.content, /already excluded from logging automatically/);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [alreadyExcluded.id]);

  const exclude = guardInteraction(guild, "harmony-admin-room:logs-exclude-channel-select", { values: [another.id] });
  await room.handleAdminRoomInteraction(exclude);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [alreadyExcluded.id, another.id].sort());
  assert.ok(exclude.response.embeds[0].data.description.includes(`<#${another.id}>`));

  const include = guardInteraction(guild, "harmony-admin-room:logs-include-channel-select:0", { values: [alreadyExcluded.id] });
  await room.handleAdminRoomInteraction(include);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [another.id]);
  assert.match(include.response.embeds[0].data.description, /Excluded channels/i);
});

test("Message Logs Off preserves channel and exclusions, On reuses them, and existing log posts still expire", async () => {
  const { guild, addChannel } = createGuild("message-logs-manager-toggle");
  const panel = addChannel("message-logs-toggle-panel");
  const logChannel = addChannel("saved-log-channel");
  const excluded = addChannel("saved-excluded-channel");
  messageLogStore.saveLogSettings(guild.id, logChannel.id);
  messageLogStore.addExcludedChannel(guild.id, excluded.id);
  messageLogStore.addLogPost("existing-log-post", guild.id, logChannel.id, "2026-10-30T00:00:00.000Z");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "message-logs-toggle-panel-message", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:logs", { channelId: panel.id, message: { id: "message-logs-toggle-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  const channelsBefore = guild.channels.cache.size;

  const off = guardInteraction(guild, "harmony-admin-room:logs-toggle");
  await room.handleAdminRoomInteraction(off);
  assert.equal(messageLogStore.getLogSettings(guild.id).enabled, 0);
  assert.equal(messageLogStore.getLogSettings(guild.id).channel_id, logChannel.id);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [excluded.id]);
  assert.equal(messageLogStore.listExpiredLogPosts("2026-10-31T00:00:00.000Z").some((post) => post.message_id === "existing-log-post"), true);

  const on = guardInteraction(guild, "harmony-admin-room:logs-toggle");
  await room.handleAdminRoomInteraction(on);
  assert.equal(messageLogStore.getLogSettings(guild.id).enabled, 1);
  assert.equal(messageLogStore.getLogSettings(guild.id).channel_id, logChannel.id);
  assert.deepEqual(messageLogStore.listExcludedChannels(guild.id), [excluded.id]);
  assert.equal(guild.channels.cache.size, channelsBefore, "Off/On toggles never recreate channels");
});

test("Message Logs screens reject interactions after the originating Admin Controls panel is replaced", async () => {
  const { guild, addChannel } = createGuild("message-logs-manager-stale");
  const panel = addChannel("message-logs-stale-panel");
  messageLogStore.saveLogSettings(guild.id, "log-room");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "active-message-logs-panel", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:logs", { channelId: panel.id, message: { id: "active-message-logs-panel" } });
  await room.handleAdminRoomInteraction(open);
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "replacement-message-logs-panel", enabled: true });
  const stale = guardInteraction(guild, "harmony-admin-room:logs-toggle");
  await room.handleAdminRoomInteraction(stale);
  assert.match(stale.response.content, /panel that is no longer active/i);
  assert.equal(messageLogStore.getLogSettings(guild.id).enabled, 1);
});

test("/harmony-logs keeps setup/status/off/exclude/include and the three-day retention", () => {
  const command = require("../src/commands/messageLogs");
  const schema = command.data.toJSON();
  assert.equal(schema.name, "harmony-logs");
  assert.deepEqual(schema.options.map((option) => option.name), ["setup", "status", "off", "exclude", "include"]);
  assert.equal(schema.default_member_permissions, String(PermissionFlagsBits.Administrator));
  assert.equal(require("../src/services/messageLogService").RETENTION_MS, 72 * 60 * 60 * 1000);
});

function guardInteraction(guild, customId, extra = {}) {
  const interaction = {
    guild,
    guildId: guild.id,
    channelId: "ephemeral-channel",
    user: { id: "guard-admin" },
    memberPermissions: permissionSet(true),
    client: client(guild),
    customId,
    values: [],
    response: null,
    update: async (payload) => { interaction.response = payload; return payload; },
    reply: async (payload) => { interaction.response = payload; return payload; },
    deferReply: async (payload) => { interaction.deferred = payload || true; },
    deferUpdate: async () => { interaction.deferredUpdate = true; },
    editReply: async (payload) => { interaction.response = payload; return payload; },
    showModal: async (modal) => { interaction.modal = modal; },
    ...extra,
  };
  return interaction;
}

test("Guard Manager exposes direct room, monitoring, rules, add/edit/remove, and history controls", async () => {
  const { guild } = createGuild("interactive-guard-controls");
  const payload = await room.guardPage(guild);
  const ids = payload.components.flatMap((row) => row.components).map((component) => component.data.custom_id);
  assert.match(payload.embeds[0].data.description, /Monitoring:\*\* Off/);
  assert.match(payload.embeds[0].data.description, /Review Room:\*\* Not configured/);
  assert.match(payload.embeds[0].data.description, /Active rules:\*\* 0/);
  for (const action of ["guard-room", "guard-toggle", "guard-rules:0", "guard-add", "guard-edit", "guard-remove", "guard-history:0"]) {
    assert.ok(ids.includes(`harmony-admin-room:${action}`), `missing ${action}`);
  }
});

test("Rules control displays configured rules using shared Guard formatting", async () => {
  const { guild } = createGuild("guard-rules-view");
  const id = guardStore.addRule({ guildId: guild.id, type: "phrase", pattern: "Bubble", action: "flag", category: "paid", name: "Paid Bubble sharing" });
  const view = guardInteraction(guild, "harmony-admin-room:guard-rules:0");
  await room.handleAdminRoomInteraction(view);
  assert.match(view.response.embeds[0].data.title, /Guard Rules/);
  assert.match(view.response.embeds[0].data.description, new RegExp(`#${id}.*Paid Bubble sharing`));
  assert.match(view.response.embeds[0].data.description, /Paid content · Admin Review/);
  assert.ok(view.response.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:guard:ephemeral"));
});

test("Guard Review Room selector saves a same-guild text channel and preserves monitoring", async () => {
  const { guild, addChannel } = createGuild("guard-room-select");
  const chosen = addChannel("moderation-review-room");
  guardStore.saveSettings(guild.id, "old-room");
  const open = guardInteraction(guild, "harmony-admin-room:guard-room");
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.title, /Review Room/);
  assert.equal(open.response.components[0].components[0].data.channel_types[0], ChannelType.GuildText);

  const select = guardInteraction(guild, "harmony-admin-room:guard-room-select", { values: [chosen.id] });
  await room.handleAdminRoomInteraction(select);
  assert.equal(guardStore.getSettings(guild.id).channel_id, chosen.id);
  assert.equal(guardStore.getSettings(guild.id).enabled, 1);
  assert.match(select.response.embeds[0].data.description, /Review Room set/);
});

test("Guard monitoring toggles from the manager and cannot turn on without a Review Room", async () => {
  const { guild } = createGuild("guard-toggle");
  const missingRoom = guardInteraction(guild, "harmony-admin-room:guard-toggle");
  await room.handleAdminRoomInteraction(missingRoom);
  assert.match(missingRoom.response.content, /Choose a Guard Review Room/);
  assert.equal(guardStore.getSettings(guild.id), null);

  guardStore.saveSettings(guild.id, "review-room");
  const off = guardInteraction(guild, "harmony-admin-room:guard-toggle");
  await room.handleAdminRoomInteraction(off);
  assert.equal(guardStore.getSettings(guild.id).enabled, 0);
  assert.match(off.response.embeds[0].data.description, /Automatic monitoring is now \*\*Off/);
  const on = guardInteraction(guild, "harmony-admin-room:guard-toggle");
  await room.handleAdminRoomInteraction(on);
  assert.equal(guardStore.getSettings(guild.id).enabled, 1);
});

test("Add Rule wizard uses existing Guard rule service and defaults to Admin Review", async () => {
  const { guild } = createGuild("guard-add-wizard");
  const start = guardInteraction(guild, "harmony-admin-room:guard-add");
  await room.handleAdminRoomInteraction(start);
  assert.match(start.response.embeds[0].data.title, /Add a Rule Condition/);

  const choose = guardInteraction(guild, "harmony-admin-room:guard-condition-type", { values: ["phrase"] });
  await room.handleAdminRoomInteraction(choose);
  assert.match(choose.modal.data.title, /Condition Value/);

  const submitValue = guardInteraction(guild, "harmony-admin-room:guard-condition-value", {
    isModalSubmit: () => true,
    fields: { getTextInputValue: () => "Bubble" },
  });
  await room.handleAdminRoomInteraction(submitValue);
  assert.match(submitValue.response.embeds[0].data.title, /Rule Conditions/);

  const done = guardInteraction(guild, "harmony-admin-room:guard-condition-done");
  await room.handleAdminRoomInteraction(done);
  for (const [action, value] of [["guard-detail-reason", "paid"], ["guard-detail-mode", "all"]]) {
    const select = guardInteraction(guild, `harmony-admin-room:${action}`, { values: [value] });
    await room.handleAdminRoomInteraction(select);
  }
  const save = guardInteraction(guild, "harmony-admin-room:guard-detail-save");
  await room.handleAdminRoomInteraction(save);
  const [rule] = guardStore.listRules(guild.id);
  assert.equal(rule.rule_type, "phrase");
  assert.equal(rule.pattern, "bubble");
  assert.equal(rule.category, "paid");
  assert.equal(rule.action, "flag");
  assert.match(save.response.embeds[0].data.description, /Rule #\d+ was added/);
});

test("Edit Rule preserves identity and Remove Rule waits for confirmation", async () => {
  const { guild } = createGuild("guard-edit-remove");
  const id = guardStore.addRule({ guildId: guild.id, type: "phrase", pattern: "bubble", action: "flag", category: "paid", name: "Paid media" });

  const edit = guardInteraction(guild, "harmony-admin-room:guard-edit");
  await room.handleAdminRoomInteraction(edit);
  assert.match(edit.response.embeds[0].data.title, /Edit a Guard Rule/);
  const select = guardInteraction(guild, "harmony-admin-room:guard-edit-select", { values: [String(id)] });
  await room.handleAdminRoomInteraction(select);
  const category = guardInteraction(guild, "harmony-admin-room:guard-detail-reason", { values: ["other"] });
  await room.handleAdminRoomInteraction(category);
  const save = guardInteraction(guild, "harmony-admin-room:guard-detail-save");
  await room.handleAdminRoomInteraction(save);
  assert.equal(guardStore.getRule(guild.id, id).category, "other");
  assert.equal(guardStore.getRule(guild.id, id).id, id);

  const remove = guardInteraction(guild, "harmony-admin-room:guard-remove");
  await room.handleAdminRoomInteraction(remove);
  const chooseRemove = guardInteraction(guild, "harmony-admin-room:guard-remove-select", { values: [String(id)] });
  await room.handleAdminRoomInteraction(chooseRemove);
  assert.match(chooseRemove.response.embeds[0].data.title, /Remove Guard Rule/);
  assert.ok(guardStore.getRule(guild.id, id), "rule remains before confirmation");
  const confirm = guardInteraction(guild, "harmony-admin-room:guard-remove-confirm");
  await room.handleAdminRoomInteraction(confirm);
  assert.equal(guardStore.getRule(guild.id, id), null);
});

test("requested Guard Review Room is seeded only when no room exists and never overrides an admin selection", async () => {
  const guildId = "guard-bootstrap";
  const { guild, addChannel } = createGuild(guildId);
  const requested = addChannel("1554747061252005938");
  const bootstrap = { guilds: { cache: new Map([[guildId, guild]]) } };
  const initial = await room.configureRequestedGuardReviewRoom(bootstrap);
  assert.deepEqual(initial, { guildId, channelId: requested.id, changed: true });
  assert.equal(guardStore.getSettings(guildId).channel_id, requested.id);
  assert.equal(guardStore.getSettings(guildId).enabled, 0);

  guardStore.setReviewRoom(guildId, "admin-selected-room");
  const next = await room.configureRequestedGuardReviewRoom(bootstrap);
  assert.equal(next.channelId, "admin-selected-room");
  assert.equal(next.changed, false);
  assert.equal(guardStore.getSettings(guildId).channel_id, "admin-selected-room");
});

test("approved welcome channel can move to the control room and back to an announcement channel and survive reopening", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-channel-roundtrip");
  const role = addRole("stay-role");
  const control = addChannel("control-room");
  const original = addChannel("original-welcome-room");
  original.type = ChannelType.GuildAnnouncement;
  welcomePassStore.saveWelcomePassSettings({ guildId: guild.id, roleId: role.id, channelId: "staff-alerts", releaseChannelId: original.id, entryChannelId: "entry-room", releaseMessage: "Welcome {member}!" });
  welcomePassStore.setWelcomePassGrantMode(guild.id, "manual");
  roomStore.savePanel({ guildId: guild.id, channelId: control.id, messageId: "control-panel", enabled: true });
  const open = () => room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", { channelId: control.id, message: { id: "control-panel" } }));
  await open();
  const picker = guardInteraction(guild, "harmony-admin-room:welcome-member");
  await room.handleAdminRoomInteraction(picker);
  assert.deepEqual(picker.response.components[0].components[0].toJSON().channel_types, [ChannelType.GuildText, ChannelType.GuildAnnouncement]);
  for (const destination of [control, original]) {
    const select = guardInteraction(guild, "harmony-admin-room:welcome-member-select", { values: [destination.id] });
    await room.handleAdminRoomInteraction(select);
    assert.equal(welcomePassStore.getWelcomePassSettings(guild.id).release_channel_id, destination.id);
    assert.ok(select.response.embeds[0].data.description.includes(`<#${destination.id}>`));
    await open();
    const refreshed = guardInteraction(guild, "harmony-admin-room:welcome:ephemeral");
    await room.handleAdminRoomInteraction(refreshed);
    assert.ok(refreshed.response.embeds[0].data.description.includes(`Approved Member Welcome Channel:** <#${destination.id}>`));
  }
  const saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.channel_id, "staff-alerts");
  assert.equal(saved.entry_channel_id, "entry-room");
  assert.equal(saved.grant_mode, "manual");
  assert.equal(control.sent.length + original.sent.length, 0, "changing destinations must not send a test welcome");
});

test("welcome channel selection acknowledges before a cache-miss fetch and edits the deferred response", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-channel-slow-fetch");
  const role = addRole("stay-role"); const control = addChannel("control"); const next = addChannel("next");
  roomStore.savePanel({ guildId: guild.id, channelId: control.id, messageId: "panel", enabled: true });
  welcomePassStore.saveWelcomePassSettings({ guildId: guild.id, roleId: role.id, channelId: "staff", releaseChannelId: control.id });
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", { channelId: control.id, message: { id: "panel" } }));
  guild.channels.cache.delete(next.id);
  const order = [];
  guild.channels.fetch = async () => { order.push("fetch"); assert.equal(order[0], "acknowledged"); return next; };
  const select = guardInteraction(guild, "harmony-admin-room:welcome-member-select", {
    values: [next.id],
    deferUpdate: async () => { order.push("acknowledged"); select.deferred = true; },
    update: async () => { assert.fail("must edit a deferred reply, not acknowledge again"); },
    editReply: async (payload) => { order.push("rendered"); select.response = payload; },
  });
  await room.handleAdminRoomInteraction(select);
  assert.equal(order[0], "acknowledged");
  assert.equal(order.at(-1), "rendered");
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id).release_channel_id, next.id);
  assert.ok(select.response.embeds[0].data.description.includes(`<#${next.id}>`));
});

for (const kind of ["missing", "category", "other-server"]) test(`invalid ${kind} welcome destination fails safely after acknowledgment`, async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-channel-invalid-" + kind);
  const role = addRole("stay"); const control = addChannel("control"); const invalid = addChannel("invalid");
  if (kind === "missing") guild.channels.cache.delete(invalid.id);
  if (kind === "category") invalid.type = ChannelType.GuildCategory;
  if (kind === "other-server") invalid.guildId = "another-guild";
  roomStore.savePanel({ guildId: guild.id, channelId: control.id, messageId: "panel", enabled: true });
  welcomePassStore.saveWelcomePassSettings({ guildId: guild.id, roleId: role.id, channelId: "staff", releaseChannelId: control.id });
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", { channelId: control.id, message: { id: "panel" } }));
  const before = { ...welcomePassStore.getWelcomePassSettings(guild.id) };
  const select = guardInteraction(guild, "harmony-admin-room:welcome-member-select", { values: [invalid.id] });
  await room.handleAdminRoomInteraction(select);
  assert.ok(select.deferredUpdate);
  assert.match(select.response.embeds[0].data.description, /Setting was not changed/);
  assert.deepEqual({ ...welcomePassStore.getWelcomePassSettings(guild.id) }, before);
});

test("welcome destination cannot be saved when its panel moves during channel lookup", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-channel-panel-moved-during-fetch");
  const role = addRole("stay"); const control = addChannel("control"); const next = addChannel("next");
  roomStore.savePanel({ guildId: guild.id, channelId: control.id, messageId: "panel", enabled: true });
  welcomePassStore.saveWelcomePassSettings({ guildId: guild.id, roleId: role.id, channelId: "staff", releaseChannelId: control.id });
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", { channelId: control.id, message: { id: "panel" } }));
  guild.channels.cache.delete(next.id);
  guild.channels.fetch = async () => { roomStore.savePanel({ guildId: guild.id, channelId: control.id, messageId: "replacement", enabled: true }); return next; };
  const select = guardInteraction(guild, "harmony-admin-room:welcome-member-select", { values: [next.id] });
  await room.handleAdminRoomInteraction(select);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id).release_channel_id, control.id);
  assert.match(select.response.embeds[0].data.description, /current Admin Controls panel/);
});

test("Welcome Pass controls update one setting at a time, toggle mode, and edit the template", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-manager-controls");
  const role = addRole("stay-role", "STAY");
  const alerts = addChannel("private-alerts");
  const memberRoom = addChannel("member-room");
  const entryRoom = addChannel("entry-room");
  const nextAlerts = addChannel("new-alerts");
  const activePanel = addChannel("admin-panel-channel");
  roomStore.savePanel({ guildId: guild.id, channelId: activePanel.id, messageId: "welcome-panel", enabled: true });
  welcomePassStore.saveWelcomePassSettings({
    guildId: guild.id,
    roleId: role.id,
    channelId: alerts.id,
    releaseChannelId: memberRoom.id,
    entryChannelId: entryRoom.id,
    releaseMessage: "Welcome {member} to {server}!",
  });
  welcomePassStore.setWelcomePassGrantMode(guild.id, "manual");

  const open = guardInteraction(guild, "harmony-admin-room:welcome", {
    channelId: activePanel.id,
    message: { id: "welcome-panel" },
  });
  await room.handleAdminRoomInteraction(open);
  assert.equal(open.response.flags, 64);
  assert.match(open.response.embeds[0].data.description, /Status:\*\* Configured/);
  assert.match(open.response.embeds[0].data.description, /Approved Role:\*\* @STAY/);
  assert.ok(open.response.embeds[0].data.description.includes(`Welcome Pass Entry Channel:** <#${entryRoom.id}>`));
  assert.ok(open.response.embeds[0].data.description.includes(`Pass Submission Alerts:** <#${alerts.id}>`));
  assert.match(open.response.embeds[0].data.description, /primary purpose is to alert staff when a new pass is waiting for review/i);
  assert.ok(open.response.embeds[0].data.description.includes(`Approved Member Welcome Channel:** <#${memberRoom.id}>`));
  assert.doesNotMatch(open.response.embeds[0].data.description, /Private Alert Channel|Public\/Member Channel/);
  assert.match(open.response.embeds[0].data.description, /Grant Mode:\*\* manual/);
  const controls = open.response.components.flatMap((row) => row.components).map((component) => component.data.custom_id);
  for (const id of ["welcome-role", "welcome-entry", "welcome-private", "welcome-member", "welcome-entry-message", "welcome-approved-message", "welcome-mode"]) {
    assert.ok(controls.includes(`harmony-admin-room:${id}`));
  }

  const rolePicker = guardInteraction(guild, "harmony-admin-room:welcome-role");
  await room.handleAdminRoomInteraction(rolePicker);
  assert.ok(rolePicker.response.components[0].components[0].toJSON().custom_id.includes("welcome-role-select"));
  const roleSelect = guardInteraction(guild, "harmony-admin-room:welcome-role-select", { values: [role.id] });
  await room.handleAdminRoomInteraction(roleSelect);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id).channel_id, alerts.id);

  const entryPicker = guardInteraction(guild, "harmony-admin-room:welcome-entry");
  await room.handleAdminRoomInteraction(entryPicker);
  assert.match(entryPicker.response.embeds[0].data.title, /Welcome Pass Entry Channel/);
  const entrySelect = guardInteraction(guild, "harmony-admin-room:welcome-entry-select", { values: ["new-entry-room"] });
  const newEntryRoom = addChannel("new-entry-room");
  await room.handleAdminRoomInteraction(entrySelect);
  assert.match(entrySelect.response.embeds[0].data.title, /New-Member Entrance Message/);
  assert.ok(entrySelect.response.embeds[0].data.description.includes("Everyone welcome {member}"));
  const editEntry = guardInteraction(guild, "harmony-admin-room:welcome-entry-message-edit");
  await room.handleAdminRoomInteraction(editEntry);
  assert.match(editEntry.modal.data.title, /Edit Entrance Message/);
  assert.match(editEntry.modal.toJSON().components[0].components[0].placeholder, /\{member\}/);
  const submitEntry = guardInteraction(guild, "harmony-admin-room:welcome-entry-message-submit", {
    isModalSubmit: () => true,
    fields: { getTextInputValue: () => "Welcome to the server, {member}!" },
  });
  await room.handleAdminRoomInteraction(submitEntry);
  let saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.entry_channel_id, newEntryRoom.id);
  assert.equal(saved.entry_message, "Welcome to the server, {member}!");
  assert.equal(renderGreetingMessage(saved.entry_message, { memberMention: "<@new-member>", memberName: "Member", serverName: guild.name }), "Welcome to the server, <@new-member>!");
  assert.equal(saved.channel_id, alerts.id);
  assert.equal(saved.release_channel_id, memberRoom.id);

  const openChannel = guardInteraction(guild, "harmony-admin-room:welcome-private");
  await room.handleAdminRoomInteraction(openChannel);
  assert.match(openChannel.response.embeds[0].data.description, /new Welcome Pass is submitted and waiting for review/i);
  assert.equal(openChannel.response.components[0].components[0].data.channel_types[0], ChannelType.GuildText);
  const selectChannel = guardInteraction(guild, "harmony-admin-room:welcome-private-select", { values: [nextAlerts.id] });
  await room.handleAdminRoomInteraction(selectChannel);
  saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.channel_id, nextAlerts.id);
  assert.equal(saved.role_id, role.id);
  assert.equal(saved.release_channel_id, memberRoom.id);
  assert.equal(saved.entry_channel_id, newEntryRoom.id);
  assert.equal(saved.release_message, "Welcome {member} to {server}!");
  assert.equal(saved.grant_mode, "manual");

  const toggle = guardInteraction(guild, "harmony-admin-room:welcome-mode");
  await room.handleAdminRoomInteraction(toggle);
  saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.grant_mode, "automatic");
  assert.equal(saved.channel_id, nextAlerts.id);

  const approvedChannelPicker = guardInteraction(guild, "harmony-admin-room:welcome-member");
  await room.handleAdminRoomInteraction(approvedChannelPicker);
  const newMemberRoom = addChannel("new-member-room");
  const approvedChannelSelect = guardInteraction(guild, "harmony-admin-room:welcome-member-select", { values: [newMemberRoom.id] });
  await room.handleAdminRoomInteraction(approvedChannelSelect);
  assert.match(approvedChannelSelect.response.embeds[0].data.title, /Approved Member Welcome Message/);
  assert.ok(approvedChannelSelect.response.embeds[0].data.description.includes("Welcome {member} to {server}!"));
  const editApproved = guardInteraction(guild, "harmony-admin-room:welcome-approved-message-edit");
  await room.handleAdminRoomInteraction(editApproved);
  assert.match(editApproved.modal.data.title, /Edit Approved Welcome Message/);
  assert.match(editApproved.modal.toJSON().components[0].components[0].placeholder, /\{member\}/);
  const submit = guardInteraction(guild, "harmony-admin-room:welcome-approved-message-submit", {
    isModalSubmit: () => true,
    fields: { getTextInputValue: () => "Congratulations, {member}! Welcome to Main Chat." },
  });
  await room.handleAdminRoomInteraction(submit);
  saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.release_message, "Congratulations, {member}! Welcome to Main Chat.");
  assert.equal(renderWelcomePassReleaseMessage(saved.release_message, { memberMention: "<@new-member>", memberName: "Member", serverName: guild.name }), "Congratulations, <@new-member>! Welcome to Main Chat.");
  assert.equal(saved.role_id, role.id);
  assert.equal(saved.channel_id, nextAlerts.id);
  assert.equal(saved.release_channel_id, newMemberRoom.id);
  assert.equal(saved.entry_channel_id, newEntryRoom.id);

  const back = guardInteraction(guild, "harmony-admin-room:welcome:ephemeral");
  await room.handleAdminRoomInteraction(back);
  assert.match(back.response.embeds[0].data.title, /Welcome Pass Manager/);
});

test("Welcome Pass Member Bias Roles mapping is interactive, safe, and reconciles only by explicit action", async () => {
  const { guild, addRole, addChannel } = createGuild("welcome-bias-role-manager");
  const mappedRole = addRole("han-role", "Han Bias", { editable: true });
  const panel = addChannel("bias-manager-panel");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "bias-panel-message", enabled: true });
  const open = guardInteraction(guild, "harmony-admin-room:welcome", { channelId: panel.id, message: { id: "bias-panel-message" } });
  await room.handleAdminRoomInteraction(open);
  const homeButtons = open.response.components.flatMap((row) => row.components).map((component) => component.data.custom_id);
  assert.ok(homeButtons.includes("harmony-admin-room:welcome-bias-roles"));

  const biasPage = guardInteraction(guild, "harmony-admin-room:welcome-bias-roles");
  await room.handleAdminRoomInteraction(biasPage);
  assert.match(biasPage.response.embeds[0].data.description, /Bang Chan:\*\* Not mapped/);
  assert.match(biasPage.response.embeds[0].data.description, /OT8:\*\* Not mapped/);
  assert.ok(biasPage.response.components.length <= 5);
  const selectBias = guardInteraction(guild, "harmony-admin-room:welcome-bias-role-bias", { values: ["Han"], isStringSelectMenu: () => true });
  await room.handleAdminRoomInteraction(selectBias);
  assert.ok(selectBias.response.components.some((row) => row.components.some((component) => component.data.custom_id.includes("welcome-bias-role-value:Han"))));

  const saveRole = guardInteraction(guild, "harmony-admin-room:welcome-bias-role-value:Han:0", { values: [mappedRole.id], isStringSelectMenu: () => true });
  await room.handleAdminRoomInteraction(saveRole);
  assert.equal(welcomePassStore.getWelcomePassBiasRole(guild.id, "Han").role_id, mappedRole.id);
  assert.match(saveRole.response.embeds[0].data.description, /Han members will use/);

  const reconcile = guardInteraction(guild, "harmony-admin-room:welcome-bias-reconcile");
  await room.handleAdminRoomInteraction(reconcile);
  assert.match(reconcile.response.embeds[0].data.title, /Reconcile Existing Bias Roles/);
  assert.ok(reconcile.response.components.flatMap((row) => row.components).some((component) => component.data.custom_id === "harmony-admin-room:welcome-bias-reconcile-confirm"));
  assert.ok(welcomePassStore.getWelcomePassBiasRole(guild.id, "Han"), "opening configuration does not clear or run roles");
});

test("Welcome Pass bias picker pages through all assignable role IDs regardless of membership or mapping", async () => {
  const { guild, addRole, addChannel } = createGuild("welcome-bias-paginated");
  const panel = addChannel("bias-controls");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "bias-panel-message", enabled: true });
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", {
    channelId: panel.id, message: { id: "bias-panel-message" },
  }));

  const han = addRole("han-role", "Han", { editable: true });
  const seungmin = addRole("seungmin-role", "Seungmin", { editable: true, members: new Map() });
  const selectable = [han, seungmin];
  for (let index = 26; index >= 0; index--) {
    selectable.push(addRole(`community-${index}`, `Community ${String(index).padStart(2, "0")}`, { editable: true }));
  }
  addRole(guild.id, "@everyone", { editable: true });
  addRole("managed", "Managed", { editable: true, managed: true });
  addRole("bot", "Bot", { editable: true, tags: { botId: "bot-id" } });
  addRole("integration", "Integration", { editable: true, tags: { integrationId: "integration-id" } });
  addRole("high-role", "Above Harmony", { editable: false });
  welcomePassStore.setWelcomePassBiasRole(guild.id, "Han", han.id);
  const before = welcomePassStore.listWelcomePassBiasRoles(guild.id);

  const fetch = guild.roles.fetch;
  let fetches = 0;
  guild.roles.fetch = async (id) => {
    assert.equal(id, undefined, "role choices should come from a fresh guild role fetch");
    fetches++;
    return fetch();
  };
  const interact = async (action, values) => {
    const interaction = guardInteraction(guild, `harmony-admin-room:welcome-bias-role-${action}`, {
      values, isStringSelectMenu: () => Boolean(values),
    });
    await room.handleAdminRoomInteraction(interaction);
    return interaction.response;
  };
  const select = (payload) => payload.components.flatMap((row) => row.components)
    .map((component) => component.toJSON()).find((component) => component.custom_id.includes("welcome-bias-role-value"));
  const button = (payload, label) => payload.components.flatMap((row) => row.components)
    .map((component) => component.toJSON()).find((component) => component.label === label);

  for (const memberCount of [0, 1]) {
    assert.equal(seungmin.members.size, memberCount);
    const first = await interact("bias", ["Seungmin"]);
    assert.equal(select(first).type, 3);
    assert.equal(select(first).options.length, 25);
    assert.equal(button(first, "Previous").disabled, true);
    const next = button(first, "Next").custom_id.split("welcome-bias-role-")[1];
    const second = await interact(next);
    assert.equal(button(second, "Next").disabled, true);
    const options = [...select(first).options, ...select(second).options];
    assert.deepEqual(options.map(({ label, value }) => [label, value]), selectable
      .map(({ name, id }) => [name, id]).sort(([a], [b]) => a.localeCompare(b)));
    assert.ok(options.some(({ value }) => value === seungmin.id));
    assert.deepEqual(welcomePassStore.listWelcomePassBiasRoles(guild.id), before);
    if (!memberCount) seungmin.members.set("member-id", {});
  }

  await interact("bias", ["Han"]);
  const mappedPage = await interact("page:Han:1");
  assert.ok(select(mappedPage).options.some(({ value, default: selected }) => value === han.id && selected));
  assert.equal(button(mappedPage, "Clear Han Mapping").disabled, false);

  const duplicate = await interact("value:Seungmin:1", [han.id]);
  assert.match(duplicate.embeds[0].data.description, /already mapped to Han/);
  const blocked = await interact("value:Seungmin:1", ["high-role"]);
  assert.match(blocked.embeds[0].data.description, /cannot manage that role/);
  assert.deepEqual(welcomePassStore.listWelcomePassBiasRoles(guild.id), before);

  const saved = await interact("value:Seungmin:1", [seungmin.id]);
  assert.match(saved.embeds[0].data.description, /Seungmin members will use/);
  assert.equal(welcomePassStore.getWelcomePassBiasRole(guild.id, "Seungmin").role_id, seungmin.id);
  assert.deepEqual(welcomePassStore.getWelcomePassBiasRole(guild.id, "Han"), before[0]);
  assert.ok(fetches >= 9);
});

test("Welcome Pass can be set up through selectors without partially saving or clearing existing settings", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-manager-first-setup");
  const role = addRole("new-stay-role", "STAY");
  const alerts = addChannel("setup-alerts");
  const memberRoom = addChannel("setup-members");
  const entryRoom = addChannel("setup-entry");
  const panelChannel = addChannel("setup-admin-panel");
  roomStore.savePanel({ guildId: guild.id, channelId: panelChannel.id, messageId: "setup-panel", enabled: true });

  const open = guardInteraction(guild, "harmony-admin-room:welcome", { channelId: panelChannel.id, message: { id: "setup-panel" } });
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.description, /Setup needed/);
  assert.ok(open.response.embeds[0].data.description.includes(welcomePassStore.DEFAULT_RELEASE_MESSAGE));

  const rolePicker = guardInteraction(guild, "harmony-admin-room:welcome-role");
  await room.handleAdminRoomInteraction(rolePicker);
  const roleSelect = guardInteraction(guild, "harmony-admin-room:welcome-role-select", { values: [role.id] });
  await room.handleAdminRoomInteraction(roleSelect);
  assert.match(roleSelect.response.embeds[0].data.description, /Welcome Pass Entry Channel, Pass Submission Alerts, Approved Member Welcome Channel/);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id), null, "incomplete setup remains session-only");

  const privatePicker = guardInteraction(guild, "harmony-admin-room:welcome-private");
  await room.handleAdminRoomInteraction(privatePicker);
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome-private-select", { values: [alerts.id] }));
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id), null);

  const memberPicker = guardInteraction(guild, "harmony-admin-room:welcome-member");
  await room.handleAdminRoomInteraction(memberPicker);
  const memberSelect = guardInteraction(guild, "harmony-admin-room:welcome-member-select", { values: [memberRoom.id] });
  await room.handleAdminRoomInteraction(memberSelect);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id), null, "entry destination is required before first setup is saved");
  const entryPicker = guardInteraction(guild, "harmony-admin-room:welcome-entry");
  await room.handleAdminRoomInteraction(entryPicker);
  const entrySelect = guardInteraction(guild, "harmony-admin-room:welcome-entry-select", { values: [entryRoom.id] });
  await room.handleAdminRoomInteraction(entrySelect);
  assert.match(entrySelect.response.embeds[0].data.title, /New-Member Entrance Message/);
  const saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.role_id, role.id);
  assert.equal(saved.channel_id, alerts.id);
  assert.equal(saved.release_channel_id, memberRoom.id);
  assert.equal(saved.entry_channel_id, entryRoom.id);
  assert.equal(saved.grant_mode, "automatic");
});

test("legacy Welcome Pass settings are retained but show Setup needed when the newer approved-member destination is absent", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-legacy-settings");
  const role = addRole("legacy-role", "STAY");
  const alerts = addChannel("legacy-alerts");
  const panel = addChannel("legacy-panel");
  roomStore.savePanel({ guildId: guild.id, channelId: panel.id, messageId: "legacy-message", enabled: true });
  welcomePassStore.saveWelcomePassSettings({
    guildId: guild.id,
    roleId: role.id,
    channelId: alerts.id,
    releaseMessage: welcomePassStore.DEFAULT_RELEASE_MESSAGE,
  });

  const before = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(before.role_id, role.id);
  assert.equal(before.channel_id, alerts.id);
  assert.equal(before.release_channel_id, null);

  const open = guardInteraction(guild, "harmony-admin-room:welcome", { channelId: panel.id, message: { id: "legacy-message" } });
  await room.handleAdminRoomInteraction(open);
  assert.match(open.response.embeds[0].data.description, /Status:\*\* Setup needed/);
  assert.ok(open.response.embeds[0].data.description.includes(`Approved Role:** @${role.name}`));
  assert.ok(open.response.embeds[0].data.description.includes(`Pass Submission Alerts:** <#${alerts.id}>`));
  assert.match(open.response.embeds[0].data.description, /Approved Member Welcome Channel:\*\* Not selected/);
  const after = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(after.role_id, before.role_id);
  assert.equal(after.channel_id, before.channel_id);
  assert.equal(after.release_channel_id, null, "opening the manager does not reset or fabricate the missing new setting");
});

test("legacy Welcome Pass installations keep using the existing Greetings entry channel until overridden", async () => {
  const { guild, addChannel, addRole } = createGuild("welcome-manager-legacy-entry");
  const greetingEntry = addChannel("legacy-greeting-entry");
  const explicitEntry = addChannel("explicit-welcome-entry");
  const alerts = addChannel("legacy-staff-alerts");
  const approved = addChannel("legacy-approved-room");
  const role = addRole("legacy-stay", "STAY");
  const panelChannel = addChannel("legacy-admin-panel");
  greetingStore.saveGreetingSettings({
    guildId: guild.id,
    channelId: greetingEntry.id,
    entranceMessage: "Complete your Welcome Pass, {member}!",
    exitMessage: "Goodbye, {name}.",
  });
  welcomePassStore.saveWelcomePassSettings({
    guildId: guild.id,
    roleId: role.id,
    channelId: alerts.id,
    releaseChannelId: approved.id,
    releaseMessage: "Approved {member}.",
  });
  roomStore.savePanel({ guildId: guild.id, channelId: panelChannel.id, messageId: "legacy-admin-message", enabled: true });

  const open = guardInteraction(guild, "harmony-admin-room:welcome", { channelId: panelChannel.id, message: { id: "legacy-admin-message" } });
  await room.handleAdminRoomInteraction(open);
  const summary = open.response.embeds[0].data.description;
  assert.match(summary, /Status:\*\* Configured/);
  assert.ok(summary.includes(`Welcome Pass Entry Channel:** <#${greetingEntry.id}> (following the current entrance greeting channel)`));
  assert.equal(resolveWelcomePassEntryChannelId(welcomePassStore.getWelcomePassSettings(guild.id), greetingStore.getGreetingSettings(guild.id)), greetingEntry.id);
  assert.equal(resolveWelcomePassEntryMessage(welcomePassStore.getWelcomePassSettings(guild.id), greetingStore.getGreetingSettings(guild.id)), "Complete your Welcome Pass, {member}!");

  const picker = guardInteraction(guild, "harmony-admin-room:welcome-entry");
  await room.handleAdminRoomInteraction(picker);
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome-entry-select", { values: [explicitEntry.id] }));
  const saved = welcomePassStore.getWelcomePassSettings(guild.id);
  assert.equal(saved.entry_channel_id, explicitEntry.id);
  assert.equal(saved.channel_id, alerts.id);
  assert.equal(saved.release_channel_id, approved.id);
  assert.equal(greetingStore.getGreetingSettings(guild.id).channel_id, greetingEntry.id, "Welcome Pass override does not change Greetings or exit-message destination");
  assert.equal(resolveWelcomePassEntryChannelId(saved, greetingStore.getGreetingSettings(guild.id)), explicitEntry.id);
  assert.equal(resolveWelcomePassEntryMessage(saved, greetingStore.getGreetingSettings(guild.id)), "Complete your Welcome Pass, {member}!");
});

test("slash-style Welcome Pass setup updates preserve an existing entry-channel override", () => {
  const guildId = "welcome-entry-preserve-on-setup";
  const original = {
    guildId,
    roleId: "preserve-role",
    channelId: "preserve-staff",
    releaseChannelId: "preserve-approved",
    entryChannelId: "preserve-entry",
    entryMessage: "Persisted entry text {member}",
    releaseMessage: "Original message",
  };
  welcomePassStore.saveWelcomePassSettings(original);
  welcomePassStore.saveWelcomePassSettings({
    ...original,
    entryChannelId: undefined,
    entryMessage: undefined,
    releaseMessage: "Updated message",
  });
  const saved = welcomePassStore.getWelcomePassSettings(guildId);
  assert.equal(saved.entry_channel_id, "preserve-entry");
  assert.equal(saved.entry_message, "Persisted entry text {member}");
  assert.equal(saved.release_message, "Updated message");
});

test("Welcome Pass unauthorized controls are rejected and unfinished setup can be discarded", async () => {
  const { guild, addChannel } = createGuild("welcome-manager-auth");
  const channel = addChannel("welcome-auth-panel");
  roomStore.savePanel({ guildId: guild.id, channelId: channel.id, messageId: "welcome-auth-message", enabled: true });
  const start = guardInteraction(guild, "harmony-admin-room:welcome", { channelId: channel.id, message: { id: "welcome-auth-message" } });
  await room.handleAdminRoomInteraction(start);
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome-role"));
  let response;
  await room.handleAdminRoomInteraction({
    ...guardInteraction(guild, "harmony-admin-room:welcome-role-select", { values: ["forged-role"] }),
    memberPermissions: permissionSet(false),
    reply: async (payload) => { response = payload; },
  });
  assert.match(response.content, /authorized server admins/i);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id), null);

  const cancel = guardInteraction(guild, "harmony-admin-room:welcome-cancel");
  await room.handleAdminRoomInteraction(cancel);
  assert.match(cancel.response.embeds[0].data.description, /selections were discarded/i);
  assert.equal(welcomePassStore.getWelcomePassSettings(guild.id), null);
});

test("Welcome Pass ephemeral navigation is rejected after its source Admin Controls panel moves", async () => {
  const { guild, addChannel } = createGuild("welcome-manager-stale-navigation");
  const oldChannel = addChannel("old-admin-room");
  roomStore.savePanel({ guildId: guild.id, channelId: oldChannel.id, messageId: "old-admin-panel", enabled: true });
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:welcome", {
    channelId: oldChannel.id,
    message: { id: "old-admin-panel" },
  }));
  roomStore.savePanel({ guildId: guild.id, channelId: "new-admin-room", messageId: "new-admin-panel", enabled: true });
  const back = guardInteraction(guild, "harmony-admin-room:welcome:ephemeral");
  await room.handleAdminRoomInteraction(back);
  assert.match(back.response.content, /no longer active/i);
});

test("a moved or disabled panel cannot launch Admin Room workflows", async () => {
  const guildId = "stale-panel-guild";
  roomStore.savePanel({ guildId, channelId: "new-room", messageId: "new-panel", enabled: true });
  let response;
  await room.handleAdminRoomInteraction({
    customId: "harmony-admin-room:guard",
    guild: { id: guildId, ownerId: "owner-id" },
    guildId,
    channelId: "old-room",
    message: { id: "old-panel" },
    user: { id: "admin-id" },
    memberPermissions: permissionSet(true),
    isStringSelectMenu: () => true,
    reply: async (payload) => { response = payload; },
  });
  assert.match(response.content, /no longer active/i);

  roomStore.setEnabled(guildId, false);
  let disabledResponse;
  await room.handleAdminRoomInteraction({
    customId: "harmony-admin-room:welcome",
    guild: { id: guildId, ownerId: "owner-id" },
    guildId,
    channelId: "new-room",
    message: { id: "new-panel" },
    user: { id: "admin-id" },
    memberPermissions: permissionSet(true),
    reply: async (payload) => { disabledResponse = payload; },
  });
  assert.match(disabledResponse.content, /no longer active/i);
});

test("Status / Health control reuses the existing fresh status report", async () => {
  const { guild } = createGuild("summary-guild");
  roomStore.savePanel({ guildId: guild.id, channelId: "status-room", messageId: "status-panel", enabled: true });
  const replies = [];
  let deferred = false;
  const interaction = {
    customId: "harmony-admin-room:status", guild, guildId: guild.id,
    channelId: "status-room", message: { id: "status-panel" }, user: { id: "admin-id" },
    memberPermissions: permissionSet(true), member: { permissions: permissionSet(true) }, client: client(),
    deferReply: async () => { deferred = true; },
    editReply: async (payload) => { replies.push(payload); },
  };
  Object.defineProperty(interaction, "deferred", { get: () => deferred });
  await room.handleAdminRoomInteraction(interaction);
  assert.equal(deferred, true);
  assert.equal(replies.length, 1);
  assert.match(replies[0].embeds[0].data.title, /Status \/ Health/);
});

test("Guard history paginates removals and Admin Review safe decisions without message content", () => {
  const guildId = "history-guild";
  const ruleId = guardStore.addRule({ guildId, type: "phrase", pattern: "private phrase", action: "flag", category: "paid", name: "Paid content" });
  for (let i = 0; i < 9; i += 1) {
    guardStore.addAction({ guildId, messageId: `removed-${i}`, channelId: "channel", userId: `member-${i}`, category: "paid", source: "Manual admin removal", ruleId, adminId: "mod-1", dmDelivered: i % 2 === 0 });
  }
  guardStore.setMessageState(guildId, "safe-message", "safe", ruleId);
  guardStore.markSafe(guildId, "safe-message", "mod-2");
  const first = room.guardHistoryPayload(guildId, 0);
  const second = room.guardHistoryPayload(guildId, 1);
  assert.match(first.embeds[0].data.title, /History/);
  assert.match(first.embeds[0].data.footer.text, /Page 1 of 2/);
  assert.match(first.embeds[0].data.description, /DM:/);
  assert.match(second.embeds[0].data.footer.text, /Page 2 of 2/);
  assert.match(`${first.embeds[0].data.description}${second.embeds[0].data.description}`, /Marked Safe/);
  assert.doesNotMatch(`${first.embeds[0].data.description}${second.embeds[0].data.description}`, /private phrase/);
});

test("Guard history component requires admin authorization", async () => {
  let response;
  const interaction = {
    customId: "harmony-admin-room:guard-history:0",
    guild: { id: "history-auth-guild", ownerId: "owner-id" },
    user: { id: "member-id" },
    memberPermissions: permissionSet(false),
    reply: async (payload) => { response = payload; },
  };
  await room.handleAdminRoomInteraction(interaction);
  assert.match(response.content, /authorized server admins/i);
});

test("existing Schedule Manager panel components remain available", () => {
  const ids = managerPanelComponents("stray_kids", "g").flatMap((row) => row.components).map((component) => component.data.custom_id);
  assert.ok(ids.includes("harmony-manager:stray_kids:add"));
  assert.ok(ids.includes("harmony-manager:stray_kids:cancel"));
  assert.ok(ids.includes("harmony-manager:stray_kids:candidate-inbox"));
});

test.after(() => {
  closeDb();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function liveRoomFixture(id, { publicStats = true } = {}) {
  const { guild, addChannel, addRole } = createGuild(id);
  const first = addChannel("private-controls");
  const next = addChannel("other-private-controls");
  first.private = next.private = true;
  const role = addRole("configured-stay", "STAY");
  const admin = addRole("configured-admin", "Admin");
  const moderator = addRole("configured-mod", "Moderator");
  saveApprovedRole(guild, role);
  memberCountStore.saveMemberCountStaffRole(guild.id, "admin", admin.id);
  memberCountStore.saveMemberCountStaffRole(guild.id, "moderator", moderator.id);
  const stats = publicStats ? ["total-voice", "stay-voice", "no-role-voice"].map(addChannel) : [];
  for (const channel of stats) channel.type = ChannelType.GuildVoice;
  if (publicStats) {
    memberCountStore.saveMemberCountSettings({
      guildId: guild.id, roleId: role.id, categoryId: "stats",
      totalChannelId: stats[0].id, stayChannelId: stats[1].id, noRoleChannelId: stats[2].id,
    });
  }

  const members = new Map();
  guild.members.fetch = async () => members;
  const setMember = (id, { bot = false, stay = false, isAdmin = false, isModerator = false } = {}) => {
    const roles = new Set([stay && role.id, isAdmin && admin.id, isModerator && moderator.id].filter(Boolean));
    const member = { id, guild, user: { bot }, roles: { cache: roles } };
    members.set(id, member);
    return member;
  };
  return { guild, first, next, stats, members, setMember };
}

const countsService = require("../src/services/memberCountService");
const counterTitle = "👥 YOUTIFUL STAY | LIVE MEMBERS";
const liveCounters = (channel) => channel.sent.filter((message) =>
  !message.deleted && (message.content.startsWith(`**${counterTitle}**`) || message.embeds[0]?.title === counterTitle));
const counterText = (message) => message.content;

test("live display is before the panel and reuses its persisted message across refresh and restart", async () => {
  const { guild, first, setMember } = liveRoomFixture("live-count-reuse");
  setMember("first", { stay: true });
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter, controls] = first.sent;
  assert.ok(counter.content.startsWith(`**${counterTitle}**`));
  assert.match(controls.content, /CONTROL CENTER/);
  assert.deepEqual(controls.embeds, []);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, counter.id);
  assert.equal(roomStore.getDelivery(guild.id, "counter").channel_id, first.id);
  closeDb();
  await room.refreshConfiguredAdminRooms(client(guild));
  await room.execute(setupInteraction({ guild, action: "refresh" }));
  assert.deepEqual(first.sent, [counter, controls]);
});

function assertLiveCounts(counter, total, stay, admins, moderators, noRole, bots = 0) {
  assert.deepEqual(counter.embeds, []);
  const lines = counter.content.split("\n");
  assert.equal(lines[0], "**👥 YOUTIFUL STAY | LIVE MEMBERS**");
  assert.equal(lines[1], `**${total}** Total Members`);
  assert.equal(lines[2], `**${stay} STAY** · **${noRole} No Role**`);
  assert.equal(lines[3], `${admins} Admins · ${moderators} Moderators · ${bots} Bots`);
  assert.match(lines[4], /^This Week: /);
  assert.ok(lines.every(line => line.trim().length > 0), "no empty spacer lines");
  assert.doesNotMatch(counter.content, /\u200b|Harmony counter ·/);
  if ([stay, admins, moderators, noRole, bots].every(Number.isInteger)) {
    assert.equal(stay + admins + moderators + noRole + bots, total);
  }
}

test("live display updates on join, leave, and all three role grants and removals", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const runDebounce = async () => {
    t.mock.timers.tick(2500);
    await new Promise(setImmediate);
  };
  const { guild, first, stats, members, setMember } = liveRoomFixture("live-count-events");
  guild.members.cache = members;
  Object.defineProperty(guild, "memberCount", { get: () => members.size });
  let fullFetches = 0;
  guild.members.fetch = async () => { fullFetches++; return members; };
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter] = liveCounters(first);
  const entrant = setMember("entrant");
  countsService.observeMembershipChange(entrant, "join");
  await runDebounce();
  assertLiveCounts(counter, 1, 0, 0, 0, 1);
  assert.match(counterText(counter), /This Week: \+1 Joined · 0 Left · \+1 Net/);

  const changes = [
    [{ stay: true }, [1, 0, 0, 0]],
    [{ stay: true, isModerator: true }, [0, 0, 1, 0]],
    [{ stay: true, isModerator: true, isAdmin: true }, [0, 1, 0, 0]],
    [{ stay: true, isModerator: true }, [0, 0, 1, 0]],
    [{ stay: true }, [1, 0, 0, 0]],
    [{}, [0, 0, 0, 1]],
  ];
  for (const [roles, buckets] of changes) {
    const previous = members.get("entrant");
    countsService.scheduleMemberCountRoleRefresh(previous, setMember("entrant", roles));
    await runDebounce();
    assertLiveCounts(counter, 1, ...buckets);
  }

  const bot = setMember("bot", { bot: true });
  countsService.observeMembershipChange(bot, "join");
  await runDebounce();
  assertLiveCounts(counter, 2, 0, 0, 0, 1, 1);

  const botWithStay = setMember("bot", { bot: true, stay: true, isAdmin: true, isModerator: true });
  countsService.scheduleMemberCountRoleRefresh(bot, botWithStay);
  await runDebounce();
  assertLiveCounts(counter, 2, 0, 0, 0, 1, 1);
  assert.deepEqual(stats.map((channel) => channel.name), [
    "👥 Total Members: 1", "💜 Stay Role: 0", "⚠️ No Stay Role: 1",
  ]);

  members.delete("entrant");
  countsService.observeMembershipChange(entrant, "leave");
  await runDebounce();
  assertLiveCounts(counter, 1, 0, 0, 0, 0, 1);
  members.delete("bot");
  countsService.observeMembershipChange(botWithStay, "leave");
  await runDebounce();
  assertLiveCounts(counter, 0, 0, 0, 0, 0);
  assert.match(counterText(counter), /This Week: \+1 Joined · 1 Left · 0 Net/);
  assert.deepEqual(liveCounters(first), [counter]);
  assert.equal(fullFetches, 0, "join, leave, and role events can use the complete Discord member cache");
});

test("private categories are mutually exclusive while public STAY still includes human staff", async () => {
  const { guild, first, stats, setMember } = liveRoomFixture("live-count-overlap");
  setMember("admin-stay", { isAdmin: true, stay: true });
  setMember("mod-stay", { isModerator: true, stay: true });
  setMember("dual-staff", { isAdmin: true, isModerator: true });
  setMember("stay", { stay: true });
  setMember("none");
  setMember("bot-with-stay-and-staff", { bot: true, stay: true, isAdmin: true, isModerator: true });
  setMember("bot-without-roles", { bot: true });
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter] = liveCounters(first);
  assertLiveCounts(counter, 7, 1, 2, 1, 1, 2);
  assert.doesNotMatch(counterText(counter), /STAY includes everyone|including staff and bots/);
  const snapshot = await countsService.getMemberCounts(guild);
  assert.deepEqual(snapshot.privateCounts, {
    total: 7, stay: 1, bots: 2, admins: 2, moderators: 1, noRole: 1,
  });
  await countsService.refreshMemberCounts(guild);
  const publicNames = stats.map((channel) => channel.name);
  assert.deepEqual(publicNames, ["👥 Total Members: 5", "💜 Stay Role: 3", "⚠️ No Stay Role: 2"]);

  getDb().prepare("UPDATE member_count_accounting SET exclude_staff = 0 WHERE guild_id = ?").run(guild.id);
  await countsService.refreshMemberCounts(guild);
  assertLiveCounts(counter, 7, 1, 2, 1, 1, 2);
  assert.deepEqual(stats.map((channel) => channel.name), publicNames);
  assert.deepEqual(liveCounters(first), [counter]);
});

async function openLiveMemberCounts(guild, channel) {
  await room.execute(setupInteraction({ guild, channel }));
  const panel = roomStore.getPanel(guild.id);
  await room.handleAdminRoomInteraction(guardInteraction(guild, "harmony-admin-room:members", {
    channelId: channel.id, message: { id: panel.message_id },
  }));
}

test("simultaneous manual and background member counts share one full request without public stats", async () => {
  const { guild, first, members, setMember } = liveRoomFixture("live-count-shared-fetch", { publicStats: false });
  await openLiveMemberCounts(guild, first);
  const [counter] = liveCounters(first);
  setMember("stay", { stay: true });
  let fetches = 0;
  const response = Promise.withResolvers();
  guild.members.fetch = () => { fetches++; return response.promise; };

  const manual = useMemberCounts(guild, "refresh");
  const background = countsService.refreshMemberCounts(guild, { reconcile: false });
  const direct = countsService.getMemberCounts(guild);
  await new Promise(setImmediate);
  assert.equal(fetches, 1);
  response.resolve(members);
  const [button, result, snapshot] = await Promise.all([manual, background, direct]);
  assert.equal(result.privateRefreshed, true);
  assert.equal(result.publicCounts, null);
  assert.equal(snapshot.total, 1);
  assert.match(button.response.embeds[0].data.description, /Private member counts refreshed/);
  assertLiveCounts(counter, 1, 1, 0, 0, 0);
  assert.equal(fetches, 1);
});

test("rate limiting queues one retry, preserves the display and leaves, then applies the fresh counts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date("2026-11-16T07:00:00Z") });
  const { guild, first, members, setMember } = liveRoomFixture("live-count-rate-limit", { publicStats: false });
  const departing = setMember("departing", { stay: true });
  await openLiveMemberCounts(guild, first);
  const [counter] = liveCounters(first);
  const original = counterText(counter);
  let fetches = 0;
  guild.members.fetch = async () => {
    fetches++;
    assert.deepEqual(memberCountStore.getWeeklyMemberCountActivity(guild.id), { joined: 1, left: 1, net: 0 });
    if (fetches === 1) throw new GatewayRateLimitError({ opcode: 8, retry_after: 4.25 }, {});
    return members;
  };

  members.delete("departing");
  countsService.observeMembershipChange(departing, "leave");
  countsService.observeMembershipChange(setMember("entrant"), "join");
  assert.deepEqual(memberCountStore.getWeeklyMemberCountActivity(guild.id), { joined: 1, left: 1, net: 0 });
  t.mock.timers.tick(2500);
  await new Promise(setImmediate);
  assert.equal(fetches, 1);
  assert.equal(counterText(counter), original);

  for (let index = 0; index < 3; index++) {
    const button = await useMemberCounts(guild, "refresh");
    assert.match(button.response.embeds[0].data.description, /Refresh queued because Discord temporarily rate-limited.*retry automatically/);
    countsService.scheduleMemberCountRefresh(guild, 0);
  }
  t.mock.timers.tick(4249);
  await new Promise(setImmediate);
  assert.equal(fetches, 1);
  assert.equal(counterText(counter), original);
  assert.equal(memberCountStore.getWeeklyMemberCountActivity(guild.id).left, 1);

  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(fetches, 2);
  assertLiveCounts(counter, 1, 0, 0, 0, 1);
  assert.match(counterText(counter), /1 Left/);
  assert.deepEqual(liveCounters(first), [counter]);
  t.mock.timers.tick(60_000);
  await new Promise(setImmediate);
  assert.equal(fetches, 2, "there is no second queued retry");
});

test("Refresh Now reports public and private failures separately", async () => {
  const { guild, first, stats, setMember } = liveRoomFixture("live-count-split-errors");
  await openLiveMemberCounts(guild, first);
  const [counter] = liveCounters(first);
  setMember("stay", { stay: true });
  const rename = stats[0].setName;
  stats[0].setName = async () => { throw new Error("Voice channel rename denied"); };
  const publicFailure = await useMemberCounts(guild, "refresh");
  const publicMessage = publicFailure.response.embeds[0].data.description;
  assert.match(publicMessage, /Private member counts refreshed/);
  assert.match(publicMessage, /Public SERVER STATS refresh failed: Voice channel rename denied/);
  assert.doesNotMatch(publicMessage, /Private refresh failed/);
  assertLiveCounts(counter, 1, 1, 0, 0, 0);

  stats[0].setName = rename;
  first.messages.fetch = async () => { throw new Error("Private message access denied"); };
  const privateFailure = await useMemberCounts(guild, "refresh");
  const privateMessage = privateFailure.response.embeds[0].data.description;
  assert.match(privateMessage, /Private refresh failed: Private message access denied/);
  assert.doesNotMatch(privateMessage, /Public SERVER STATS refresh failed|Private member counts refreshed/);
  assert.equal(stats[0].name, "👥 Total Members: 1");
});

test("live display marks exclusive categories unavailable when staff setup is incomplete", async () => {
  const { guild, first, stats, setMember } = liveRoomFixture("live-count-missing-staff");
  guild.roles.cache.delete("configured-mod");
  setMember("member", { stay: true });
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter] = liveCounters(first);
  assertLiveCounts(counter, 1, "—", "—", "—", "—");
  assert.match(counterText(counter), /Select distinct STAY, Admin, and Moderator roles/);
  await countsService.refreshMemberCounts(guild);
  assert.equal(stats[1].name, "💜 Stay Role: 1");
});

test("weekly activity uses Eastern Monday midnight and seeds only the owner-confirmed guild and weeks once", async () => {
  const { guild, addChannel } = createGuild("weekly-seed");
  addChannel("1554747061252005938");
  const beforeMidnight = new Date("2026-11-16T04:59:59.999Z");
  const midnight = new Date("2026-11-16T05:00:00.000Z");
  const before = () => memberCountStore.getWeeklyMemberCountActivity(guild.id, beforeMidnight);
  const next = () => memberCountStore.getWeeklyMemberCountActivity(guild.id, midnight);
  const followingMonday = new Date("2026-11-23T05:00:00.000Z");
  for (const kind of ["join", "join", ...Array(9).fill("leave")]) {
    memberCountStore.recordMemberCountActivity(guild.id, kind, midnight);
  }
  assert.deepEqual(next(), { joined: 2, left: 9, net: -7 });
  await room.configureRequestedGuardReviewRoom(client(guild));
  assert.deepEqual(before(), { joined: 2, left: 1, net: 1 });
  assert.deepEqual(next(), { joined: 4, left: 9, net: -5 });
  closeDb();
  await room.configureRequestedGuardReviewRoom(client(guild));
  assert.deepEqual(before(), { joined: 2, left: 1, net: 1 });
  assert.deepEqual(next(), { joined: 4, left: 9, net: -5 });
  assert.equal(getDb().prepare("SELECT COUNT(*) AS total FROM member_count_activity WHERE guild_id = ?").get(guild.id).total, 11);
  memberCountStore.recordMemberCountActivity(guild.id, "join", beforeMidnight);
  assert.deepEqual(before(), { joined: 3, left: 1, net: 2 });
  assert.deepEqual(memberCountStore.getWeeklyMemberCountActivity(guild.id, followingMonday), { joined: 0, left: 0, net: 0 });

  const summerSunday = new Date("2026-07-06T03:59:59.999Z");
  const summerMonday = new Date("2026-07-06T04:00:00.000Z");
  memberCountStore.recordMemberCountActivity(guild.id, "join", summerSunday);
  assert.equal(memberCountStore.getWeeklyMemberCountActivity(guild.id, summerSunday).joined, 1);
  assert.equal(memberCountStore.getWeeklyMemberCountActivity(guild.id, summerMonday).joined, 0);
  const otherGuild = createGuild("not-the-seed-guild").guild;
  await room.configureRequestedGuardReviewRoom(client(otherGuild));
  assert.deepEqual(memberCountStore.getWeeklyMemberCountActivity(otherGuild.id, beforeMidnight), { joined: 0, left: 0, net: 0 });
  assert.deepEqual(memberCountStore.getWeeklyMemberCountActivity(otherGuild.id, midnight), { joined: 0, left: 0, net: 0 });
});

test("a confirmed deleted display gets one replacement below older messages and before the active controls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { guild, first } = liveRoomFixture("live-count-deleted");
  await room.execute(setupInteraction({ guild, channel: first }));
  const [previous, oldPanel] = first.sent;
  await previous.delete();
  room.handleMemberCountDisplayDeletion({ guild, channelId: first.id, id: previous.id });
  t.mock.timers.tick(0);
  await countsService.refreshMemberCounts(guild);
  const [replacement] = liveCounters(first);
  assert.equal(liveCounters(first).length, 1);
  assert.notEqual(replacement.id, previous.id);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, replacement.id);
  assert.ok(BigInt(roomStore.getPanel(guild.id).message_id) > BigInt(replacement.id));
  assert.deepEqual(oldPanel.payload.components, []);
});

test("restart recovers a pending counter send even beyond the first page of Discord history", async () => {
  const { guild, first } = liveRoomFixture("live-count-pending");
  const send = first.send;
  first.send = async (payload) => {
    const delivered = await send(payload);
    if (delivered.content.startsWith(`**${counterTitle}**`)) throw new Error("Discord accepted send before SQLite recorded the ID");
    return delivered;
  };
  await room.execute(setupInteraction({ guild, channel: first }));
  const [delivered] = liveCounters(first);
  const pending = roomStore.getDelivery(guild.id, "counter");
  assert.equal(pending.message_id, null);
  assert.equal(delivered.payload.enforceNonce, true);
  assert.equal(delivered.payload.nonce, pending.token);
  assert.ok(delivered.content.endsWith(`\n-# Harmony counter · ${pending.token}`));
  first.send = send;
  for (let index = 0; index < 103; index++) await send({ content: "More room messages" });

  closeDb();
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.deepEqual(liveCounters(first), [delivered]);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, delivered.id);
  assert.doesNotMatch(delivered.content, /Harmony counter ·/);
  assert.deepEqual(delivered.embeds, []);
});

test("missing permissions do not trigger a replacement and public counters still refresh", async () => {
  const { guild, first, stats, setMember } = liveRoomFixture("live-count-permissions");
  await room.execute(setupInteraction({ guild, channel: first }));
  const saved = roomStore.getDelivery(guild.id, "counter");
  const fetch = first.messages.fetch;
  first.messages.fetch = async () => { throw Object.assign(new Error("Missing Access"), { code: 50001 }); };
  setMember("human", { stay: true });
  await countsService.refreshMemberCounts(guild);
  assert.equal(stats[0].name, "👥 Total Members: 1");
  assert.equal(liveCounters(first).length, 1);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, saved.message_id);

  first.messages.fetch = fetch;
  const permissionsFor = first.permissionsFor;
  first.permissionsFor = (target) => ({
    has: (bit) => bit !== PermissionFlagsBits.ReadMessageHistory && permissionsFor(target).has(bit),
  });
  await countsService.refreshMemberCounts(guild);
  assert.equal(liveCounters(first).length, 1);
  first.permissionsFor = permissionsFor;
  first.private = false;
  await countsService.refreshMemberCounts(guild);
  assert.equal(liveCounters(first).length, 0);
  assert.ok(roomStore.getPanel(guild.id).enabled);
});

test("moving the admin room retires the old display and off/on restores one in the active room", async () => {
  const { guild, first, next } = liveRoomFixture("live-count-room-move");
  await room.execute(setupInteraction({ guild, channel: first }));
  const [original] = liveCounters(first);
  await room.execute(setupInteraction({ guild, channel: next, action: "move" }));
  assert.ok(original.deleted);
  const [moved] = liveCounters(next);
  assert.equal(roomStore.getDelivery(guild.id, "counter").channel_id, next.id);
  assert.ok(BigInt(roomStore.getPanel(guild.id).message_id) > BigInt(moved.id));

  await room.execute(setupInteraction({ guild, action: "off" }));
  assert.ok(moved.deleted);
  await countsService.refreshMemberCounts(guild);
  assert.equal(liveCounters(next).length, 0);
  assert.equal(roomStore.getPanel(guild.id).enabled, 0);

  await room.execute(setupInteraction({ guild, channel: next }));
  const [turnedOn] = liveCounters(next);
  assert.equal(liveCounters(next).length, 1);
  assert.ok(BigInt(roomStore.getPanel(guild.id).message_id) > BigInt(turnedOn.id));
});

test("every role combination belongs to exactly one private category without changing public counts", async () => {
  const { guild, first, setMember } = liveRoomFixture("exclusive-all-role-combinations");
  for (let mask = 0; mask < 16; mask++) {
    const member = setMember(`member-${mask}`, {
      bot: Boolean(mask & 8), isAdmin: Boolean(mask & 4),
      isModerator: Boolean(mask & 2), stay: Boolean(mask & 1),
    });
    member.roles.cache.add("unrelated-role");
  }
  const result = await countsService.getMemberCounts(guild);
  assert.deepEqual(result.privateCounts, { total: 16, stay: 1, admins: 4, moderators: 2, bots: 8, noRole: 1 });
  assert.equal(result.total, 8);
  assert.equal(result.publicStay, 4);
  assert.equal(result.publicNoStay, 4);
  await room.execute(setupInteraction({ guild, channel: first }));
  assertLiveCounts(liveCounters(first)[0], 16, 1, 4, 2, 1, 8);
});

test("the owner's example partitions 66 synthetic accounts into 51 regular STAY and the remaining categories", async () => {
  const { guild, first, setMember } = liveRoomFixture("exclusive-owner-example");
  for (let n = 0; n < 51; n++) setMember(`stay-${n}`, { stay: true });
  for (let n = 0; n < 3; n++) setMember(`admin-${n}`, { stay: true, isAdmin: true, isModerator: true });
  for (let n = 0; n < 2; n++) setMember(`mod-${n}`, { stay: true, isModerator: true });
  for (let n = 0; n < 5; n++) setMember(`bot-${n}`, { bot: true, stay: n === 0, isAdmin: true, isModerator: true });
  for (let n = 0; n < 5; n++) setMember(`unclassified-${n}`);
  await room.execute(setupInteraction({ guild, channel: first }));
  const counter = liveCounters(first)[0];
  assertLiveCounts(counter, 66, 51, 3, 2, 5, 5);
  assert.equal(counter.content, "**👥 YOUTIFUL STAY | LIVE MEMBERS**\n**66** Total Members\n**51 STAY** · **5 No Role**\n3 Admins · 2 Moderators · 5 Bots\nThis Week: 0 Joined · 0 Left · 0 Net");
  assert.deepEqual(counter.embeds, []);
  assert.deepEqual(counter.payload.components, []);
  assert.equal(counter.payload.files, undefined);
});

test("compact counter refresh removes legacy fields and the confirmed send marker in place", async () => {
  const { guild, first, setMember } = liveRoomFixture("compact-counter-upgrade");
  setMember("stay", { stay: true });
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter, panel] = first.sent;
  const delivery = roomStore.getDelivery(guild.id, "counter");
  counter.payload.content = "";
  counter.payload.embeds = [new EmbedBuilder()
    .setTitle("👥 YOUTIFUL STAY — LIVE MEMBER COUNT")
    .setDescription("**1** Total Members")
    .setFields({ name: "1 STAY", value: "\u200b", inline: true })
    .setFooter({ text: `Harmony counter · ${delivery.token}` })];
  await countsService.refreshMemberCounts(guild);
  assertLiveCounts(counter, 1, 1, 0, 0, 0);
  assert.ok(counter.content.startsWith(`**${counterTitle}**`));
  assert.doesNotMatch(counter.content, /Harmony counter ·/);
  assert.deepEqual(counter.embeds, []);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, delivery.message_id);
  assert.deepEqual(first.sent, [counter, panel]);
  const edits = counter.editCalls.length;
  await countsService.refreshMemberCounts(guild);
  assert.equal(counter.editCalls.length, edits, "unchanged fields must not cause repeated edits");
  assert.deepEqual((await room.buildHomePayload()).embeds, []);
});

test("a counter send with an unrecorded message ID keeps its recovery marker until persistence succeeds", async () => {
  const { guild, first } = liveRoomFixture("spacing-persist-failed");
  const finish = roomStore.finishDelivery;
  roomStore.finishDelivery = (delivery, id) => {
    if (delivery.kind === "counter") throw new Error("simulated delivery record failure");
    return finish(delivery, id);
  };
  try { await room.execute(setupInteraction({ guild, channel: first })); }
  finally { roomStore.finishDelivery = finish; }
  const counter = liveCounters(first)[0];
  const pending = roomStore.getDelivery(guild.id, "counter");
  assert.equal(pending.message_id, null);
  assert.ok(counter.content.endsWith(`\n-# Harmony counter · ${pending.token}`));
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, counter.id);
  assert.doesNotMatch(counter.content, /Harmony counter ·/);
  assert.deepEqual(counter.embeds, []);
  assert.deepEqual(liveCounters(first), [counter]);
});

test("a failed marker cleanup retries against the saved message ID without duplicating the counter", async () => {
  const { guild, first } = liveRoomFixture("spacing-cleanup-failed");
  const send = first.send;
  first.send = async payload => {
    // Simulate Discord's independent serialized message, rather than keeping a
    // reference to the request's mutable EmbedBuilder in the in-memory fake.
    const message = await send({ ...payload, embeds: payload.embeds?.map(embed => ({ data: structuredClone(embed.toJSON()) })) });
    if (message.content.startsWith(`**${counterTitle}**`)) {
      const edit = message.edit;
      message.edit = async () => { message.edit = edit; throw new Error("simulated Discord edit failure"); };
    }
    return message;
  };
  await room.execute(setupInteraction({ guild, channel: first }));
  const counter = liveCounters(first)[0];
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, counter.id);
  assert.match(counter.content, /\n-# Harmony counter · /);
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.doesNotMatch(counter.content, /Harmony counter ·/);
  assert.deepEqual(counter.embeds, []);
  assert.deepEqual(liveCounters(first), [counter]);
});

for (const kind of ["counter", "panel"]) test(`restart recovers a pending legacy ${kind} embed and converts that same message to plain text`, async () => {
  const { guild, first } = liveRoomFixture(`plain-legacy-${kind}`);
  await room.execute(setupInteraction({ guild, channel: first }));
  const [counter, panel] = first.sent;
  const target = kind === "counter" ? counter : panel;
  const delivery = roomStore.getDelivery(guild.id, kind);
  target.payload = {
    ...target.payload, content: "",
    embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle(kind === "counter" ? counterTitle : "HARMONY | CONTROL CENTER")
      .setDescription("Old boxed message").setFooter({ text: `Harmony ${kind} · ${delivery.token}` })],
  };
  getDb().prepare("UPDATE admin_room_message_deliveries SET message_id=NULL WHERE guild_id=? AND kind=?").run(guild.id, kind);
  if (kind === "panel") roomStore.savePanel({ guildId:guild.id, channelId:first.id, messageId:"0" });
  closeDb();
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.equal(roomStore.getDelivery(guild.id, kind).message_id, target.id);
  assert.deepEqual(target.embeds, []);
  assert.ok(target.content.startsWith(kind === "counter" ? `**${counterTitle}**` : "**🤖 HARMONY | CONTROL CENTER**"));
  assert.doesNotMatch(target.content, /Harmony (counter|panel) ·/);
  assert.deepEqual(first.sent, [counter, panel]);
});

for (const kind of ["counter", "panel"]) test(`lost plain ${kind} send response is recovered after restart without a duplicate`, async () => {
  const { guild, first } = liveRoomFixture(`plain-lost-${kind}`);
  const heading = kind === "counter" ? `**${counterTitle}**` : "**🤖 HARMONY | CONTROL CENTER**";
  const send = first.send;
  first.send = async payload => {
    const message = await send(payload);
    if (message.content.startsWith(heading)) throw Error("Discord accepted the plain message before returning its ID");
    return message;
  };
  await room.execute(setupInteraction({ guild, channel:first }));
  const target = first.sent.find(message => message.content.startsWith(heading));
  const pending = roomStore.getDelivery(guild.id, kind);
  assert.equal(pending.message_id, null);
  assert.deepEqual(target.embeds, []);
  assert.ok(target.content.endsWith(`\n-# Harmony ${kind} · ${pending.token}`));
  first.send = send;
  for (let n = 0; n < 103; n++) await send({ content:"Additional room history" });
  closeDb();
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.equal(roomStore.getDelivery(guild.id, kind).message_id, target.id);
  assert.doesNotMatch(target.content, /Harmony (counter|panel) ·/);
  assert.equal(first.sent.filter(message=>message.content.startsWith(heading)).length, 1);
});

test("a pending plain marker only recovers the matching bot-authored message", async () => {
  const { guild, first } = liveRoomFixture("plain-marker-author");
  const delivery = roomStore.beginDelivery(guild.id, "counter", first.id, null);
  const spoof = await first.send({ content:`**${counterTitle}**\n-# Harmony counter · ${delivery.token}`, embeds:[] });
  spoof.author = { id:"ordinary-member" };
  roomStore.savePanel({ guildId:guild.id, channelId:first.id, messageId:"0" });
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.notEqual(roomStore.getDelivery(guild.id, "counter").message_id, spoof.id);
  assert.match(spoof.content, /Harmony counter ·/);
  assert.equal(liveCounters(first).filter(message=>message.author.id===guild.members.me.id).length, 1);
});

test("plain Control Center retains every button, denies non-admin actions, and leaves calendar managers unchanged", async () => {
  const { guild } = createGuild("plain-control-buttons");
  const payload = await room.buildHomePayload();
  assert.deepEqual(payload.embeds, []);
  assert.ok(payload.content.length < 2000);
  assert.deepEqual(payload.components.map(row=>row.components.length), [5,4]);
  const buttons = payload.components.flatMap(row=>row.components).map(button=>button.toJSON());
  assert.deepEqual(buttons.map(button=>button.label), ["Harmony Guard","Moderation History","Welcome Pass","Greetings","Member Counts","Collections","Status / Health","Media & Errors","Concert Countdowns"]);
  for (const button of buttons) {
    let response;
    await room.handleAdminRoomInteraction({ customId:button.custom_id, guild, guildId:guild.id, user:{id:"moderator"}, memberPermissions:permissionSet(false), reply:async value=>{response=value;} });
    assert.match(response.content,/authorized server admins/);
    assert.equal(response.flags,64);
  }
  const scheduler = require("../src/services/eventSchedulerService");
  for (const type of ["stray_kids", "community"]) {
    const calendar = scheduler.managerPanelPayload(type, guild.id);
    assert.deepEqual(calendar.embeds, []);
    assert.match(calendar.content,/SCHEDULE MANAGER/);
    assert.ok(calendar.components.length);
  }
});

test("heading emojis update both existing plain messages after restart without replacing them", async () => {
  const { guild, first, setMember } = liveRoomFixture("heading-emoji-upgrade");
  setMember("stay", { stay:true });
  await room.execute(setupInteraction({ guild, channel:first }));
  const [counter, panel] = first.sent;
  const expectedCounter = counter.content;
  const expectedPanel = panel.content;
  const buttons = panel.payload.components.map(row=>row.toJSON());
  counter.payload.content = expectedCounter.replace("👥 ", "");
  panel.payload.content = expectedPanel.replace("🤖 ", "");
  const counterId = roomStore.getDelivery(guild.id, "counter").message_id;
  const panelId = roomStore.getPanel(guild.id).message_id;
  closeDb();
  await room.refreshConfiguredAdminRooms(client(guild));
  assert.equal(counter.content, expectedCounter);
  assert.equal(panel.content, expectedPanel);
  assert.deepEqual(counter.embeds, []);
  assert.deepEqual(panel.embeds, []);
  assert.deepEqual(panel.payload.components.map(row=>row.toJSON()), buttons);
  assert.equal(roomStore.getDelivery(guild.id, "counter").message_id, counterId);
  assert.equal(roomStore.getPanel(guild.id).message_id, panelId);
  assert.deepEqual(first.sent, [counter, panel]);
  const edits = counter.editCalls.length;
  await countsService.refreshMemberCounts(guild);
  assert.equal(counter.editCalls.length, edits);
});
