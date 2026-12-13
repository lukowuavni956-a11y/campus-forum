// src/lib/server/sms/consoleProvider.ts
// 开发 / 测试用：不真正发送短信，只把验证码打印到服务端日志。生产环境禁止使用。
import type { SmsProvider, SmsSendResult } from './types';

export const consoleSmsProvider: SmsProvider = {
  name: 'console',
  async sendVerificationCode(phone: string, code: string, ttlMinutes: number): Promise<SmsSendResult> {
    const masked = `${phone.slice(0, 3)}****${phone.slice(-4)}`;
    console.log(`[sms:console] 发送验证码到 ${masked}: ${code}（${ttlMinutes} 分钟内有效）`);
    return { ok: true, requestId: `console-${Date.now()}` };
  }
};
