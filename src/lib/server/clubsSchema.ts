// src/lib/server/clubsSchema.ts
import type Database from 'better-sqlite3';

export const CLUB_TABLE_NAMES = [
  'clubs',
  'club_applications',
  'club_memberships',
  'club_invite_codes',
  'club_posts',
  'club_post_likes',
  'club_post_comments',
  'club_albums',
  'club_album_likes',
  'club_events',
  'club_event_rsvps',
  'club_announcements',
  'club_announcement_reads',
  'club_questions'
] as const;

export function applyClubsSchema(db: Pick<Database.Database, 'exec'>): void {
  db.exec(`
    -- 1. 社团主表
    CREATE TABLE IF NOT EXISTS clubs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      name_en TEXT DEFAULT NULL,
      category TEXT NOT NULL,
      campus_division TEXT NOT NULL DEFAULT 'ALL',
      recruiting_status TEXT NOT NULL DEFAULT 'OPEN',
      avatar_url TEXT DEFAULT NULL,
      banner_url TEXT DEFAULT NULL,
      bio TEXT NOT NULL DEFAULT '',
      schedule_info TEXT DEFAULT NULL,
      location_info TEXT DEFAULT NULL,
      join_guide TEXT DEFAULT NULL,
      featured_quote TEXT DEFAULT NULL,
      owner_user_id TEXT DEFAULT NULL,
      custom_badge_url TEXT DEFAULT NULL,
      badge_color TEXT NOT NULL DEFAULT '#1D9BF0',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      member_count INTEGER NOT NULL DEFAULT 0,
      follower_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clubs_status_div ON clubs(status, campus_division, category);
    CREATE INDEX IF NOT EXISTS idx_clubs_slug ON clubs(slug);

    -- 2. 入驻与认领申请表
    CREATE TABLE IF NOT EXISTS club_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      applicant_user_id TEXT NOT NULL,
      target_club_id INTEGER DEFAULT NULL,
      club_name TEXT NOT NULL,
      name_en TEXT DEFAULT NULL,
      campus_division TEXT NOT NULL DEFAULT 'ALL',
      category TEXT NOT NULL,
      avatar_url TEXT DEFAULT NULL,
      bio TEXT NOT NULL DEFAULT '',
      schedule_info TEXT DEFAULT NULL,
      location_info TEXT DEFAULT NULL,
      contact_note TEXT NOT NULL,
      proof_images TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'PENDING',
      reviewer_id TEXT DEFAULT NULL,
      review_remark TEXT DEFAULT NULL,
      created_at INTEGER NOT NULL,
      reviewed_at INTEGER DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_club_app_status ON club_applications(status, created_at DESC);

    -- 3. 正交双轨成员关系表
    CREATE TABLE IF NOT EXISTS club_memberships (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      is_following INTEGER NOT NULL DEFAULT 0,
      member_role TEXT NOT NULL DEFAULT 'NONE',
      apply_reason TEXT DEFAULT NULL,
      real_name_note TEXT DEFAULT NULL,
      title_label TEXT DEFAULT NULL,
      joined_via TEXT DEFAULT NULL,
      joined_at INTEGER DEFAULT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uk_club_member ON club_memberships(club_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_user_member_role ON club_memberships(user_id, member_role);
    CREATE INDEX IF NOT EXISTS idx_club_role_list ON club_memberships(club_id, member_role);

    -- 4. 6 位动态入团口令表
    CREATE TABLE IF NOT EXISTS club_invite_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      max_uses INTEGER DEFAULT NULL,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER DEFAULT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invite_club_active ON club_invite_codes(club_id, is_active);

    -- 5. 社团独立动态表
    CREATE TABLE IF NOT EXISTS club_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      author_user_id TEXT NOT NULL,
      post_as_club INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'PUBLIC',
      content TEXT NOT NULL,
      media_urls TEXT NOT NULL DEFAULT '[]',
      is_featured INTEGER NOT NULL DEFAULT 0,
      like_count INTEGER NOT NULL DEFAULT 0,
      comment_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_club_posts_feed ON club_posts(club_id, visibility, is_featured DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_public_square_feed ON club_posts(visibility, created_at DESC);

    -- 6. 社团动态点赞表
    CREATE TABLE IF NOT EXISTS club_post_likes (
      post_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (post_id, user_id)
    );

    -- 7. 社团动态评论表
    CREATE TABLE IF NOT EXISTS club_post_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL,
      author_user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_club_comment_post ON club_post_comments(post_id, created_at ASC);

    -- 8. 置顶精选画廊相册表
    CREATE TABLE IF NOT EXISTS club_albums (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT NULL,
      cover_url TEXT NOT NULL,
      media_urls TEXT NOT NULL DEFAULT '[]',
      like_count INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_album_club_sort ON club_albums(club_id, sort_order ASC, created_at DESC);

    -- 9. 精选画廊点赞表
    CREATE TABLE IF NOT EXISTS club_album_likes (
      album_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (album_id, user_id)
    );

    -- 10. 社团活动表
    CREATE TABLE IF NOT EXISTS club_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      creator_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      cover_url TEXT DEFAULT NULL,
      location TEXT NOT NULL,
      start_time INTEGER NOT NULL,
      end_time INTEGER NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'PUBLIC',
      max_participants INTEGER DEFAULT NULL,
      participant_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'UPCOMING',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_event_club_time ON club_events(club_id, status, start_time ASC);

    -- 11. 社团活动报名与现场签到表
    CREATE TABLE IF NOT EXISTS club_event_rsvps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      note TEXT DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'GOING',
      checked_in_at INTEGER DEFAULT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uk_event_user ON club_event_rsvps(event_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_rsvp_event_status ON club_event_rsvps(event_id, status);

    -- 12. 社团内部公告与强提醒表
    CREATE TABLE IF NOT EXISTS club_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      author_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      event_time TEXT DEFAULT NULL,
      event_location TEXT DEFAULT NULL,
      is_popup INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 1,
      ack_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ann_club_created ON club_announcements(club_id, is_pinned DESC, created_at DESC);

    -- 13. 社团公告已读确认回执表
    CREATE TABLE IF NOT EXISTS club_announcement_reads (
      announcement_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      read_at INTEGER NOT NULL,
      PRIMARY KEY (announcement_id, user_id)
    );

    -- 14. 站内公开问答咨询箱表
    CREATE TABLE IF NOT EXISTS club_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      club_id INTEGER NOT NULL,
      asker_id TEXT NOT NULL,
      is_anonymous INTEGER NOT NULL DEFAULT 0,
      question TEXT NOT NULL,
      answer TEXT DEFAULT NULL,
      answered_by TEXT DEFAULT NULL,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at INTEGER NOT NULL,
      answered_at INTEGER DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_question_club_status ON club_questions(club_id, status, is_pinned DESC, created_at DESC);
  `);
}
