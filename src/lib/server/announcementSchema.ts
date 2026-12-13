// src/lib/server/announcementSchema.ts
// 公告、公告阅读/弹窗状态、首页置顶帖子的表结构（迁移 028/029 与单元测试共用）
import type Database from 'better-sqlite3';

export function applyAnnouncementSchema(db: Pick<Database.Database, 'exec'>): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      images TEXT NOT NULL DEFAULT '[]',
      author_uid TEXT NOT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      pinned_at INTEGER DEFAULT NULL,
      is_popup INTEGER NOT NULL DEFAULT 0,
      popup_at INTEGER DEFAULT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_list
      ON announcements(is_pinned DESC, pinned_at DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_announcements_created
      ON announcements(created_at);
    -- 同一时间只允许一个弹窗公告
    CREATE UNIQUE INDEX IF NOT EXISTS idx_announcements_single_popup
      ON announcements(is_popup) WHERE is_popup = 1;

    -- 每个用户的公告已读时间、已关闭的弹窗、以及已在首页看过的置顶公告版本集合
    CREATE TABLE IF NOT EXISTS announcement_user_state (
      uid TEXT PRIMARY KEY,
      last_read_at INTEGER NOT NULL DEFAULT 0,
      dismissed_popup_key TEXT DEFAULT NULL,
      seen_pinned_keys TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    -- 首页置顶帖子（帖子被删除时自动移除置顶）
    CREATE TABLE IF NOT EXISTS pinned_posts (
      tweet_id TEXT PRIMARY KEY,
      pinned_by TEXT NOT NULL,
      pinned_at INTEGER NOT NULL,
      FOREIGN KEY (tweet_id) REFERENCES tweets(id) ON DELETE CASCADE
    );
  `);
}
