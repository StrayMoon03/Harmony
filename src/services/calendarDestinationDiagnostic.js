// Temporary administrator-only inspection. No application stores/migrations/audit writes.
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { PermissionFlagsBits: P, PermissionsBitField, ChannelType } = require('discord.js');

const GUILD_ID = '1516896083358253338';
const CHANNEL_ID = '1537014114230997002';
const COOLDOWN_MS = 30000;
class DiagnosticError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function readSavedDestination(filename) {
  // Opening an absent database fails; never creates a file or calls migrations.
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON'); // Only on this private read-only connection.
    return db.prepare('SELECT stray_kids_channel_id FROM calendar_settings WHERE guild_id=?').get(GUILD_ID)?.stray_kids_channel_id || null;
  } finally { db.close(); }
}
function createDiagnostic({ dbPath = () => path.resolve(process.env.HARMONY_DB_PATH || path.join(__dirname, '../../data/harmony.sqlite')), now = Date.now, readSaved = readSavedDestination } = {}) {
  let lastAttempt = null;
  return async function verify({ client, guildId, actorId } = {}) {
    if (guildId !== GUILD_ID) throw new DiagnosticError('WRONG_SERVER');
    // Actor identity comes only from the authenticated Discord interaction.
    if (!actorId) throw new DiagnosticError('ADMIN_REQUIRED');
    const at = now();
    if (lastAttempt !== null && at - lastAttempt < COOLDOWN_MS) throw new DiagnosticError('RATE_LIMITED');
    lastAttempt = at; // In-memory only; errors and concurrent requests are bounded.
    let guild, administrator;
    try {
      guild = await client.guilds.fetch({ guild: GUILD_ID, force: true });
      if (guild?.id !== GUILD_ID) throw new Error('guild_identity_unverified');
      const [member, roles] = await Promise.all([
        guild.members.fetch({ user: actorId, force: true, cache: false }),
        guild.roles.fetch(),
      ]);
      if (member?.id !== actorId || member.guild?.id !== GUILD_ID || !roles?.get(GUILD_ID)) {
        throw new Error('membership_unverified');
      }
      // Resolve only roles in the fresh API response. Guild role caches can
      // retain a deleted role, and interaction permissions can be stale.
      let bits = 0n;
      for (const id of new Set([GUILD_ID, ...member.roles.cache.keys()])) {
        const role = roles.get(id);
        if (role) {
          if (role.id !== id || role.guild?.id !== GUILD_ID) throw new Error('role_identity_unverified');
          bits |= role.permissions.bitfield;
        }
      }
      // Discord gives the current guild owner every effective guild permission.
      administrator = guild.ownerId === actorId || new PermissionsBitField(bits).has(P.Administrator);
    } catch { throw new DiagnosticError('ADMIN_UNVERIFIED'); }
    if (!administrator) throw new DiagnosticError('ADMIN_REQUIRED');

    const result = { status: 'INCOMPLETE', serverId: GUILD_ID, expectedChannelId: CHANNEL_ID,
      savedChannelId: null, savedDestinationMatches: null, serverName: null, channelName: null,
      channelIdentityMatches: null, permissions: null, databaseRead: 'UNVERIFIED', discordRead: 'UNVERIFIED' };
    try {
      const saved = readSaved(dbPath());
      // Return only a valid identifier, never arbitrary/corrupted database text.
      if (saved !== null && !/^\d{17,20}$/.test(saved)) throw new Error('invalid_saved_id');
      result.savedChannelId = saved;
      result.savedDestinationMatches = saved === CHANNEL_ID;
      result.databaseRead = 'VERIFIED';
    } catch { result.databaseRead = 'UNAVAILABLE'; }

    try {
      const [channel, bot] = await Promise.all([
        guild.channels.fetch(CHANNEL_ID, { force: true, cache: false }),
        guild.members.fetchMe({ force: true }),
        guild.roles.fetch(), // Fresh role permissions, not stale cached roles.
      ]);
      result.serverName = String(guild.name || '').slice(0, 100);
      const matches = channel?.id === CHANNEL_ID && channel.guildId === GUILD_ID &&
        [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type);
      result.channelIdentityMatches = Boolean(matches);
      if (!matches || bot?.guild?.id !== GUILD_ID || bot.id !== client.user?.id) throw new Error('identity_mismatch');
      result.channelName = String(channel.name || '').slice(0, 100);
      // discord.js resolves @everyone, all roles, member overwrites and admin.
      const effective = channel.permissionsFor(bot);
      if (!effective) throw new Error('permissions_unavailable');
      const view = effective.has(P.ViewChannel);
      const send = view && !(bot.communicationDisabledUntilTimestamp > now()) && effective.has(P.SendMessages);
      result.permissions = { viewChannel: view, sendMessages: send,
        embedLinks: send && effective.has(P.EmbedLinks), readMessageHistory: view && effective.has(P.ReadMessageHistory) };
      result.discordRead = 'VERIFIED';
    } catch { result.discordRead = 'UNAVAILABLE'; result.permissions = null; }
    result.status = result.databaseRead !== 'VERIFIED' || result.discordRead !== 'VERIFIED' ? 'INCOMPLETE' :
      result.savedDestinationMatches && result.channelIdentityMatches && Object.values(result.permissions).every(Boolean) ? 'PASS' : 'FAIL';
    return result;
  };
}
module.exports = { GUILD_ID, CHANNEL_ID, COOLDOWN_MS, DiagnosticError, readSavedDestination, createDiagnostic, verify: createDiagnostic() };
