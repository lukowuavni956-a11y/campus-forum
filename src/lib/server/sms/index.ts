// src/lib/server/sms/index.ts
// 动态解析当前可用的短信服务商（支持后台热配置 Spug 模板，无需重启进程）：
//   spug        - Spug 推送助手 · 短信验证码（app_settings.spug_sms_template 或 SPUG_SMS_TEMPLATE_CODE / SPUG_SMS_URL）
//   aliyun_pnvs - 阿里云号码认证服务 · 短信认证
//   console     - 开发调试（仅非生产环境可用）
import { consoleSmsProvider } from './consoleProvider';
import { createAliyunPnvsProvider } from './aliyunPnvsProvider';
import { getSpugSmsConfigState, spugSmsProvider } from './spugProvider';
import type { SmsProvider } from './types';

export type { SmsProvider, SmsSendResult } from './types';

let cachedAliyun: SmsProvider | null | undefined;
let testOverride: SmsProvider | null | undefined;

/** 返回当前可用的短信服务商；生产环境未正确配置时返回 null（功能关闭） */
export function getSmsProvider(): SmsProvider | null {
  if (testOverride !== undefined) return testOverride;

  const name = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
  const isProd = process.env.NODE_ENV === 'production';

  // 1. 若后台或环境变量已配置 Spug 短信验证码模板，优先启用 Spug（热生效）
  const spugState = getSpugSmsConfigState();
  if (name === 'spug') {
    return spugState.configured ? spugSmsProvider : null;
  }
  if (!name && spugState.configured) {
    return spugSmsProvider;
  }

  // 2. 阿里云号码认证服务
  if (name === 'aliyun_pnvs') {
    if (cachedAliyun === undefined) {
      cachedAliyun = createAliyunPnvsProvider();
    }
    return cachedAliyun;
  }

  // 3. 开发环境控制台回显（生产环境一律禁用）
  if (name === 'console' || (!name && !isProd)) {
    return isProd ? null : consoleSmsProvider;
  }

  return null;
}

/** 格式化短信发送失败提示：向管理员展示上游精确诊断原因，向普通用户展示清晰可理解的友好提示 */
export function formatSmsFailureUserMessage(rawError: string | undefined, isAdmin: boolean): string {
  const detail = (rawError || '').trim();
  if (isAdmin && detail) {
    return `验证码发送失败（通道返回：${detail}）`;
  }
  if (/实名认证/.test(detail)) {
    return '短信服务商账户尚未完成实名认证，请联系管理员在 Spug 账户中心完成认证后再试';
  }
  if (/余额|额度|欠费/.test(detail)) {
    return '短信通道剩余额度不足，请联系管理员补充后再试';
  }
  if (/白名单|IP/i.test(detail)) {
    return '服务器出口 IP 尚未在短信通道放行，请联系管理员检查 IP 白名单';
  }
  if (/频繁|上限|分钟|小时|手机号/.test(detail) && detail.length <= 60) {
    return detail;
  }
  return '验证码发送失败，请稍后重试';
}

/** 仅供测试重置缓存 */
export function __resetSmsProviderForTests(): void {
  cachedAliyun = undefined;
  testOverride = undefined;
}
