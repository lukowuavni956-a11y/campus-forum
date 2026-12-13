// src/lib/server/sms/types.ts

export interface SmsSendResult {
  ok: boolean;
  /** 面向日志的错误描述（不直接返回给前端） */
  error?: string;
  /** 服务商返回的请求 ID，便于排查 */
  requestId?: string;
}

export interface SmsProvider {
  readonly name: string;
  sendVerificationCode(phone: string, code: string, ttlMinutes: number): Promise<SmsSendResult>;
}
