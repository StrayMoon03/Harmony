const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelType,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const birthdayStore = require("../stores/birthdayStore");
const { matchAllImportedBirthdays, matchOneImportedBirthday } = require("./birthdayMatchingService");
const { normalizeBiases, BIASES } = require("./birthdayPresets");
const { syncMemberBiasRoles } = require("./welcomePassBiasRoleService");
const {
  validTimezone,
  validMmdd,
  formatMmdd,
  upcomingProfiles,
  buildBirthdayEmbed,
  savedBirthdayName,
  sendMemberBirthdayNow,
} = require("./birthdayService");
const { YOUTIFUL_TIMEZONE_OPTIONS } = require("../data/youtifulTimezones");

const managerSessions = new Map();
const birthdaySendPreviews = new Map();
const ANNOUNCEMENT_HOURS = [
  [0, "12:00 AM"], [1, "1:00 AM"], [2, "2:00 AM"], [3, "3:00 AM"], [4, "4:00 AM"],
  [5, "5:00 AM"], [6, "6:00 AM"], [7, "7:00 AM"], [8, "8:00 AM"], [9, "9:00 AM"],
  [10, "10:00 AM"], [11, "11:00 AM"], [12, "12:00 PM"], [13, "1:00 PM"], [14, "2:00 PM"],
  [15, "3:00 PM"], [16, "4:00 PM"], [17, "5:00 PM"], [18, "6:00 PM"], [19, "7:00 PM"],
  [20, "8:00 PM"], [21, "9:00 PM"], [22, "10:00 PM"], [23, "11:00 PM"],
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function isBirthdayAdmin(interaction) {
  return Boolean(
    interaction.memberPermissions?.has?.("ManageGuild") ||
    interaction.memberPermissions?.has?.("Administrator")
  );
}

function sessionKey(interaction) {
  return `${interaction.guildId}:${interaction.user?.id || "unknown"}`;
}

function getSession(interaction) {
  return managerSessions.get(sessionKey(interaction)) || {};
}

function saveSession(interaction, changes) {
  const next = { ...getSession(interaction), ...changes };
  managerSessions.set(sessionKey(interaction), next);
  return next;
}

function clearSession(interaction) {
  managerSessions.delete(sessionKey(interaction));
}

function memberSelect(customId, placeholder = "Choose a member") {
  return [new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).setMinValues(1).setMaxValues(1),
  )];
}

function biasSelect(customId, selected = []) {
  const selectedValues = normalizeBiases(selected);
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder("Choose one or more biases")
      .setMinValues(1).setMaxValues(BIASES.length)
      .addOptions(BIASES.map((bias) => ({ label: bias, value: bias, default: selectedValues.includes(bias) }))),
  );
}

function timezoneSelect(customId, selected) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder("Choose a time zone").addOptions(
      YOUTIFUL_TIMEZONE_OPTIONS.filter((option) => option.value !== "none").map((option) => ({ ...option, default: option.value === selected })),
    ),
  );
}

function hourSelect(customId, selected) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder("Choose an announcement time").addOptions(
      ANNOUNCEMENT_HOURS.map(([value, label]) => ({ label, value: String(value), default: Number(selected) === value })),
    ),
  );
}

function weekdaySelect(customId, selected) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder("Choose a weekly reminder day").addOptions(
      WEEKDAYS.map((label, value) => ({ label, value: String(value), default: Number(selected) === value })),
    ),
  );
}

function timezoneLabel(value) {
  return YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.value === value)?.label || value || "Not set";
}

function hourLabel(value) {
  const found = ANNOUNCEMENT_HOURS.find(([hour]) => Number(hour) === Number(value));
  return found ? found[1] : "Not set";
}

function settingsChannelRoleComponents(settings = {}) {
  return [
    new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
      .setCustomId("harmony-manager:community:birthdaysettingschannel")
      .setPlaceholder("Choose the announcement channel")
      .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setMinValues(1).setMaxValues(1)),
    new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder()
      .setCustomId("harmony-manager:community:birthdaysettingsrole")
      .setPlaceholder("Choose the birthday role")
      .setMinValues(1).setMaxValues(1)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingsstep2").setLabel("Continue to time settings").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingsmenu").setLabel("Cancel").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function settingsLines(settings) {
  if (!settings) return ["Status: **Off / not configured**", "Use **Settings** to connect the existing birthday scheduler."];
  return [
    `Status: **${settings.enabled ? "On" : "Off"}**`,
    `Announcement channel: ${settings.channel_id ? `<#${settings.channel_id}>` : "Not set"}`,
    `Birthday role: ${settings.role_id ? `<@&${settings.role_id}>` : "Not set"}`,
    `Time zone: **${timezoneLabel(settings.timezone)}**`,
    `Discord-member birthday announcement time: **${hourLabel(settings.announcement_hour)}**`,
    "Non-member birthdays announce at 12:00 AM in each profile's configured IANA time zone.",
    `Weekly reminder: **${settings.weekly_enabled ? "On" : "Off"}**`,
    `Monthly recap: **${settings.monthly_recap_enabled ? "On" : "Off"}**`,
  ];
}

function birthdayManagerContent(guildId) {
  return [
    "🎂 **BIRTHDAY MANAGER**",
    "",
    "Choose what you want to manage.",
  ].join("\n");
}

function birthdayManagerComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayupcoming").setLabel("Upcoming Birthdays").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaymembers").setLabel("Member Birthdays").setStyle(ButtonStyle.Success),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaynonmember").setLabel("Stray Kids / Non-Member Birthdays").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingsmenu").setLabel("Birthday Settings").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function birthdayBackRow(backAction = "birthdayhome", backLabel = "Birthday Manager Home") {
  const buttons = [new ButtonBuilder()
    .setCustomId(`harmony-manager:community:${backAction}`)
    .setLabel(backLabel)
    .setStyle(ButtonStyle.Secondary)];
  if (backAction !== "birthdayhome") buttons.push(new ButtonBuilder()
    .setCustomId("harmony-manager:community:birthdayhome")
    .setLabel("Birthday Manager Home")
    .setStyle(ButtonStyle.Secondary));
  return [new ActionRowBuilder().addComponents(...buttons)];
}

function birthdaySettingsContent(guildId) {
  return ["🎂 **BIRTHDAY SETTINGS**", "", ...settingsLines(birthdayStore.getBirthdaySettings(guildId))].join("\n");
}

function birthdaySettingsComponents(settings = {}) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaystatus").setLabel("View Status").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettings").setLabel("Setup / Change Settings").setStyle(ButtonStyle.Primary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayweekly").setLabel(settings.weekly_enabled ? "Turn Weekly Reminder Off" : "Turn Weekly Reminder On").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaymonthly").setLabel(settings.monthly_recap_enabled ? "Turn Monthly Recap Off" : "Turn Monthly Recap On").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaymaintenance").setLabel("Welcome Pass Matching / Maintenance").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayoff").setLabel("Turn Birthday System Off").setStyle(ButtonStyle.Danger),
    ),
    ...birthdayBackRow(),
  ];
}

function birthdayMemberComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayadd").setLabel("Manage Birthday").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaycustomize").setLabel("Customize").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayclear").setLabel("Clear Custom").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaypreview").setLabel("Preview").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaybiasmanage").setLabel("Manage Member Bias").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysend").setLabel("Send Now").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayremove").setLabel("Remove Birthday").setStyle(ButtonStyle.Danger),
    ),
    ...birthdayBackRow(),
  ];
}

function memberBiasPrompt(mode, memberId, selected) {
  const isBirthday = mode === "add";
  const nextLabel = isBirthday ? "Continue to Birthday Details" : "Save Bias";
  return {
    content: [
      isBirthday ? "Choose one or more biases for the birthday announcement." : `Choose the saved bias line for <@${memberId}>. This setting is independent of birthday opt-in.`,
      "OT8 represents all eight members. Select Still deciding on its own.",
    ].join(" "),
    components: [
      biasSelect(`harmony-manager:community:birthdaybias:${mode}:${memberId}`, selected),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`harmony-manager:community:birthdaybiascontinue:${mode}:${memberId}`)
          .setLabel(nextLabel)
          .setStyle(ButtonStyle.Primary)
          .setDisabled(!selected.length),
      ),
      ...birthdayBackRow("birthdaymembers", "Back to Member Birthdays"),
    ],
    embeds: [],
  };
}

function memberBirthdayRemovalPrompt(guildId, requestedPage = 0) {
  const profiles = birthdayStore.listBirthdayProfiles(guildId)
    .filter((profile) => profile.user_id || profile.welcome_pass_code);
  const lastPage = Math.max(0, Math.ceil(profiles.length / 25) - 1);
  const page = Number.isSafeInteger(requestedPage) ? Math.max(0, Math.min(requestedPage, lastPage)) : 0;
  const rows = [];
  if (profiles.length) rows.push(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("harmony-manager:community:birthdayremoveselect")
      .setPlaceholder("Choose a saved birthday to remove")
      .addOptions(profiles.slice(page * 25, (page + 1) * 25).map((profile) => ({
        label: `${profile.birthday_name || profile.discord_username || "Birthday STAY"} — ${formatMmdd(profile.birthday_mmdd)}`.slice(0, 100),
        description: (profile.discord_username || (profile.user_id ? `Discord account ${profile.user_id}` : "Welcome Pass birthday")).slice(0, 100),
        value: String(profile.id),
      }))),
  ));
  if (lastPage) rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`harmony-manager:community:birthdayremove:${page - 1}`).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`harmony-manager:community:birthdayremove:${page + 1}`).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page === lastPage),
  ));
  return {
    content: profiles.length
      ? `Choose a saved birthday. This includes people who have left the server. Page ${page + 1} of ${lastPage + 1}.`
      : "There are no saved member birthdays to remove.",
    components: [...rows, ...birthdayBackRow("birthdaymembers", "Back to Member Birthdays")],
    embeds: [],
    allowedMentions: { parse: [] },
  };
}

function birthdayMaintenanceComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaymatchall").setLabel("Connect Welcome Pass Birthdays").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaymatchmember").setLabel("Connect One Welcome Pass Birthday").setStyle(ButtonStyle.Secondary),
    ),
    ...birthdayBackRow("birthdaysettingsmenu", "Back to Birthday Settings"),
  ];
}

function nonMemberBirthdayComponents(profiles = []) {
  const rows = [];
  if (profiles.length) {
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("harmony-manager:community:birthdaynonmemberselect")
        .setPlaceholder("Choose a non-member birthday to manage")
        .addOptions(profiles.slice(0, 25).map((profile) => ({
          label: `${profile.birthday_name} — ${profile.birthday_mmdd}`.slice(0, 100),
          value: String(profile.id),
        }))),
    ));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("harmony-manager:community:birthdaynonmemberadd").setLabel("Add Birthday").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("harmony-manager:community:birthdayhome").setLabel("Birthday Manager Home").setStyle(ButtonStyle.Secondary),
  ));
  return rows;
}

function nonMemberBirthdayModal(action, profile = {}) {
  const fields = [
    { id: "name", label: "Display name", required: true, maxLength: 80, value: profile.birthday_name },
    { id: "birthday", label: "Birthday (MM-DD)", required: true, maxLength: 5, value: profile.birthday_mmdd },
    { id: "timezone", label: "IANA time zone", required: true, maxLength: 100, value: profile.timezone || "Asia/Seoul" },
  ];
  if (!profile.id) fields.push({ id: "message", label: "Custom announcement message (optional)", paragraph: true, maxLength: 3500 });
  return textModal(`harmony-manager:community:${action}${profile.id ? `:${profile.id}` : ""}`, profile.id ? "Edit non-member birthday" : "Add non-member birthday", fields);
}

function nonMemberMessageModal(profile) {
  return textModal(`harmony-manager:community:birthdaynonmembermessagemodal:${profile.id}`, "Edit birthday message", [
    { id: "message", label: "Custom announcement message", paragraph: true, maxLength: 3500, value: profile.custom_message },
  ]);
}

function renderNonMemberBirthday(profile) {
  return [
    `**${profile.birthday_name}**`,
    `Birthday: **${formatMmdd(profile.birthday_mmdd)}** (${profile.birthday_mmdd})`,
    `Time zone: **${profile.timezone}**`,
    `Custom announcement message: **${profile.custom_message ? "Set" : "Default neutral message"}**`,
    "This annual birthday is not linked to a Discord member and does not receive a birthday role.",
  ].join("\n");
}

function textModal(customId, title, fields) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  modal.addComponents(fields.map((field) => {
    const input = new TextInputBuilder()
      .setCustomId(field.id)
      .setLabel(field.label)
      .setStyle(field.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(Boolean(field.required))
      .setMaxLength(field.maxLength || 1000);
    if (field.value) input.setValue(String(field.value).slice(0, field.maxLength || 1000));
    return new ActionRowBuilder().addComponents(input);
  }));
  return modal;
}

function profileEditModal(action, memberId, profile) {
  const isAdd = action === "birthdayadd";
  const fields = isAdd
    ? [
      { id: "birthday", label: "Birthday (MM-DD)", required: true, maxLength: 5, value: profile?.birthday_mmdd },
      { id: "name", label: "Announcement name (optional)", maxLength: 80, value: savedBirthdayName(profile) },
    ]
    : [
      { id: "message", label: "Custom birthday message (optional)", paragraph: true, maxLength: 1000, value: profile?.custom_message },
      { id: "image-url", label: "HTTPS image URL (optional)", maxLength: 500, value: profile?.custom_image_url },
    ];
  return textModal(`harmony-manager:community:${action}modal:${memberId}`, isAdd ? "Manage birthday" : "Customize birthday", fields);
}

function renderUpcoming(guildId) {
  const profiles = upcomingProfiles(guildId, 30);
  const description = profiles.length
    ? profiles.map((p) => `🎂 ${p.user_id ? `<@${p.user_id}>` : `**${p.birthday_name}**`} — ${formatMmdd(p.birthday_mmdd)}${p.daysAway === 0 ? " (today)" : ` (in ${p.daysAway} days)`}`).join("\n")
    : "No birthdays are coming up in the next 30 days.";
  return new EmbedBuilder().setColor(0xc084fc).setTitle("📅 Upcoming birthdays").setDescription(description).setFooter({ text: "Includes opted-in members and configured non-member birthdays." });
}

async function saveSettings(interaction, selected = {}) {
  const existing = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
  const channelId = selected.channelId || existing.channel_id;
  const roleId = selected.roleId || existing.role_id;
  const timezone = selected.timezone || existing.timezone || "America/New_York";
  const hour = Number(selected.announcementHour ?? existing.announcement_hour ?? 9);
  const weeklyDay = Number(selected.weeklyDay ?? existing.weekly_day ?? 0);
  const weekly = existing.weekly_enabled !== 0;
  const monthly = existing.monthly_recap_enabled !== 0;
  const channel = channelId ? await interaction.guild.channels.fetch(channelId).catch(() => null) : null;
  const role = roleId ? await interaction.guild.roles.fetch(roleId).catch(() => null) : null;
  if (!channel?.isTextBased?.() || !role || !validTimezone(timezone) || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(weeklyDay) || weeklyDay < 0 || weeklyDay > 6) {
    throw new Error("Choose a valid announcement channel, birthday role, time zone, announcement time, and reminder day.");
  }
  const me = interaction.guild.members.me;
  if (role.managed || role.id === interaction.guild.id || !me?.permissions?.has?.("ManageRoles") || role.position >= me.roles.highest.position) {
    throw new Error("Choose a regular birthday role below Harmony's highest role.");
  }
  birthdayStore.saveBirthdaySettings({ guildId: interaction.guildId, channelId, roleId, timezone, announcementHour: hour, weeklyDay, weeklyEnabled: weekly, monthlyRecapEnabled: monthly });
}

function settingsStep2Components(settings) {
  return [
    timezoneSelect("harmony-manager:community:birthdaysettingstimezone", settings.timezone || "America/New_York"),
    hourSelect("harmony-manager:community:birthdaysettingstime", settings.announcementHour ?? settings.announcement_hour ?? 9),
    weekdaySelect("harmony-manager:community:birthdaysettingsday", settings.weeklyDay ?? settings.weekly_day ?? 0),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingssave").setLabel("Save Birthday Settings").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingsmenu").setLabel("Cancel").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

function customParts(interaction) {
  return String(interaction.customId || "").split(":");
}

function selectedMemberId(interaction) {
  return String(interaction.values?.[0] || "");
}

function memberPrompt(action, text, backAction = "birthdaymembers", backLabel = "Back to Member Birthdays") {
  return {
    content: text,
    components: [...memberSelect(`harmony-manager:community:birthdaymember:${action}`), ...birthdayBackRow(backAction, backLabel)],
    embeds: [],
  };
}

async function handleBirthdayManagerInteraction(interaction, action) {
  if (!isBirthdayAdmin(interaction)) {
    await interaction.reply({ content: "Only server administrators can use Birthday Manager.", flags: 64 });
    return true;
  }
  if (action === "birthdayremove" && interaction.isButton?.()) {
    await interaction.update(memberBirthdayRemovalPrompt(interaction.guildId, Number(customParts(interaction)[3] || 0)));
    return true;
  }
  if (action === "birthdayremoveselect" && interaction.isStringSelectMenu?.()) {
    const profile = birthdayStore.listBirthdayProfiles(interaction.guildId)
      .find((item) => String(item.id) === selectedMemberId(interaction) && (item.user_id || item.welcome_pass_code));
    if (!profile) {
      await interaction.update(memberBirthdayRemovalPrompt(interaction.guildId));
      return true;
    }
    await interaction.update({
      content: `Remove the saved birthday for **${profile.birthday_name || profile.discord_username || "Birthday STAY"}** (${formatMmdd(profile.birthday_mmdd)})? It will be removed from future calendar views, upcoming birthday lists, and scheduled celebrations.`,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`harmony-manager:community:birthdayremoveconfirm:${profile.id}`).setLabel("Confirm Remove Birthday").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("harmony-manager:community:birthdayremove").setLabel("Cancel").setStyle(ButtonStyle.Secondary),
      )],
      embeds: [],
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === "birthdayremoveconfirm" && interaction.isButton?.()) {
    const removed = birthdayStore.removeMemberBirthday(interaction.guildId, customParts(interaction)[3]);
    await interaction.update({
      content: removed ? "Birthday removed. Reopen the calendar to see the updated schedule." : "That birthday has already been removed or is no longer available.",
      components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"),
      embeds: [],
    });
    return true;
  }
  if (action === "birthdays" && interaction.isButton?.()) {
    await interaction.reply({ content: birthdayManagerContent(interaction.guildId), components: birthdayManagerComponents(), flags: 64 });
    return true;
  }
  if (action === "birthdayhome" && (interaction.isButton?.() || interaction.isMessageComponent?.())) {
    await interaction.update({ content: birthdayManagerContent(interaction.guildId), components: birthdayManagerComponents(), embeds: [] });
    return true;
  }
  if (action === "birthdaystatus" && interaction.isButton?.()) {
    await interaction.update({ content: birthdaySettingsContent(interaction.guildId), components: birthdaySettingsComponents(birthdayStore.getBirthdaySettings(interaction.guildId) || {}) });
    return true;
  }
  if (action === "birthdaymembers" && interaction.isButton?.()) {
    await interaction.update({ content: "🎂 **MEMBER BIRTHDAYS**\n\nHarmony automatically uses each saved birthday name and bias for a birthday wish and an invitation to share pictures, clips, and moments. OT8, Still deciding, and an empty bias receive the general Stray Kids message.\n\nPreview an announcement anytime. Customize is an optional override.", components: birthdayMemberComponents(), embeds: [] });
    return true;
  }
  if (action === "birthdaysettingsmenu" && interaction.isButton?.()) {
    const settings = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
    await interaction.update({ content: birthdaySettingsContent(interaction.guildId), components: birthdaySettingsComponents(settings), embeds: [] });
    return true;
  }
  if (action === "birthdaymaintenance" && interaction.isButton?.()) {
    await interaction.update({ content: "🛠️ **WELCOME PASS MATCHING / MAINTENANCE**\n\nConnect birthday details from Welcome Pass to the right Discord members.", components: birthdayMaintenanceComponents(), embeds: [] });
    return true;
  }
  if (action === "birthdayupcoming" && interaction.isButton?.()) {
    await interaction.update({ content: "Here are birthdays in the next 30 days:", embeds: [renderUpcoming(interaction.guildId)], components: birthdayBackRow() });
    return true;
  }
  if (action === "birthdayadd" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("add", "Choose the Discord member whose birthday you want to manage."));
    return true;
  }
  if (action === "birthdaynonmember" && interaction.isButton?.()) {
    const profiles = birthdayStore.listNonDiscordBirthdayProfiles(interaction.guildId);
    await interaction.update({
      content: ["🎂 **NON-MEMBER BIRTHDAYS**", "Add recurring birthdays for people who are not Discord server members. Each birthday uses its own IANA time zone; no Discord account or birth year is stored.", profiles.length ? `\nSaved birthdays: **${profiles.length}**` : "\nNo non-member birthdays are configured yet."].join("\n"),
      components: nonMemberBirthdayComponents(profiles), embeds: [],
    });
    return true;
  }
  if (action === "birthdaynonmemberadd" && interaction.isButton?.()) {
    await interaction.showModal(nonMemberBirthdayModal("birthdaynonmemberaddmodal"));
    return true;
  }
  if (action === "birthdaynonmemberaddmodal" && interaction.isModalSubmit?.()) {
    const name = interaction.fields.getTextInputValue("name").trim();
    const birthday = interaction.fields.getTextInputValue("birthday").trim();
    const timezone = interaction.fields.getTextInputValue("timezone").trim();
    const message = interaction.fields.getTextInputValue("message").trim();
    if (!name || name.length > 80 || !validMmdd(birthday) || !validTimezone(timezone) || message.length > 3500) {
      await interaction.reply({ content: "Enter a display name, a valid MM-DD birthday, and a valid IANA time zone such as Asia/Seoul.", flags: 64 });
      return true;
    }
    birthdayStore.upsertNonDiscordBirthdayProfile({ guildId: interaction.guildId, birthdayName: name, birthdayMmdd: birthday, timezone, customMessage: message });
    await interaction.reply({ content: `Saved **${name}** as an annual birthday on **${formatMmdd(birthday)}** in **${timezone}**.`, components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), flags: 64 });
    return true;
  }
  if (action === "birthdaynonmemberselect" && interaction.isStringSelectMenu?.()) {
    const profile = birthdayStore.getNonDiscordBirthdayProfile(interaction.guildId, interaction.values?.[0]);
    if (!profile) {
      await interaction.update({ content: "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), embeds: [] });
      return true;
    }
    await interaction.update({ content: renderNonMemberBirthday(profile), components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`harmony-manager:community:birthdaynonmemberedit:${profile.id}`).setLabel("Edit").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`harmony-manager:community:birthdaynonmembermessage:${profile.id}`).setLabel("Edit Message").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`harmony-manager:community:birthdaynonmemberdelete:${profile.id}`).setLabel("Remove").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("harmony-manager:community:birthdaynonmember").setLabel("Back").setStyle(ButtonStyle.Secondary),
      ),
    ], embeds: [] });
    return true;
  }
  if (action === "birthdaynonmemberedit" && interaction.isButton?.()) {
    const profileId = customParts(interaction)[3];
    const profile = birthdayStore.getNonDiscordBirthdayProfile(interaction.guildId, profileId);
    if (!profile) {
      await interaction.update({ content: "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), embeds: [] });
      return true;
    }
    await interaction.showModal(nonMemberBirthdayModal("birthdaynonmembereditmodal", profile));
    return true;
  }
  if (action === "birthdaynonmembermessage" && interaction.isButton?.()) {
    const profileId = customParts(interaction)[3];
    const profile = birthdayStore.getNonDiscordBirthdayProfile(interaction.guildId, profileId);
    if (!profile) {
      await interaction.update({ content: "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), embeds: [] });
      return true;
    }
    await interaction.showModal(nonMemberMessageModal(profile));
    return true;
  }
  if (action === "birthdaynonmembermessagemodal" && interaction.isModalSubmit?.()) {
    const profileId = customParts(interaction)[3];
    const message = interaction.fields.getTextInputValue("message").trim();
    if (message.length > 3500) {
      await interaction.reply({ content: "Keep the custom announcement message to 3,500 characters or fewer.", flags: 64 });
      return true;
    }
    const updated = birthdayStore.updateNonDiscordBirthdayMessage(interaction.guildId, profileId, message);
    await interaction.reply({ content: updated ? (message ? "Saved the custom birthday announcement message." : "Cleared the custom message. Harmony will use the neutral default.") : "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), flags: 64 });
    return true;
  }
  if (action === "birthdaynonmembereditmodal" && interaction.isModalSubmit?.()) {
    const profileId = customParts(interaction)[3];
    const name = interaction.fields.getTextInputValue("name").trim();
    const birthday = interaction.fields.getTextInputValue("birthday").trim();
    const timezone = interaction.fields.getTextInputValue("timezone").trim();
    if (!profileId || !name || name.length > 80 || !validMmdd(birthday) || !validTimezone(timezone)) {
      await interaction.reply({ content: "Enter a display name, a valid MM-DD birthday, and a valid IANA time zone such as Asia/Seoul.", flags: 64 });
      return true;
    }
    const updated = birthdayStore.updateNonDiscordBirthdayProfile(interaction.guildId, profileId, { birthdayName: name, birthdayMmdd: birthday, timezone });
    await interaction.reply({ content: updated ? `Updated **${name}** to **${formatMmdd(birthday)}** in **${timezone}**.` : "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), flags: 64 });
    return true;
  }
  if (action === "birthdaynonmemberdelete" && interaction.isButton?.()) {
    const profileId = customParts(interaction)[3];
    const profile = birthdayStore.getNonDiscordBirthdayProfile(interaction.guildId, profileId);
    if (!profile) {
      await interaction.update({ content: "That non-member birthday is no longer available.", components: birthdayBackRow("birthdaynonmember", "Back to Non-Member Birthdays"), embeds: [] });
      return true;
    }
    await interaction.update({ content: `Remove the recurring birthday for **${profile.birthday_name}**? Past announcement history will remain.`, components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`harmony-manager:community:birthdaynonmemberdeleteconfirm:${profile.id}`).setLabel("Confirm Remove").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`harmony-manager:community:birthdaynonmemberedit:${profile.id}`).setLabel("Keep / Edit").setStyle(ButtonStyle.Secondary),
    )], embeds: [] });
    return true;
  }
  if (action === "birthdaynonmemberdeleteconfirm" && interaction.isButton?.()) {
    const profileId = customParts(interaction)[3];
    const removed = birthdayStore.deleteNonDiscordBirthdayProfile(interaction.guildId, profileId);
    const profiles = birthdayStore.listNonDiscordBirthdayProfiles(interaction.guildId);
    await interaction.update({ content: removed ? "Non-member birthday removed. Past announcement history remains." : "That non-member birthday is no longer available.", components: nonMemberBirthdayComponents(profiles), embeds: [] });
    return true;
  }
  if (action === "birthdaycustomize" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("customize", "Choose the Discord member whose birthday message you want to customize."));
    return true;
  }
  if (action === "birthdayclear" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("clear", "Choose the member whose custom birthday message should be cleared."));
    return true;
  }
  if (action === "birthdaypreview" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("preview", "Choose a member to preview their birthday announcement."));
    return true;
  }
  if (action === "birthdaybiasmanage" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("biasmanage", "Choose the Discord member whose saved bias line you want to view or change."));
    return true;
  }
  if (action === "birthdaysend" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("preview", "Choose the member whose birthday announcement you want to send."));
    return true;
  }
  if (action === "birthdaysendconfirm" && interaction.isButton?.()) {
    const [, , , memberId, previewId] = customParts(interaction);
    const key = sessionKey(interaction);
    const preview = birthdaySendPreviews.get(key);
    if (!preview || preview.memberId !== memberId || preview.id !== previewId) {
      await interaction.reply({ content: "Open a new birthday preview to send an announcement.", flags: 64 });
      return true;
    }
    birthdaySendPreviews.delete(key);
    await interaction.deferUpdate();

    let message;
    try {
      message = await sendMemberBirthdayNow(interaction.guild, memberId, preview.channelId);
    } catch (error) {
      console.error("Manual birthday announcement failed:", error);
      await interaction.editReply({
        content: `Harmony couldn’t send the announcement. ${error.message}`,
        embeds: [],
        components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"),
      });
      return true;
    }

    await interaction.editReply({
      content: `Sent the birthday announcement for <@${memberId}> in <#${message.channelId}>. [View announcement](${message.url})`,
      embeds: [],
      components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"),
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === "birthdaymember" && interaction.isUserSelectMenu?.()) {
    const [, , , mode] = customParts(interaction);
    const memberId = selectedMemberId(interaction);
    if (!memberId || !["add", "customize", "clear", "preview", "matchmember", "biasmanage"].includes(mode)) return true;
    if (mode === "matchmember") {
      saveSession(interaction, { memberId });
      await interaction.showModal(textModal(`harmony-manager:community:birthdaymatchmembermodal:${memberId}`, "Connect Welcome Pass birthday", [
        { id: "imported-name", label: "Welcome Pass name or code", required: true, maxLength: 100 },
      ]));
      return true;
    }
    if (mode === "clear" || mode === "preview") {
      const profile = birthdayStore.getBirthdayProfile(interaction.guildId, memberId);
      if (!profile) {
        await interaction.update({ content: "That member does not have a birthday profile yet.", components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"), embeds: [] });
        return true;
      }
      if (mode === "clear") {
        birthdayStore.clearBirthdayCustomization(interaction.guildId, memberId);
        await interaction.update({ content: "That member will use Harmony's rotating birthday messages again.", components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"), embeds: [] });
      } else {
        const displayName = interaction.members?.get(memberId)?.displayName || interaction.users?.get(memberId)?.displayName;
        const settings = birthdayStore.getBirthdaySettings(interaction.guildId);
        const components = birthdayBackRow("birthdaymembers", "Back to Member Birthdays");
        const canSend = Boolean(settings?.enabled && settings.channel_id && profile.celebration_enabled && validMmdd(profile.birthday_mmdd));
        let content = `Preview for <@${memberId}>:`;
        birthdaySendPreviews.delete(sessionKey(interaction));
        if (canSend) {
          birthdaySendPreviews.set(sessionKey(interaction), { id: interaction.id, memberId, channelId: settings.channel_id });
          content += ` Send Now posts to <#${settings.channel_id}> and pings @everyone, even if Harmony already posted this birthday.`;
          components.unshift(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`harmony-manager:community:birthdaysendconfirm:${memberId}:${interaction.id}`)
              .setLabel("Send Now")
              .setStyle(ButtonStyle.Success),
          ));
        }
        await interaction.update({
          content,
          embeds: [buildBirthdayEmbed(profile, new Date().getUTCFullYear(), true, displayName)],
          components,
          allowedMentions: { parse: [] },
        });
      }
      return true;
    }
    const profile = birthdayStore.getBirthdayProfile(interaction.guildId, memberId);
    if (mode === "customize") {
      saveSession(interaction, { memberId, mode });
      await interaction.showModal(profileEditModal("birthdaycustomize", memberId, profile));
      return true;
    }
    const currentBias = normalizeBiases(profile?.biases_json || profile?.bias);
    if (mode === "add" && currentBias.length) {
      // Welcome Pass is the source of truth for the normal birthday flow.
      // Reuse the bias already saved for this member instead of asking the
      // owner to enter the same information again. The separate Manage
      // Member Bias control remains available for deliberate overrides.
      saveSession(interaction, { memberId, mode, selectedBiases: currentBias });
      await interaction.showModal(profileEditModal("birthdayadd", memberId, profile));
      return true;
    }
    saveSession(interaction, { memberId, mode, selectedBiases: currentBias });
    await interaction.update(memberBiasPrompt(mode, memberId, currentBias));
    return true;
  }
  if (action === "birthdaybias" && interaction.isStringSelectMenu?.()) {
    const [, , , mode, memberId] = customParts(interaction);
    if (!memberId || !["add", "biasmanage"].includes(mode)) return true;
    let selectedBiases;
    try {
      selectedBiases = normalizeBiases(interaction.values, { allowEmpty: false });
    } catch (error) {
      await interaction.reply({ content: error.message || "Choose a valid bias combination.", flags: 64 });
      return true;
    }
    saveSession(interaction, { memberId, mode, selectedBiases });
    await interaction.update(memberBiasPrompt(mode, memberId, selectedBiases));
    return true;
  }
  if (action === "birthdaybiascontinue" && interaction.isButton?.()) {
    const [, , , mode, memberId] = customParts(interaction);
    const session = getSession(interaction);
    if (!memberId || !["add", "biasmanage"].includes(mode)) return true;
    if (session.memberId !== memberId || session.mode !== mode || !session.selectedBiases?.length) {
      await interaction.reply({ content: "Choose the biases again, then use the button below the menu.", flags: 64 });
      return true;
    }
    if (mode === "add") {
      const profile = birthdayStore.getBirthdayProfile(interaction.guildId, memberId);
      await interaction.showModal(profileEditModal("birthdayadd", memberId, profile));
      return true;
    }

    await interaction.deferUpdate();
    const biases = session.selectedBiases;
    birthdayStore.setMemberBiases(interaction.guildId, memberId, biases);
    const member = await interaction.guild.members.fetch(memberId).catch(() => null);
    const roleResult = member ? await syncMemberBiasRoles(member) : { issues: ["member_unavailable"], added: 0, removed: 0 };
    const label = biases.join(", ");
    const note = roleResult.issues.length
      ? ` Saved as **${label}**. Bias roles need attention (${roleResult.issues.length} issue(s)); STAY and birthday settings were not changed.`
      : ` Saved as **${label}** and synchronized ${roleResult.added} role(s) added / ${roleResult.removed} removed.`;
    await interaction.editReply({ content: `Updated <@${memberId}>'s member bias.${note}`, components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"), embeds: [] });
    return true;
  }
  if (action === "birthdayaddmodal" && interaction.isModalSubmit?.()) {
    const [, , , memberId] = customParts(interaction);
    const session = getSession(interaction);
    const memberIdValue = memberId || session.memberId;
    const birthday = interaction.fields.getTextInputValue("birthday").trim();
    if (!memberIdValue || !validMmdd(birthday)) { await interaction.reply({ content: "Choose a member and enter a valid birthday in MM-DD format.", flags: 64 }); return true; }
    if (session.memberId !== memberIdValue || session.mode !== "add" || !session.selectedBiases?.length) {
      await interaction.reply({ content: "Reopen Manage Birthday and choose the member and biases again.", flags: 64 });
      return true;
    }
    const name = interaction.fields.fields?.has("name") === false ? "" : interaction.fields.getTextInputValue("name")?.trim();
    await interaction.deferReply({ flags: 64 });
    const member = await interaction.guild.members.fetch(memberIdValue).catch(() => null);
    const birthdayName = name && name !== memberIdValue ? name : member?.displayName || null;
    birthdayStore.upsertBirthdayProfile({
      guildId: interaction.guildId,
      userId: memberIdValue,
      birthdayMmdd: birthday,
      birthdayName,
      biases: session.selectedBiases,
    });
    if (member) await syncMemberBiasRoles(member);
    if (getSession(interaction) === session) clearSession(interaction);
    await interaction.editReply({ content: `Saved <@${memberIdValue}>'s birthday as **${formatMmdd(birthday)}**.`, components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays") });
    return true;
  }
  if (action === "birthdaycustomizemodal" && interaction.isModalSubmit?.()) {
    const [, , , memberId] = customParts(interaction);
    const memberIdValue = memberId || getSession(interaction).memberId;
    const imageUrl = interaction.fields.getTextInputValue("image-url").trim();
    const message = interaction.fields.getTextInputValue("message").trim();
    if (!memberIdValue || (!message && !imageUrl) || (imageUrl && !/^https:\/\//i.test(imageUrl))) { await interaction.reply({ content: "Choose a member and enter a message or HTTPS image URL.", flags: 64 }); return true; }
    const updated = birthdayStore.setBirthdayCustomization(interaction.guildId, memberIdValue, { customMessage: message, customImageUrl: imageUrl });
    clearSession(interaction);
    await interaction.reply({ content: updated ? `Saved <@${memberIdValue}>'s birthday customization.` : "That member has no birthday profile yet.", components: birthdayBackRow("birthdaymembers", "Back to Member Birthdays"), flags: 64 });
    return true;
  }
  if (action === "birthdaysettings" && interaction.isButton?.()) {
    const settings = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
    saveSession(interaction, { channelId: settings.channel_id || null, roleId: settings.role_id || null });
    await interaction.update({ content: "Choose the announcement channel and birthday role Harmony should use.", components: settingsChannelRoleComponents(settings), embeds: [] });
    return true;
  }
  if (action === "birthdaysettingschannel" && interaction.isChannelSelectMenu?.()) {
    saveSession(interaction, { channelId: selectedMemberId(interaction) });
    await interaction.update({ content: "Announcement channel selected. Now choose the birthday role.", components: settingsChannelRoleComponents(), embeds: [] });
    return true;
  }
  if (action === "birthdaysettingsrole" && interaction.isRoleSelectMenu?.()) {
    saveSession(interaction, { roleId: selectedMemberId(interaction) });
    await interaction.update({ content: "Birthday role selected. Continue to choose time zone, announcement time, and reminder day.", components: settingsChannelRoleComponents(), embeds: [] });
    return true;
  }
  if (action === "birthdaysettingsstep2" && interaction.isButton?.()) {
    const settings = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
    const current = { ...settings, ...getSession(interaction) };
    if (!current.channelId || !current.roleId) {
      await interaction.update({ content: "Please choose both an announcement channel and birthday role first.", components: settingsChannelRoleComponents(), embeds: [] });
      return true;
    }
    saveSession(interaction, current);
    await interaction.update({
      content: "Choose Harmony's time zone, announcement time, and weekly reminder day.",
      components: settingsStep2Components(current),
      embeds: [],
    });
    return true;
  }
  if (action === "birthdaysettingstimezone" && interaction.isStringSelectMenu?.()) {
    const current = saveSession(interaction, { timezone: interaction.values[0] });
    await interaction.update({ content: `Time zone selected: **${YOUTIFUL_TIMEZONE_OPTIONS.find((option) => option.value === interaction.values[0])?.label || "Selected"}**. Continue choosing the remaining settings.`, components: settingsStep2Components(current) });
    return true;
  }
  if (action === "birthdaysettingstime" && interaction.isStringSelectMenu?.()) {
    const current = saveSession(interaction, { announcementHour: Number(interaction.values[0]) });
    await interaction.update({ content: `Announcement time selected: **${ANNOUNCEMENT_HOURS.find(([value]) => value === Number(interaction.values[0]))?.[1] || "Selected"}**. Continue choosing the remaining settings.`, components: settingsStep2Components(current) });
    return true;
  }
  if (action === "birthdaysettingsday" && interaction.isStringSelectMenu?.()) {
    const current = saveSession(interaction, { weeklyDay: Number(interaction.values[0]) });
    await interaction.update({ content: `Weekly reminder day selected: **${WEEKDAYS[Number(interaction.values[0])] || "Selected"}**. Save when ready.`, components: settingsStep2Components(current) });
    return true;
  }
  if (action === "birthdaysettingssave" && interaction.isButton?.()) {
    const existing = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
    const current = { ...existing, ...getSession(interaction) };
    try {
      await saveSettings(interaction, current);
      clearSession(interaction);
      const settings = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
      await interaction.update({ content: birthdaySettingsContent(interaction.guildId), components: birthdaySettingsComponents(settings), embeds: [] });
    } catch (error) {
      await interaction.update({ content: error.message, components: birthdaySettingsComponents(current), embeds: [] });
    }
    return true;
  }
  if (["birthdayweekly", "birthdaymonthly"].includes(action) && interaction.isButton?.()) {
    const settings = birthdayStore.getBirthdaySettings(interaction.guildId);
    if (!settings) { await interaction.update({ content: "Set up birthdays before changing reminder settings.", components: birthdaySettingsComponents() }); return true; }
    const weeklyEnabled = action === "birthdayweekly" ? !Boolean(settings.weekly_enabled) : Boolean(settings.weekly_enabled);
    const monthlyRecapEnabled = action === "birthdaymonthly" ? !Boolean(settings.monthly_recap_enabled) : Boolean(settings.monthly_recap_enabled);
    birthdayStore.saveBirthdaySettings({ guildId: interaction.guildId, channelId: settings.channel_id, roleId: settings.role_id, timezone: settings.timezone, announcementHour: settings.announcement_hour, weeklyDay: settings.weekly_day, weeklyEnabled, monthlyRecapEnabled });
    const updatedSettings = birthdayStore.getBirthdaySettings(interaction.guildId) || {};
    await interaction.update({ content: birthdaySettingsContent(interaction.guildId), components: birthdaySettingsComponents(updatedSettings) });
    return true;
  }
  if (action === "birthdaymatchall" && interaction.isButton?.()) {
    try {
      const result = await matchAllImportedBirthdays({ guild: interaction.guild, guildId: interaction.guildId });
      const unresolved = result.unresolved.slice(0, 15).map((item) => `• ${item.name} — ${item.reason}`);
      await interaction.reply({ content: [`🎂 **Welcome Pass birthday matching complete**`, `Connected: **${result.connected}**`, `Still needs attention: **${result.unresolved.length}**`, ...unresolved].join("\n"), components: birthdayBackRow("birthdaymaintenance", "Back to Welcome Pass Matching"), flags: 64 });
    } catch (error) { await interaction.reply({ content: error.message, components: birthdayBackRow("birthdaymaintenance", "Back to Welcome Pass Matching"), flags: 64 }); }
    return true;
  }
  if (action === "birthdaymatchmember" && interaction.isButton?.()) {
    await interaction.update(memberPrompt("matchmember", "Choose the Discord member to connect to a Welcome Pass birthday.", "birthdaymaintenance", "Back to Welcome Pass Matching"));
    return true;
  }
  if (action === "birthdaymatchmembermodal" && interaction.isModalSubmit?.()) {
    const importedName = interaction.fields.getTextInputValue("imported-name");
    const [, , , memberId] = customParts(interaction);
    const result = memberId && matchOneImportedBirthday({ guildId: interaction.guildId, importedName, memberId });
    if (!result || result.status !== "connected") { await interaction.reply({ content: result?.status === "ambiguous" ? "More than one Welcome Pass birthday matches. Use the exact Welcome Pass code." : result?.status === "not-found" ? "No unique Welcome Pass birthday matched that name." : "Harmony could not connect that Welcome Pass record.", components: birthdayBackRow("birthdaymaintenance", "Back to Welcome Pass Matching"), flags: 64 }); return true; }
    clearSession(interaction);
    await interaction.reply({ content: `Connected **${result.profile.birthday_name || importedName}** to <@${memberId}>.`, components: birthdayBackRow("birthdaymaintenance", "Back to Welcome Pass Matching"), flags: 64 });
    return true;
  }
  if (action === "birthdayoff" && interaction.isButton?.()) {
    await interaction.update({ content: "Turn birthday scheduling off? Member profiles will remain stored.", components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdayoffconfirm").setLabel("Confirm Turn Off").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("harmony-manager:community:birthdaysettingsmenu").setLabel("Keep On").setStyle(ButtonStyle.Secondary),
    )] });
    return true;
  }
  if (action === "birthdayoffconfirm" && interaction.isButton?.()) {
    const changed = birthdayStore.disableBirthdaySettings(interaction.guildId);
    await interaction.update({ content: changed ? "Birthday scheduling is off. Member profiles remain safely stored." : "Birthdays were not configured.", components: birthdayBackRow("birthdaysettingsmenu", "Back to Birthday Settings") });
    return true;
  }
  return false;
}

module.exports = { birthdayManagerContent, birthdayManagerComponents, handleBirthdayManagerInteraction, isBirthdayAdmin };
