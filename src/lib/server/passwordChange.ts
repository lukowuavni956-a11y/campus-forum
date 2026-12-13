// src/lib/server/passwordChange.ts
// 写入新登录密码并轮换 token_version（其他设备立即下线），返回当前设备的新会话 Token。
// 与 /api/auth/change-password 的写库与签发逻辑保持一致。
import type Database from 'better-sqlite3';
import { hashPassword, signToken } from './auth';
import type { UserEntity } from './types/db';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;

/** 与原密码修改接口相同的长度规则；合法返回 null，否则返回错误提示 */
export function validateNewPassword(newPassword: unknown): string | null {
  if (!newPassword || typeof newPassword !== 'string' || newPassword.trim().length < PASSWORD_MIN_LENGTH) {
    return `新密码长度不能少于 ${PASSWORD_MIN_LENGTH} 位`;
  }
  if (newPassword.trim().length > PASSWORD_MAX_LENGTH) {
    return `新密码长度不能超过 ${PASSWORD_MAX_LENGTH} 位`;
  }
  return null;
}

export function applyNewPassword(
  db: Pick<Database.Database, 'prepare'>,
  user: UserEntity,
  newPassword: string,
  now = Date.now()
): { token: string; tokenVersion: number } {
  const { hash, salt } = hashPassword(newPassword);
  const nextTokenVersion = (user.token_version ?? 1) + 1;

  db.prepare(`
    UPDATE users
    SET password_hash = ?, password_salt = ?, token_version = ?, updated_at = ?
    WHERE uid = ?
  `).run(hash, salt, nextTokenVersion, now, user.uid);

  const token = signToken(
    {
      uid: user.uid,
      account: user.account,
      grade: user.grade,
      className: user.class_name,
      stage: 'full',
      tokenVersion: nextTokenVersion
    },
    30 * 86400
  );

  return { token, tokenVersion: nextTokenVersion };
}
