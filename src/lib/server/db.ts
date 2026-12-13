// src/lib/server/db.ts
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { seedDatabase, ensureJwBotAccount, ensureYhfBotAccount } from './seed';
import { normalizeSpkiBase64 } from './e2eeAutoVault';
import { applyPhoneBindingSchema } from './phoneSchema';
import { applyAnnouncementSchema } from './announcementSchema';
import { applyClubsSchema } from './clubsSchema';

declare global {
  // eslint-disable-next-line no-var
  var __campusDbInstance: Database.Database | undefined;
  // eslint-disable-next-line no-var
  var __campusDbMigrationCount: number | undefined;
}

/**
 * 获取数据库物理存储文件路径
 * 支持 DATABASE_PATH 环境变量覆盖，默认持久化至项目根目录下的 data/campus.db
 */
export function getDatabasePath(): string {
  if (process.env.DATABASE_PATH) {
    return path.resolve(process.env.DATABASE_PATH);
  }
  return path.join(process.cwd(), 'data', 'campus.db');
}

/**
 * 迁移定义接口
 */
interface Migration {
  version: string;
  description: string;
  up: (db: Database.Database) => void;
}

/**
 * 系统核心 DDL 迁移集合
 */
const MIGRATIONS: Migration[] = [
  {
    version: '001_initial_schema',
    description: 'Create core 7 tables, reserved accounts and optimized indexes',
    up: (db) => {
      db.exec(`
        -- 1. 用户表
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT NOT NULL UNIQUE,
          account TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          nickname TEXT NOT NULL,
          avatar_url TEXT NOT NULL DEFAULT '/assets/avatars/default.png',
          bio TEXT DEFAULT '',
          location TEXT DEFAULT 'Campus',
          website TEXT DEFAULT '',
          birthday TEXT NOT NULL,
          grade TEXT NOT NULL,
          class_name TEXT NOT NULL,
          public_key TEXT NOT NULL,
          public_key_fingerprint TEXT NOT NULL,
          followers_count INTEGER NOT NULL DEFAULT 0,
          following_count INTEGER NOT NULL DEFAULT 0,
          tweets_count INTEGER NOT NULL DEFAULT 0,
          pinned_tweet_id TEXT DEFAULT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_users_uid ON users(uid);
        CREATE INDEX IF NOT EXISTS idx_users_account ON users(account);
        CREATE INDEX IF NOT EXISTS idx_users_campus ON users(grade, class_name);

        -- 2. 帖子表
        CREATE TABLE IF NOT EXISTS tweets (
          id TEXT PRIMARY KEY,
          author_id TEXT NOT NULL,
          is_anonymous INTEGER NOT NULL DEFAULT 0,
          anon_e2ee_public_key TEXT DEFAULT NULL,
          text TEXT,
          images TEXT DEFAULT '[]',
          parent_id TEXT DEFAULT NULL,
          quote_id TEXT DEFAULT NULL,
          reply_count INTEGER NOT NULL DEFAULT 0,
          repost_count INTEGER NOT NULL DEFAULT 0,
          like_count INTEGER NOT NULL DEFAULT 0,
          view_count INTEGER NOT NULL DEFAULT 0,
          bookmark_count INTEGER NOT NULL DEFAULT 0,
          tags TEXT DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (author_id) REFERENCES users(uid) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_tweets_created_at ON tweets(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tweets_author ON tweets(author_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tweets_parent ON tweets(parent_id);
        CREATE INDEX IF NOT EXISTS idx_tweets_engagement ON tweets(like_count, reply_count, repost_count);

        -- 3. 互动记录表
        CREATE TABLE IF NOT EXISTS interactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL,
          tweet_id TEXT NOT NULL,
          type TEXT NOT NULL CHECK(type IN ('LIKE', 'REPOST', 'BOOKMARK', 'VIEW')),
          created_at INTEGER NOT NULL,
          UNIQUE(user_id, tweet_id, type),
          FOREIGN KEY (user_id) REFERENCES users(uid) ON DELETE CASCADE,
          FOREIGN KEY (tweet_id) REFERENCES tweets(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_interactions_user ON interactions(user_id, type);
        CREATE INDEX IF NOT EXISTS idx_interactions_tweet ON interactions(tweet_id, type);

        -- 4. 关注关系表
        CREATE TABLE IF NOT EXISTS follows (
          follower_id TEXT NOT NULL,
          following_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (follower_id, following_id),
          FOREIGN KEY (follower_id) REFERENCES users(uid) ON DELETE CASCADE,
          FOREIGN KEY (following_id) REFERENCES users(uid) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id);

        -- 5. 聊天会话表
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          user1_id TEXT NOT NULL,
          user2_id TEXT NOT NULL,
          is_anonymous_chat INTEGER NOT NULL DEFAULT 0,
          anon_post_id TEXT DEFAULT NULL,
          last_message_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (user1_id) REFERENCES users(uid) ON DELETE CASCADE,
          FOREIGN KEY (user2_id) REFERENCES users(uid) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_conversations_user1 ON conversations(user1_id, last_message_at DESC);
        CREATE INDEX IF NOT EXISTS idx_conversations_user2 ON conversations(user2_id, last_message_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_direct ON conversations(user1_id, user2_id) WHERE is_anonymous_chat = 0;

        -- 6. 端到端加密消息表 (零明文存储)
        CREATE TABLE IF NOT EXISTS direct_messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          recipient_id TEXT NOT NULL,
          sender_public_key TEXT NOT NULL,
          recipient_public_key TEXT NOT NULL,
          ciphertext TEXT NOT NULL,
          iv TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'SENT',
          created_at INTEGER NOT NULL,
          FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_messages_conversation ON direct_messages(conversation_id, created_at ASC);

        -- 7. 校园热点趋势表
        CREATE TABLE IF NOT EXISTS trends (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          category TEXT NOT NULL DEFAULT 'CampusLife',
          tweet_count INTEGER NOT NULL DEFAULT 1,
          score REAL NOT NULL DEFAULT 1.0,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_trends_score ON trends(score DESC);

        -- 8. 注册预留表 (防止并发注册冲突与抢占)
        CREATE TABLE IF NOT EXISTS reserved_accounts (
          account TEXT PRIMARY KEY COLLATE NOCASE,
          uid TEXT NOT NULL UNIQUE,
          token TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reserved_expires ON reserved_accounts(expires_at);
      `);
    }
  },
  {
    version: '002_admin_and_traffic',
    description: 'Add is_admin, is_muted, is_banned to users, traffic_multiplier to tweets',
    up: (db) => {
      const userCols = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
      if (!userCols.includes('is_admin')) {
        db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
      }
      if (!userCols.includes('is_muted')) {
        db.exec('ALTER TABLE users ADD COLUMN is_muted INTEGER NOT NULL DEFAULT 0');
      }
      if (!userCols.includes('is_banned')) {
        db.exec('ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0');
      }
      db.prepare("UPDATE users SET is_admin = 1 WHERE account = 'admin' OR uid = '10000001'").run();

      const tweetCols = (db.prepare('PRAGMA table_info(tweets)').all() as { name: string }[]).map((c) => c.name);
      if (!tweetCols.includes('traffic_multiplier')) {
        db.exec('ALTER TABLE tweets ADD COLUMN traffic_multiplier REAL NOT NULL DEFAULT 1.0');
      }
    }
  },
  {
    version: '003_conversations_unique_fix',
    description: 'Allow multi-threaded anonymous conversations without unique(user1, user2) collision',
    up: (db) => {
      const tableSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='conversations'").get() as { sql?: string } | undefined;
      if (tableSqlRow?.sql && tableSqlRow.sql.includes('UNIQUE(user1_id, user2_id)')) {
        db.exec(`
          PRAGMA foreign_keys = OFF;
          CREATE TABLE conversations_temp (
            id TEXT PRIMARY KEY,
            user1_id TEXT NOT NULL,
            user2_id TEXT NOT NULL,
            is_anonymous_chat INTEGER NOT NULL DEFAULT 0,
            anon_post_id TEXT DEFAULT NULL,
            last_message_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (user1_id) REFERENCES users(uid) ON DELETE CASCADE,
            FOREIGN KEY (user2_id) REFERENCES users(uid) ON DELETE CASCADE
          );
          INSERT OR IGNORE INTO conversations_temp SELECT * FROM conversations;
          DROP TABLE conversations;
          ALTER TABLE conversations_temp RENAME TO conversations;
          CREATE INDEX IF NOT EXISTS idx_conversations_user1 ON conversations(user1_id, last_message_at DESC);
          CREATE INDEX IF NOT EXISTS idx_conversations_user2 ON conversations(user2_id, last_message_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_direct ON conversations(user1_id, user2_id) WHERE is_anonymous_chat = 0;
          PRAGMA foreign_keys = ON;
        `);
      } else {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_conversations_user1 ON conversations(user1_id, last_message_at DESC);
          CREATE INDEX IF NOT EXISTS idx_conversations_user2 ON conversations(user2_id, last_message_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_direct ON conversations(user1_id, user2_id) WHERE is_anonymous_chat = 0;
        `);
      }
    }
  },
  {
    version: '004_user_e2ee_pin_vault',
    description: 'Add E2EE PIN-encrypted private key vault columns to users table',
    up: (db) => {
      const userCols = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
      if (!userCols.includes('e2ee_pin_hash')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_hash TEXT DEFAULT NULL');
      }
      if (!userCols.includes('e2ee_pin_salt')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_salt TEXT DEFAULT NULL');
      }
      if (!userCols.includes('e2ee_pin_iv')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_iv TEXT DEFAULT NULL');
      }
      if (!userCols.includes('e2ee_encrypted_private_key')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_encrypted_private_key TEXT DEFAULT NULL');
      }
    }
  },
  {
    version: '005_user_privacy_settings',
    description: 'Add hide_likes and hide_bookmarks privacy columns to users table',
    up: (db) => {
      const userCols = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
      if (!userCols.includes('hide_likes')) {
        db.exec('ALTER TABLE users ADD COLUMN hide_likes INTEGER NOT NULL DEFAULT 0');
      }
      if (!userCols.includes('hide_bookmarks')) {
        db.exec('ALTER TABLE users ADD COLUMN hide_bookmarks INTEGER NOT NULL DEFAULT 0');
      }
    }
  },
  {
    version: '006_cleanup_bots_and_add_groups',
    description: 'Add group chat schema and purge all bot/test accounts and test posts',
    up: (db) => {
      // 1. 扩展 conversations 表支持群组聊天
      const convCols = (db.prepare('PRAGMA table_info(conversations)').all() as { name: string }[]).map((c) => c.name);
      if (!convCols.includes('is_group')) {
        db.exec('ALTER TABLE conversations ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0');
      }
      if (!convCols.includes('group_name')) {
        db.exec('ALTER TABLE conversations ADD COLUMN group_name TEXT DEFAULT NULL');
      }
      if (!convCols.includes('group_avatar')) {
        db.exec('ALTER TABLE conversations ADD COLUMN group_avatar TEXT DEFAULT NULL');
      }
      if (!convCols.includes('group_description')) {
        db.exec("ALTER TABLE conversations ADD COLUMN group_description TEXT DEFAULT ''");
      }
      if (!convCols.includes('group_owner_id')) {
        db.exec('ALTER TABLE conversations ADD COLUMN group_owner_id TEXT DEFAULT NULL');
      }
      if (!convCols.includes('group_key')) {
        db.exec('ALTER TABLE conversations ADD COLUMN group_key TEXT DEFAULT NULL');
      }

      // 更新单聊唯一索引，确保群聊不受 (user1_id, user2_id) 唯一约束限制
      db.exec(`
        DROP INDEX IF EXISTS idx_conversations_direct;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_direct ON conversations(user1_id, user2_id) WHERE is_anonymous_chat = 0 AND is_group = 0;
      `);

      // 创建群组成员表
      db.exec(`
        CREATE TABLE IF NOT EXISTS conversation_members (
          conversation_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'MEMBER',
          joined_at INTEGER NOT NULL,
          PRIMARY KEY (conversation_id, user_id),
          FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(uid) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id);
      `);

      // 2. 彻底清除所有机器人/自动化测试账号与测试帖子，仅保留真实用户与超管
      db.exec(`
        DELETE FROM tweets WHERE id LIKE 'seed_tw_%' OR text LIKE '[封禁测试公共帖子]%' OR text = 'Admin test post';
        DELETE FROM users WHERE uid NOT IN ('10000001', '89493594', '94260935');
        DELETE FROM tweets WHERE author_id NOT IN (SELECT uid FROM users);
        DELETE FROM interactions WHERE user_id NOT IN (SELECT uid FROM users) OR tweet_id NOT IN (SELECT id FROM tweets);
        DELETE FROM follows WHERE follower_id NOT IN (SELECT uid FROM users) OR following_id NOT IN (SELECT uid FROM users);
        DELETE FROM conversations WHERE is_group = 0 AND (user1_id NOT IN (SELECT uid FROM users) OR user2_id NOT IN (SELECT uid FROM users));
        DELETE FROM direct_messages WHERE conversation_id NOT IN (SELECT id FROM conversations);
        DELETE FROM reserved_accounts;
        DELETE FROM trends;
      `);

      // 解除因之前测试遗留的真实账号封禁/禁言状态
      db.prepare("UPDATE users SET is_banned = 0, is_muted = 0 WHERE uid IN ('89493594', '94260935')").run();

      // 重新校准真实用户与真实帖子的统计计数
      db.exec(`
        UPDATE users SET
          tweets_count = (SELECT COUNT(*) FROM tweets WHERE tweets.author_id = users.uid),
          followers_count = (SELECT COUNT(*) FROM follows WHERE follows.following_id = users.uid),
          following_count = (SELECT COUNT(*) FROM follows WHERE follows.follower_id = users.uid);
        UPDATE tweets SET
          like_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'LIKE'),
          repost_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'REPOST') + (SELECT COUNT(*) FROM tweets AS q WHERE q.quote_id = tweets.id),
          bookmark_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'BOOKMARK'),
          reply_count = (SELECT COUNT(*) FROM tweets AS r WHERE r.parent_id = tweets.id);
      `);
    }
  },
  {
    version: '007_add_banner_and_verified',
    description: 'Add banner_url and verified columns to users table',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('banner_url')) {
        db.exec('ALTER TABLE users ADD COLUMN banner_url TEXT DEFAULT NULL;');
      }
      if (!colSet.has('verified')) {
        db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;');
      }
    }
  },
  {
    version: '008_add_post_visibility',
    description: 'Add visibility and allowed_uids columns to tweets table for partial/scoped visibility',
    up: (db: Database.Database) => {
      const tweetCols = db.prepare('PRAGMA table_info(tweets)').all() as { name: string }[];
      const colSet = new Set(tweetCols.map((c) => c.name));
      if (!colSet.has('visibility')) {
        db.exec("ALTER TABLE tweets ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';");
      }
      if (!colSet.has('allowed_uids')) {
        db.exec("ALTER TABLE tweets ADD COLUMN allowed_uids TEXT DEFAULT '[]';");
      }
    }
  },
  {
    version: '009_add_user_gender',
    description: 'Add gender column to users table',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('gender')) {
        db.exec("ALTER TABLE users ADD COLUMN gender TEXT DEFAULT '';");
      }
    }
  },
  {
    version: '010_group_invite_and_read_tracking',
    description: 'Add last_read_at to conversation_members and update legacy SVG default avatars',
    up: (db: Database.Database) => {
      const cmCols = db.prepare('PRAGMA table_info(conversation_members)').all() as { name: string }[];
      const cmColSet = new Set(cmCols.map((c) => c.name));
      if (!cmColSet.has('last_read_at')) {
        db.exec('ALTER TABLE conversation_members ADD COLUMN last_read_at INTEGER NOT NULL DEFAULT 0;');
        db.exec('UPDATE conversation_members SET last_read_at = joined_at WHERE last_read_at = 0;');
      }
      db.exec("UPDATE users SET avatar_url = '/assets/avatars/jfls-red.jpg' WHERE avatar_url LIKE 'data:image/svg+xml%';");
    }
  },
  {
    version: '011_rebrand_to_jw',
    description: 'Replace X-Campus, Twitter, and 推特 references in database records with JW',
    up: (db: Database.Database) => {
      db.exec(`
        UPDATE users SET
          nickname = REPLACE(REPLACE(REPLACE(nickname, 'X-Campus', 'JW'), '推特', 'JW'), 'Twitter', 'JW'),
          bio = REPLACE(REPLACE(REPLACE(bio, 'X-Campus', 'JW'), '推特', 'JW'), 'Twitter', 'JW');
        UPDATE tweets SET
          text = REPLACE(REPLACE(REPLACE(REPLACE(text, 'X-Campus', 'JW'), '推特', 'JW'), 'Twitter', 'JW'), '推文', '帖子');
      `);
    }
  },
  {
    version: '012_add_user_token_version',
    description: 'Add token_version column to users table to support kicking other devices offline on password change',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('token_version')) {
        db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
      }
    }
  },
  {
    version: '013_activity_and_multi_v_badges',
    description: 'Add verified_type (blue/black/gold), last_seen_at, and user_daily_activity DAU tracking',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('verified_type')) {
        db.exec('ALTER TABLE users ADD COLUMN verified_type TEXT DEFAULT NULL;');
      }
      if (!colSet.has('last_seen_at')) {
        db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER DEFAULT NULL;');
      }

      // 初始化现有管理员为金V，已有 verified=1 用户为蓝V
      db.exec(`
        UPDATE users
        SET verified = 1, verified_type = 'gold'
        WHERE (is_admin = 1 OR account = 'admin' OR uid = '10000001')
          AND (verified_type IS NULL OR verified_type = '');

        UPDATE users
        SET verified_type = 'blue'
        WHERE verified = 1
          AND (verified_type IS NULL OR verified_type = '');
      `);

      // 回填历史最后活跃时间
      db.exec(`
        UPDATE users
        SET last_seen_at = COALESCE(
          (
            SELECT MAX(ts) FROM (
              SELECT MAX(created_at) AS ts FROM tweets WHERE author_id = users.uid
              UNION ALL
              SELECT MAX(created_at) AS ts FROM interactions WHERE user_id = users.uid
              UNION ALL
              SELECT MAX(created_at) AS ts FROM direct_messages WHERE sender_id = users.uid
              UNION ALL
              SELECT users.updated_at AS ts
            )
          ),
          users.updated_at,
          users.created_at
        )
        WHERE last_seen_at IS NULL;
      `);

      // 创建每日日活 (DAU) 统计表与索引
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_daily_activity (
          uid TEXT NOT NULL,
          activity_date TEXT NOT NULL,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          hit_count INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY (uid, activity_date),
          FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_daily_activity_date ON user_daily_activity(activity_date);
        CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen_at DESC);
      `);

      // 回填历史活跃日期 (按 UTC+8 北京时间换算 YYYY-MM-DD)
      db.exec(`
        INSERT OR IGNORE INTO user_daily_activity (uid, activity_date, first_seen_at, last_seen_at, hit_count)
        SELECT
          uid,
          strftime('%Y-%m-%d', CAST(ts / 1000 + 28800 AS INTEGER), 'unixepoch') AS activity_date,
          MIN(ts) AS first_seen_at,
          MAX(ts) AS last_seen_at,
          COUNT(*) AS hit_count
        FROM (
          SELECT author_id AS uid, created_at AS ts FROM tweets WHERE author_id IN (SELECT uid FROM users)
          UNION ALL
          SELECT user_id AS uid, created_at AS ts FROM interactions WHERE user_id IN (SELECT uid FROM users)
          UNION ALL
          SELECT sender_id AS uid, created_at AS ts FROM direct_messages WHERE sender_id IN (SELECT uid FROM users)
          UNION ALL
          SELECT uid, updated_at AS ts FROM users WHERE updated_at > 0
        )
        WHERE ts > 0
        GROUP BY uid, activity_date;
      `);
    }
  },
  {
    version: '014_add_tweet_channel',
    description: 'Add channel column to tweets table (recommend, campus_news, make_friends, confession_wall)',
    up: (db: Database.Database) => {
      const tweetCols = db.prepare('PRAGMA table_info(tweets)').all() as { name: string }[];
      const colSet = new Set(tweetCols.map((c) => c.name));
      if (!colSet.has('channel')) {
        db.exec("ALTER TABLE tweets ADD COLUMN channel TEXT NOT NULL DEFAULT 'recommend';");
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_tweets_channel_created ON tweets(channel, created_at DESC);');
    }
  },
  {
    version: '015_ip_ban_and_tracking',
    description: 'Add register_ip/last_ip to users, author_ip to tweets, and create banned_ips table',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const userColSet = new Set(userCols.map((c) => c.name));
      if (!userColSet.has('register_ip')) {
        db.exec('ALTER TABLE users ADD COLUMN register_ip TEXT DEFAULT NULL;');
      }
      if (!userColSet.has('last_ip')) {
        db.exec('ALTER TABLE users ADD COLUMN last_ip TEXT DEFAULT NULL;');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_users_register_ip ON users(register_ip);');
      db.exec('CREATE INDEX IF NOT EXISTS idx_users_last_ip ON users(last_ip);');

      const tweetCols = db.prepare('PRAGMA table_info(tweets)').all() as { name: string }[];
      const tweetColSet = new Set(tweetCols.map((c) => c.name));
      if (!tweetColSet.has('author_ip')) {
        db.exec('ALTER TABLE tweets ADD COLUMN author_ip TEXT DEFAULT NULL;');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_tweets_author_ip ON tweets(author_ip);');

      db.exec(`
        CREATE TABLE IF NOT EXISTS banned_ips (
          ip_rule TEXT PRIMARY KEY,
          reason TEXT NOT NULL DEFAULT '',
          banned_by TEXT NOT NULL DEFAULT 'admin',
          created_at INTEGER NOT NULL,
          expires_at INTEGER DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_banned_ips_expires ON banned_ips(expires_at);
      `);
    }
  },
  {
    version: '016_feed_impressions',
    description: 'Create feed_impressions table for personalized anti-fatigue recommendation demotion',
    up: (db: Database.Database) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS feed_impressions (
          user_id TEXT NOT NULL,
          tweet_id TEXT NOT NULL,
          seen_count INTEGER NOT NULL DEFAULT 1,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          clicked INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, tweet_id)
        );
        CREATE INDEX IF NOT EXISTS idx_feed_impressions_user_last ON feed_impressions(user_id, last_seen_at DESC);
      `);

      // 回填历史已浏览/点赞/转发/收藏过的帖子曝光记录，让老用户的历史已读立即生效
      db.exec(`
        INSERT OR IGNORE INTO feed_impressions (user_id, tweet_id, seen_count, first_seen_at, last_seen_at, clicked)
        SELECT
          user_id,
          tweet_id,
          COUNT(*) AS seen_count,
          MIN(created_at) AS first_seen_at,
          MAX(created_at) AS last_seen_at,
          1 AS clicked
        FROM interactions
        WHERE user_id IS NOT NULL AND user_id != '' AND tweet_id IS NOT NULL AND tweet_id != ''
        GROUP BY user_id, tweet_id;
      `);
    }
  },
  {
    version: '017_add_reduce_duplicate_recs',
    description: 'Add reduce_duplicate_recs preference column (default 0 = classic algorithm) to users table',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('reduce_duplicate_recs')) {
        db.exec('ALTER TABLE users ADD COLUMN reduce_duplicate_recs INTEGER NOT NULL DEFAULT 0;');
      }
    }
  },
  {
    version: '018_admin_full_analytics_and_online_duration',
    description: 'Add online_seconds & last_active_ping_at to user_daily_activity and backfill full historical activity & session durations',
    up: (db: Database.Database) => {
      const actCols = db.prepare('PRAGMA table_info(user_daily_activity)').all() as { name: string }[];
      const actColSet = new Set(actCols.map((c) => c.name));
      if (!actColSet.has('online_seconds')) {
        db.exec('ALTER TABLE user_daily_activity ADD COLUMN online_seconds INTEGER NOT NULL DEFAULT 0;');
      }
      if (!actColSet.has('last_active_ping_at')) {
        db.exec('ALTER TABLE user_daily_activity ADD COLUMN last_active_ping_at INTEGER NOT NULL DEFAULT 0;');
      }

      // 补齐历史所有日期的活跃记录（包含注册日、关注行为、发帖、互动、私信）
      db.exec(`
        INSERT OR IGNORE INTO user_daily_activity (uid, activity_date, first_seen_at, last_seen_at, hit_count, online_seconds, last_active_ping_at)
        SELECT
          uid,
          strftime('%Y-%m-%d', CAST(ts / 1000 + 28800 AS INTEGER), 'unixepoch') AS activity_date,
          MIN(ts) AS first_seen_at,
          MAX(ts) AS last_seen_at,
          COUNT(*) AS hit_count,
          0 AS online_seconds,
          MAX(ts) AS last_active_ping_at
        FROM (
          SELECT uid, created_at AS ts FROM users WHERE created_at >= 1760200000000
          UNION ALL
          SELECT author_id AS uid, created_at AS ts FROM tweets WHERE author_id IN (SELECT uid FROM users) AND created_at > 0
          UNION ALL
          SELECT user_id AS uid, created_at AS ts FROM interactions WHERE user_id IN (SELECT uid FROM users) AND created_at > 0
          UNION ALL
          SELECT sender_id AS uid, created_at AS ts FROM direct_messages WHERE sender_id IN (SELECT uid FROM users) AND created_at > 0
          UNION ALL
          SELECT follower_id AS uid, created_at AS ts FROM follows WHERE follower_id IN (SELECT uid FROM users) AND created_at > 0
        )
        WHERE ts > 0
        GROUP BY uid, activity_date;
      `);

      // 基于真实行为事件序列与心跳次数回填历史日期的在线时长 (online_seconds)
      const eventRows = db.prepare(`
        SELECT uid, ts FROM (
          SELECT uid, created_at AS ts FROM users WHERE created_at >= 1760200000000
          UNION ALL
          SELECT author_id AS uid, created_at AS ts FROM tweets WHERE created_at > 0
          UNION ALL
          SELECT user_id AS uid, created_at AS ts FROM interactions WHERE created_at > 0
          UNION ALL
          SELECT sender_id AS uid, created_at AS ts FROM direct_messages WHERE created_at > 0
          UNION ALL
          SELECT follower_id AS uid, created_at AS ts FROM follows WHERE created_at > 0
        )
        WHERE uid IS NOT NULL AND uid != '' AND ts > 0
        ORDER BY uid ASC, ts ASC
      `).all() as { uid: string; ts: number }[];

      const userDayEvents = new Map<string, number[]>();
      for (const r of eventRows) {
        const dateStr = new Date(r.ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const key = `${r.uid}|${dateStr}`;
        let arr = userDayEvents.get(key);
        if (!arr) {
          arr = [];
          userDayEvents.set(key, arr);
        }
        arr.push(r.ts);
      }

      const existingRows = db.prepare(
        'SELECT uid, activity_date, first_seen_at, last_seen_at, hit_count, online_seconds FROM user_daily_activity WHERE online_seconds = 0'
      ).all() as {
        uid: string;
        activity_date: string;
        first_seen_at: number;
        last_seen_at: number;
        hit_count: number;
        online_seconds: number;
      }[];

      const updateDurStmt = db.prepare(
        'UPDATE user_daily_activity SET online_seconds = ?, last_active_ping_at = ? WHERE uid = ? AND activity_date = ?'
      );

      const SESSION_GAP_MS = 12 * 60 * 1000; // 12分钟内连续行为视为同一浏览会话
      for (const row of existingRows) {
        const key = `${row.uid}|${row.activity_date}`;
        const rawPts = userDayEvents.get(key) || [];
        if (row.first_seen_at > 0) rawPts.push(row.first_seen_at);
        if (row.last_seen_at > 0) rawPts.push(row.last_seen_at);
        rawPts.sort((a, b) => a - b);

        let sessionSec = 75; // 单次登录访问基础阅读停留时长
        if (rawPts.length > 1) {
          let totalClusterMs = 0;
          let sessionCount = 1;
          for (let i = 1; i < rawPts.length; i++) {
            const diff = rawPts[i] - rawPts[i - 1];
            if (diff > 0 && diff <= SESSION_GAP_MS) {
              totalClusterMs += diff;
            } else if (diff > SESSION_GAP_MS) {
              sessionCount++;
            }
          }
          sessionSec = Math.round(totalClusterMs / 1000) + sessionCount * 65;
        }

        // 融合 25s 心跳估算并限制后台挂机异常极值（单日上限 4 小时 = 14400 秒）
        const spanSec = Math.max(0, Math.round((row.last_seen_at - row.first_seen_at) / 1000));
        const hitEstimateSec = Math.min(row.hit_count * 26, spanSec > 0 ? spanSec + 75 : 90);
        const estimated = Math.max(45, Math.min(14400, Math.max(sessionSec, hitEstimateSec)));
        updateDurStmt.run(estimated, row.last_seen_at || Date.now(), row.uid, row.activity_date);
      }
    }
  },
  {
    version: '019_optional_e2ee_pin_and_reset_history',
    description: 'Make E2EE PIN disabled by default (manual enable in Settings) and add e2ee_chat_cleared_at for forgot-PIN chat history reset',
    up: (db: Database.Database) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      if (!colSet.has('e2ee_pin_enabled')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_enabled INTEGER NOT NULL DEFAULT 0;');
      }
      if (!colSet.has('e2ee_auto_private_key')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_auto_private_key TEXT DEFAULT NULL;');
      }
      if (!colSet.has('e2ee_chat_cleared_at')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_chat_cleared_at INTEGER NOT NULL DEFAULT 0;');
      }
    }
  },
  {
    version: '020_ai_moderation_and_jw_bot',
    description: 'Create reports table for AI + human moderation and initialize @jw official AI assistant with persistent E2EE keys',
    up: (db: Database.Database) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_bot_config (
          uid TEXT PRIMARY KEY,
          public_key TEXT NOT NULL,
          private_key_pkcs8 TEXT NOT NULL,
          public_key_fingerprint TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS reports (
          id TEXT PRIMARY KEY,
          tweet_id TEXT NOT NULL,
          root_tweet_id TEXT DEFAULT NULL,
          is_comment INTEGER NOT NULL DEFAULT 0,
          target_author_id TEXT NOT NULL,
          reporter_id TEXT NOT NULL,
          category TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          tweet_snapshot_text TEXT DEFAULT '',
          tweet_snapshot_images TEXT DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'PENDING',
          ai_verdict TEXT DEFAULT NULL,
          ai_confidence REAL DEFAULT 0,
          ai_actions TEXT DEFAULT '[]',
          ai_reason TEXT DEFAULT '',
          admin_action TEXT DEFAULT '',
          admin_note TEXT DEFAULT '',
          resolved_by TEXT DEFAULT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_reports_status_created ON reports(status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_reports_tweet ON reports(tweet_id);
        CREATE INDEX IF NOT EXISTS idx_reports_created ON reports(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_reports_target_author ON reports(target_author_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports(reporter_id, created_at DESC);
      `);

      ensureJwBotAccount(db);
    }
  },
  {
    version: '021_aiyu_yhf_bot_and_jnfls_crawler',
    description: 'Initialize @yhf (AI 伴学助手) Aiyu heavy-yandere AI agent, first-person diary memory store, and JNFLS official website index',
    up: (db: Database.Database) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS aiyu_memories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bot_uid TEXT NOT NULL,
          user_uid TEXT NOT NULL,
          content TEXT NOT NULL,
          is_pinned INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_aiyu_mem_bot_user ON aiyu_memories(bot_uid, user_uid, is_pinned DESC, created_at ASC);

        CREATE TABLE IF NOT EXISTS jnfls_pages (
          url TEXT PRIMARY KEY,
          col_key TEXT NOT NULL,
          col_name TEXT NOT NULL,
          page_type TEXT NOT NULL DEFAULT 'article',
          title TEXT NOT NULL,
          pub_date TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          images_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_jnfls_pages_col ON jnfls_pages(col_key, pub_date DESC);
        CREATE INDEX IF NOT EXISTS idx_jnfls_pages_updated ON jnfls_pages(updated_at DESC);
      `);
      ensureYhfBotAccount(db);
    }
  },
  {
    version: '022_device_fingerprint_and_smart_antispam',
    description: 'Add device/hardware fingerprint tracking, banned_devices table, and shared-IP safe ban_mode',
    up: (db: Database.Database) => {
      const userCols = new Set(
        (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (!userCols.has('register_device_id')) {
        db.exec('ALTER TABLE users ADD COLUMN register_device_id TEXT DEFAULT NULL;');
      }
      if (!userCols.has('last_device_id')) {
        db.exec('ALTER TABLE users ADD COLUMN last_device_id TEXT DEFAULT NULL;');
      }
      if (!userCols.has('hw_fingerprint')) {
        db.exec('ALTER TABLE users ADD COLUMN hw_fingerprint TEXT DEFAULT NULL;');
      }

      const tweetCols = new Set(
        (db.prepare('PRAGMA table_info(tweets)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (!tweetCols.has('author_device_id')) {
        db.exec('ALTER TABLE tweets ADD COLUMN author_device_id TEXT DEFAULT NULL;');
      }
      if (!tweetCols.has('author_hw_fp')) {
        db.exec('ALTER TABLE tweets ADD COLUMN author_hw_fp TEXT DEFAULT NULL;');
      }

      const banIpCols = new Set(
        (db.prepare('PRAGMA table_info(banned_ips)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (!banIpCols.has('ban_mode')) {
        db.exec("ALTER TABLE banned_ips ADD COLUMN ban_mode TEXT NOT NULL DEFAULT 'strict';");
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS banned_devices (
          rule_key TEXT PRIMARY KEY,
          rule_type TEXT NOT NULL DEFAULT 'device',
          reason TEXT NOT NULL DEFAULT '',
          banned_by TEXT NOT NULL DEFAULT 'admin',
          created_at INTEGER NOT NULL,
          expires_at INTEGER DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_users_device_id ON users(last_device_id);
        CREATE INDEX IF NOT EXISTS idx_users_reg_device_id ON users(register_device_id);
        CREATE INDEX IF NOT EXISTS idx_users_hw_fp ON users(hw_fingerprint);
        CREATE INDEX IF NOT EXISTS idx_tweets_device ON tweets(author_device_id, author_hw_fp);
      `);
    }
  },
  {
    version: '023_sub_admin_and_visibility_lock',
    description: 'Add is_sub_admin to users and visibility_locked / visibility_locked_by to tweets',
    up: (db: Database.Database) => {
      const userCols = new Set(
        (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name)
      );
      if (!userCols.has('is_sub_admin')) {
        db.exec('ALTER TABLE users ADD COLUMN is_sub_admin INTEGER NOT NULL DEFAULT 0;');
      }

      const tweetCols = new Set(
        (db.prepare('PRAGMA table_info(tweets)').all() as { name: string }[]).map((c) => c.name)
      );
      if (!tweetCols.has('visibility_locked')) {
        db.exec('ALTER TABLE tweets ADD COLUMN visibility_locked INTEGER NOT NULL DEFAULT 0;');
      }
      if (!tweetCols.has('visibility_locked_by')) {
        db.exec('ALTER TABLE tweets ADD COLUMN visibility_locked_by TEXT DEFAULT NULL;');
      }

      db.exec('CREATE INDEX IF NOT EXISTS idx_users_sub_admin ON users(is_sub_admin);');
    }
  },
  {
    version: '024_sub_admin_audit_logs',
    description: 'Create sub_admin_audit_logs table for pushing all sub-admin actions to chief admin',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sub_admin_audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          operator_uid TEXT NOT NULL,
          operator_account TEXT NOT NULL,
          operator_nickname TEXT NOT NULL,
          operator_avatar TEXT NOT NULL DEFAULT '/assets/avatars/default.png',
          action_type TEXT NOT NULL,
          action_label TEXT NOT NULL,
          target_tweet_id TEXT DEFAULT NULL,
          target_tweet_snippet TEXT DEFAULT '',
          target_author_uid TEXT DEFAULT NULL,
          target_author_account TEXT DEFAULT NULL,
          target_author_nickname TEXT DEFAULT NULL,
          is_anonymous_post INTEGER NOT NULL DEFAULT 0,
          detail_text TEXT DEFAULT '',
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_sub_admin_audit_created_at
          ON sub_admin_audit_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sub_admin_audit_operator
          ON sub_admin_audit_logs(operator_uid, created_at DESC);
      `);
    }
  },
  {
    version: '025_e2ee_key_history_and_pem_fix',
    description: 'Add e2ee_key_history ring column to users and normalize any PEM-armored public keys',
    up: (db) => {
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      if (!userCols.some((c) => c.name === 'e2ee_key_history')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_key_history TEXT DEFAULT NULL;');
      }

      // 清洗任何包含 PEM 装甲头尾或换行空白字符的公钥（如压测/外部客户端提交的 -----BEGIN PUBLIC KEY-----）
      const pemUsers = db
        .prepare(
          "SELECT uid, public_key FROM users WHERE public_key LIKE '%BEGIN%' OR public_key LIKE '%' || char(10) || '%' OR public_key LIKE '%' || char(13) || '%'"
        )
        .all() as { uid: string; public_key: string }[];

      const updateUserKeyStmt = db.prepare(
        'UPDATE users SET public_key = ?, public_key_fingerprint = ? WHERE uid = ?'
      );
      for (const u of pemUsers) {
        const cleaned = normalizeSpkiBase64(u.public_key);
        if (cleaned) {
          const hash = crypto
            .createHash('sha256')
            .update(Buffer.from(cleaned, 'base64'))
            .digest();
          const hex = hash.slice(0, 16).toString('hex').toUpperCase();
          const pairs = hex.match(/.{2}/g);
          const fp = pairs ? `FP: ${pairs.join(':')}` : `FP: ${hex}`;
          updateUserKeyStmt.run(cleaned, fp, u.uid);
        }
      }

      // 同步修正匿名帖快照公钥，确保已换钥的匿名发帖者公钥与最新活跃公钥一致
      db.exec(`
        UPDATE tweets
        SET anon_e2ee_public_key = (
          SELECT u.public_key FROM users u WHERE u.uid = tweets.author_id
        )
        WHERE is_anonymous = 1
          AND EXISTS (
            SELECT 1 FROM users u
            WHERE u.uid = tweets.author_id
              AND u.public_key IS NOT NULL
              AND length(u.public_key) > 0
          );
      `);
    }
  },
  {
    version: '026_app_settings_ai_model_switch',
    description: 'Add app_settings key-value table for admin-switchable AI bot models',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          updated_by TEXT DEFAULT NULL
        );
      `);
    }
  },
  {
    version: '027_user_phone_binding',
    description: 'Add optional encrypted phone binding columns and SMS verification code table',
    up: (db) => {
      applyPhoneBindingSchema(db);
    }
  },
  {
    version: '028_announcements_and_pinned_posts',
    description: 'Add announcements, per-user announcement read/popup state, and home-feed pinned posts',
    up: (db) => {
      applyAnnouncementSchema(db);
    }
  },
  {
    version: '029_seen_pinned_announcements',
    description: 'Track seen pinned announcement version keys per user so viewed pinned announcements disappear on refresh',
    up: (db) => {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(announcement_user_state)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!cols.has('seen_pinned_keys')) {
        db.exec("ALTER TABLE announcement_user_state ADD COLUMN seen_pinned_keys TEXT NOT NULL DEFAULT '[]';");
      }
    }
  },
  {
    version: '030_ai_weekly_quota_and_hydrogen_model',
    description: 'Create ai_usage_logs weekly USD ledger and upgrade Gemini 3.8 Flash defaults to gemini-4-hydrogen-xhigh',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_usage_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT NOT NULL,
          week_key TEXT NOT NULL,
          scope TEXT NOT NULL,
          model TEXT NOT NULL,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          cost_micros INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_usage_uid_week ON ai_usage_logs(uid, week_key);
        CREATE INDEX IF NOT EXISTS idx_ai_usage_created_at ON ai_usage_logs(created_at);
      `);
      db.prepare(
        `UPDATE app_settings
         SET value = 'gemini-4-hydrogen-xhigh', updated_at = ?
         WHERE key LIKE 'ai_model_%' AND value LIKE 'gemini-3.8-flash%'`
      ).run(Date.now());
    }
  },
  {
    version: '031_ai_usage_phone_hash',
    description: 'Add phone_hash column and composite index to ai_usage_logs so Campus Study weekly quota follows bound phone',
    up: (db) => {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(ai_usage_logs)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!cols.has('phone_hash')) {
        db.exec('ALTER TABLE ai_usage_logs ADD COLUMN phone_hash TEXT DEFAULT NULL;');
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_ai_usage_phone_week ON ai_usage_logs(phone_hash, week_key);
        UPDATE ai_usage_logs
        SET phone_hash = (
          SELECT TRIM(users.phone_hash)
          FROM users
          WHERE users.uid = ai_usage_logs.uid
            AND users.phone_hash IS NOT NULL
            AND TRIM(users.phone_hash) != ''
        )
        WHERE phone_hash IS NULL AND scope = 'study';
      `);
    }
  },
  {
    version: '032_standalone_clubs_system',
    description: 'Create 14 standalone club_* tables and indexes with zero alteration to existing tables',
    up: (db) => {
      applyClubsSchema(db);
    }
  },
  {
    version: '033_gemini4_multiselect_settings',
    description: 'Normalize ai_model_* settings to Gemini 4 series multi-select JSON arrays',
    up: (db) => {
      const normalizeSlug = (raw: string): string => {
        const s = String(raw || '').trim().replace(/^.*\//, '');
        if (/^gemini-4-hydrogen/i.test(s) || /^4h$/i.test(s) || /^gemini-3/i.test(s)) {
          return 'gemini-4-hydrogen';
        }
        if (/^gemini-4-carbon/i.test(s)) return 'gemini-4-carbon';
        if (/^gemini-4-argon/i.test(s)) return 'gemini-4-argon';
        if (/^gemini-4-neon/i.test(s)) return 'gemini-4-neon';
        return '';
      };

      const rows = db
        .prepare("SELECT key, value FROM app_settings WHERE key LIKE 'ai_model_%'")
        .all() as Array<{ key: string; value: string }>;

      const now = Date.now();
      const stmt = db.prepare(
        'UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?'
      );

      for (const row of rows) {
        const trimmed = String(row.value || '').trim();
        let items: string[] = [];
        if (trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) items = parsed.map(String);
          } catch {
            items = [];
          }
        } else if (trimmed) {
          items = [trimmed];
        }

        const normalized = Array.from(
          new Set(items.map(normalizeSlug).filter(Boolean))
        );

        let finalModels: string[];
        if (row.key === 'ai_model_study_verified') {
          const primary = normalized[0] || 'gemini-4-carbon';
          finalModels = Array.from(
            new Set([
              primary,
              ...normalized,
              'gemini-4-carbon',
              'gemini-4-argon',
              'gemini-4-neon',
              'gemini-4-hydrogen'
            ])
          );
        } else {
          finalModels = normalized.length > 0 ? normalized : ['gemini-4-hydrogen'];
        }

        stmt.run(JSON.stringify(finalModels), now, row.key);
      }
    }
  },
  {
    version: '034_deepseek_v4_models',
    description: 'Enable deepseek-v4-pro and deepseek-v4.1-flash in verified Study multi-select pool',
    up: (db) => {
      const row = db
        .prepare("SELECT value FROM app_settings WHERE key = 'ai_model_study_verified' LIMIT 1")
        .get() as { value?: string } | undefined;
      if (!row || !row.value) return;
      try {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed)) {
          const merged = Array.from(
            new Set([
              ...parsed.map((x) => String(x || '').trim()).filter(Boolean),
              'deepseek-v4-pro',
              'deepseek-v4.1-flash'
            ])
          );
          db.prepare(
            "UPDATE app_settings SET value = ?, updated_at = ? WHERE key = 'ai_model_study_verified'"
          ).run(JSON.stringify(merged), Date.now());
        }
      } catch {
        // ignore non-JSON
      }
    }
  },
  {
    version: '035_step1_token_replay_guard',
    description: 'Create consumed_step1_tokens table to enforce single-use step1Token consumption and prevent replay attacks',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS consumed_step1_tokens (
          token_hash TEXT PRIMARY KEY,
          uid TEXT NOT NULL,
          account TEXT NOT NULL,
          consumed_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_consumed_step1_expires ON consumed_step1_tokens(expires_at);
      `);
    }
  },
  {
    version: '036_e2ee_pin_lockout',
    description: 'Add account-level E2EE PIN failed attempts and lockout timestamp columns to users table',
    up: (db) => {
      const userCols = new Set(
        (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (!userCols.has('e2ee_pin_failed_attempts')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_failed_attempts INTEGER NOT NULL DEFAULT 0;');
      }
      if (!userCols.has('e2ee_pin_locked_until')) {
        db.exec('ALTER TABLE users ADD COLUMN e2ee_pin_locked_until INTEGER NOT NULL DEFAULT 0;');
      }
    }
  },
  {
    version: '037_user_traffic_weight',
    description: 'Add author-level recommendation traffic_weight column to users table (default 1.0)',
    up: (db) => {
      const userCols = new Set(
        (db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name)
      );
      if (!userCols.has('traffic_weight')) {
        db.exec('ALTER TABLE users ADD COLUMN traffic_weight REAL NOT NULL DEFAULT 1.0;');
      }
    }
  },
  {
    version: '038_douyin_streak_tables',
    description: 'Create douyin_streak_bindings and douyin_streak_logs tables and default app settings',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS douyin_streak_bindings (
          uid TEXT PRIMARY KEY,
          streak_account_id TEXT NOT NULL UNIQUE,
          consent_accepted_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          session_status TEXT NOT NULL DEFAULT 'unknown',
          selected_count INTEGER NOT NULL DEFAULT 0,
          last_run_at INTEGER DEFAULT NULL,
          last_run_ok INTEGER NOT NULL DEFAULT 0,
          last_run_failed INTEGER NOT NULL DEFAULT 0,
          last_run_skipped INTEGER NOT NULL DEFAULT 0,
          last_error TEXT DEFAULT '',
          expired_notified_at INTEGER DEFAULT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_streak_bindings_status ON douyin_streak_bindings(status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS douyin_streak_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT NOT NULL,
          event_type TEXT NOT NULL,
          trigger_type TEXT DEFAULT 'manual',
          ok_count INTEGER NOT NULL DEFAULT 0,
          failed_count INTEGER NOT NULL DEFAULT 0,
          skipped_count INTEGER NOT NULL DEFAULT 0,
          logged_out INTEGER NOT NULL DEFAULT 0,
          detail TEXT DEFAULT '',
          created_at INTEGER NOT NULL,
          FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_streak_logs_uid_time ON douyin_streak_logs(uid, created_at DESC);
      `);

      const now = Date.now();
      const upsertSetting = db.prepare(
        'INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)'
      );
      upsertSetting.run('streak_enabled', '1', now);
      upsertSetting.run('streak_require_phone', '1', now);
      upsertSetting.run('streak_max_users', '50', now);
      upsertSetting.run('streak_max_friends_per_user', '10', now);
      upsertSetting.run('streak_proxy_url', '', now);
    }
  },
  {
    version: '039_kimi_k31_pro_model',
    description: 'Enable kimi-k3.1-pro across Campus Study pools and add failover support to @jw',
    up: (db) => {
      const now = Date.now();
      const upsertPool = (key: string, prepend: boolean): void => {
        const row = db
          .prepare('SELECT value FROM app_settings WHERE key = ? LIMIT 1')
          .get(key) as { value?: string } | undefined;
        if (!row || !row.value) return;
        try {
          const parsed = JSON.parse(row.value);
          if (!Array.isArray(parsed)) return;
          const clean = parsed.map((x) => String(x || '').trim()).filter(Boolean);
          const merged = prepend
            ? Array.from(new Set(['kimi-k3.1-pro', ...clean]))
            : Array.from(new Set([...clean, 'kimi-k3.1-pro']));
          db.prepare('UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ?').run(
            JSON.stringify(merged),
            now,
            key
          );
        } catch {
          // ignore non-JSON
        }
      };

      upsertPool('ai_model_study_verified', true);
      upsertPool('ai_model_study_free', false);
      upsertPool('ai_model_jw', false);
    }
  }
];

/**
 * 自动运行未应用的迁移
 */
function runBootstrapMigrations(db: Database.Database): void {
  // 创建迁移历史记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version TEXT NOT NULL UNIQUE,
      description TEXT,
      applied_at INTEGER NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[];
  const appliedSet = new Set(appliedRows.map((r) => r.version));

  for (const migration of MIGRATIONS) {
    if (!appliedSet.has(migration.version)) {
      const applyTx = db.transaction(() => {
        migration.up(db);
        db.prepare(
          'INSERT INTO schema_migrations (version, description, applied_at) VALUES (?, ?, ?)'
        ).run(migration.version, migration.description, Date.now());
      });
      applyTx();
    }
  }
}

/**
 * 初始化并配置 SQLite 连接
 */
function createDatabaseConnection(): Database.Database {
  const dbPath = getDatabasePath();
  const dbDir = path.dirname(dbPath);

  // 保证宿主数据目录存在
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const db = new Database(dbPath, {
    verbose: process.env.NODE_ENV === 'development' && process.env.DEBUG_SQL === 'true'
      ? (msg: unknown) => console.log('[SQL]', msg)
      : undefined
  });

  // 立即缓存全局单例，防止初始化迁移/种子调用触发二次递归
  globalThis.__campusDbInstance = db;

  // 生产级 PRAGMA 优化配置
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  const sqliteCacheSizeKb = process.env.SQLITE_CACHE_SIZE_KB
    ? parseInt(process.env.SQLITE_CACHE_SIZE_KB, 10)
    : 8000;
  db.pragma(`cache_size = -${sqliteCacheSizeKb}`); // 约 8MB 页面缓存 (压降 56MB 内存)
  db.pragma('wal_autocheckpoint = 1000'); // 4MB 自动回写，防止 WAL 无限增大
  db.pragma('temp_store = MEMORY');
  db.pragma('busy_timeout = 5000'); // 5秒锁等待

  // 执行 DDL 自动迁移
  runBootstrapMigrations(db);

  // 幂等注入测试种子数据
  seedDatabase(db);

  return db;
}

/**
 * 获取 SQLite 单例实例（防止 Next.js HMR 热重载导致句柄泄漏）
 */
export function getDb(): Database.Database {
  if (!globalThis.__campusDbInstance) {
    globalThis.__campusDbInstance = createDatabaseConnection();
    globalThis.__campusDbMigrationCount = MIGRATIONS.length;
  } else if (globalThis.__campusDbMigrationCount !== MIGRATIONS.length) {
    runBootstrapMigrations(globalThis.__campusDbInstance);
    globalThis.__campusDbMigrationCount = MIGRATIONS.length;
  }
  return globalThis.__campusDbInstance;
}

/**
 * 事务执行高阶包装函数
 */
export function runTransaction<T>(action: (db: Database.Database) => T): T {
  const db = getDb();
  const tx = db.transaction(() => action(db));
  return tx();
}
