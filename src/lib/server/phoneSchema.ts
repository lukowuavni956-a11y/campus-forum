// src/lib/server/phoneSchema.ts
// 手机号绑定相关的表结构（迁移 027 与单元测试共用，保证一致）
import type Database from 'better-sqlite3';

export function applyPhoneBindingSchema(db: Database.Database): void {
  const userCols = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(
    (c) => c.name
  );
  // phone_hash: HMAC 哈希，仅用于唯一性校验；phone_enc: AES-GCM 密文；phone_masked: 脱敏展示
  if (!userCols.includes('phone_hash')) {
    db.exec('ALTER TABLE users ADD COLUMN phone_hash TEXT DEFAULT NULL;');
  }
  if (!userCols.includes('phone_enc')) {
    db.exec('ALTER TABLE users ADD COLUMN phone_enc TEXT DEFAULT NULL;');
  }
  if (!userCols.includes('phone_masked')) {
    db.exec('ALTER TABLE users ADD COLUMN phone_masked TEXT DEFAULT NULL;');
  }
  if (!userCols.includes('phone_bound_at')) {
    db.exec('ALTER TABLE users ADD COLUMN phone_bound_at INTEGER DEFAULT NULL;');
  }
  db.exec(`
    -- 一个手机号只能绑定一个账号
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_hash
      ON users(phone_hash) WHERE phone_hash IS NOT NULL;

    CREATE TABLE IF NOT EXISTS sms_verification_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone_hash TEXT NOT NULL,
      purpose TEXT NOT NULL,
      uid TEXT DEFAULT NULL,
      code_hash TEXT NOT NULL,
      request_ip TEXT DEFAULT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sms_codes_phone_time
      ON sms_verification_codes(phone_hash, created_at);
    CREATE INDEX IF NOT EXISTS idx_sms_codes_uid_time
      ON sms_verification_codes(uid, created_at);
    CREATE INDEX IF NOT EXISTS idx_sms_codes_ip_time
      ON sms_verification_codes(request_ip, created_at);
  `);
}
