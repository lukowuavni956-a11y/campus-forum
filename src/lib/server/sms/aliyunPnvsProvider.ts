// src/lib/server/sms/aliyunPnvsProvider.ts
// 阿里云「号码认证服务 - 短信认证」(Dypnsapi 2017-05-25, SendSmsVerifyCode)
// 个人开发者可使用控制台赠送的签名与模板；验证码由本服务生成，通过 TemplateParam 传入。
// 使用 RPC 风格签名 (HMAC-SHA1, SignatureVersion 1.0)，仅依赖 Node 原生模块，不引入 SDK。
import crypto from 'crypto';
import https from 'https';
import type { SmsProvider, SmsSendResult } from './types';

const ENDPOINT_HOST = 'dypnsapi.aliyuncs.com';
const API_VERSION = '2017-05-25';
const REQUEST_TIMEOUT_MS = 8000;

/** 阿里云 RPC 签名要求的 RFC 3986 编码 */
function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

export function buildSignedQuery(
  params: Record<string, string>,
  accessKeySecret: string,
  method: 'GET' | 'POST' = 'POST'
): string {
  const sortedKeys = Object.keys(params).sort();
  const canonical = sortedKeys.map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`).join('&');
  const stringToSign = `${method}&${percentEncode('/')}&${percentEncode(canonical)}`;
  const signature = crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign)
    .digest('base64');
  return `${canonical}&Signature=${percentEncode(signature)}`;
}

function postForm(host: string, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        path: '/',
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
          'Content-Length': Buffer.byteLength(body)
        },
        timeout: REQUEST_TIMEOUT_MS
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') })
        );
      }
    );
    req.on('timeout', () => req.destroy(new Error('aliyun sms request timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

export function createAliyunPnvsProvider(): SmsProvider {
  const accessKeyId = process.env.ALIYUN_ACCESS_KEY_ID || '';
  const accessKeySecret = process.env.ALIYUN_ACCESS_KEY_SECRET || '';
  const signName = process.env.ALIYUN_SMS_SIGN_NAME || '';
  const templateCode = process.env.ALIYUN_SMS_TEMPLATE_CODE || '';
  // 模板变量名需与控制台赠送模板一致，默认 code / min
  const codeParamName = process.env.ALIYUN_SMS_CODE_PARAM || 'code';
  const minParamName = process.env.ALIYUN_SMS_MIN_PARAM || 'min';

  return {
    name: 'aliyun_pnvs',
    async sendVerificationCode(phone: string, code: string, ttlMinutes: number): Promise<SmsSendResult> {
      if (!accessKeyId || !accessKeySecret || !signName || !templateCode) {
        return { ok: false, error: 'aliyun_pnvs 配置不完整（AccessKey / 签名 / 模板）' };
      }

      const templateParam: Record<string, string> = { [codeParamName]: code };
      if (minParamName) templateParam[minParamName] = String(ttlMinutes);

      const params: Record<string, string> = {
        Action: 'SendSmsVerifyCode',
        Version: API_VERSION,
        Format: 'JSON',
        AccessKeyId: accessKeyId,
        SignatureMethod: 'HMAC-SHA1',
        SignatureVersion: '1.0',
        SignatureNonce: crypto.randomUUID(),
        Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        PhoneNumber: phone,
        SignName: signName,
        TemplateCode: templateCode,
        TemplateParam: JSON.stringify(templateParam)
      };

      try {
        const body = buildSignedQuery(params, accessKeySecret, 'POST');
        const { status, text } = await postForm(ENDPOINT_HOST, body);
        let data: { Code?: string; Message?: string; RequestId?: string; Success?: boolean } = {};
        try {
          data = JSON.parse(text);
        } catch {
          return { ok: false, error: `aliyun 返回非 JSON 响应 (HTTP ${status})` };
        }
        if (data.Code === 'OK') {
          return { ok: true, requestId: data.RequestId };
        }
        return {
          ok: false,
          requestId: data.RequestId,
          error: `aliyun ${data.Code || `HTTP_${status}`}: ${data.Message || 'unknown error'}`
        };
      } catch (err: any) {
        return { ok: false, error: `aliyun 请求失败: ${err?.message || err}` };
      }
    }
  };
}
