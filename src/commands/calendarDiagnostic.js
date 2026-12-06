const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } = require('discord.js');
const diagnostic = require('../services/calendarDestinationDiagnostic');
const data = new SlashCommandBuilder().setName('harmony-calendar-diagnostic')
  .setDescription('Administrator-only read-only verification of the existing SKZ calendar')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false);
const show = value => value === true ? 'PASS' : value === false ? 'FAIL' : 'UNVERIFIED';
function payload(result) {
  const embed = new EmbedBuilder().setTitle('SKZ Calendar Verification — ' + result.status).addFields(
    { name: 'Server', value: result.serverId },
    { name: 'Expected channel', value: result.expectedChannelId },
    { name: 'Saved calendar channel', value: result.databaseRead === 'VERIFIED' ? result.savedChannelId || 'Not configured' : 'UNVERIFIED' },
    { name: 'Saved destination matches', value: show(result.savedDestinationMatches) },
    { name: 'Discord channel identity', value: show(result.channelIdentityMatches) },
    { name: 'Discord names', value: result.discordRead === 'VERIFIED' ? `${result.serverName}\n${result.channelName}` : 'UNVERIFIED' },
    ...Object.entries({ viewChannel: 'View Channel', sendMessages: 'Send Messages', embedLinks: 'Embed Links', readMessageHistory: 'Read Message History' })
      .map(([key, name]) => ({ name, value: show(result.permissions?.[key]) })),
  );
  return { embeds: [embed], allowedMentions: { parse: [] } };
}
async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const result = await diagnostic.verify({ client: interaction.client, guildId: interaction.guildId, actorId: interaction.user?.id });
    await interaction.editReply(payload(result));
  } catch (error) {
    const code = error instanceof diagnostic.DiagnosticError ? error.code : 'VERIFICATION_UNAVAILABLE';
    const safe = { WRONG_SERVER: 'UNAVAILABLE: this diagnostic is restricted to its configured server.',
      ADMIN_REQUIRED: 'DENIED: current Discord Administrator permission is required in this server.',
      ADMIN_UNVERIFIED: 'UNVERIFIED: current administrator permissions could not be confirmed.',
      RATE_LIMITED: 'UNAVAILABLE: wait 30 seconds between diagnostic attempts.' };
    await interaction.editReply({ content: safe[code] || 'UNVERIFIED: the diagnostic could not complete.', embeds: [], allowedMentions: { parse: [] } });
  }
}
module.exports = { data, execute, payload };
