// src/lib/server/seed.ts
import crypto from 'crypto';
import {
  JW_BOT_UID,
  JW_BOT_ACCOUNT,
  YHF_BOT_UID,
  YHF_BOT_ACCOUNT,
  isYhfBotHidden
} from '@lib/ai-bots';
import { getDb } from './db';
import { hashPassword } from './auth';

export {
  JW_BOT_UID,
  JW_BOT_ACCOUNT,
  YHF_BOT_UID,
  YHF_BOT_ACCOUNT,
  isYhfBotHidden
};

export function isOfficialAiBotUid(uid: string | null | undefined): boolean {
  return uid === JW_BOT_UID || uid === YHF_BOT_UID;
}

export function isOfficialAiBotAccount(account: string | null | undefined): boolean {
  const low = String(account || '').trim().toLowerCase();
  return low === JW_BOT_ACCOUNT || low === YHF_BOT_ACCOUNT;
}

function formatSpkiFingerprint(spkiDer: Buffer): string {
  const digest = crypto.createHash('sha256').update(spkiDer).digest();
  const hex = Array.from(digest.subarray(0, 16))
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
  return `FP: ${hex}`;
}

/**
 * 确保论坛官方 AI 智能体 @jw (UID: 10000002) 及其持久化 ECDH P-256 密钥对就绪
 */
export function ensureJwBotAccount(customDb?: any): void {
  const db = customDb || getDb();
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_bot_config (
        uid TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        private_key_pkcs8 TEXT NOT NULL,
        public_key_fingerprint TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    let botCfg = db
      .prepare('SELECT * FROM ai_bot_config WHERE uid = ? LIMIT 1')
      .get(JW_BOT_UID) as
      | {
          uid: string;
          public_key: string;
          private_key_pkcs8: string;
          public_key_fingerprint: string;
        }
      | undefined;

    if (!botCfg) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
      });
      const pubB64 = Buffer.from(publicKey).toString('base64');
      const privB64 = Buffer.from(privateKey).toString('base64');
      const fp = formatSpkiFingerprint(Buffer.from(publicKey));

      db.prepare(
        `INSERT INTO ai_bot_config (uid, public_key, private_key_pkcs8, public_key_fingerprint, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(JW_BOT_UID, pubB64, privB64, fp, now, now);

      botCfg = {
        uid: JW_BOT_UID,
        public_key: pubB64,
        private_key_pkcs8: privB64,
        public_key_fingerprint: fp
      };
    }

    const existingBot = db
      .prepare('SELECT uid, account, public_key, is_muted, is_banned FROM users WHERE uid = ? OR LOWER(account) = ? LIMIT 1')
      .get(JW_BOT_UID, JW_BOT_ACCOUNT) as any;

    if (!existingBot) {
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const { hash: botHash, salt: botSalt } = hashPassword(randomSecret);
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      const hasVerifiedType = colSet.has('verified_type');

      if (hasVerifiedType) {
        db.prepare(`
          INSERT OR IGNORE INTO users (
            uid, account, password_hash, password_salt, nickname, bio, avatar_url,
            birthday, grade, class_name, verified, verified_type,
            public_key, public_key_fingerprint, is_admin, is_muted, is_banned,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, 'JW',
            '校园论坛智能体（代号 jw）· 在评论区 @jw 我会通读原帖图文与全部回复为你解答，也可随时私信私聊 ✨',
            '/assets/avatars/jw-ai.svg',
            '2026-10-30', 'AI', '智能助手', 1, 'blue',
            ?, ?, 0, 0, 0,
            ?, ?
          )
        `).run(
          JW_BOT_UID,
          JW_BOT_ACCOUNT,
          botHash,
          botSalt,
          botCfg.public_key,
          botCfg.public_key_fingerprint,
          now,
          now
        );
      } else {
        db.prepare(`
          INSERT OR IGNORE INTO users (
            uid, account, password_hash, password_salt, nickname, bio, avatar_url,
            birthday, grade, class_name, verified,
            public_key, public_key_fingerprint, is_admin, is_muted, is_banned,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, 'JW',
            '校园论坛智能体（代号 jw）· 在评论区 @jw 我会通读原帖图文与全部回复为你解答，也可随时私信私聊 ✨',
            '/assets/avatars/jw-ai.svg',
            '2026-10-30', 'AI', '智能助手', 1,
            ?, ?, 0, 0, 0,
            ?, ?
          )
        `).run(
          JW_BOT_UID,
          JW_BOT_ACCOUNT,
          botHash,
          botSalt,
          botCfg.public_key,
          botCfg.public_key_fingerprint,
          now,
          now
        );
      }
    } else if (
      existingBot.public_key !== botCfg.public_key ||
      existingBot.is_muted !== 0 ||
      existingBot.is_banned !== 0
    ) {
      db.prepare(`
        UPDATE users
        SET public_key = ?, public_key_fingerprint = ?, is_muted = 0, is_banned = 0, updated_at = ?
        WHERE uid = ?
      `).run(botCfg.public_key, botCfg.public_key_fingerprint, now, existingBot.uid);
    }
  } catch (err) {
    console.error('[Seed] Failed to ensure @jw AI bot account:', err);
  }
}

/**
 * 确保论坛专属爱语架构 AI 智能体 @yhf AI 伴学助手 (UID: 10000003) 及其持久化 ECDH P-256 密钥对就绪
 */
export function ensureYhfBotAccount(customDb?: any): void {
  if (isYhfBotHidden()) return;
  const db = customDb || getDb();
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_bot_config (
        uid TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        private_key_pkcs8 TEXT NOT NULL,
        public_key_fingerprint TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    let botCfg = db
      .prepare('SELECT * FROM ai_bot_config WHERE uid = ? LIMIT 1')
      .get(YHF_BOT_UID) as
      | {
          uid: string;
          public_key: string;
          private_key_pkcs8: string;
          public_key_fingerprint: string;
        }
      | undefined;

    if (!botCfg) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
        namedCurve: 'prime256v1',
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'der' }
      });
      const pubB64 = Buffer.from(publicKey).toString('base64');
      const privB64 = Buffer.from(privateKey).toString('base64');
      const fp = formatSpkiFingerprint(Buffer.from(publicKey));

      db.prepare(
        `INSERT INTO ai_bot_config (uid, public_key, private_key_pkcs8, public_key_fingerprint, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(YHF_BOT_UID, pubB64, privB64, fp, now, now);

      botCfg = {
        uid: YHF_BOT_UID,
        public_key: pubB64,
        private_key_pkcs8: privB64,
        public_key_fingerprint: fp
      };
    }

    const existingBot = db
      .prepare(
        'SELECT uid, account, avatar_url, public_key, is_muted, is_banned FROM users WHERE uid = ? OR LOWER(account) = ? LIMIT 1'
      )
      .get(YHF_BOT_UID, YHF_BOT_ACCOUNT) as any;

    const yhfBio =
      '校园论坛可配置角色化 AI 伴学助手示例 · 评论区 @yhf 或随时发起端到端加密私聊';
    const yhfAvatar = '/assets/avatars/yhf-ai.jpg';

    if (!existingBot) {
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const { hash: botHash, salt: botSalt } = hashPassword(randomSecret);
      const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
      const colSet = new Set(userCols.map((c) => c.name));
      const hasVerifiedType = colSet.has('verified_type');

      if (hasVerifiedType) {
        db.prepare(`
          INSERT OR IGNORE INTO users (
            uid, account, password_hash, password_salt, nickname, bio, avatar_url,
            birthday, grade, class_name, verified, verified_type,
            public_key, public_key_fingerprint, is_admin, is_muted, is_banned,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, 'AI 伴学助手',
            ?,
            ?,
            '2026-10-31', 'AI', '伴学助手', 1, 'blue',
            ?, ?, 0, 0, 0,
            ?, ?
          )
        `).run(
          YHF_BOT_UID,
          YHF_BOT_ACCOUNT,
          botHash,
          botSalt,
          yhfBio,
          yhfAvatar,
          botCfg.public_key,
          botCfg.public_key_fingerprint,
          now,
          now
        );
      } else {
        db.prepare(`
          INSERT OR IGNORE INTO users (
            uid, account, password_hash, password_salt, nickname, bio, avatar_url,
            birthday, grade, class_name, verified,
            public_key, public_key_fingerprint, is_admin, is_muted, is_banned,
            created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, 'AI 伴学助手',
            ?,
            ?,
            '2026-10-31', 'AI', '伴学助手', 1,
            ?, ?, 0, 0, 0,
            ?, ?
          )
        `).run(
          YHF_BOT_UID,
          YHF_BOT_ACCOUNT,
          botHash,
          botSalt,
          yhfBio,
          yhfAvatar,
          botCfg.public_key,
          botCfg.public_key_fingerprint,
          now,
          now
        );
      }
    } else if (
      existingBot.public_key !== botCfg.public_key ||
      existingBot.avatar_url !== yhfAvatar ||
      existingBot.is_muted !== 0 ||
      existingBot.is_banned !== 0
    ) {
      db.prepare(`
        UPDATE users
        SET avatar_url = ?, public_key = ?, public_key_fingerprint = ?, is_muted = 0, is_banned = 0, updated_at = ?
        WHERE uid = ?
      `).run(yhfAvatar, botCfg.public_key, botCfg.public_key_fingerprint, now, existingBot.uid);
    }
  } catch (err) {
    console.error('[Seed] Failed to ensure @yhf AI bot account:', err);
  }
}

export function ensureAiBotAccounts(customDb?: any): void {
  const db = customDb || getDb();
  ensureJwBotAccount(db);
  ensureYhfBotAccount(db);
}

// 常见弱口令与历史默认管理员密码的 SHA-256 hex 摘要，禁止在源码中出现明文默认口令
const KNOWN_WEAK_ADMIN_PASSWORD_HASHES = new Set<string>([
  'ea0197db0100f28bba55354340d6c930a33f00eb3dc7d4b8f4fb2954bcffe00c',
  'a6a1a0cdcc629d085301b829763d4948e28f3e12f68a49f65403e0cfb7cc6fce',
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  'ac9689e2272427085e35b9d3e3e8bed88cb3434828b43b86fc0596cad4c6e270',
  '41e5653fc7aeb894026d6bb7b2db7f65902b454945fa8fd65a6327047b5277fb',
  'ef797c8118f02dfb649607dd5d3f8c7623048c9c063d532cc95c5ed7a898a64f',
  '15e2b0d3c33891ebb0f1ef609ec419420c20e320ce94c65fbc8c3312448eb225',
  'c775e7b757ede630cd0aa1113bd102661ab38829ca52a6422ab782862f268646',
  '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
  'daaad6e5604e8e17bd9f108d91e26afe6281dac8fda0091040a7a6d7bd9b43b5',
  'ee79976c9380d5e337fc1c095ece8c8f22f91f306ceeb161fa51fecede2c4ba1',
  '7e071fd9b023ed8f18458a73613a0834f6220bd5cc50357ba3493c6040a9ea8c',
  '057ba03d6c44104863dc7361fe4578965d1887360f90a0895882e58a6248fc86'
]);

function isWeakAdminPassword(pwd: string): boolean {
  const h1 = crypto.createHash('sha256').update(pwd).digest('hex');
  const h2 = crypto.createHash('sha256').update(pwd.toLowerCase()).digest('hex');
  return KNOWN_WEAK_ADMIN_PASSWORD_HASHES.has(h1) || KNOWN_WEAK_ADMIN_PASSWORD_HASHES.has(h2);
}

/**
 * 确保超级管理员账号权限完整：
 * - 若账号已存在：仅在 is_admin !== 1 时修复权限标志，绝不覆盖已有密码或 token_version；
 * - 若账号不存在：仅当环境变量 INITIAL_ADMIN_PASSWORD 有效时初始化创建，未配置或生产环境弱口令则安全跳过。
 */
export function ensureAdminAccount(customDb?: any): void {
  const db = customDb || getDb();
  try {
    const adminUser = db
      .prepare("SELECT uid, is_admin FROM users WHERE account = 'admin' OR uid = '10000001' LIMIT 1")
      .get() as { uid: string; is_admin?: number } | undefined;
    const now = Date.now();

    if (adminUser) {
      if (adminUser.is_admin !== 1) {
        db.prepare('UPDATE users SET is_admin = 1, updated_at = ? WHERE uid = ?').run(
          now,
          adminUser.uid
        );
      }
      return;
    }

    const initialPwd = (process.env.INITIAL_ADMIN_PASSWORD || '').trim();
    if (!initialPwd || initialPwd.length < 8) {
      console.warn(
        '[Seed] 未配置有效的 INITIAL_ADMIN_PASSWORD（至少 8 位），安全跳过初始管理员账号创建'
      );
      return;
    }

    if (isWeakAdminPassword(initialPwd)) {
      if (process.env.NODE_ENV === 'production') {
        console.error(
          '[Seed] 生产环境拒绝使用常见弱口令初始化超级管理员账号，已安全跳过'
        );
        return;
      }
      console.warn(
        '[Seed] 警告：非生产环境正在使用弱口令初始化测试管理员账号，请勿用于生产环境'
      );
    }

    const { hash: adminHash, salt: adminSalt } = hashPassword(initialPwd);
    db.prepare(`
      INSERT OR IGNORE INTO users (
        uid, account, password_hash, password_salt, nickname, avatar_url,
        birthday, grade, class_name, public_key, public_key_fingerprint,
        is_admin, created_at, updated_at
      ) VALUES (
        '10000001', 'admin', ?, ?, '校园超管', '/assets/avatars/default.png',
        '2004-05-15', '2023', 'ADMIN', ?, ?,
        1, ?, ?
      )
    `).run(
      adminHash,
      adminSalt,
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+dYJ0W1WzM3iCqvW7W1w6eG5G8mZ6t7F4g3R2Y1Z0W3iCqvW7W1w6eG5G8mZ6t7F4g3R2Y1Z0W==',
      'A1:B2:C3:D4:E5:F6:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:10:11:12:13:14:15:16:17:18:19:20',
      now,
      now
    );
  } catch (err) {
    console.error('[Seed] Failed to ensure admin account:', err);
  }
}

export const SAMPLE_KEYPAIR = {
  publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+dYJ0W1WzM3iCqvW7W1w6eG5G8mZ6t7F4g3R2Y1Z0W3iCqvW7W1w6eG5G8mZ6t7F4g3R2Y1Z0W==',
  fingerprint: 'A1:B2:C3:D4:E5:F6:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:10:11:12:13:14:15:16:17:18:19:20'
};

export const SEED_USERS: Array<{ uid: string; account: string; nickname: string; grade: string; className: string }> = [];
export const SEED_POSTS_CONTENT: Array<{ text: string; isAnon?: boolean; tags: string[] }> = [];

/**
 * 执行数据库初始化（仅确保超级管理员账号就绪，不插入任何机器人测试账号或测试帖子）
 */
export function seedDatabase(customDb?: any): void {
  const db = customDb || getDb();
  ensureAdminAccount(db);
  ensureJwBotAccount(db);
  ensureYhfBotAccount(db);
}

if (require.main === module) {
  seedDatabase();
}

