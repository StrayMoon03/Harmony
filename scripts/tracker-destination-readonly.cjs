// Read saved calendar identity without starting Harmony, migrating SQLite,
// enabling the visual integration, or changing any setting/message/event.
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };

async function main() {
  const filename = option('--db') || process.env.HARMONY_DB_PATH;
  const context = option('--context') || process.env.HARMONY_TRACKER_CONTEXT_GUILD_ID;
  if (!filename || !fs.existsSync(filename)) throw Error('existing_database_path_required');
  if (!/^\d{17,20}$/.test(context || '')) throw Error('existing_radar_context_required');
  const db = new DatabaseSync(filename, { readOnly: true });
  let row;
  try {
    db.exec('PRAGMA query_only=ON');
    row = db.prepare(`SELECT r.guild_id AS radarGuildId, r.calendar_guild_id AS guildId,
      c.stray_kids_channel_id AS channelId
      FROM radar_settings r LEFT JOIN calendar_settings c ON c.guild_id=r.calendar_guild_id
      WHERE r.guild_id=? AND r.enabled=1`).get(context);
  } finally { db.close(); }
  if (!row?.guildId || !/^\d{17,20}$/.test(row.channelId || '')) throw Error('existing_calendar_not_configured');
  const result = { ...row, calendarType: 'stray_kids', databaseReadOnly: true, discordWrites: false,
    discordVerified: false, source: 'radar_settings.calendar_guild_id -> calendar_settings.stray_kids_channel_id' };
  if (args.includes('--discord')) {
    if (!process.env.DISCORD_TOKEN) throw Error('runtime_discord_token_required');
    const response = await fetch('https://discord.com/api/v10/channels/' + row.channelId, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bot ' + process.env.DISCORD_TOKEN } });
    if (!response.ok) throw Error('discord_channel_read_failed');
    const channel = await response.json();
    if (channel.id !== row.channelId || channel.guild_id !== row.guildId || ![0, 5].includes(channel.type)) throw Error('saved_discord_destination_mismatch');
    Object.assign(result, { channelName: channel.name, discordVerified: true });
  }
  process.stdout.write(JSON.stringify(result) + '\n');
}
main().catch(() => { console.error('Read-only destination check blocked: verify existing database/context and optional runtime Discord read access. No writes performed.'); process.exitCode = 1; });
