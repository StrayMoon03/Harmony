const test = require("node:test");
const assert = require("node:assert/strict");
const { PermissionFlagsBits } = require("discord.js");
const { birthdayManagerContent, birthdayManagerComponents, handleBirthdayManagerInteraction } = require("../src/services/birthdayManagerService");
const { managerPanelComponents, handleEventSchedulerInteraction } = require("../src/services/eventSchedulerService");
const birthdayStore = require("../src/stores/birthdayStore");

function fakeInteraction(action, guildId, admin = true, fields = {}, options = {}) {
  const responses = [];
  const kind = options.kind || (fields.__modal ? "modal" : "button");
  const interaction = {
    guildId,
    id: options.id,
    user: { id: options.userId || "birthday-admin" },
    customId: options.customId || `harmony-manager:community:${action}`,
    values: options.values || [],
    memberPermissions: { has: (permission) => admin && [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.Administrator, "ManageGuild", "Administrator"].includes(permission) },
    responses,
    fields: { getTextInputValue: (id) => fields[id] || "" },
    isButton: () => kind === "button",
    isModalSubmit: () => kind === "modal",
    isUserSelectMenu: () => kind === "user",
    isStringSelectMenu: () => kind === "string",
    isChannelSelectMenu: () => kind === "channel",
    isRoleSelectMenu: () => kind === "role",
    isMessageComponent: () => true,
    reply: async (payload) => responses.push({ type: "reply", payload }),
    update: async (payload) => responses.push({ type: "update", payload }),
    deferUpdate: async () => responses.push({ type: "deferUpdate" }),
    deferReply: async (payload) => responses.push({ type: "deferReply", payload }),
    editReply: async (payload) => responses.push({ type: "editReply", payload }),
    members: options.members,
    showModal: async (modal) => { interaction.modal = modal; responses.push({ type: "modal", modal }); },
    guild: options.guild,
  };
  return interaction;
}

function assertComponentLimits(rows) {
  assert.ok(rows.length <= 5, `expected at most five component rows, got ${rows.length}`);
  for (const row of rows) assert.ok(row.components.length <= 5, `expected at most five components in a row, got ${row.components.length}`);
}

test("community manager exposes one private Birthdays control", () => {
  const rows = managerPanelComponents("community");
  const customIds = rows.flatMap((row) => row.components.map((component) => component.data.custom_id));
  assert.ok(customIds.includes("harmony-manager:community:birthdays"));
  assert.equal(customIds.filter((id) => id === "harmony-manager:community:birthdays").length, 1);
});

test("Birthday Manager opens ephemerally and renders current settings", async () => {
  const guildId = `birthday-manager-${Date.now()}`;
  birthdayStore.saveBirthdaySettings({ guildId, channelId: "birthday-channel", roleId: "birthday-role", timezone: "America/New_York", announcementHour: 9, weeklyDay: 0, weeklyEnabled: true, monthlyRecapEnabled: false });
  birthdayStore.upsertBirthdayProfile({ guildId, userId: "100001", birthdayMmdd: "03-25", birthdayName: "Mina", bias: "Han" });
  const interaction = fakeInteraction("birthdays", guildId);
  await handleBirthdayManagerInteraction(interaction, "birthdays");
  assert.equal(interaction.responses[0].payload.flags, 64);
  assert.match(interaction.responses[0].payload.content, /BIRTHDAY MANAGER/);
  assert.deepEqual(interaction.responses[0].payload.components.flatMap((row) => row.components).map((button) => button.data.label), [
    "Upcoming Birthdays", "Member Birthdays", "Stray Kids / Non-Member Birthdays", "Birthday Settings",
  ]);
  assertComponentLimits(interaction.responses[0].payload.components);
});

test("unauthorized Birthday Manager access is rejected privately", async () => {
  const interaction = fakeInteraction("birthdays", `birthday-unauthorized-${Date.now()}`, false);
  await handleBirthdayManagerInteraction(interaction, "birthdays");
  assert.equal(interaction.responses[0].payload.flags, 64);
  assert.match(interaction.responses[0].payload.content, /Only server administrators/);
});

test("member selection routes Manage Birthday through the existing profile store", async () => {
  const guildId = `birthday-manage-${Date.now()}`;
  const open = fakeInteraction("birthdayadd", guildId);
  await handleBirthdayManagerInteraction(open, "birthdayadd");
  assert.equal(open.responses[0].payload.components[0].components[0].data.type, 5);
  const selected = fakeInteraction("birthdaymember", guildId, true, {}, { kind: "user", values: ["100002"], customId: "harmony-manager:community:birthdaymember:add" });
  await handleBirthdayManagerInteraction(selected, "birthdaymember");
  assert.match(selected.responses[0].payload.content, /Choose one or more biases/);
  const initialButton = selected.responses[0].payload.components[1].components[0];
  assert.equal(initialButton.data.label, "Continue to Birthday Details");
  assert.equal(initialButton.data.disabled, true);
  const invalid = fakeInteraction("birthdaybias", guildId, true, {}, { kind: "string", values: ["Han", "Still deciding"], customId: "harmony-manager:community:birthdaybias:add:100002" });
  await handleEventSchedulerInteraction(invalid);
  assert.match(invalid.responses[0].payload.content, /Still deciding cannot be combined/);

  const bias = fakeInteraction("birthdaybias", guildId, true, {}, { kind: "string", values: ["Still deciding"], customId: "harmony-manager:community:birthdaybias:add:100002" });
  await handleEventSchedulerInteraction(bias);
  const continueButton = bias.responses[0].payload.components[1].components[0];
  assert.equal(continueButton.data.disabled, false);
  const next = fakeInteraction("birthdaybiascontinue", guildId, true, {}, { customId: continueButton.data.custom_id });
  await handleEventSchedulerInteraction(next);
  assert.equal(next.modal.toJSON().custom_id, "harmony-manager:community:birthdayaddmodal:100002");

  const submit = fakeInteraction("birthdayaddmodal", guildId, true, { __modal: true, birthday: "11-03", name: "" }, {
    kind: "modal", customId: next.modal.data.custom_id,
    guild: { members: { fetch: async () => ({ id: "100002", displayName: "Alex", user: { bot: false }, guild: { id: guildId } }) } },
  });
  await handleEventSchedulerInteraction(submit);
  const profile = birthdayStore.getBirthdayProfile(guildId, "100002");
  assert.equal(profile.birthday_mmdd, "11-03");
  assert.equal(profile.birthday_name, "Alex");
  assert.equal(profile.bias, "Still deciding");
});

test("Manage Birthday reuses an existing Welcome Pass bias instead of asking the owner again", async () => {
  const guildId = `birthday-welcome-pass-bias-${Date.now()}`;
  const memberId = "welcome-pass-birthday-member";
  birthdayStore.upsertBirthdayProfile({
    guildId,
    userId: memberId,
    birthdayMmdd: "12-03",
    birthdayName: "Birthday STAY",
    bias: "Hyunjin",
  });

  const selected = fakeInteraction("birthdaymember", guildId, true, {}, {
    kind: "user",
    values: [memberId],
    customId: "harmony-manager:community:birthdaymember:add",
  });
  await handleBirthdayManagerInteraction(selected, "birthdaymember");

  assert.ok(selected.modal, "saved Welcome Pass bias should go directly to birthday details");
  assert.equal(selected.modal.toJSON().custom_id, `harmony-manager:community:birthdayaddmodal:${memberId}`);

  const submit = fakeInteraction("birthdayaddmodal", guildId, true, {
    __modal: true,
    birthday: "12-03",
    name: "Kris Test",
  }, {
    kind: "modal",
    customId: selected.modal.data.custom_id,
    guild: {
      members: {
        fetch: async () => ({
          id: memberId,
          displayName: "Kris Test",
          user: { bot: false },
          roles: { cache: { has: () => false }, add: async () => {}, remove: async () => {} },
          guild: { id: guildId, roles: { cache: new Map(), fetch: async () => null } },
        }),
      },
    },
  });
  await handleEventSchedulerInteraction(submit);

  const profile = birthdayStore.getBirthdayProfile(guildId, memberId);
  assert.equal(profile.birthday_mmdd, "12-03");
  assert.equal(profile.birthday_name, "Kris Test");
  assert.equal(profile.bias, "Hyunjin");
  assert.deepEqual(JSON.parse(profile.biases_json), ["Hyunjin"]);
});

test("member bias can be managed without birthday opt-in or a birthday profile", async () => {
  const guildId = `birthday-independent-bias-${Date.now()}`;
  const member = {
    id: "bias-only-member",
    user: { username: "bias-only-member", globalName: "Bias Only", bot: false },
    roles: { cache: { has: () => false }, add: async () => {}, remove: async () => {} },
  };
  const guild = { id: guildId, members: { fetch: async () => member } };
  const open = fakeInteraction("birthdaybiasmanage", guildId);
  await handleEventSchedulerInteraction(open);
  assert.equal(open.responses[0].type, "update");
  const selected = fakeInteraction("birthdaymember", guildId, true, {}, {
    kind: "user", values: [member.id], customId: "harmony-manager:community:birthdaymember:biasmanage", guild,
  });
  await handleBirthdayManagerInteraction(selected, "birthdaymember");
  assert.match(selected.responses[0].payload.content, /independent of birthday opt-in/);
  const menu = selected.responses[0].payload.components[0].components[0];
  assert.equal(menu.data.min_values, 1);
  assert.equal(menu.data.max_values, 10);

  const bias = fakeInteraction("birthdaybias", guildId, true, {}, {
    kind: "string", values: ["OT8"], customId: `harmony-manager:community:birthdaybias:biasmanage:${member.id}`, guild,
  });
  await handleEventSchedulerInteraction(bias);
  const saveButton = bias.responses[0].payload.components[1].components[0];
  assert.equal(saveButton.data.label, "Save Bias");
  assert.equal(birthdayStore.getBirthdayProfile(guildId, member.id), null);
  const save = fakeInteraction("birthdaybiascontinue", guildId, true, {}, { customId: saveButton.data.custom_id, guild });
  await handleEventSchedulerInteraction(save);
  const profile = birthdayStore.getBirthdayProfile(guildId, member.id);
  assert.equal(profile.celebration_enabled, 0);
  assert.equal(profile.birthday_mmdd, null);
  assert.deepEqual(JSON.parse(profile.biases_json), ["OT8"]);
});

test("member selection supports Customize, Preview, and Clear Custom", async () => {
  const guildId = `birthday-actions-${Date.now()}`;
  birthdayStore.upsertBirthdayProfile({ guildId, userId: "100003", birthdayMmdd: "10-12", birthdayName: "Alex", bias: "Felix" });
  birthdayStore.setBirthdayCustomization(guildId, "100003", { bias: "Felix", customMessage: "A custom note", customImageUrl: null });
  const customize = fakeInteraction("birthdaycustomize", guildId);
  await handleBirthdayManagerInteraction(customize, "birthdaycustomize");
  const selected = fakeInteraction("birthdaymember", guildId, true, {}, { kind: "user", values: ["100003"], customId: "harmony-manager:community:birthdaymember:customize" });
  await handleBirthdayManagerInteraction(selected, "birthdaymember");
  assert.ok(selected.modal, "customization retains the existing message form without changing member bias");
  const submit = fakeInteraction("birthdaycustomizemodal", guildId, true, { __modal: true, message: "A new note", "image-url": "" }, { kind: "modal", customId: "harmony-manager:community:birthdaycustomizemodal:100003" });
  await handleBirthdayManagerInteraction(submit, "birthdaycustomizemodal");
  assert.equal(birthdayStore.getBirthdayProfile(guildId, "100003").custom_message, "A new note");
  assert.equal(birthdayStore.getBirthdayProfile(guildId, "100003").bias, "Felix");
  const preview = fakeInteraction("birthdaypreview", guildId);
  await handleBirthdayManagerInteraction(preview, "birthdaypreview");
  const previewSelected = fakeInteraction("birthdaymember", guildId, true, {}, { kind: "user", values: ["100003"], customId: "harmony-manager:community:birthdaymember:preview" });
  await handleBirthdayManagerInteraction(previewSelected, "birthdaymember");
  assert.ok(previewSelected.responses[0].payload.embeds?.length);
  const clear = fakeInteraction("birthdayclear", guildId);
  await handleBirthdayManagerInteraction(clear, "birthdayclear");
  const clearSelected = fakeInteraction("birthdaymember", guildId, true, {}, { kind: "user", values: ["100003"], customId: "harmony-manager:community:birthdaymember:clear" });
  await handleBirthdayManagerInteraction(clearSelected, "birthdaymember");
  assert.equal(birthdayStore.getBirthdayProfile(guildId, "100003").custom_message, null);
});

test("Birthday Manager settings use human-friendly channel, role, timezone, time, and weekday selectors", async () => {
  const guildId = `birthday-settings-${Date.now()}`;
  const settings = fakeInteraction("birthdaysettings", guildId);
  await handleBirthdayManagerInteraction(settings, "birthdaysettings");
  assert.equal(settings.responses[0].payload.components[0].components[0].data.type, 8);
  assert.equal(settings.responses[0].payload.components[1].components[0].data.type, 6);
  const channel = fakeInteraction("birthdaysettingschannel", guildId, true, {}, { kind: "channel", values: ["200001"] });
  await handleBirthdayManagerInteraction(channel, "birthdaysettingschannel");
  const role = fakeInteraction("birthdaysettingsrole", guildId, true, {}, { kind: "role", values: ["200002"] });
  await handleBirthdayManagerInteraction(role, "birthdaysettingsrole");
  const step = fakeInteraction("birthdaysettingsstep2", guildId);
  await handleBirthdayManagerInteraction(step, "birthdaysettingsstep2");
  assert.match(step.responses[0].payload.content, /time zone/);
  const timezone = fakeInteraction("birthdaysettingstimezone", guildId, true, {}, { kind: "string", values: ["America/Los_Angeles"] });
  await handleBirthdayManagerInteraction(timezone, "birthdaysettingstimezone");
  const hour = fakeInteraction("birthdaysettingstime", guildId, true, {}, { kind: "string", values: ["8"] });
  await handleBirthdayManagerInteraction(hour, "birthdaysettingstime");
  const day = fakeInteraction("birthdaysettingsday", guildId, true, {}, { kind: "string", values: ["2"] });
  await handleBirthdayManagerInteraction(day, "birthdaysettingsday");
  const guild = {
    channels: { fetch: async () => ({ isTextBased: () => true }) },
    roles: { fetch: async () => ({ id: "200002", managed: false, position: 1 }) },
    members: { me: { permissions: { has: () => true }, roles: { highest: { position: 10 } } } },
  };
  const save = fakeInteraction("birthdaysettingssave", guildId);
  save.guild = guild;
  await handleBirthdayManagerInteraction(save, "birthdaysettingssave");
  const saved = birthdayStore.getBirthdaySettings(guildId);
  assert.equal(saved.channel_id, "200001");
  assert.equal(saved.role_id, "200002");
  assert.equal(saved.timezone, "America/Los_Angeles");
  assert.equal(saved.announcement_hour, 8);
  assert.equal(saved.weekly_day, 2);
});

test("Connect One Welcome Pass Birthday remains reachable from matching maintenance", async () => {
  const guildId = `birthday-match-one-${Date.now()}`;
  const settings = fakeInteraction("birthdaysettingsmenu", guildId);
  await handleEventSchedulerInteraction(settings);
  const maintenance = fakeInteraction("birthdaymaintenance", guildId);
  await handleEventSchedulerInteraction(maintenance);
  assert.ok(maintenance.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdaymatchmember"));
  const open = fakeInteraction("birthdaymatchmember", guildId);
  await handleEventSchedulerInteraction(open);
  assert.match(open.responses[0].payload.content, /Choose the Discord member/);
  assert.ok(open.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdaymaintenance"));
  const selected = fakeInteraction("birthdaymember", guildId, true, {}, {
    kind: "user",
    values: ["100005"],
    customId: "harmony-manager:community:birthdaymember:matchmember",
  });
  await handleEventSchedulerInteraction(selected);
  assert.ok(selected.modal);
  assert.equal(selected.modal.data.custom_id, "harmony-manager:community:birthdaymatchmembermodal:100005");
  assert.equal(selected.modal.data.title, "Connect Welcome Pass birthday");
});

test("Welcome Pass matching and settings controls are nested and remain available", async () => {
  const guildId = `birthday-controls-${Date.now()}`;
  birthdayStore.saveBirthdaySettings({ guildId, channelId: "c", roleId: "r", timezone: "America/New_York", announcementHour: 9, weeklyDay: 0, weeklyEnabled: true, monthlyRecapEnabled: true });
  const labels = birthdayManagerComponents().flatMap((row) => row.components).map((component) => component.data.label);
  assert.deepEqual(labels, ["Upcoming Birthdays", "Member Birthdays", "Stray Kids / Non-Member Birthdays", "Birthday Settings"]);
  const settings = fakeInteraction("birthdaysettingsmenu", guildId);
  await handleEventSchedulerInteraction(settings);
  const settingLabels = settings.responses[0].payload.components.flatMap((row) => row.components).map((component) => component.data.label);
  assert.ok(settingLabels.includes("Welcome Pass Matching / Maintenance"));
  assert.ok(settingLabels.includes("Turn Weekly Reminder Off"));
  assert.ok(settingLabels.includes("Turn Monthly Recap Off"));
  assert.ok(settingLabels.includes("Turn Birthday System Off"));
  const maintenance = fakeInteraction("birthdaymaintenance", guildId);
  await handleEventSchedulerInteraction(maintenance);
  const maintenanceButtons = maintenance.responses[0].payload.components.flatMap((row) => row.components);
  assert.deepEqual(maintenanceButtons.slice(0, 2).map((button) => button.data.label), ["Connect Welcome Pass Birthdays", "Connect One Welcome Pass Birthday"]);
  assert.ok(maintenanceButtons.some((button) => button.data.custom_id === "harmony-manager:community:birthdaysettingsmenu"));
  assertComponentLimits(settings.responses[0].payload.components);
  assertComponentLimits(maintenance.responses[0].payload.components);

  const weekly = fakeInteraction("birthdayweekly", guildId);
  await handleBirthdayManagerInteraction(weekly, "birthdayweekly");
  assert.equal(birthdayStore.getBirthdaySettings(guildId).weekly_enabled, 0);
  assert.match(weekly.responses[0].payload.content, /BIRTHDAY SETTINGS/);
  const monthly = fakeInteraction("birthdaymonthly", guildId);
  await handleBirthdayManagerInteraction(monthly, "birthdaymonthly");
  assert.equal(birthdayStore.getBirthdaySettings(guildId).monthly_recap_enabled, 0);
  const off = fakeInteraction("birthdayoff", guildId);
  await handleBirthdayManagerInteraction(off, "birthdayoff");
  assert.match(off.responses[0].payload.content, /Turn birthday scheduling off/);
  const confirm = fakeInteraction("birthdayoffconfirm", guildId);
  await handleBirthdayManagerInteraction(confirm, "birthdayoffconfirm");
  assert.equal(birthdayStore.getBirthdaySettings(guildId).enabled, 0);
});

test("Upcoming birthdays use member-friendly Welcome Pass wording", async () => {
  const guildId = `birthday-upcoming-${Date.now()}`;
  birthdayStore.upsertBirthdayProfile({ guildId, userId: "100004", birthdayMmdd: "10-20", birthdayName: "STAY", bias: "Han" });
  const interaction = fakeInteraction("birthdayupcoming", guildId);
  await handleBirthdayManagerInteraction(interaction, "birthdayupcoming");
  assert.match(interaction.responses[0].payload.embeds[0].data.footer.text, /Includes opted-in members and configured non-member birthdays/);
});

test("Birthday Manager content reports the existing system rather than a second data source", () => {
  const guildId = `birthday-content-${Date.now()}`;
  assert.match(birthdayManagerContent(guildId), /BIRTHDAY MANAGER/);
  assert.equal(birthdayManagerComponents().length, 2);
  assert.equal(birthdayManagerComponents().flatMap((row) => row.components).length, 4);
});

test("Birthday Manager sections route to their existing operations and provide a clear way back", async () => {
  const guildId = `birthday-nav-${Date.now()}`;
  const upcoming = fakeInteraction("birthdayupcoming", guildId);
  await handleBirthdayManagerInteraction(upcoming, "birthdayupcoming");
  assert.ok(upcoming.responses[0].payload.embeds?.length);
  assert.ok(upcoming.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdayhome"));

  const members = fakeInteraction("birthdaymembers", guildId);
  await handleEventSchedulerInteraction(members);
  const memberButtons = members.responses[0].payload.components.flatMap((row) => row.components);
  assert.deepEqual(memberButtons.slice(0, 4).map((button) => button.data.label), ["Manage Birthday", "Customize", "Clear Custom", "Preview"]);
  assert.ok(memberButtons.some((button) => button.data.custom_id === "harmony-manager:community:birthdayhome"));
  assert.ok(!memberButtons.some((button) => /Welcome Pass/.test(button.data.label)));
  assertComponentLimits(members.responses[0].payload.components);
  const manage = fakeInteraction("birthdayadd", guildId);
  await handleBirthdayManagerInteraction(manage, "birthdayadd");
  assert.ok(manage.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdaymembers"));
  const memberBack = fakeInteraction("birthdaymembers", guildId);
  await handleEventSchedulerInteraction(memberBack);
  assert.ok(memberBack.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.label === "Manage Birthday"));

  const nonmember = fakeInteraction("birthdaynonmember", guildId);
  await handleEventSchedulerInteraction(nonmember);
  assert.ok(nonmember.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdayhome"));
  assertComponentLimits(nonmember.responses[0].payload.components);
  const settings = fakeInteraction("birthdaysettingsmenu", guildId);
  await handleEventSchedulerInteraction(settings);
  assert.ok(settings.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.custom_id === "harmony-manager:community:birthdayhome"));
  const home = fakeInteraction("birthdayhome", guildId);
  await handleEventSchedulerInteraction(home);
  assert.deepEqual(home.responses[0].payload.components.flatMap((row) => row.components).map((button) => button.data.label), [
    "Upcoming Birthdays", "Member Birthdays", "Stray Kids / Non-Member Birthdays", "Birthday Settings",
  ]);
});

test("non-member birthdays have a separate admin flow and do not replace the Discord member picker", async () => {
  const guildId = `birthday-nonmember-ui-${Date.now()}`;
  const components = birthdayManagerComponents().flatMap((row) => row.components);
  assert.ok(components.some((button) => button.data.label === "Stray Kids / Non-Member Birthdays"));

  const denied = fakeInteraction("birthdaynonmember", guildId, false);
  await handleBirthdayManagerInteraction(denied, "birthdaynonmember");
  assert.match(denied.responses[0].payload.content, /Only server administrators/);
  assert.equal(denied.responses[0].payload.flags, 64);

  const open = fakeInteraction("birthdaynonmember", guildId);
  await handleBirthdayManagerInteraction(open, "birthdaynonmember");
  assert.match(open.responses[0].payload.content, /not Discord server members/);
  const add = fakeInteraction("birthdaynonmemberadd", guildId);
  await handleBirthdayManagerInteraction(add, "birthdaynonmemberadd");
  assert.equal(add.modal.data.title, "Add non-member birthday");
  assert.equal(add.modal.toJSON().components[2].components[0].value, "Asia/Seoul");
  assert.equal(add.modal.toJSON().components[3].components[0].style, 2);

  const submit = fakeInteraction("birthdaynonmemberaddmodal", guildId, true, {
    name: "Lee Know", birthday: "10-25", timezone: "Asia/Seoul", message: "Custom Lee Know note.\n\nSecond paragraph.",
  }, { kind: "modal" });
  await handleBirthdayManagerInteraction(submit, "birthdaynonmemberaddmodal");
  const saved = birthdayStore.listNonDiscordBirthdayProfiles(guildId);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].birthday_name, "Lee Know");
  assert.equal(saved[0].birthday_mmdd, "10-25");
  assert.equal(saved[0].timezone, "Asia/Seoul");
  assert.equal(saved[0].user_id, null);
  assert.equal(saved[0].custom_message, "Custom Lee Know note.\n\nSecond paragraph.");

  const memberFlow = fakeInteraction("birthdayadd", guildId);
  await handleBirthdayManagerInteraction(memberFlow, "birthdayadd");
  assert.equal(memberFlow.responses[0].payload.components[0].components[0].data.type, 5);
});

test("non-member birthdays can be edited and explicitly removed from their scoped admin list", async () => {
  const guildId = `birthday-nonmember-manage-${Date.now()}`;
  const id = birthdayStore.upsertNonDiscordBirthdayProfile({ guildId, birthdayName: "Lee Know", birthdayMmdd: "10-25", timezone: "Asia/Seoul" });
  const editButton = fakeInteraction("birthdaynonmemberedit", guildId, true, {}, { customId: `harmony-manager:community:birthdaynonmemberedit:${id}` });
  await handleBirthdayManagerInteraction(editButton, "birthdaynonmemberedit");
  assert.equal(editButton.modal.toJSON().components[0].components[0].value, "Lee Know");

  const edit = fakeInteraction("birthdaynonmembereditmodal", guildId, true, {
    name: "Lee Know", birthday: "10-25", timezone: "Asia/Seoul",
  }, { kind: "modal", customId: `harmony-manager:community:birthdaynonmembereditmodal:${id}` });
  await handleBirthdayManagerInteraction(edit, "birthdaynonmembereditmodal");
  assert.equal(birthdayStore.getNonDiscordBirthdayProfile(guildId, id).birthday_mmdd, "10-25");

  const messageButton = fakeInteraction("birthdaynonmembermessage", guildId, true, {}, { customId: `harmony-manager:community:birthdaynonmembermessage:${id}` });
  await handleBirthdayManagerInteraction(messageButton, "birthdaynonmembermessage");
  assert.equal(messageButton.modal.toJSON().components[0].components[0].style, 2);
  const messageEdit = fakeInteraction("birthdaynonmembermessagemodal", guildId, true, { message: "Edited multi-paragraph note.\n\nSecond part." }, { kind: "modal", customId: `harmony-manager:community:birthdaynonmembermessagemodal:${id}` });
  await handleBirthdayManagerInteraction(messageEdit, "birthdaynonmembermessagemodal");
  assert.equal(birthdayStore.getNonDiscordBirthdayProfile(guildId, id).custom_message, "Edited multi-paragraph note.\n\nSecond part.");

  const remove = fakeInteraction("birthdaynonmemberdeleteconfirm", guildId, true, {}, { customId: `harmony-manager:community:birthdaynonmemberdeleteconfirm:${id}` });
  await handleBirthdayManagerInteraction(remove, "birthdaynonmemberdeleteconfirm");
  assert.equal(birthdayStore.getNonDiscordBirthdayProfile(guildId, id), null);
});

test("birthday previews replace legacy Discord IDs with the member display name", async () => {
  const guildId = `birthday-legacy-id-${Date.now()}`;
  const memberId = "123456789012345678";
  birthdayStore.upsertBirthdayProfile({ guildId, userId: memberId, birthdayMmdd: "11-14", birthdayName: memberId, bias: "Hyunjin" });
  const preview = fakeInteraction("birthdaymember", guildId, true, {}, {
    kind: "user",
    values: [memberId],
    customId: "harmony-manager:community:birthdaymember:preview",
    members: new Map([[memberId, { displayName: "Alex" }]]),
  });
  await handleEventSchedulerInteraction(preview);
  const embed = preview.responses[0].payload.embeds[0].data;
  assert.equal(embed.title, "🎂 Happy Birthday, Alex!");
  assert.match(embed.description, new RegExp(`<@${memberId}>`));
});

test("Send Now previews and reposts a birthday already announced, once per confirmation", async () => {
  const guildId = `birthday-repost-${Date.now()}`;
  const memberId = "123456789012345678";
  const now = new Date();
  const birthdayMmdd = now.toISOString().slice(5, 10);
  const originalRoleExpiry = new Date(now.getTime() + 3_600_000).toISOString();
  birthdayStore.saveBirthdaySettings({
    guildId, channelId: "birthday-channel", roleId: "birthday-role",
    timezone: "UTC", announcementHour: 9, weeklyDay: 0,
  });
  birthdayStore.upsertBirthdayProfile({ guildId, userId: memberId, birthdayMmdd, birthdayName: "Alex", bias: "Hyunjin" });
  birthdayStore.setBirthdayCustomization(guildId, memberId, {
    customMessage: "Drop your favorite Hyunjin moment!",
    customImageUrl: "https://example.com/birthday.png",
  });
  const profile = birthdayStore.getBirthdayProfile(guildId, memberId);
  birthdayStore.markBirthdayAnnounced(profile.id, now.getUTCFullYear(), originalRoleExpiry);

  const sent = [];
  const channel = {
    isTextBased: () => true,
    send: async (payload) => {
      sent.push(payload);
      return { channelId: "birthday-channel", url: "https://discord.com/channels/server/channel/message" };
    },
  };
  const guild = {
    id: guildId,
    channels: { cache: new Map([["birthday-channel", channel]]) },
    members: { fetch: async () => ({ id: memberId, displayName: "Alex" }) },
  };
  const open = fakeInteraction("birthdaysend", guildId);
  await handleEventSchedulerInteraction(open);
  const pickerId = open.responses[0].payload.components[0].components[0].data.custom_id;
  const selected = fakeInteraction("birthdaymember", guildId, true, {}, {
    id: "100001", kind: "user", values: [memberId], customId: pickerId,
  });
  await handleEventSchedulerInteraction(selected);
  const preview = selected.responses[0].payload;
  assert.match(preview.content, /pings @everyone/);
  assert.deepEqual(preview.allowedMentions.parse, []);
  assert.equal(sent.length, 0);

  const confirm = preview.components[0].components[0];
  assert.equal(confirm.data.label, "Send Now");
  const unauthorized = fakeInteraction("birthdaysendconfirm", guildId, false, {}, { customId: confirm.data.custom_id, guild });
  await handleEventSchedulerInteraction(unauthorized);
  assert.equal(sent.length, 0);

  const click = () => fakeInteraction("birthdaysendconfirm", guildId, true, {}, { customId: confirm.data.custom_id, guild });
  const first = click();
  await Promise.all([handleEventSchedulerInteraction(first), handleEventSchedulerInteraction(click())]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: ["everyone"], users: [memberId] });
  assert.match(sent[0].embeds[0].data.description, /Drop your favorite Hyunjin moment/);
  assert.equal(sent[0].embeds[0].data.image.url, "https://example.com/birthday.png");
  assert.match(first.responses.at(-1).payload.content, /View announcement/);
  assert.equal(birthdayStore.getBirthdayProfile(guildId, memberId).role_remove_at, originalRoleExpiry);
  assert.equal(birthdayStore.listBirthdayHistory(guildId, "2000-01-01", "2100-01-01").length, 1);
});

test("saved birthday removal includes former members, requires confirmation, and updates calendars", async () => {
  const guildId = `birthday-removal-${Date.now()}`;
  birthdayStore.upsertBirthdayProfile({ guildId, userId: "departed-emmy", birthdayMmdd: "12-10", birthdayName: "Emi", biases: ["Han"] });
  birthdayStore.setBirthdayCustomization(guildId, "departed-emmy", { customMessage: "Birthday note", customImageUrl: "https://example.com/image.png" });
  const profile = birthdayStore.getBirthdayProfile(guildId, "departed-emmy");
  birthdayStore.markBirthdayAnnounced(profile.id, 2026, "2026-12-11T00:00:00.000Z");
  const { youtifulBirthdayEvents } = require("../src/services/eventSchedulerService");
  assert.equal(youtifulBirthdayEvents(guildId, "2026-12").length, 1);
  const members = fakeInteraction("birthdaymembers", guildId);
  await handleEventSchedulerInteraction(members);
  assert.ok(members.responses[0].payload.components.flatMap((row) => row.components).some((button) => button.data.label === "Remove Birthday"));
  const open = fakeInteraction("birthdayremove", guildId);
  await handleEventSchedulerInteraction(open);
  const selector = open.responses[0].payload.components[0].components[0].toJSON();
  assert.equal(selector.type, 3);
  assert.match(selector.options[0].label, /Emi/);
  assert.equal(selector.options[0].value, String(profile.id));
  const selected = fakeInteraction("birthdayremoveselect", guildId, true, {}, { kind: "string", values: [String(profile.id)] });
  await handleEventSchedulerInteraction(selected);
  assert.match(selected.responses[0].payload.content, /Remove the saved birthday/);
  assert.equal(birthdayStore.listBirthdayProfiles(guildId).length, 1);
  const confirmId = selected.responses[0].payload.components[0].components[0].data.custom_id;
  const unauthorized = fakeInteraction("birthdayremoveconfirm", guildId, false, {}, { customId: confirmId });
  await handleEventSchedulerInteraction(unauthorized);
  assert.equal(birthdayStore.listBirthdayProfiles(guildId).length, 1);
  const wrongGuild = fakeInteraction("birthdayremoveconfirm", `${guildId}-other`, true, {}, { customId: confirmId });
  await handleEventSchedulerInteraction(wrongGuild);
  assert.equal(birthdayStore.listBirthdayProfiles(guildId).length, 1);
  const confirm = fakeInteraction("birthdayremoveconfirm", guildId, true, {}, { customId: confirmId });
  await handleEventSchedulerInteraction(confirm);
  assert.match(confirm.responses[0].payload.content, /Birthday removed/);
  const removed = birthdayStore.getBirthdayProfile(guildId, "departed-emmy");
  assert.equal(removed.celebration_enabled, 0);
  assert.equal(removed.birthday_mmdd, null);
  assert.equal(removed.custom_message, null);
  assert.deepEqual(JSON.parse(removed.biases_json), ["Han"]);
  assert.ok(new Date(removed.role_remove_at) <= new Date());
  assert.equal(birthdayStore.listBirthdayProfiles(guildId).length, 0);
  assert.equal(youtifulBirthdayEvents(guildId, "2026-12").length, 0);
  assert.equal(birthdayStore.listBirthdayHistory(guildId, "2000-01-01", "2100-01-01").length, 1);
  const retry = fakeInteraction("birthdayremoveconfirm", guildId, true, {}, { customId: confirmId });
  await handleEventSchedulerInteraction(retry);
  assert.match(retry.responses[0].payload.content, /already been removed/);
  const empty = fakeInteraction("birthdayremove", guildId);
  await handleEventSchedulerInteraction(empty);
  assert.match(empty.responses[0].payload.content, /no saved member birthdays/);
});

test("birthday removal paginates saved records and excludes non-member celebrations", async () => {
  const guildId = `birthday-removal-pages-${Date.now()}`;
  for (let i = 0; i < 26; i += 1) birthdayStore.upsertBirthdayProfile({ guildId, userId: `member-${i}`, birthdayMmdd: "12-10", birthdayName: `STAY ${i}`, bias: "Han" });
  const nonMemberId = birthdayStore.upsertNonDiscordBirthdayProfile({ guildId, birthdayName: "Stray Kids birthday", birthdayMmdd: "12-10", timezone: "Asia/Seoul" });
  const open = fakeInteraction("birthdayremove", guildId);
  await handleEventSchedulerInteraction(open);
  assert.equal(open.responses[0].payload.components[0].components[0].toJSON().options.length, 25);
  assertComponentLimits(open.responses[0].payload.components);
  const next = fakeInteraction("birthdayremove", guildId, true, {}, { customId: "harmony-manager:community:birthdayremove:1" });
  await handleEventSchedulerInteraction(next);
  assert.equal(next.responses[0].payload.components[0].components[0].toJSON().options.length, 1);
  assert.equal(birthdayStore.removeMemberBirthday(guildId, nonMemberId), false);
  assert.equal(birthdayStore.listNonDiscordBirthdayProfiles(guildId).length, 1);
});

test("removing a birthday cancels a send waiting on Discord member lookup", async () => {
  const guildId = `birthday-removal-send-${Date.now()}`;
  const memberId = "removed-during-send";
  birthdayStore.saveBirthdaySettings({ guildId, channelId: "birthday-channel", roleId: null, timezone: "UTC", announcementHour: 9, weeklyDay: 0 });
  birthdayStore.upsertBirthdayProfile({ guildId, userId: memberId, birthdayMmdd: "12-10", birthdayName: "Emi", bias: "Han" });
  const profile = birthdayStore.getBirthdayProfile(guildId, memberId);
  let sends = 0;
  const channel = { isTextBased: () => true, send: async () => { sends += 1; } };
  const guild = {
    id: guildId,
    channels: { cache: new Map([["birthday-channel", channel]]) },
    members: { fetch: async () => {
      birthdayStore.removeMemberBirthday(guildId, profile.id);
      return { id: memberId, displayName: "Emi" };
    } },
  };
  const { sendMemberBirthdayNow } = require("../src/services/birthdayService");
  await assert.rejects(sendMemberBirthdayNow(guild, memberId, "birthday-channel"), /birthday was removed/);
  assert.equal(sends, 0);
});
