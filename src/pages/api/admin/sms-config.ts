// src/pages/api/admin/sms-config.ts
// 管理员后台配置与测试 Spug 短信验证码通道（热生效，无需重启 PM2）
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin } from '@server/adminAuth';
import { isPhoneBindingConfigured, normalizeCnMobile } from '@server/phone';
import { getSmsProvider } from '@server/sms';
import {
  getSpugSmsConfigState,
  parseSpugTemplateInput,
  sendSpugSmsDirect,
  setSpugSmsTemplate
} from '@server/sms/spugProvider';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = requireAdmin(req, res);
  if (!auth) return;

  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    const spug = getSpugSmsConfigState(true);
    const provider = getSmsProvider();
    return res.status(200).json({
      success: true,
      encryptionReady: isPhoneBindingConfigured(),
      activeProvider: provider?.name ?? null,
      phoneBindingEnabled: isPhoneBindingConfigured() && Boolean(provider),
      spug: {
        configured: spug.configured,
        source: spug.source,
        maskedCode: spug.maskedCode,
        endpointMasked: spug.endpointMasked,
        updatedAt: spug.updatedAt,
        updatedBy: spug.updatedBy
      }
    });
  }

  if (req.method === 'POST') {
    const { action, template, testPhone } = (req.body || {}) as {
      action?: 'save' | 'clear' | 'test';
      template?: unknown;
      testPhone?: unknown;
    };

    if (action === 'clear') {
      setSpugSmsTemplate('', auth.user.account || auth.user.uid);
      const spug = getSpugSmsConfigState(true);
      const provider = getSmsProvider();
      return res.status(200).json({
        success: true,
        message: '已清空后台 Spug 短信模板配置',
        encryptionReady: isPhoneBindingConfigured(),
        activeProvider: provider?.name ?? null,
        phoneBindingEnabled: isPhoneBindingConfigured() && Boolean(provider),
        spug: {
          configured: spug.configured,
          source: spug.source,
          maskedCode: spug.maskedCode,
          endpointMasked: spug.endpointMasked,
          updatedAt: spug.updatedAt,
          updatedBy: spug.updatedBy
        }
      });
    }

    if (action === 'test') {
      const cleanPhone = normalizeCnMobile(testPhone);
      if (!cleanPhone) {
        return res.status(400).json({ success: false, error: '请输入正确的 11 位测试手机号' });
      }

      let codeToTest: string | null = null;
      if (typeof template === 'string' && template.trim()) {
        const parsed = parseSpugTemplateInput(template);
        if (!parsed.ok) {
          return res.status(400).json({ success: false, error: parsed.error, reason: parsed.reason });
        }
        codeToTest = parsed.code;
      } else {
        const spug = getSpugSmsConfigState(true);
        codeToTest = spug.code;
      }

      if (!codeToTest) {
        return res.status(400).json({
          success: false,
          error: '请先填写并保存 Spug 短信验证码模板编码或推送 URL'
        });
      }

      const sampleCode = String(Math.floor(100000 + Math.random() * 900000));
      const result = await sendSpugSmsDirect(codeToTest, cleanPhone, sampleCode, 5);
      if (!result.ok) {
        return res.status(400).json({
          success: false,
          error: result.error || 'Spug 短信发送失败，请检查模板状态与账户余额',
          requestId: result.requestId
        });
      }
      return res.status(200).json({
        success: true,
        message: `测试短信已提交发送（验证码 ${sampleCode}），请查看手机短信`,
        requestId: result.requestId
      });
    }

    // 默认 save
    const raw = typeof template === 'string' ? template : '';
    const saved = setSpugSmsTemplate(raw, auth.user.account || auth.user.uid);
    if (!saved.ok) {
      return res.status(400).json({ success: false, error: saved.error, reason: saved.reason });
    }

    const spug = getSpugSmsConfigState(true);
    const provider = getSmsProvider();
    return res.status(200).json({
      success: true,
      message: 'Spug 短信验证码通道已保存并立即生效',
      encryptionReady: isPhoneBindingConfigured(),
      activeProvider: provider?.name ?? null,
      phoneBindingEnabled: isPhoneBindingConfigured() && Boolean(provider),
      spug: {
        configured: spug.configured,
        source: spug.source,
        maskedCode: spug.maskedCode,
        endpointMasked: spug.endpointMasked,
        updatedAt: spug.updatedAt,
        updatedBy: spug.updatedBy
      }
    });
  }

  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}
