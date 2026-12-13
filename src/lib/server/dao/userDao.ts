// src/lib/server/dao/userDao.ts
import crypto from 'crypto';
import { getDb, runTransaction } from '../db';
import type { UserEntity, CreateUserDTO } from '../types/db';
import { invalidateFeedCache } from '../cache';
import { isLoopbackIp, normalizeIp } from '../ipBan';
import {
  YHF_BOT_UID,
  isYhfBotHidden,
  buildExcludeYhfUserSql,
  buildExcludeYhfTweetSql
} from '../yhfFilter';
import { JW_BOT_UID, JW_BOT_ACCOUNT, YHF_BOT_ACCOUNT } from '@lib/ai-bots';
import {
  hashPassword,
  verifyPassword,
  recordUserActivity,
  markUserOffline,
  clearUsersPresenceInMemory,
  isUserCurrentlyOnline,
  getEffectiveLastSeenAt,
  resolveUserVerification,
  getBeijingDateStr,
  ONLINE_WINDOW_MS
} from '../auth';

export {
  hashPassword,
  verifyPassword,
  recordUserActivity,
  markUserOffline,
  isUserCurrentlyOnline,
  getEffectiveLastSeenAt,
  resolveUserVerification,
  getBeijingDateStr,
  ONLINE_WINDOW_MS
};

const PROTECTED_SYSTEM_UIDS = new Set<string>(['10000001', JW_BOT_UID, YHF_BOT_UID]);
const PROTECTED_SYSTEM_ACCOUNTS = new Set<string>(['admin', JW_BOT_ACCOUNT, YHF_BOT_ACCOUNT]);

function isProtectedSystemAccountOrUid(val: string | null | undefined): boolean {
  if (!val) return false;
  const clean = String(val).trim().toLowerCase();
  return PROTECTED_SYSTEM_UIDS.has(clean) || PROTECTED_SYSTEM_ACCOUNTS.has(clean);
}

/**
 * 生成 8 位纯数字唯一 UID (范围: 10000000 ~ 99999999)
 */
export function generateUniqueNumericUid(): string {
  const db = getDb();
  const checkStmt = db.prepare('SELECT 1 FROM users WHERE uid = ? LIMIT 1');
  const checkReservedStmt = db.prepare('SELECT 1 FROM reserved_accounts WHERE uid = ? LIMIT 1');

  for (let attempt = 0; attempt < 20; attempt++) {
    // 密码学安全随机整数
    const numericId = crypto.randomInt(10000000, 100000000).toString();
    if (PROTECTED_SYSTEM_UIDS.has(numericId)) continue;
    const existsInUsers = checkStmt.get(numericId);
    const existsInReserved = checkReservedStmt.get(numericId);
    if (!existsInUsers && !existsInReserved) {
      return numericId;
    }
  }
  return (10000000 + (Date.now() % 90000000)).toString();
}

/**
 * 检查账号是否已被占用 (包括系统保护智能体账号、正式用户表和有效预留表)
 */
export function isAccountTaken(account: string): boolean {
  const trimmed = account.trim();
  if (isProtectedSystemAccountOrUid(trimmed)) return true;

  const db = getDb();
  const now = Date.now();

  const userExists = db.prepare('SELECT 1 FROM users WHERE account = ? COLLATE NOCASE LIMIT 1').get(trimmed);
  if (userExists) return true;

  const reservedExists = db.prepare('SELECT 1 FROM reserved_accounts WHERE account = ? COLLATE NOCASE AND expires_at > ? LIMIT 1').get(trimmed, now);
  return !!reservedExists;
}

/**
 * 并发安全预留账号（Step 1 阶段原子写入预留表）
 * 若账号已存在或正在被并发注册，将抛出冲突错误或返回 false
 */
export function reserveAccount(account: string, uid: string, token: string, expiresInMs = 15 * 60 * 1000): boolean {
  const trimmed = account.trim();
  if (isProtectedSystemAccountOrUid(trimmed) || isProtectedSystemAccountOrUid(uid)) {
    return false;
  }
  const now = Date.now();
  const expiresAt = now + expiresInMs;

  return runTransaction((db) => {
    // 1. 清理已过期的预留
    db.prepare('DELETE FROM reserved_accounts WHERE expires_at < ?').run(now);

    // 2. 检查 users 表
    const user = db.prepare('SELECT 1 FROM users WHERE account = ? COLLATE NOCASE LIMIT 1').get(trimmed);
    if (user) {
      return false;
    }

    // 3. 尝试插入预留表 (利用 account UNIQUE 约束保证并发互斥)
    try {
      db.prepare(`
        INSERT INTO reserved_accounts (account, uid, token, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(trimmed, uid, token, expiresAt);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * 创建新用户（两步注册完成后最终落库）
 */
export function createUser(data: CreateUserDTO): UserEntity {
  const db = getDb();
  const now = Date.now();
  const uid = data.uid || generateUniqueNumericUid();
  const trimmedAccount = data.account.trim();
  const cleanRegIp =
    data.registerIp && !isLoopbackIp(data.registerIp) ? normalizeIp(data.registerIp) : null;
  const cleanRegDid = data.registerDeviceId ? String(data.registerDeviceId).trim().toLowerCase() : null;
  const cleanHwFp = data.hwFingerprint ? String(data.hwFingerprint).trim().toLowerCase() : null;

  return runTransaction((dbInstance) => {
    const insertStmt = dbInstance.prepare(`
      INSERT INTO users (
        uid, account, password_hash, password_salt, nickname, avatar_url,
        banner_url, bio, gender,
        birthday, grade, class_name, public_key, public_key_fingerprint,
        e2ee_auto_private_key,
        register_ip, last_ip, register_device_id, last_device_id, hw_fingerprint,
        created_at, updated_at
      ) VALUES (
        @uid, @account, @password_hash, @password_salt, @nickname, @avatar_url,
        @banner_url, @bio, @gender,
        @birthday, @grade, @class_name, @public_key, @public_key_fingerprint,
        @e2ee_auto_private_key,
        @register_ip, @last_ip, @register_device_id, @last_device_id, @hw_fingerprint,
        @created_at, @updated_at
      )
    `);

    insertStmt.run({
      uid,
      account: trimmedAccount,
      password_hash: data.passwordHash,
      password_salt: data.passwordSalt,
      nickname: data.nickname.trim(),
      avatar_url: data.avatarUrl || '/assets/avatars/default.png',
      banner_url: data.bannerUrl || null,
      bio: data.bio ? data.bio.trim() : '',
      gender: data.gender ? data.gender.trim() : '',
      birthday: data.birthday || '',
      grade: data.grade || '',
      class_name: data.className || '',
      public_key: data.publicKey,
      public_key_fingerprint: data.publicKeyFingerprint,
      e2ee_auto_private_key: data.e2eeAutoPrivateKey || null,
      register_ip: cleanRegIp,
      last_ip: cleanRegIp,
      register_device_id: cleanRegDid,
      last_device_id: cleanRegDid,
      hw_fingerprint: cleanHwFp,
      created_at: now,
      updated_at: now
    });

    // 清理可能存在的预留
    dbInstance.prepare('DELETE FROM reserved_accounts WHERE account = ? COLLATE NOCASE').run(trimmedAccount);

    const created = findUserByUid(uid);
    if (!created) {
      throw new Error(`Failed to retrieve user after creation: ${uid}`);
    }
    return created;
  });
}

/**
 * 按 8 位数字 UID 查找用户
 */
export function findUserByUid(uid: string): UserEntity | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM users WHERE uid = ? LIMIT 1');
  const row = stmt.get(uid);
  return (row as UserEntity) || null;
}

/**
 * 批量按 UID 查询用户 (消除 N+1 循环查库性能瓶颈)
 */
export function findUsersByUids(uids: string[]): UserEntity[] {
  if (!uids || uids.length === 0) return [];
  const uniqueUids = Array.from(new Set(uids.filter(Boolean)));
  if (uniqueUids.length === 0) return [];

  const db = getDb();
  const placeholders = uniqueUids.map(() => '?').join(',');
  const stmt = db.prepare(`SELECT * FROM users WHERE uid IN (${placeholders})`);
  return stmt.all(...uniqueUids) as UserEntity[];
}

/**
 * 批量按 UID 查询用户并构建 UID -> UserEntity 映射表
 */
export function findUsersMapByUids(uids: string[]): Map<string, UserEntity> {
  const users = findUsersByUids(uids);
  const map = new Map<string, UserEntity>();
  for (const user of users) {
    map.set(user.uid, user);
  }
  return map;
}

/**
 * 按登录账号 (account) 查找用户（大小写不敏感）
 */
export function findUserByAccount(account: string): UserEntity | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM users WHERE account = ? COLLATE NOCASE LIMIT 1');
  const row = stmt.get(account.trim());
  return (row as UserEntity) || null;
}

/**
 * 按账号或 UID 统一检索用户
 */
export function findUserByAccountOrUid(identifier: string): UserEntity | null {
  const trimmed = identifier.trim();
  if (/^\d{8}$/.test(trimmed)) {
    const byUid = findUserByUid(trimmed);
    if (byUid) return byUid;
  }
  return findUserByAccount(trimmed);
}

/**
 * 更新用户个人资料
 */
export function updateUserProfile(
  uid: string,
  updates: Partial<
    Pick<
      UserEntity,
      | 'nickname'
      | 'bio'
      | 'gender'
      | 'avatar_url'
      | 'banner_url'
      | 'verified'
      | 'location'
      | 'website'
      | 'pinned_tweet_id'
      | 'hide_likes'
      | 'hide_bookmarks'
      | 'reduce_duplicate_recs'
    >
  >
): boolean {
  const db = getDb();
  const allowedFields = [
    'nickname',
    'bio',
    'gender',
    'avatar_url',
    'banner_url',
    'verified',
    'location',
    'website',
    'pinned_tweet_id',
    'hide_likes',
    'hide_bookmarks',
    'reduce_duplicate_recs'
  ];
  const setClauses: string[] = [];
  const params: Record<string, unknown> = { uid, updated_at: Date.now() };

  for (const [key, val] of Object.entries(updates)) {
    if (allowedFields.includes(key) && val !== undefined) {
      setClauses.push(`${key} = @${key}`);
      params[key] = val;
    }
  }

  if (setClauses.length === 0) return false;
  setClauses.push('updated_at = @updated_at');

  const sql = `UPDATE users SET ${setClauses.join(', ')} WHERE uid = @uid`;
  const info = db.prepare(sql).run(params);
  return info.changes > 0;
}

/**
 * 绑定或更新用户 Web Crypto ECDH 公钥及指纹
 */
export function updatePublicKey(uid: string, publicKey: string, fingerprint: string): boolean {
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE users 
    SET public_key = ?, public_key_fingerprint = ?, updated_at = ?
    WHERE uid = ?
  `);
  const info = stmt.run(publicKey, fingerprint, Date.now(), uid);
  return info.changes > 0;
}

/**
 * 按年级与班级检索校友
 */
export function findUsersByCampus(grade: string, className: string, limit = 20): UserEntity[] {
  const db = getDb();
  const yhfClause = isYhfBotHidden() ? `AND ${buildExcludeYhfUserSql()}` : '';
  const stmt = db.prepare(`
    SELECT * FROM users 
    WHERE grade = ? AND class_name = ? ${yhfClause}
    ORDER BY created_at DESC 
    LIMIT ?
  `);
  return stmt.all(grade, className, limit) as UserEntity[];
}

/**
 * 关注/取关原子更新双边计数
 */
export function setFollowStatus(followerUid: string, targetUid: string, follow: boolean): boolean {
  if (followerUid === targetUid) return false;
  if (isYhfBotHidden() && (followerUid === YHF_BOT_UID || targetUid === YHF_BOT_UID)) {
    return false;
  }

  return runTransaction((db) => {
    if (follow) {
      const insertStmt = db.prepare(`
        INSERT OR IGNORE INTO follows (follower_id, following_id, created_at)
        VALUES (?, ?, ?)
      `);
      const info = insertStmt.run(followerUid, targetUid, Date.now());
      if (info.changes > 0) {
        db.prepare('UPDATE users SET following_count = following_count + 1 WHERE uid = ?').run(followerUid);
        db.prepare('UPDATE users SET followers_count = followers_count + 1 WHERE uid = ?').run(targetUid);
        return true;
      }
    } else {
      const delStmt = db.prepare(`
        DELETE FROM follows WHERE follower_id = ? AND following_id = ?
      `);
      const info = delStmt.run(followerUid, targetUid);
      if (info.changes > 0) {
        db.prepare('UPDATE users SET following_count = MAX(0, following_count - 1) WHERE uid = ?').run(followerUid);
        db.prepare('UPDATE users SET followers_count = MAX(0, followers_count - 1) WHERE uid = ?').run(targetUid);
        return true;
      }
    }
    return false;
  });
}

/**
 * 判断关注状态
 */
export function isFollowing(followerUid: string, targetUid: string): boolean {
  if (isYhfBotHidden() && (followerUid === YHF_BOT_UID || targetUid === YHF_BOT_UID)) {
    return false;
  }
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1').get(followerUid, targetUid);
  return !!row;
}

/**
 * 获取用户关注的所有目标 UID 列表
 */
export function getFollowingUids(followerUid: string): string[] {
  if (isYhfBotHidden() && followerUid === YHF_BOT_UID) {
    return [];
  }
  const db = getDb();
  const rows = isYhfBotHidden()
    ? (db
        .prepare('SELECT following_id FROM follows WHERE follower_id = ? AND following_id != ?')
        .all(followerUid, YHF_BOT_UID) as { following_id: string }[])
    : (db
        .prepare('SELECT following_id FROM follows WHERE follower_id = ?')
        .all(followerUid) as { following_id: string }[]);
  return rows.map((r) => r.following_id);
}

/**
 * 获取关注该用户的所有粉丝 UID 列表
 */
export function getFollowerUids(targetUid: string): string[] {
  if (isYhfBotHidden() && targetUid === YHF_BOT_UID) {
    return [];
  }
  const db = getDb();
  const rows = isYhfBotHidden()
    ? (db
        .prepare('SELECT follower_id FROM follows WHERE following_id = ? AND follower_id != ?')
        .all(targetUid, YHF_BOT_UID) as { follower_id: string }[])
    : (db
        .prepare('SELECT follower_id FROM follows WHERE following_id = ?')
        .all(targetUid) as { follower_id: string }[]);
  return rows.map((r) => r.follower_id);
}

/**
 * 切换用户的禁言状态
 */
export function setMuteStatus(uid: string, isMuted: boolean): boolean {
  const db = getDb();
  const info = db.prepare('UPDATE users SET is_muted = ?, updated_at = ? WHERE uid = ?').run(
    isMuted ? 1 : 0,
    Date.now(),
    uid
  );
  return info.changes > 0;
}

/**
 * 超级管理员赋予或撤销用户的子管理员权限
 */
export function setSubAdminStatus(uid: string, isSubAdmin: boolean): boolean {
  const db = getDb();
  const info = db
    .prepare(
      "UPDATE users SET is_sub_admin = ?, updated_at = ? WHERE uid = ? AND is_admin = 0 AND LOWER(account) != 'admin' AND uid != '10000001'"
    )
    .run(isSubAdmin ? 1 : 0, Date.now(), uid);
  return info.changes > 0;
}

/**
 * 切换用户的封禁状态（封禁时同步撤销子管理员并递增 token_version 强制踢下线已登录设备）
 */
export function setBanStatus(uid: string, isBanned: boolean): boolean {
  const db = getDb();
  const info = isBanned
    ? db
        .prepare(
          'UPDATE users SET is_banned = 1, is_sub_admin = 0, token_version = COALESCE(token_version, 1) + 1, updated_at = ? WHERE uid = ?'
        )
        .run(Date.now(), uid)
    : db
        .prepare('UPDATE users SET is_banned = 0, updated_at = ? WHERE uid = ?')
        .run(Date.now(), uid);
  return info.changes > 0;
}

/**
 * 管理员强制重置指定账号的登录密码（同时递增 token_version 强制踢下线该账号已登录的所有设备）
 */
export function adminResetUserPassword(
  uid: string,
  newPassword: string
): {
  uid: string;
  account: string;
  grade: string;
  className: string;
  nextTokenVersion: number;
} | null {
  const { hash, salt } = hashPassword(newPassword);
  const now = Date.now();

  return runTransaction((db) => {
    const row = db
      .prepare(
        'SELECT uid, account, grade, class_name, token_version FROM users WHERE uid = ? LIMIT 1'
      )
      .get(uid) as
      | {
          uid: string;
          account: string;
          grade: string;
          class_name: string;
          token_version?: number;
        }
      | undefined;

    if (!row) return null;

    const nextTokenVersion = (row.token_version ?? 1) + 1;
    db.prepare(
      `UPDATE users
       SET password_hash = ?,
           password_salt = ?,
           token_version = ?,
           updated_at = ?
       WHERE uid = ?`
    ).run(hash, salt, nextTokenVersion, now, row.uid);

    return {
      uid: row.uid,
      account: row.account,
      grade: row.grade || '',
      className: row.class_name || '',
      nextTokenVersion
    };
  });
}

/**
 * 获取全站所有处于封禁状态且非管理员的账号 UID 列表（供管理员一键批量彻底清除违规封禁号）
 */
export function getBannedNonAdminUids(): string[] {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT uid FROM users WHERE is_banned = 1 AND is_admin = 0 AND LOWER(account) NOT IN ('admin', 'jw', 'yhf') AND uid NOT IN ('10000001', '10000002', '10000003')"
    )
    .all() as Array<{ uid: string }>;
  return rows.map((r) => r.uid);
}

/**
 * 管理员永久删除一个或多个普通账号（原子级清理关联帖子、评论、点赞关注、私信会话并重算全站计数，释放账号名）
 * 安全保护：严格拒绝删除任何超级管理员账号及系统内置 AI 智能体账号（含可逆隐藏中的 10000003）
 */
export function adminDeleteUsers(targetUids: string[]): {
  deletedUsersCount: number;
  deletedPostsCount: number;
  deletedAccounts: string[];
  skippedAdminCount: number;
} {
  const uniqueRequested = Array.from(
    new Set((targetUids || []).map((u) => String(u || '').trim()).filter(Boolean))
  );
  if (uniqueRequested.length === 0) {
    return {
      deletedUsersCount: 0,
      deletedPostsCount: 0,
      deletedAccounts: [],
      skippedAdminCount: 0
    };
  }

  const txResult = runTransaction((db) => {
    const matchedRows: Array<{ uid: string; account: string; is_admin: number }> = [];
    for (let i = 0; i < uniqueRequested.length; i += 200) {
      const chunk = uniqueRequested.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      const rows = db
        .prepare(`SELECT uid, account, is_admin FROM users WHERE uid IN (${ph})`)
        .all(...chunk) as Array<{ uid: string; account: string; is_admin: number }>;
      matchedRows.push(...rows);
    }

    let skippedAdminCount = 0;
    const deletableUsers = matchedRows.filter((u) => {
      const isProtected =
        u.is_admin === 1 ||
        isProtectedSystemAccountOrUid(u.account) ||
        isProtectedSystemAccountOrUid(u.uid);
      if (isProtected) {
        skippedAdminCount++;
        return false;
      }
      return true;
    });

    if (deletableUsers.length === 0) {
      return {
        deletedUsersCount: 0,
        deletedPostsCount: 0,
        deletedAccounts: [] as string[],
        deletedUids: [] as string[],
        skippedAdminCount
      };
    }

    const cleanUids = deletableUsers.map((u) => u.uid);
    const cleanUidSet = new Set<string>(cleanUids);
    const deletedAccounts = deletableUsers.map((u) => u.account);

    // 1. 递归收集并删除被删用户的所有帖子及其子孙评论回复
    const allTweetIds = new Set<string>();
    for (let i = 0; i < cleanUids.length; i += 200) {
      const chunk = cleanUids.slice(i, i + 200);
      const ph = chunk.map(() => '?').join(',');
      const treeRows = db
        .prepare(
          `
          WITH RECURSIVE del_tree AS (
            SELECT id FROM tweets WHERE author_id IN (${ph})
            UNION
            SELECT c.id FROM tweets c INNER JOIN del_tree dt ON c.parent_id = dt.id
          )
          SELECT id FROM del_tree
        `
        )
        .all(...chunk) as Array<{ id: string }>;
      for (const r of treeRows) {
        allTweetIds.add(r.id);
      }
    }

    let deletedPostsCount = 0;
    if (allTweetIds.size > 0) {
      const delTweetStmt = db.prepare('DELETE FROM tweets WHERE id = ?');
      for (const tid of Array.from(allTweetIds)) {
        deletedPostsCount += delTweetStmt.run(tid).changes;
      }
    }

    // 2. 先从群聊成员表移除被删用户，并安全移交仍存续的群聊所有权/外键，防止 ON DELETE CASCADE 误删多人正常群聊
    const delMemberStmt = db.prepare('DELETE FROM conversation_members WHERE user_id = ?');
    for (const uid of cleanUids) {
      delMemberStmt.run(uid);
    }

    const groupConvs = db
      .prepare(
        'SELECT id, user1_id, user2_id, group_owner_id FROM conversations WHERE is_group = 1'
      )
      .all() as Array<{
      id: string;
      user1_id: string;
      user2_id: string;
      group_owner_id: string | null;
    }>;

    for (const gc of groupConvs) {
      const touchesDeleted =
        cleanUidSet.has(gc.user1_id) ||
        cleanUidSet.has(gc.user2_id) ||
        Boolean(gc.group_owner_id && cleanUidSet.has(gc.group_owner_id));
      if (!touchesDeleted) continue;

      const remaining = db
        .prepare(
          `SELECT cm.user_id
           FROM conversation_members cm
           INNER JOIN users u ON u.uid = cm.user_id
           WHERE cm.conversation_id = ?
           ORDER BY CASE WHEN cm.role = 'OWNER' THEN 0 WHEN cm.role = 'MEMBER' THEN 1 ELSE 2 END, cm.joined_at ASC`
        )
        .all(gc.id) as Array<{ user_id: string }>;

      const survivor = remaining.find((m) => !cleanUidSet.has(m.user_id));
      if (survivor) {
        const nextUser1 = cleanUidSet.has(gc.user1_id) ? survivor.user_id : gc.user1_id;
        const nextUser2 = cleanUidSet.has(gc.user2_id) ? survivor.user_id : gc.user2_id;
        const ownerDeleted = !gc.group_owner_id || cleanUidSet.has(gc.group_owner_id);
        const nextOwner = ownerDeleted ? survivor.user_id : gc.group_owner_id;
        if (ownerDeleted) {
          db.prepare(
            "UPDATE conversation_members SET role = 'OWNER' WHERE conversation_id = ? AND user_id = ?"
          ).run(gc.id, survivor.user_id);
        }
        db.prepare(
          'UPDATE conversations SET user1_id = ?, user2_id = ?, group_owner_id = ? WHERE id = ?'
        ).run(nextUser1, nextUser2, nextOwner, gc.id);
      } else {
        db.prepare('DELETE FROM conversations WHERE id = ?').run(gc.id);
      }
    }

    // 3. 清理被删用户的单聊/匿名会话、私信记录、注册预留占用、互动、关注与日活数据
    const delDirectConvStmt = db.prepare(
      'DELETE FROM conversations WHERE is_group = 0 AND (user1_id = ? OR user2_id = ?)'
    );
    const delDmStmt = db.prepare(
      'DELETE FROM direct_messages WHERE sender_id = ? OR recipient_id = ?'
    );
    const delReservedStmt = db.prepare(
      'DELETE FROM reserved_accounts WHERE uid = ? OR account = ? COLLATE NOCASE'
    );
    const delInteractionsStmt = db.prepare('DELETE FROM interactions WHERE user_id = ?');
    const delFollowsStmt = db.prepare(
      'DELETE FROM follows WHERE follower_id = ? OR following_id = ?'
    );
    const delActivityStmt = db.prepare('DELETE FROM user_daily_activity WHERE uid = ?');
    const delUserStmt = db.prepare(
      "DELETE FROM users WHERE uid = ? AND is_admin = 0 AND LOWER(account) != 'admin' AND uid != '10000001'"
    );

    let deletedUsersCount = 0;
    for (const u of deletableUsers) {
      delDirectConvStmt.run(u.uid, u.uid);
      delDmStmt.run(u.uid, u.uid);
      delReservedStmt.run(u.uid, u.account);
      delInteractionsStmt.run(u.uid);
      delFollowsStmt.run(u.uid, u.uid);
      delActivityStmt.run(u.uid);
      deletedUsersCount += delUserStmt.run(u.uid).changes;
    }

    // 4. 校准全站剩余用户与帖子的全部统计计数，确保零孤儿记录、零计数漂移
    db.exec(`
      DELETE FROM interactions WHERE tweet_id NOT IN (SELECT id FROM tweets) OR user_id NOT IN (SELECT uid FROM users);
      DELETE FROM follows WHERE follower_id NOT IN (SELECT uid FROM users) OR following_id NOT IN (SELECT uid FROM users);
      DELETE FROM direct_messages WHERE conversation_id NOT IN (SELECT id FROM conversations);
      UPDATE users SET
        pinned_tweet_id = CASE WHEN pinned_tweet_id IS NOT NULL AND pinned_tweet_id NOT IN (SELECT id FROM tweets) THEN NULL ELSE pinned_tweet_id END,
        tweets_count = (SELECT COUNT(*) FROM tweets WHERE tweets.author_id = users.uid),
        followers_count = (SELECT COUNT(*) FROM follows WHERE follows.following_id = users.uid),
        following_count = (SELECT COUNT(*) FROM follows WHERE follows.follower_id = users.uid);
      UPDATE tweets SET
        like_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'LIKE'),
        repost_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'REPOST') + (SELECT COUNT(*) FROM tweets AS q WHERE q.quote_id = tweets.id),
        bookmark_count = (SELECT COUNT(*) FROM interactions WHERE interactions.tweet_id = tweets.id AND interactions.type = 'BOOKMARK'),
        reply_count = (SELECT COUNT(*) FROM tweets AS r WHERE r.parent_id = tweets.id);
    `);

    return {
      deletedUsersCount,
      deletedPostsCount,
      deletedAccounts,
      deletedUids: cleanUids,
      skippedAdminCount
    };
  });

  if (txResult.deletedUids.length > 0) {
    clearUsersPresenceInMemory(txResult.deletedUids);
    invalidateFeedCache();
  }

  return {
    deletedUsersCount: txResult.deletedUsersCount,
    deletedPostsCount: txResult.deletedPostsCount,
    deletedAccounts: txResult.deletedAccounts,
    skippedAdminCount: txResult.skippedAdminCount
  };
}

/**
 * 管理员颁发或撤销用户认证标识（蓝V / 黑V / 金V / 取消认证）
 */
export function setUserVerification(
  uid: string,
  verifiedType: 'blue' | 'black' | 'gold' | 'none' | null
): boolean {
  const db = getDb();
  const clean =
    verifiedType === 'blue' || verifiedType === 'black' || verifiedType === 'gold'
      ? verifiedType
      : null;
  const info = db
    .prepare(
      'UPDATE users SET verified = ?, verified_type = ?, updated_at = ? WHERE uid = ?'
    )
    .run(clean ? 1 : 0, clean ?? 'none', Date.now(), uid);
  return info.changes > 0;
}

/**
 * 管理员设置用户级推荐流权重（0 = 仅个人主页可见不进推荐流；0.05~0.5 = 爱水帖降权；1.0 = 正常；>1.0 = 优质创作者加权）
 */
export function setUserTrafficWeight(uid: string, weight: number): boolean {
  const db = getDb();
  const safeWeight = Math.max(0, Math.min(10, Number(Number(weight).toFixed(2))));
  const info = db
    .prepare('UPDATE users SET traffic_weight = ?, updated_at = ? WHERE uid = ?')
    .run(safeWeight, Date.now(), uid);
  if (info.changes > 0) {
    invalidateFeedCache();
  }
  return info.changes > 0;
}

/**
 * 管理员分页检索全站用户
 */
export function listUsersForAdmin(options: {
  query?: string;
  status?: string;
  page?: number;
  limit?: number;
}): { users: UserEntity[]; total: number } {
  const db = getDb();
  const page = Math.max(1, options.page || 1);
  const limit = Math.max(1, Math.min(options.limit || 20, 100));
  const offset = (page - 1) * limit;
  const onlineCutoff = Date.now() - ONLINE_WINDOW_MS;

  const conditions: string[] = [];
  const params: Record<string, unknown> = { limit, offset, onlineCutoff };

  if (isYhfBotHidden()) {
    conditions.push(buildExcludeYhfUserSql());
  }

  if (options.query && options.query.trim()) {
    const q = `%${options.query.trim()}%`;
    conditions.push(
      '(uid LIKE @q OR account LIKE @q OR nickname LIKE @q OR class_name LIKE @q OR register_ip LIKE @q OR last_ip LIKE @q OR register_device_id LIKE @q OR last_device_id LIKE @q OR hw_fingerprint LIKE @q)'
    );
    params.q = q;
  }

  if (options.status === 'muted') {
    conditions.push('is_muted = 1');
  } else if (options.status === 'banned') {
    conditions.push('is_banned = 1');
  } else if (options.status === 'normal') {
    conditions.push('is_muted = 0 AND is_banned = 0');
  } else if (options.status === 'verified') {
    conditions.push('verified = 1');
  } else if (options.status === 'sub_admin') {
    conditions.push(
      "is_sub_admin = 1 AND is_admin = 0 AND LOWER(account) != 'admin' AND uid != '10000001'"
    );
  } else if (options.status === 'weighted') {
    conditions.push('ABS(COALESCE(traffic_weight, 1.0) - 1.0) > 0.001');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  if (options.status === 'online') {
    const allCandidates = db
      .prepare(
        `SELECT * FROM users ${whereClause}
         ORDER BY COALESCE(last_seen_at, updated_at, created_at) DESC`
      )
      .all(params) as UserEntity[];
    const onlineFiltered = allCandidates.filter(
      (u) => u.is_banned !== 1 && isUserCurrentlyOnline(u.uid, u.last_seen_at)
    );
    return {
      users: onlineFiltered.slice(offset, offset + limit),
      total: onlineFiltered.length
    };
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) as count FROM users ${whereClause}`)
    .get(params) as { count: number };
  const total = countRow ? countRow.count : 0;

  const users = db
    .prepare(`
      SELECT * FROM users ${whereClause}
      ORDER BY
        CASE WHEN last_seen_at IS NOT NULL AND last_seen_at >= @onlineCutoff THEN 0 ELSE 1 END ASC,
        COALESCE(last_seen_at, updated_at, created_at) DESC
      LIMIT @limit OFFSET @offset
    `)
    .all(params) as UserEntity[];

  return { users, total };
}

export interface AdminOnlineUserPreview {
  uid: string;
  account: string;
  nickname: string;
  avatarUrl: string;
  verified: boolean;
  verifiedType: 'blue' | 'black' | 'gold' | null;
  lastSeenAt: number | null;
}

export interface AdminDailyAnalyticsPoint {
  date: string;
  label: string;
  count: number; // 兼容旧字段 (= dau)
  dau: number;
  wau: number; // 截至当日滚动 7 日独立活跃用户数
  dauWauRatio: number; // 当日活跃粘性 DAU/WAU (%)
  newUsers: number;
  avgOnlineSeconds: number; // 当日活跃用户平均在线时长（秒）
  totalOnlineSeconds: number;
  engagedUsers: number; // 当日产生主动互动的独立用户数
  engagementRate: number; // 当日互动率 (%) = engagedUsers / dau
  postingUsers: number;
  postingRate: number; // 发帖/评论参与率 (%)
  postsCount: number; // 新发主帖数
  repliesCount: number; // 新发评论回复数
  likesCount: number;
  repostsCount: number;
  bookmarksCount: number;
  followsCount: number;
  dmsCount: number;
  viewsCount: number;
  totalActions: number; // 主动互动总次数
  actionsPerUser: number; // 人均互动次数
  d1Retention: number | null; // 次日留存率 (%)，当日未结束时为 null
}

export type AdminDauPoint = AdminDailyAnalyticsPoint;

export interface AdminWeeklyAnalyticsPoint {
  weekKey: string; // 周一日期 YYYY-MM-DD
  rangeLabel: string; // 如 10/19 ~ 10/25
  daysCount: number;
  wau: number; // 自然周去重独立活跃用户 (周活)
  avgDau: number;
  avgOnlineSeconds: number;
  engagedUsers: number;
  engagementRate: number;
  newUsers: number;
  postsCount: number;
  repliesCount: number;
  totalActions: number;
}

function getMondayDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun, 1=Mon...
  const diffToMon = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return dt.toISOString().slice(0, 10);
}

function enumerateDateRange(startDate: string, endDate: string): string[] {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const cur = new Date(Date.UTC(sy, sm - 1, sd));
  const end = new Date(Date.UTC(ey, em - 1, ed));
  const result: string[] = [];
  let guard = 0;
  while (cur <= end && guard < 3650) {
    result.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard++;
  }
  return result.length > 0 ? result : [endDate];
}

let cachedHistoricalSeries: {
  ts: number;
  todayStr: string;
  yhfHidden: boolean;
  dauSeries: AdminDailyAnalyticsPoint[];
  weeklySeries: AdminWeeklyAnalyticsPoint[];
  wauCurrent: number;
  wauPrev7d: number;
  mauCurrent: number;
  avgOnlineSeconds7d: number;
  engagementRate7d: number;
  d1RetentionLatest: number | null;
} | null = null;

/**
 * 获取用户看板统计（含全量历史所有日期 DAU、滚动/自然周 WAU、每日人均在线时长、每日互动率及次日留存）
 */
export function getAdminUserStats(): {
  totalUsers: number;
  mutedUsers: number;
  bannedUsers: number;
  onlineUsersCount: number;
  onlineUsers: AdminOnlineUserPreview[];
  dauToday: number;
  dauYesterday: number;
  wauCurrent: number;
  wauPrev7d: number;
  mauCurrent: number;
  stickinessRatio: number;
  avgOnlineSecondsToday: number;
  avgOnlineSeconds7d: number;
  engagementRateToday: number;
  engagementRate7d: number;
  actionsPerUserToday: number;
  d1RetentionLatest: number | null;
  dauSeries: AdminDailyAnalyticsPoint[];
  weeklySeries: AdminWeeklyAnalyticsPoint[];
  verifiedCounts: { blue: number; black: number; gold: number; total: number };
} {
  const db = getDb();
  const yhfHidden = isYhfBotHidden();
  const yhfWhere = yhfHidden ? `WHERE ${buildExcludeYhfUserSql()}` : '';
  const allUsers = db
    .prepare(
      `SELECT uid, account, nickname, avatar_url, is_admin, is_muted, is_banned, verified, verified_type, last_seen_at, updated_at, created_at FROM users ${yhfWhere}`
    )
    .all() as UserEntity[];

  const validUidSet = new Set<string>(allUsers.map((u) => u.uid));
  let muted = 0;
  let banned = 0;
  let blueCount = 0;
  let blackCount = 0;
  let goldCount = 0;
  const onlineList: AdminOnlineUserPreview[] = [];

  for (const u of allUsers) {
    if (u.is_muted === 1) muted++;
    if (u.is_banned === 1) banned++;

    const ver = resolveUserVerification(u);
    if (ver.verifiedType === 'blue') blueCount++;
    else if (ver.verifiedType === 'black') blackCount++;
    else if (ver.verifiedType === 'gold') goldCount++;

    if (u.is_banned !== 1 && isUserCurrentlyOnline(u.uid, u.last_seen_at)) {
      onlineList.push({
        uid: u.uid,
        account: u.account,
        nickname: u.nickname,
        avatarUrl: u.avatar_url || '/assets/avatars/default.png',
        verified: ver.verified,
        verifiedType: ver.verifiedType,
        lastSeenAt: getEffectiveLastSeenAt(u.uid, u.last_seen_at)
      });
    }
  }

  onlineList.sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));

  const now = Date.now();
  const todayStr = getBeijingDateStr(now);
  const yesterdayStr = getBeijingDateStr(now - 86400 * 1000);

  if (
    !cachedHistoricalSeries ||
    cachedHistoricalSeries.todayStr !== todayStr ||
    cachedHistoricalSeries.yhfHidden !== yhfHidden ||
    now - cachedHistoricalSeries.ts > 4000
  ) {
    // 1. 确定最早活跃日期（展示所有历史日期，不截断为 7 天）
    const minRow = db
      .prepare('SELECT MIN(activity_date) AS minDate FROM user_daily_activity')
      .get() as { minDate: string | null } | undefined;
    const startDate = minRow?.minDate && minRow.minDate <= todayStr ? minRow.minDate : todayStr;
    const allDates = enumerateDateRange(startDate, todayStr);

    interface DayBucket {
      dauSet: Set<string>;
      onlineSecByUid: Map<string, number>;
      newUsers: number;
      engagedSet: Set<string>;
      postingUsersSet: Set<string>;
      postsCount: number;
      repliesCount: number;
      likesCount: number;
      repostsCount: number;
      bookmarksCount: number;
      followsCount: number;
      dmsCount: number;
      viewsCount: number;
    }

    const dayMap = new Map<string, DayBucket>();
    const ensureBucket = (d: string): DayBucket | undefined => dayMap.get(d);
    for (const d of allDates) {
      dayMap.set(d, {
        dauSet: new Set<string>(),
        onlineSecByUid: new Map<string, number>(),
        newUsers: 0,
        engagedSet: new Set<string>(),
        postingUsersSet: new Set<string>(),
        postsCount: 0,
        repliesCount: 0,
        likesCount: 0,
        repostsCount: 0,
        bookmarksCount: 0,
        followsCount: 0,
        dmsCount: 0,
        viewsCount: 0
      });
    }

    // 2. 加载每日活跃与在线时长记录
    try {
      const actRows = db
        .prepare(
          'SELECT activity_date, uid, COALESCE(online_seconds, 0) AS online_seconds, first_seen_at, last_seen_at, hit_count FROM user_daily_activity'
        )
        .all() as {
        activity_date: string;
        uid: string;
        online_seconds: number;
        first_seen_at: number;
        last_seen_at: number;
        hit_count: number;
      }[];
      for (const r of actRows) {
        if (!validUidSet.has(r.uid)) continue;
        const b = ensureBucket(r.activity_date);
        if (!b) continue;
        b.dauSet.add(r.uid);
        const fallbackSec = Math.max(
          45,
          Math.min(14400, Math.round((r.last_seen_at - r.first_seen_at) / 1000) + 45)
        );
        b.onlineSecByUid.set(r.uid, r.online_seconds > 0 ? r.online_seconds : fallbackSec);
      }
    } catch {}

    // 确保当前实时在线用户计入今日 DAU
    const todayB = ensureBucket(todayStr);
    if (todayB) {
      for (const ou of onlineList) {
        todayB.dauSet.add(ou.uid);
        if (!todayB.onlineSecByUid.has(ou.uid)) {
          todayB.onlineSecByUid.set(ou.uid, 45);
        }
      }
    }

    // 3. 每日新增注册人数
    for (const u of allUsers) {
      if (u.created_at > 0) {
        const regDate = getBeijingDateStr(u.created_at);
        const b = ensureBucket(regDate);
        if (b) {
          b.newUsers++;
          b.dauSet.add(u.uid);
          if (!b.onlineSecByUid.has(u.uid)) b.onlineSecByUid.set(u.uid, 60);
        }
      }
    }

    // 4. 每日主帖与评论数
    try {
      const yhfTweetCond = yhfHidden ? `AND ${buildExcludeYhfTweetSql('tweets')}` : '';
      const tweetRows = db
        .prepare(
          `SELECT author_id AS uid, parent_id, strftime('%Y-%m-%d', CAST(created_at / 1000 + 28800 AS INTEGER), 'unixepoch') AS d FROM tweets WHERE created_at > 0 ${yhfTweetCond}`
        )
        .all() as { uid: string; parent_id: string | null; d: string }[];
      for (const r of tweetRows) {
        const b = ensureBucket(r.d);
        if (!b) continue;
        if (r.parent_id) {
          b.repliesCount++;
        } else {
          b.postsCount++;
        }
        if (r.uid && validUidSet.has(r.uid)) {
          b.dauSet.add(r.uid);
          b.engagedSet.add(r.uid);
          b.postingUsersSet.add(r.uid);
          if (!b.onlineSecByUid.has(r.uid)) b.onlineSecByUid.set(r.uid, 90);
        }
      }
    } catch {}

    // 5. 每日点赞、转发、收藏、浏览点击
    try {
      const yhfIntCond = yhfHidden
        ? `AND i.user_id != '${YHF_BOT_UID}' AND EXISTS (SELECT 1 FROM tweets _it WHERE _it.id = i.tweet_id AND ${buildExcludeYhfTweetSql('_it')})`
        : '';
      const intRows = db
        .prepare(
          `SELECT i.user_id AS uid, i.type, strftime('%Y-%m-%d', CAST(i.created_at / 1000 + 28800 AS INTEGER), 'unixepoch') AS d FROM interactions i WHERE i.created_at > 0 ${yhfIntCond}`
        )
        .all() as { uid: string; type: string; d: string }[];
      for (const r of intRows) {
        const b = ensureBucket(r.d);
        if (!b) continue;
        const hasValidUser = Boolean(r.uid && validUidSet.has(r.uid));
        if (r.type === 'LIKE') {
          b.likesCount++;
          if (hasValidUser) {
            b.dauSet.add(r.uid);
            b.engagedSet.add(r.uid);
          }
        } else if (r.type === 'REPOST') {
          b.repostsCount++;
          if (hasValidUser) {
            b.dauSet.add(r.uid);
            b.engagedSet.add(r.uid);
          }
        } else if (r.type === 'BOOKMARK') {
          b.bookmarksCount++;
          if (hasValidUser) {
            b.dauSet.add(r.uid);
            b.engagedSet.add(r.uid);
          }
        } else if (r.type === 'VIEW') {
          b.viewsCount++;
          if (hasValidUser) {
            b.dauSet.add(r.uid);
          }
        }
        if (hasValidUser && !b.onlineSecByUid.has(r.uid)) {
          b.onlineSecByUid.set(r.uid, 60);
        }
      }
    } catch {}

    // 6. 每日关注行为
    try {
      const yhfFollowCond = yhfHidden
        ? `AND follower_id != '${YHF_BOT_UID}' AND following_id != '${YHF_BOT_UID}'`
        : '';
      const followRows = db
        .prepare(
          `SELECT follower_id AS uid, strftime('%Y-%m-%d', CAST(created_at / 1000 + 28800 AS INTEGER), 'unixepoch') AS d FROM follows WHERE created_at > 0 ${yhfFollowCond}`
        )
        .all() as { uid: string; d: string }[];
      for (const r of followRows) {
        const b = ensureBucket(r.d);
        if (!b) continue;
        b.followsCount++;
        if (r.uid && validUidSet.has(r.uid)) {
          b.dauSet.add(r.uid);
          b.engagedSet.add(r.uid);
          if (!b.onlineSecByUid.has(r.uid)) b.onlineSecByUid.set(r.uid, 60);
        }
      }
    } catch {}

    // 7. 每日加密私信聊天条数
    try {
      const yhfDmCond = yhfHidden
        ? `AND sender_id != '${YHF_BOT_UID}' AND recipient_id != '${YHF_BOT_UID}'`
        : '';
      const dmRows = db
        .prepare(
          `SELECT sender_id AS uid, strftime('%Y-%m-%d', CAST(created_at / 1000 + 28800 AS INTEGER), 'unixepoch') AS d FROM direct_messages WHERE created_at > 0 ${yhfDmCond}`
        )
        .all() as { uid: string; d: string }[];
      for (const r of dmRows) {
        const b = ensureBucket(r.d);
        if (!b) continue;
        b.dmsCount++;
        if (r.uid && validUidSet.has(r.uid)) {
          b.dauSet.add(r.uid);
          b.engagedSet.add(r.uid);
          if (!b.onlineSecByUid.has(r.uid)) b.onlineSecByUid.set(r.uid, 90);
        }
      }
    } catch {}

    // 8. 构建全量历史每日序列 (含每日滚动 7 日 WAU、人均在线时长、互动率、次日留存)
    const dauSeries: AdminDailyAnalyticsPoint[] = allDates.map((d, idx) => {
      const b = dayMap.get(d)!;
      const dau = b.dauSet.size;

      const wauUnion = new Set<string>();
      for (let k = Math.max(0, idx - 6); k <= idx; k++) {
        const prevB = dayMap.get(allDates[k]);
        if (prevB) {
          prevB.dauSet.forEach((uid) => wauUnion.add(uid));
        }
      }
      const wau = wauUnion.size;
      const dauWauRatio = wau > 0 ? Number(((dau / wau) * 100).toFixed(1)) : 0;

      let totalOnlineSeconds = 0;
      b.dauSet.forEach((uid) => {
        totalOnlineSeconds += b.onlineSecByUid.get(uid) || 60;
      });
      const avgOnlineSeconds = dau > 0 ? Math.round(totalOnlineSeconds / dau) : 0;

      const engagedUsers = b.engagedSet.size;
      const engagementRate =
        dau > 0 ? Math.min(100, Number(((engagedUsers / dau) * 100).toFixed(1))) : 0;
      const postingUsers = b.postingUsersSet.size;
      const postingRate =
        dau > 0 ? Math.min(100, Number(((postingUsers / dau) * 100).toFixed(1))) : 0;

      const totalActions =
        b.postsCount +
        b.repliesCount +
        b.likesCount +
        b.repostsCount +
        b.bookmarksCount +
        b.followsCount +
        b.dmsCount;
      const actionsPerUser = dau > 0 ? Number((totalActions / dau).toFixed(1)) : 0;

      let d1Retention: number | null = null;
      if (idx < allDates.length - 1 && dau > 0) {
        const nextB = dayMap.get(allDates[idx + 1]);
        if (nextB) {
          let retained = 0;
          b.dauSet.forEach((uid) => {
            if (nextB.dauSet.has(uid)) retained++;
          });
          d1Retention = Number(((retained / dau) * 100).toFixed(1));
        }
      }

      return {
        date: d,
        label: d.slice(5).replace('-', '/'),
        count: dau,
        dau,
        wau,
        dauWauRatio,
        newUsers: b.newUsers,
        avgOnlineSeconds,
        totalOnlineSeconds,
        engagedUsers,
        engagementRate,
        postingUsers,
        postingRate,
        postsCount: b.postsCount,
        repliesCount: b.repliesCount,
        likesCount: b.likesCount,
        repostsCount: b.repostsCount,
        bookmarksCount: b.bookmarksCount,
        followsCount: b.followsCount,
        dmsCount: b.dmsCount,
        viewsCount: b.viewsCount,
        totalActions,
        actionsPerUser,
        d1Retention
      };
    });

    // 9. 构建自然周 (周一 ~ 周日) 周活 WAU 汇总序列
    const weekGroups = new Map<
      string,
      {
        dates: string[];
        wauSet: Set<string>;
        engagedSet: Set<string>;
        dauSum: number;
        totalOnlineSec: number;
        newUsers: number;
        postsCount: number;
        repliesCount: number;
        totalActions: number;
      }
    >();

    for (let i = 0; i < allDates.length; i++) {
      const d = allDates[i];
      const pt = dauSeries[i];
      const b = dayMap.get(d)!;
      const wk = getMondayDateStr(d);
      let g = weekGroups.get(wk);
      if (!g) {
        g = {
          dates: [],
          wauSet: new Set<string>(),
          engagedSet: new Set<string>(),
          dauSum: 0,
          totalOnlineSec: 0,
          newUsers: 0,
          postsCount: 0,
          repliesCount: 0,
          totalActions: 0
        };
        weekGroups.set(wk, g);
      }
      g.dates.push(d);
      b.dauSet.forEach((u) => g!.wauSet.add(u));
      b.engagedSet.forEach((u) => g!.engagedSet.add(u));
      g.dauSum += pt.dau;
      g.totalOnlineSec += pt.totalOnlineSeconds;
      g.newUsers += pt.newUsers;
      g.postsCount += pt.postsCount;
      g.repliesCount += pt.repliesCount;
      g.totalActions += pt.totalActions;
    }

    const weeklySeries: AdminWeeklyAnalyticsPoint[] = Array.from(weekGroups.entries()).map(
      ([weekKey, g]) => {
        const firstD = g.dates[0].slice(5).replace('-', '/');
        const lastD = g.dates[g.dates.length - 1].slice(5).replace('-', '/');
        const wau = g.wauSet.size;
        return {
          weekKey,
          rangeLabel: `${firstD} ~ ${lastD}`,
          daysCount: g.dates.length,
          wau,
          avgDau: g.dates.length > 0 ? Math.round(g.dauSum / g.dates.length) : 0,
          avgOnlineSeconds: g.dauSum > 0 ? Math.round(g.totalOnlineSec / g.dauSum) : 0,
          engagedUsers: g.engagedSet.size,
          engagementRate:
            wau > 0 ? Math.min(100, Number(((g.engagedSet.size / wau) * 100).toFixed(1))) : 0,
          newUsers: g.newUsers,
          postsCount: g.postsCount,
          repliesCount: g.repliesCount,
          totalActions: g.totalActions
        };
      }
    );

    // 10. 汇总近 7 日 WAU、上一周期 7 日 WAU、近 30 日 MAU 及近 7 日均值
    const lastIdx = allDates.length - 1;
    const wauSetCurrent = new Set<string>();
    const engagedSet7d = new Set<string>();
    let dauSum7d = 0;
    let onlineSecSum7d = 0;
    for (let k = Math.max(0, lastIdx - 6); k <= lastIdx; k++) {
      const b = dayMap.get(allDates[k])!;
      b.dauSet.forEach((u) => wauSetCurrent.add(u));
      b.engagedSet.forEach((u) => engagedSet7d.add(u));
      dauSum7d += dauSeries[k].dau;
      onlineSecSum7d += dauSeries[k].totalOnlineSeconds;
    }

    const wauSetPrev7d = new Set<string>();
    for (let k = Math.max(0, lastIdx - 13); k <= lastIdx - 7; k++) {
      if (k >= 0) {
        dayMap.get(allDates[k])?.dauSet.forEach((u) => wauSetPrev7d.add(u));
      }
    }

    const mauSetCurrent = new Set<string>();
    for (let k = Math.max(0, lastIdx - 29); k <= lastIdx; k++) {
      dayMap.get(allDates[k])?.dauSet.forEach((u) => mauSetCurrent.add(u));
    }

    const wauCurrent = wauSetCurrent.size;
    const avgOnlineSeconds7d = dauSum7d > 0 ? Math.round(onlineSecSum7d / dauSum7d) : 0;
    const engagementRate7d =
      wauCurrent > 0
        ? Math.min(100, Number(((engagedSet7d.size / wauCurrent) * 100).toFixed(1)))
        : 0;
    const yesterdayPoint = dauSeries.find((p) => p.date === yesterdayStr);

    cachedHistoricalSeries = {
      ts: now,
      todayStr,
      yhfHidden,
      dauSeries,
      weeklySeries,
      wauCurrent,
      wauPrev7d: wauSetPrev7d.size,
      mauCurrent: mauSetCurrent.size,
      avgOnlineSeconds7d,
      engagementRate7d,
      d1RetentionLatest: yesterdayPoint?.d1Retention ?? null
    };
  }

  const series = cachedHistoricalSeries.dauSeries;
  const todayPt = series[series.length - 1];
  const yesterdayPt = series.find((p) => p.date === yesterdayStr);
  const dauToday = Math.max(todayPt?.dau || 0, onlineList.length);
  const wauCurrent = Math.max(cachedHistoricalSeries.wauCurrent, dauToday);
  const stickinessRatio =
    wauCurrent > 0 ? Number(((dauToday / wauCurrent) * 100).toFixed(1)) : 0;

  return {
    totalUsers: allUsers.length,
    mutedUsers: muted,
    bannedUsers: banned,
    onlineUsersCount: onlineList.length,
    onlineUsers: onlineList.slice(0, 16),
    dauToday,
    dauYesterday: yesterdayPt?.dau || 0,
    wauCurrent,
    wauPrev7d: cachedHistoricalSeries.wauPrev7d,
    mauCurrent: Math.max(cachedHistoricalSeries.mauCurrent, wauCurrent),
    stickinessRatio,
    avgOnlineSecondsToday: todayPt?.avgOnlineSeconds || 0,
    avgOnlineSeconds7d: cachedHistoricalSeries.avgOnlineSeconds7d,
    engagementRateToday: todayPt?.engagementRate || 0,
    engagementRate7d: cachedHistoricalSeries.engagementRate7d,
    actionsPerUserToday: todayPt?.actionsPerUser || 0,
    d1RetentionLatest: cachedHistoricalSeries.d1RetentionLatest,
    dauSeries: series,
    weeklySeries: cachedHistoricalSeries.weeklySeries,
    verifiedCounts: {
      blue: blueCount,
      black: blackCount,
      gold: goldCount,
      total: blueCount + blackCount + goldCount
    }
  };
}

