// src/lib/server/sms/spugProvider.ts
// Spug 推送助手 · 短信验证码服务商（https://push.spug.cc/console/verification/sms）
// 注意：Spug 明确限制 /xsend（App Key ak_...）不可发送短信验证码，必须使用「验证码 -> 短信验证码」模板编码
// 调用协议：POST https://push.spug.cc/sms/<TEMPLATE_CODE>  JSON { to, code, number }
import https from 'https';
import { getDb } from '../db';
import type { SmsProvider, SmsSendResult } from './types';

export const SPUG_SMS_SETTING_KEY = 'spug_sms_template';
const SPUG_SMS_HOST = 'push.spug.cc';
const SPUG_TEMPLATE_CODE_RE = /^[A-Za-z0-9_-]{6,64}$/;

let templateCache: { ts: number; code: string | null; updatedAt: number | null; updatedBy: string | null } | null =
  null;

export type ParsedSpugTemplate =
  | { ok: true; code: string; endpointUrl: string }
  | { ok: false; reason: 'EMPTY' | 'IS_APP_KEY' | 'INVALID_FORMAT'; error: string };

/**
 * 解析管理员填入的 Spug 短信验证码模板编码或完整推送 URL
 * - 支持直接粘贴 https://push.spug.cc/sms/xxxx 或仅粘贴模板编码 xxxx
 * - 自动拦截误填的 App Key（ak_...）并给出明确指引
 */
export function parseSpugTemplateInput(raw: unknown): ParsedSpugTemplate {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) {
    return { ok: false, reason: 'EMPTY', error: '请填写 Spug 短信验证码模板编码或推送 URL' };
  }

  let candidate = text;
  if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      if (parsed.hostname.toLowerCase() !== SPUG_SMS_HOST) {
        return {
          ok: false,
          reason: 'INVALID_FORMAT',
          error: `仅支持 https://${SPUG_SMS_HOST}/sms/<模板编码> 地址`
        };
      }
      const match = parsed.pathname.match(/^\/sms\/([^/?#]+)\/?$/i);
      if (!match) {
        if (/^\/xsend\b/i.test(parsed.pathname)) {
          return {
            ok: false,
            reason: 'IS_APP_KEY',
            error:
              'Spug 官方规定 /xsend（App Key）不支持短信通道；请前往左侧「验证码 -> 短信验证码」创建模板并粘贴 https://push.spug.cc/sms/<模板编码>'
          };
        }
        return {
          ok: false,
          reason: 'INVALID_FORMAT',
          error: '推送地址路径应为 /sms/<模板编码>，例如 https://push.spug.cc/sms/AbCdEf123456'
        };
      }
      candidate = match[1].trim();
    } catch {
      return { ok: false, reason: 'INVALID_FORMAT', error: '推送 URL 格式无效' };
    }
  }

  if (/^ak_/i.test(candidate)) {
    return {
      ok: false,
      reason: 'IS_APP_KEY',
      error:
        '检测到您填入的是「凭证管理 -> App Key」(ak_...)。Spug 的 App Key 仅用于 /xsend 消息通知，不支持发送短信验证码；请在 Spug 左侧菜单点击「验证码 -> 短信验证码」新建模板后，复制其模板编码或 https://push.spug.cc/sms/xxxx 填入此处。'
    };
  }

  if (!SPUG_TEMPLATE_CODE_RE.test(candidate)) {
    return {
      ok: false,
      reason: 'INVALID_FORMAT',
      error: '模板编码格式不正确（应为 6-64 位字母或数字，或 https://push.spug.cc/sms/<模板编码>）'
    };
  }

  return {
    ok: true,
    code: candidate,
    endpointUrl: `https://${SPUG_SMS_HOST}/sms/${candidate}`
  };
}

export function maskSpugTemplateCode(code: string | null): string | null {
  if (!code) return null;
  if (code.length <= 6) return `${code.slice(0, 2)}***`;
  return `${code.slice(0, 4)}****${code.slice(-3)}`;
}

export function getSpugSmsConfigState(bypassCache = false): {
  configured: boolean;
  source: 'db' | 'env' | 'none';
  code: string | null;
  maskedCode: string | null;
  endpointMasked: string | null;
  updatedAt: number | null;
  updatedBy: string | null;
} {
  const now = Date.now();
  if (!bypassCache && templateCache && now - templateCache.ts < 3000) {
    if (templateCache.code) {
      const masked = maskSpugTemplateCode(templateCache.code);
      return {
        configured: true,
        source: 'db',
        code: templateCache.code,
        maskedCode: masked,
        endpointMasked: `https://${SPUG_SMS_HOST}/sms/${masked}`,
        updatedAt: templateCache.updatedAt,
        updatedBy: templateCache.updatedBy
      };
    }
  } else {
    try {
      const row = getDb()
        .prepare('SELECT value, updated_at, updated_by FROM app_settings WHERE key = ?')
        .get(SPUG_SMS_SETTING_KEY) as
        | { value: string; updated_at: number; updated_by: string | null }
        | undefined;
      const parsed = row ? parseSpugTemplateInput(row.value) : null;
      templateCache = {
        ts: now,
        code: parsed && parsed.ok ? parsed.code : null,
        updatedAt: row?.updated_at ?? null,
        updatedBy: row?.updated_by ?? null
      };
      if (templateCache.code) {
        const masked = maskSpugTemplateCode(templateCache.code);
        return {
          configured: true,
          source: 'db',
          code: templateCache.code,
          maskedCode: masked,
          endpointMasked: `https://${SPUG_SMS_HOST}/sms/${masked}`,
          updatedAt: templateCache.updatedAt,
          updatedBy: templateCache.updatedBy
        };
      }
    } catch {
      // app_settings 未就绪时忽略
    }
  }

  const envRaw =
    (process.env.SPUG_SMS_URL || '').trim() || (process.env.SPUG_SMS_TEMPLATE_CODE || '').trim();
  if (envRaw) {
    const parsedEnv = parseSpugTemplateInput(envRaw);
    if (parsedEnv.ok) {
      const masked = maskSpugTemplateCode(parsedEnv.code);
      return {
        configured: true,
        source: 'env',
        code: parsedEnv.code,
        maskedCode: masked,
        endpointMasked: `https://${SPUG_SMS_HOST}/sms/${masked}`,
        updatedAt: null,
        updatedBy: null
      };
    }
  }

  return {
    configured: false,
    source: 'none',
    code: null,
    maskedCode: null,
    endpointMasked: null,
    updatedAt: null,
    updatedBy: null
  };
}

export function setSpugSmsTemplate(rawInput: string, updatedBy: string): ParsedSpugTemplate {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    getDb().prepare('DELETE FROM app_settings WHERE key = ?').run(SPUG_SMS_SETTING_KEY);
    templateCache = { ts: Date.now(), code: null, updatedAt: null, updatedBy };
    return { ok: false, reason: 'EMPTY', error: '已清空 Spug 短信验证码模板配置' };
  }

  const parsed = parseSpugTemplateInput(trimmed);
  if (!parsed.ok) return parsed;

  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at, updated_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
    )
    .run(SPUG_SMS_SETTING_KEY, parsed.code, now, updatedBy);

  templateCache = { ts: now, code: parsed.code, updatedAt: now, updatedBy };
  return parsed;
}

export function sendSpugSmsDirect(
  templateCode: string,
  phone: string,
  code: string,
  ttlMinutes: number
): Promise<SmsSendResult> {
  return new Promise((resolve) => {
    const body = JSON.stringify({
      to: phone,
      code,
      number: String(Math.max(1, Math.round(ttlMinutes || 5)))
    });

    const req = https.request(
      {
        hostname: SPUG_SMS_HOST,
        port: 443,
        path: `/sms/${encodeURIComponent(templateCode)}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'xcampus-sms/1.0'
        },
        timeout: 10000
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: { code?: number; msg?: string; message?: string; request_id?: string } = {};
          try {
            json = JSON.parse(text);
          } catch {
            // 非 JSON 响应
          }
          const ok = res.statusCode === 200 && (json.code === 200 || json.code === undefined);
          if (ok) {
            resolve({
              ok: true,
              requestId: json.request_id
            });
          } else {
            resolve({
              ok: false,
              requestId: json.request_id,
              error:
                json.msg ||
                json.message ||
                `Spug HTTP ${res.statusCode ?? 0}: ${text.slice(0, 140)}`
            });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Spug SMS request timeout'));
    });
    req.on('error', (err) => {
      resolve({ ok: false, error: `Spug 网络请求异常: ${err.message}` });
    });

    req.write(body);
    req.end();
  });
}

export const spugSmsProvider: SmsProvider = {
  name: 'spug',
  async sendVerificationCode(phone: string, code: string, ttlMinutes: number): Promise<SmsSendResult> {
    const cfg = getSpugSmsConfigState();
    if (!cfg.configured || !cfg.code) {
      return { ok: false, error: 'Spug 短信验证码模板尚未配置' };
    }
    return sendSpugSmsDirect(cfg.code, phone, code, ttlMinutes);
  }
};
