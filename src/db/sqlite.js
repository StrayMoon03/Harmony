const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DEFAULT_DATA_DIR = path.resolve(__dirname, "../../data");
const DB_PATH = path.resolve(process.env.HARMONY_DB_PATH || path.join(DEFAULT_DATA_DIR, "harmony.sqlite"));

/** @type {import("node:sqlite").DatabaseSync | null} */
let db = null;

/**
 * Open (or return) the shared SQLite connection.
 * Uses Node's built-in node:sqlite — no native npm package required.
 */
function getDb() {
  if (db) return db;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  migrate(db);

  return db;
}

/**
 * @param {import("node:sqlite").DatabaseSync} database
 */
function migrate(database) {
  require("./radarSchema").migrateRadar(database);
  require("./eventRoomLinkSchema").migrateEventRoomLinks(database);
  require("./concertCountdownSchema").migrateCountdowns(database);
  database.exec(`
    CREATE TABLE IF NOT EXISTS shares (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      platform      TEXT    NOT NULL,
      media_id      TEXT    NOT NULL,
      creator       TEXT,
      shared_by     TEXT    NOT NULL,
      shared_by_id  TEXT,
      shared_at     TEXT    NOT NULL,
      message_id    TEXT,
      channel_id    TEXT,
      guild_id      TEXT,
      url           TEXT,
      UNIQUE (platform, media_id)
    );

    CREATE INDEX IF NOT EXISTS idx_shares_platform_media
      ON shares (platform, media_id);

    CREATE TABLE IF NOT EXISTS greeting_settings (
      guild_id          TEXT PRIMARY KEY,
      channel_id        TEXT NOT NULL,
      enabled           INTEGER NOT NULL DEFAULT 1,
      entrance_message  TEXT NOT NULL,
      exit_message      TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_settings (
      guild_id    TEXT PRIMARY KEY,
      role_id     TEXT NOT NULL,
      channel_id  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_links (
      code         TEXT PRIMARY KEY,
      guild_id     TEXT NOT NULL,
      user_id      TEXT NOT NULL,
      linked_at    TEXT NOT NULL,
      assigned_at  TEXT,
      UNIQUE (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_departures (
      code TEXT PRIMARY KEY,
      guild_id TEXT,
      user_id TEXT,
      linked_at TEXT,
      assigned_at TEXT,
      departed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_approvals (
      code           TEXT PRIMARY KEY,
      approver_name  TEXT NOT NULL,
      approved_at    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_submission_alerts (
      code         TEXT PRIMARY KEY,
      claimed_at   TEXT NOT NULL,
      delivered_at TEXT,
      message_id   TEXT
    );

    CREATE TABLE IF NOT EXISTS welcome_pass_bias_roles (
      guild_id   TEXT NOT NULL,
      bias       TEXT NOT NULL,
      role_id    TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (guild_id, bias),
      UNIQUE (guild_id, role_id)
    );

    CREATE INDEX IF NOT EXISTS idx_welcome_pass_links_member
      ON welcome_pass_links (guild_id, user_id);

    CREATE INDEX IF NOT EXISTS idx_shares_guild_time
      ON shares (guild_id, shared_at);

    CREATE INDEX IF NOT EXISTS idx_shares_guild_user_time
      ON shares (guild_id, shared_by_id, shared_at);

    CREATE TABLE IF NOT EXISTS share_output_messages (
      original_message_id  TEXT NOT NULL,
      bot_message_id       TEXT NOT NULL,
      channel_id           TEXT NOT NULL,
      PRIMARY KEY (original_message_id, bot_message_id)
    );

    CREATE INDEX IF NOT EXISTS idx_share_outputs_original
      ON share_output_messages (original_message_id);

    CREATE TABLE IF NOT EXISTS collection_settings (
      guild_id            TEXT PRIMARY KEY,
      channel_id          TEXT NOT NULL,
      milestones_enabled  INTEGER NOT NULL DEFAULT 1,
      schedule_enabled    INTEGER NOT NULL DEFAULT 0,
      weekday             INTEGER NOT NULL DEFAULT 0,
      hour                INTEGER NOT NULL DEFAULT 10,
      timezone            TEXT NOT NULL DEFAULT 'America/New_York',
      last_weekly_key     TEXT,
      updated_at          TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collection_milestones (
      guild_id      TEXT NOT NULL,
      user_id       TEXT NOT NULL,
      milestone     INTEGER NOT NULL,
      announced_at  TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id, milestone)
    );

    CREATE TABLE IF NOT EXISTS message_log_settings (
      guild_id    TEXT PRIMARY KEY,
      channel_id  TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS message_log_exclusions (
      guild_id    TEXT NOT NULL,
      channel_id  TEXT NOT NULL,
      PRIMARY KEY (guild_id, channel_id)
    );

    CREATE TABLE IF NOT EXISTS message_snapshots (
      message_id   TEXT PRIMARY KEY,
      guild_id     TEXT NOT NULL,
      channel_id   TEXT NOT NULL,
      user_id      TEXT NOT NULL,
      username     TEXT NOT NULL,
      content      TEXT,
      attachments  TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_message_snapshots_expiry
      ON message_snapshots (expires_at);

    CREATE TABLE IF NOT EXISTS message_log_posts (
      message_id  TEXT PRIMARY KEY,
      guild_id    TEXT NOT NULL,
      channel_id  TEXT NOT NULL,
      delete_at   TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_message_log_posts_delete
      ON message_log_posts (delete_at);

    CREATE TABLE IF NOT EXISTS community_guard_settings (
      guild_id    TEXT PRIMARY KEY,
      channel_id  TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS community_guard_rules (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id   TEXT NOT NULL,
      rule_type  TEXT NOT NULL CHECK (rule_type IN ('domain', 'url', 'phrase')),
      pattern    TEXT NOT NULL,
      action     TEXT NOT NULL CHECK (action IN ('flag', 'remove')),
      category   TEXT NOT NULL,
      enabled    INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS community_guard_message_state (
      guild_id          TEXT NOT NULL,
      message_id        TEXT NOT NULL,
      status            TEXT NOT NULL,
      rule_id           INTEGER,
      review_channel_id TEXT,
      review_message_id TEXT,
      updated_at        TEXT NOT NULL,
      PRIMARY KEY (guild_id, message_id)
    );

    CREATE INDEX IF NOT EXISTS idx_community_guard_rules_guild
      ON community_guard_rules (guild_id, enabled);

    CREATE TABLE IF NOT EXISTS community_guard_safe_messages (
      guild_id    TEXT NOT NULL,
      message_id  TEXT NOT NULL,
      marked_by   TEXT NOT NULL,
      marked_at   TEXT NOT NULL,
      PRIMARY KEY (guild_id, message_id)
    );

    CREATE TABLE IF NOT EXISTS community_guard_actions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id      TEXT NOT NULL,
      message_id    TEXT NOT NULL,
      channel_id    TEXT NOT NULL,
      user_id       TEXT NOT NULL,
      category      TEXT NOT NULL,
      source        TEXT NOT NULL,
      rule_id       INTEGER,
      admin_id      TEXT,
      dm_delivered  INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_community_guard_actions_guild_time
      ON community_guard_actions (guild_id, created_at);

    CREATE TABLE IF NOT EXISTS error_inbox_settings (
      id                      INTEGER PRIMARY KEY CHECK (id = 1),
      destination_guild_id    TEXT NOT NULL,
      destination_channel_id  TEXT NOT NULL,
      enabled                 INTEGER NOT NULL DEFAULT 1,
      updated_at              TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_monitor_settings (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      enabled     INTEGER NOT NULL DEFAULT 0,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_operations_audit (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id    TEXT,
      actor_id    TEXT NOT NULL,
      service     TEXT NOT NULL,
      action      TEXT NOT NULL,
      outcome     TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_operations_audit_created
      ON admin_operations_audit (created_at);

    CREATE TABLE IF NOT EXISTS credential_refresh_requests (
      request_id   TEXT PRIMARY KEY,
      token_hash   TEXT NOT NULL UNIQUE,
      guild_id     TEXT NOT NULL,
      actor_id     TEXT NOT NULL,
      service      TEXT NOT NULL CHECK (service IN ('instagram', 'threads', 'facebook', 'youtube')),
      maintenance_type TEXT NOT NULL DEFAULT 'cookie_refresh' CHECK (maintenance_type IN ('cookie_refresh', 'account_verification')),
      status       TEXT NOT NULL CHECK (status IN ('pending', 'consumed', 'completed', 'expired')),
      created_at   TEXT NOT NULL,
      expires_at   TEXT NOT NULL,
      redeemed_at  TEXT,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_credential_refresh_actor_created
      ON credential_refresh_requests (guild_id, actor_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_credential_refresh_expiry
      ON credential_refresh_requests (status, expires_at);

    CREATE TABLE IF NOT EXISTS social_health_state (
      platform       TEXT PRIMARY KEY CHECK (platform IN ('instagram', 'facebook', 'youtube', 'threads', 'tiktok', 'x')),
      state          TEXT NOT NULL CHECK (state IN ('success', 'failure')),
      failure_kind   TEXT CHECK (failure_kind IN ('session', 'owner')),
      last_success_at TEXT,
      success_kind  TEXT CHECK (success_kind IN ('media', 'authenticated_media', 'verification', 'refresh')),
      last_verified_at TEXT,
      last_failure_at TEXT,
      diagnostic_category TEXT CHECK (diagnostic_category IN ('login_required', 'session_invalid', 'checkpoint', 'challenge', 'identity_mismatch', 'identity_unverified', 'missing_required_cookies', 'provider_auth_failure')),
      updated_at     TEXT NOT NULL,
      CHECK ((state = 'success' AND failure_kind IS NULL AND last_success_at IS NOT NULL) OR
             (state = 'failure' AND failure_kind IS NOT NULL))
    );

    CREATE TABLE IF NOT EXISTS social_health_verification_attempts (
      platform TEXT PRIMARY KEY CHECK (platform IN ('instagram', 'facebook', 'youtube', 'threads')),
      last_attempt_at TEXT NOT NULL,
      last_result TEXT NOT NULL CHECK (last_result IN ('verified', 'session', 'owner', 'unknown'))
    );

    CREATE TABLE IF NOT EXISTS member_count_settings (
      guild_id           TEXT PRIMARY KEY,
      role_id            TEXT NOT NULL,
      category_id        TEXT NOT NULL,
      total_channel_id   TEXT NOT NULL,
      stay_channel_id    TEXT NOT NULL,
      no_role_channel_id TEXT NOT NULL,
      enabled            INTEGER NOT NULL DEFAULT 1,
      updated_at         TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS member_count_accounting (
      guild_id          TEXT PRIMARY KEY,
      admin_role_id     TEXT,
      moderator_role_id TEXT,
      exclude_staff     INTEGER NOT NULL DEFAULT 1 CHECK (exclude_staff IN (0, 1))
    );

    CREATE TABLE IF NOT EXISTS member_count_activity (
      id          INTEGER PRIMARY KEY,
      guild_id    TEXT NOT NULL,
      week_key    TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('join', 'leave'))
    );

    CREATE INDEX IF NOT EXISTS idx_member_count_activity_week
      ON member_count_activity (guild_id, week_key);

    CREATE TABLE IF NOT EXISTS member_count_week_seeds (
      guild_id TEXT NOT NULL,
      week_key TEXT NOT NULL,
      joined   INTEGER NOT NULL,
      left     INTEGER NOT NULL,
      PRIMARY KEY (guild_id, week_key)
    );

    CREATE TABLE IF NOT EXISTS admin_room_message_deliveries (
      guild_id   TEXT NOT NULL,
      kind       TEXT NOT NULL CHECK (kind IN ('counter', 'panel')),
      channel_id TEXT NOT NULL,
      token      TEXT NOT NULL,
      after_message_id TEXT,
      message_id TEXT,
      PRIMARY KEY (guild_id, kind)
    );

    CREATE TABLE IF NOT EXISTS birthday_settings (
      guild_id                TEXT PRIMARY KEY,
      channel_id              TEXT NOT NULL,
      role_id                 TEXT,
      timezone                TEXT NOT NULL DEFAULT 'America/New_York',
      announcement_hour       INTEGER NOT NULL DEFAULT 9,
      weekly_enabled          INTEGER NOT NULL DEFAULT 1,
      weekly_day              INTEGER NOT NULL DEFAULT 0,
      monthly_recap_enabled   INTEGER NOT NULL DEFAULT 1,
      enabled                 INTEGER NOT NULL DEFAULT 1,
      last_daily_key          TEXT,
      last_weekly_key         TEXT,
      last_monthly_key        TEXT,
      updated_at              TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS birthday_profiles (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      welcome_pass_code    TEXT UNIQUE,
      guild_id             TEXT,
      user_id              TEXT,
      celebration_enabled  INTEGER NOT NULL DEFAULT 0,
      birthday_mmdd        TEXT,
      birthday_name        TEXT,
      discord_username     TEXT,
      timezone             TEXT,
      bias                 TEXT,
      custom_message       TEXT,
      custom_image_url     TEXT,
      last_announced_year  INTEGER,
      role_remove_at       TEXT,
      created_at           TEXT NOT NULL,
      updated_at           TEXT NOT NULL,
      UNIQUE (guild_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_birthday_profiles_guild_date
      ON birthday_profiles (guild_id, birthday_mmdd);

    CREATE INDEX IF NOT EXISTS idx_birthday_profiles_role_remove
      ON birthday_profiles (role_remove_at);

    CREATE TABLE IF NOT EXISTS birthday_announcement_history (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id       TEXT NOT NULL,
      user_id        TEXT,
      birthday_name  TEXT,
      birthday_mmdd  TEXT NOT NULL,
      announced_at   TEXT NOT NULL,
      UNIQUE (guild_id, user_id, announced_at)
    );

    CREATE INDEX IF NOT EXISTS idx_birthday_history_guild_time
      ON birthday_announcement_history (guild_id, announced_at);

    CREATE TABLE IF NOT EXISTS scheduled_events (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id                TEXT NOT NULL,
      source_channel_id       TEXT NOT NULL,
      destination_channel_id  TEXT NOT NULL,
      title                   TEXT NOT NULL,
      link                    TEXT NOT NULL,
      timezone                TEXT NOT NULL DEFAULT 'America/New_York',
      calendar_type           TEXT NOT NULL DEFAULT 'community'
                              CHECK (calendar_type IN ('stray_kids', 'community')),
      event_at                TEXT,
      event_end_at            TEXT,
      event_date              TEXT,
      event_timezone          TEXT,
      event_location          TEXT,
      description             TEXT,
      category                TEXT,
      member                  TEXT,
      calendar_event_type     TEXT,
      event_channel_id        TEXT,
      discord_event_id        TEXT,
      recurrence_series_id    TEXT,
      recurrence_rule        TEXT,
      recurrence_index        INTEGER,
      recurrence_end_date     TEXT,
      recurrence_end_count    INTEGER,
      recurrence_exception    INTEGER NOT NULL DEFAULT 0,
      recurrence_native_enabled INTEGER NOT NULL DEFAULT 0,
      recurrence_default_description TEXT,
      discord_event_origin    TEXT NOT NULL DEFAULT 'harmony',
      announcement_channel_id TEXT,
      announcement_offsets TEXT NOT NULL DEFAULT '[]',
      announcement_message TEXT,
      announcement_message_override TEXT,
      all_day                 INTEGER NOT NULL DEFAULT 0,
      created_by              TEXT NOT NULL,
      created_at              TEXT NOT NULL,
      cancelled_at            TEXT,
      cancelled_by            TEXT
    );

    CREATE TABLE IF NOT EXISTS scheduled_announcements (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id            INTEGER NOT NULL REFERENCES scheduled_events(id) ON DELETE CASCADE,
      scheduled_for       TEXT NOT NULL,
      message             TEXT NOT NULL,
      origin              TEXT NOT NULL DEFAULT 'unknown'
                          CHECK (origin IN ('unknown', 'generated', 'manual')),
      status              TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'sending', 'sent', 'cancelled')),
      attempted_at        TEXT,
      sent_at             TEXT,
      discord_message_id  TEXT,
      last_error          TEXT,
      created_at          TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scheduled_announcements_due
      ON scheduled_announcements (status, scheduled_for);

    CREATE INDEX IF NOT EXISTS idx_scheduled_events_guild
      ON scheduled_events (guild_id, cancelled_at);

    CREATE TABLE IF NOT EXISTS calendar_settings (
      guild_id               TEXT PRIMARY KEY,
      stray_kids_channel_id  TEXT,
      community_channel_id   TEXT,
      reconciliation_channel_id TEXT,
      updated_at             TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_publications (
      guild_id       TEXT NOT NULL,
      calendar_type   TEXT NOT NULL CHECK (calendar_type IN ('stray_kids', 'community')),
      month_key       TEXT NOT NULL,
      part_index      INTEGER NOT NULL,
      channel_id      TEXT NOT NULL,
      message_id      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (guild_id, calendar_type, month_key, part_index)
    );

    CREATE TABLE IF NOT EXISTS calendar_manager_panels (
      guild_id       TEXT NOT NULL,
      calendar_type   TEXT NOT NULL CHECK (calendar_type IN ('stray_kids', 'community')),
      channel_id      TEXT NOT NULL,
      message_id      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (guild_id, calendar_type)
    );

    CREATE TABLE IF NOT EXISTS admin_room_panels (
      guild_id    TEXT PRIMARY KEY,
      channel_id  TEXT NOT NULL,
      message_id  TEXT NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calendar_event_titles (
      guild_id       TEXT NOT NULL,
      calendar_type  TEXT NOT NULL CHECK (calendar_type IN ('stray_kids', 'community')),
      title          TEXT NOT NULL,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      PRIMARY KEY (guild_id, calendar_type, title)
    );

    CREATE TABLE IF NOT EXISTS discord_event_reminders (
      guild_id TEXT NOT NULL,
      discord_event_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reminder_offset_seconds INTEGER NOT NULL,
      remind_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      PRIMARY KEY (discord_event_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_discord_event_reminders_due
      ON discord_event_reminders (status, remind_at);

    CREATE TABLE IF NOT EXISTS discord_event_reminder_schedules (
      guild_id TEXT NOT NULL,
      discord_event_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      reminder_offset_seconds INTEGER NOT NULL,
      remind_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      PRIMARY KEY (discord_event_id, user_id, reminder_offset_seconds)
    );
    CREATE INDEX IF NOT EXISTS idx_discord_event_reminder_schedules_due
      ON discord_event_reminder_schedules (status, remind_at);

    CREATE TABLE IF NOT EXISTS discord_event_reconciliations (
      guild_id          TEXT NOT NULL,
      discord_event_id  TEXT NOT NULL,
      notice_message_id TEXT,
      status            TEXT NOT NULL DEFAULT 'open',
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL,
      PRIMARY KEY (guild_id, discord_event_id)
    );

    CREATE TABLE IF NOT EXISTS calendar_candidates (
      id                         INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id                   TEXT NOT NULL,
      title                      TEXT,
      proposed_event_at          TEXT,
      proposed_event_date        TEXT,
      proposed_event_end_date    TEXT,
      proposed_event_timezone    TEXT,
      source_url                 TEXT,
      source_url_normalized      TEXT,
      source_type                TEXT NOT NULL DEFAULT 'member_submission',
      source_provider            TEXT,
      discovery_key              TEXT,
      source_metadata            TEXT,
      source_provenance           TEXT NOT NULL DEFAULT '[]',
      submitter_id               TEXT,
      submitted_note             TEXT,
      discord_event_id           TEXT,
      dedupe_key                 TEXT NOT NULL,
      status                     TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'processing', 'added', 'linked', 'dismissed')),
      calendar_event_id         INTEGER,
      notice_message_id          TEXT,
      decision_by                TEXT,
      decision_note              TEXT,
      created_at                 TEXT NOT NULL,
      updated_at                 TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tracker_workspace_inbox (
      context_guild_id    TEXT NOT NULL,
      discovery_id        TEXT NOT NULL,
      revision            INTEGER NOT NULL,
      envelope_sha256     TEXT NOT NULL,
      tracker_page_id     TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'waiting'
                          CHECK (status IN ('waiting', 'published', 'cancelled')),
      event_json          TEXT NOT NULL,
      envelope_json       TEXT NOT NULL,
      imported_at         TEXT NOT NULL,
      updated_at          TEXT NOT NULL,
      calendar_event_id   INTEGER,
      PRIMARY KEY (context_guild_id, discovery_id)
    );

    -- Immutable per-revision hashes/receipts outlive newer inbox revisions and
    -- process restarts. Delivery retry state never drives calendar publication.
    CREATE TABLE IF NOT EXISTS tracker_bridge_receipts (
      context_guild_id TEXT NOT NULL,
      discovery_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      envelope_sha256 TEXT NOT NULL,
      outcome TEXT NOT NULL,
      processed_at TEXT NOT NULL,
      receipt_json TEXT,
      uploaded_at TEXT,
      PRIMARY KEY(context_guild_id, discovery_id, revision)
    );
    CREATE TABLE IF NOT EXISTS tracker_bridge_poll_state (
      receiver_id TEXT PRIMARY KEY,
      cursor_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tracker_workspace_waiting
      ON tracker_workspace_inbox (context_guild_id, status, updated_at);

    CREATE INDEX IF NOT EXISTS idx_calendar_candidates_review
      ON calendar_candidates (guild_id, status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_candidates_url
      ON calendar_candidates (guild_id, source_url_normalized)
      WHERE source_url_normalized IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_candidates_discord
      ON calendar_candidates (guild_id, discord_event_id)
      WHERE discord_event_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS calendar_discovery_state (
      guild_id      TEXT NOT NULL,
      source_key    TEXT NOT NULL,
      initialized   INTEGER NOT NULL DEFAULT 0,
      last_success_at TEXT,
      last_run_at   TEXT,
      last_source_hash TEXT,
      etag          TEXT,
      last_modified TEXT,
      last_error    TEXT,
      updated_at    TEXT NOT NULL,
      PRIMARY KEY (guild_id, source_key)
    );

    CREATE TABLE IF NOT EXISTS calendar_discovery_config (
      guild_id      TEXT PRIMARY KEY,
      enabled       INTEGER NOT NULL DEFAULT 0,
      updated_at    TEXT NOT NULL
    );
  `);

  migrateBirthdayHistoryForNonMembers(database);

  const socialHealthColumns = new Set(
    database.prepare("PRAGMA table_info(social_health_state)").all().map((column) => column.name)
  );
  if (!socialHealthColumns.has("success_kind")) database.exec("ALTER TABLE social_health_state ADD COLUMN success_kind TEXT CHECK (success_kind IN ('media', 'authenticated_media', 'verification', 'refresh'))");
  if (!socialHealthColumns.has("last_verified_at")) database.exec("ALTER TABLE social_health_state ADD COLUMN last_verified_at TEXT");
  if (!socialHealthColumns.has("last_failure_at")) database.exec("ALTER TABLE social_health_state ADD COLUMN last_failure_at TEXT");
  if (!socialHealthColumns.has("diagnostic_category")) database.exec("ALTER TABLE social_health_state ADD COLUMN diagnostic_category TEXT CHECK (diagnostic_category IN ('login_required', 'session_invalid', 'checkpoint', 'challenge', 'identity_mismatch', 'identity_unverified', 'missing_required_cookies', 'provider_auth_failure'))");

  const verificationColumns = database.prepare("PRAGMA table_info(social_health_verification_attempts)").all();
  if (!verificationColumns.some((column) => column.name === "session_fingerprint")) {
    database.exec("ALTER TABLE social_health_verification_attempts ADD COLUMN session_fingerprint TEXT");
  }

  const credentialRefreshColumns = new Set(
    database.prepare("PRAGMA table_info(credential_refresh_requests)").all().map((column) => column.name)
  );
  if (!credentialRefreshColumns.has("maintenance_type")) {
    database.exec("ALTER TABLE credential_refresh_requests ADD COLUMN maintenance_type TEXT NOT NULL DEFAULT 'cookie_refresh' CHECK (maintenance_type IN ('cookie_refresh', 'account_verification'))");
  }

  migrateSharesToGuildScope(database);

  // Preserve reminders created before multi-select schedules were introduced.
  database.exec(`
    INSERT OR IGNORE INTO discord_event_reminder_schedules
      (guild_id, discord_event_id, user_id, reminder_offset_seconds, remind_at, status, created_at)
    SELECT guild_id, discord_event_id, user_id, reminder_offset_seconds, remind_at, status, created_at
    FROM discord_event_reminders
  `);

  const scheduledEventColumns = new Set(
    database.prepare("PRAGMA table_info(scheduled_events)").all().map((column) => column.name)
  );
  const scheduledAnnouncementColumns = new Set(
    database.prepare("PRAGMA table_info(scheduled_announcements)").all().map((column) => column.name)
  );
  if (!scheduledAnnouncementColumns.has("origin")) {
    // Existing rows have no trustworthy provenance. Preserve them as unknown;
    // only rows created by the generated-announcement path are tagged generated.
    database.exec("ALTER TABLE scheduled_announcements ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown' CHECK (origin IN ('unknown', 'generated', 'manual'))");
  }
  if (!scheduledEventColumns.has("calendar_type")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN calendar_type TEXT NOT NULL DEFAULT 'community'");
  }
  if (!scheduledEventColumns.has("event_at")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_at TEXT");
  }
  if (!scheduledEventColumns.has("event_end_at")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_end_at TEXT");
  }
  if (!scheduledEventColumns.has("event_date")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_date TEXT");
  }
  if (!scheduledEventColumns.has("event_timezone")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_timezone TEXT");
  }
  if (!scheduledEventColumns.has("event_location")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_location TEXT");
  }
  if (!scheduledEventColumns.has("description")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN description TEXT");
  }
  if (!scheduledEventColumns.has("category")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN category TEXT");
  }
  if (!scheduledEventColumns.has("member")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN member TEXT");
  }
  if (!scheduledEventColumns.has("all_day")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN all_day INTEGER NOT NULL DEFAULT 0");
  }
  if (!scheduledEventColumns.has("calendar_event_type")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN calendar_event_type TEXT");
  }
  if (!scheduledEventColumns.has("event_channel_id")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN event_channel_id TEXT");
  }
  if (!scheduledEventColumns.has("discord_event_id")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN discord_event_id TEXT");
  }
  if (!scheduledEventColumns.has("recurrence_series_id")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_series_id TEXT");
  }
  if (!scheduledEventColumns.has("recurrence_rule")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_rule TEXT");
  }
  if (!scheduledEventColumns.has("recurrence_index")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_index INTEGER");
  }
  if (!scheduledEventColumns.has("recurrence_end_date")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_end_date TEXT");
  }
  if (!scheduledEventColumns.has("recurrence_end_count")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_end_count INTEGER");
  }
  if (!scheduledEventColumns.has("recurrence_exception")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_exception INTEGER NOT NULL DEFAULT 0");
  }
  if (!scheduledEventColumns.has("recurrence_native_enabled")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_native_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!scheduledEventColumns.has("recurrence_default_description")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN recurrence_default_description TEXT");
  }
  if (!scheduledEventColumns.has("discord_event_origin")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN discord_event_origin TEXT NOT NULL DEFAULT 'harmony'");
  }
  // Recurring native imports created before the origin marker was added are
  // unambiguous from their Discord recurrence payload. Preserve their native
  // descriptions when Harmony edits the calendar copy.
  database.exec(`
    UPDATE scheduled_events
    SET discord_event_origin = 'adopted'
    WHERE discord_event_origin = 'harmony'
      AND discord_event_id IS NOT NULL
      AND recurrence_native_enabled = 2
      AND recurrence_rule LIKE '%"source":"discord"%'
  `);
  if (!scheduledEventColumns.has("announcement_channel_id")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN announcement_channel_id TEXT");
  }
  if (!scheduledEventColumns.has("announcement_offsets")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN announcement_offsets TEXT NOT NULL DEFAULT '[]'");
  }
  if (!scheduledEventColumns.has("announcement_message")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN announcement_message TEXT");
  }
  if (!scheduledEventColumns.has("announcement_message_override")) {
    database.exec("ALTER TABLE scheduled_events ADD COLUMN announcement_message_override TEXT");
  }

  const candidateColumns = new Set(
    database.prepare("PRAGMA table_info(calendar_candidates)").all().map((column) => column.name)
  );
  if (!candidateColumns.has("source_provider")) {
    database.exec("ALTER TABLE calendar_candidates ADD COLUMN source_provider TEXT");
  }
  if (!candidateColumns.has("discovery_key")) {
    database.exec("ALTER TABLE calendar_candidates ADD COLUMN discovery_key TEXT");
  }
  if (!candidateColumns.has("source_metadata")) {
    database.exec("ALTER TABLE calendar_candidates ADD COLUMN source_metadata TEXT");
  }
  if (!candidateColumns.has("source_provenance")) {
    database.exec("ALTER TABLE calendar_candidates ADD COLUMN source_provenance TEXT NOT NULL DEFAULT '[]'");
  }
  if (!candidateColumns.has("proposed_event_end_date")) {
    database.exec("ALTER TABLE calendar_candidates ADD COLUMN proposed_event_end_date TEXT");
  }
  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_candidates_discovery
      ON calendar_candidates (guild_id, source_provider, discovery_key)
      WHERE source_provider IS NOT NULL AND discovery_key IS NOT NULL;
  `);

  const discoveryColumns = new Set(
    database.prepare("PRAGMA table_info(calendar_discovery_state)").all().map((column) => column.name)
  );
  if (!discoveryColumns.has("etag")) database.exec("ALTER TABLE calendar_discovery_state ADD COLUMN etag TEXT");
  if (!discoveryColumns.has("last_modified")) database.exec("ALTER TABLE calendar_discovery_state ADD COLUMN last_modified TEXT");

  const settingColumns = new Set(
    database.prepare("PRAGMA table_info(calendar_settings)").all()
      .map((column) => column.name)
  );
  if (!settingColumns.has("manager_channel_id")) {
    database.exec("ALTER TABLE calendar_settings ADD COLUMN manager_channel_id TEXT");
  }
  if (!settingColumns.has("reconciliation_channel_id")) {
    database.exec("ALTER TABLE calendar_settings ADD COLUMN reconciliation_channel_id TEXT");
  }
  if (!settingColumns.has("owner_workspace_channel_id")) {
    database.exec("ALTER TABLE calendar_settings ADD COLUMN owner_workspace_channel_id TEXT");
  }
  if (!settingColumns.has("owner_workspace_message_id")) {
    database.exec("ALTER TABLE calendar_settings ADD COLUMN owner_workspace_message_id TEXT");
  }

  const welcomePassSettingColumns = new Set(
    database.prepare("PRAGMA table_info(welcome_pass_settings)").all()
      .map((column) => column.name)
  );
  if (!welcomePassSettingColumns.has("release_channel_id")) {
    database.exec(
      "ALTER TABLE welcome_pass_settings ADD COLUMN release_channel_id TEXT"
    );
  }
  if (!welcomePassSettingColumns.has("release_message")) {
    database.exec(
      "ALTER TABLE welcome_pass_settings ADD COLUMN release_message TEXT"
    );
  }
  if (!welcomePassSettingColumns.has("grant_mode")) {
    database.exec(
      "ALTER TABLE welcome_pass_settings ADD COLUMN grant_mode TEXT NOT NULL DEFAULT 'automatic'"
    );
  }
  if (!welcomePassSettingColumns.has("entry_channel_id")) {
    database.exec("ALTER TABLE welcome_pass_settings ADD COLUMN entry_channel_id TEXT");
  }
  if (!welcomePassSettingColumns.has("entry_message")) {
    database.exec("ALTER TABLE welcome_pass_settings ADD COLUMN entry_message TEXT");
  }

  const birthdayProfileColumns = new Set(
    database.prepare("PRAGMA table_info(birthday_profiles)").all()
      .map((column) => column.name)
  );
  if (!birthdayProfileColumns.has("discord_username")) {
    database.exec(
      "ALTER TABLE birthday_profiles ADD COLUMN discord_username TEXT"
    );
  }
  if (!birthdayProfileColumns.has("biases_json")) {
    database.exec("ALTER TABLE birthday_profiles ADD COLUMN biases_json TEXT");
  }
  // Existing scalar values remain untouched in `bias` for old Harmony code;
  // the additive JSON column becomes the canonical multi-selection value.
  const biasRows = database.prepare(`
    SELECT id, bias FROM birthday_profiles
    WHERE biases_json IS NULL AND bias IS NOT NULL AND TRIM(bias) != ''
  `).all();
  const saveLegacyBiases = database.prepare(
    "UPDATE birthday_profiles SET biases_json = ? WHERE id = ? AND biases_json IS NULL"
  );
  for (const row of biasRows) {
    saveLegacyBiases.run(JSON.stringify([row.bias]), row.id);
  }

  const guardRuleColumns = new Set(
    database.prepare("PRAGMA table_info(community_guard_rules)").all()
      .map((column) => column.name)
  );
  if (!guardRuleColumns.has("name")) {
    database.exec("ALTER TABLE community_guard_rules ADD COLUMN name TEXT");
  }
  if (!guardRuleColumns.has("conditions_json")) {
    database.exec("ALTER TABLE community_guard_rules ADD COLUMN conditions_json TEXT");
  }
  if (!guardRuleColumns.has("match_mode")) {
    database.exec("ALTER TABLE community_guard_rules ADD COLUMN match_mode TEXT NOT NULL DEFAULT 'all'");
  }
  if (!guardRuleColumns.has("updated_at")) {
    database.exec("ALTER TABLE community_guard_rules ADD COLUMN updated_at TEXT");
  }
}

/**
 * Keep existing announcement history intact while allowing a named birthday
 * without a Discord user ID to appear in future recaps.
 * @param {import("node:sqlite").DatabaseSync} database
 */
function migrateBirthdayHistoryForNonMembers(database) {
  const columns = database.prepare("PRAGMA table_info(birthday_announcement_history)").all();
  const userId = columns.find((column) => column.name === "user_id");
  const hasName = columns.some((column) => column.name === "birthday_name");
  if (userId && !userId.notnull && hasName) return;

  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec("DROP INDEX IF EXISTS idx_birthday_history_guild_time");
    database.exec("ALTER TABLE birthday_announcement_history RENAME TO birthday_announcement_history_legacy");
    database.exec(`
      CREATE TABLE birthday_announcement_history (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id       TEXT NOT NULL,
        user_id        TEXT,
        birthday_name  TEXT,
        birthday_mmdd  TEXT NOT NULL,
        announced_at   TEXT NOT NULL,
        UNIQUE (guild_id, user_id, announced_at)
      )
    `);
    const legacyColumns = new Set(database.prepare("PRAGMA table_info(birthday_announcement_history_legacy)").all().map((column) => column.name));
    database.exec(`
      INSERT INTO birthday_announcement_history (id, guild_id, user_id, birthday_name, birthday_mmdd, announced_at)
      SELECT id, guild_id, user_id, ${legacyColumns.has("birthday_name") ? "birthday_name" : "NULL"}, birthday_mmdd, announced_at
      FROM birthday_announcement_history_legacy
    `);
    database.exec("DROP TABLE birthday_announcement_history_legacy");
    database.exec("CREATE INDEX IF NOT EXISTS idx_birthday_history_guild_time ON birthday_announcement_history (guild_id, announced_at)");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Early Harmony versions treated a post saved in any Discord server as a
 * duplicate everywhere. Rebuild the small shares table once so duplicate
 * identity includes the guild that owns the collection.
 *
 * @param {import("node:sqlite").DatabaseSync} database
 */
function migrateSharesToGuildScope(database) {
  const table = database.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'shares'"
  ).get();
  const sql = String(table?.sql || "");

  if (/UNIQUE\s*\(\s*guild_id\s*,\s*platform\s*,\s*media_id\s*\)/i.test(sql)) {
    return;
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      ALTER TABLE shares RENAME TO shares_legacy_global_dedupe;

      CREATE TABLE shares (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        platform      TEXT    NOT NULL,
        media_id      TEXT    NOT NULL,
        creator       TEXT,
        shared_by     TEXT    NOT NULL,
        shared_by_id  TEXT,
        shared_at     TEXT    NOT NULL,
        message_id    TEXT,
        channel_id    TEXT,
        guild_id      TEXT,
        url           TEXT,
        UNIQUE (guild_id, platform, media_id)
      );

      INSERT INTO shares (
        id, platform, media_id, creator, shared_by, shared_by_id,
        shared_at, message_id, channel_id, guild_id, url
      )
      SELECT
        id, platform, media_id, creator, shared_by, shared_by_id,
        shared_at, message_id, channel_id, guild_id, url
      FROM shares_legacy_global_dedupe;

      DROP TABLE shares_legacy_global_dedupe;

      CREATE INDEX IF NOT EXISTS idx_shares_platform_media
        ON shares (platform, media_id);
      CREATE INDEX IF NOT EXISTS idx_shares_guild_time
        ON shares (guild_id, shared_at);
      CREATE INDEX IF NOT EXISTS idx_shares_guild_user_time
        ON shares (guild_id, shared_by_id, shared_at);
    `);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = {
  getDb,
  closeDb,
  DB_PATH,
  migrate,
};
