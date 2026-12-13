// src/pages/api/admin/ips/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAdmin, isProtectedAdminUser, isSystemBotAccount } from '@server/adminAuth';
import { getDb } from '@server/db';
import { getTweetById } from '@server/dao/tweetDao';
import { findUserByAccountOrUid, setBanStatus } from '@server/dao/userDao';
import {
  extractClientIp,
  isLoopbackIp,
  normalizeIp,
  normalizeIpRule,
  normalizeDeviceRule,
  doesIpMatchRule,
  banIpAndCleanup,
  unbanIpRule,
  getAdminIpOverview,
  purgePostsByUserUids
} from '@server/ipBan';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const adminCurrentIp = extractClientIp(req);

  if (req.method === 'GET') {
    const query = typeof req.query.query === 'string' ? req.query.query : undefined;
    const overview = getAdminIpOverview(query);
    return res.status(200).json({
      success: true,
      adminCurrentIp: isLoopbackIp(adminCurrentIp) ? null : adminCurrentIp,
      ...overview
    });
  }

  if (req.method === 'DELETE') {
    const rawRule =
      (typeof req.query.ip === 'string' ? req.query.ip : '') ||
      (typeof req.body?.ip === 'string' ? req.body.ip : '');
    if (!rawRule.trim()) {
      return res
        .status(400)
        .json({ success: false, error: '缺少要解封的规则', code: 'VALIDATION_FAILED' });
    }
    const removed = unbanIpRule(rawRule);
    return res.status(200).json({
      success: true,
      removed,
      message: removed ? `已解除规则 ${rawRule} 的封禁` : '该规则已不在封禁列表中'
    });
  }

  if (req.method === 'POST') {
    const {
      action,
      ip: rawBodyIp,
      deviceRules: rawDeviceRules,
      tweetId,
      targetUid: rawTargetUid,
      subnet24 = false,
      strictIpBan = false,
      reason,
      durationHours = null,
      banUsers = true,
      deletePosts = true,
      forceOwnIp = false
    } = req.body || {};

    if (action === 'unban') {
      if (!rawBodyIp || typeof rawBodyIp !== 'string') {
        return res
          .status(400)
          .json({ success: false, error: '缺少要解封的 IP 或设备规则', code: 'VALIDATION_FAILED' });
      }
      const removed = unbanIpRule(rawBodyIp);
      return res.status(200).json({
        success: true,
        removed,
        message: removed ? `已解除规则 ${rawBodyIp} 的封禁` : '该规则已不在封禁列表中'
      });
    }

    let resolvedIp = typeof rawBodyIp === 'string' ? rawBodyIp.trim() : '';
    let resolvedTargetUid = typeof rawTargetUid === 'string' ? rawTargetUid.trim() : '';
    const collectedDeviceRules = new Set<string>();

    if (Array.isArray(rawDeviceRules)) {
      for (const r of rawDeviceRules) {
        if (typeof r === 'string') {
          const parsed = normalizeDeviceRule(r);
          if (parsed.ruleKey) collectedDeviceRules.add(parsed.ruleKey);
        }
      }
    }

    // 支持管理员在输入框直接粘贴 did:xxx / hw:xxx 或 @账号名
    if (resolvedIp) {
      const lowerInput = resolvedIp.toLowerCase();
      if (lowerInput.startsWith('did:') || lowerInput.startsWith('hw:')) {
        const parsedDev = normalizeDeviceRule(resolvedIp);
        if (!parsedDev.ruleKey) {
          return res.status(400).json({
            success: false,
            error: parsedDev.error || '设备指纹格式无效',
            code: 'INVALID_DEVICE_RULE'
          });
        }
        collectedDeviceRules.add(parsedDev.ruleKey);
        resolvedIp = '';
      } else if (
        resolvedIp.startsWith('@') ||
        (!resolvedIp.includes('.') && !resolvedIp.includes(':'))
      ) {
        const candidateAcc = resolvedIp.replace(/^@+/, '').trim();
        if (candidateAcc) {
          const matchedAccUser = findUserByAccountOrUid(candidateAcc);
          if (matchedAccUser) {
            resolvedTargetUid = resolvedTargetUid || matchedAccUser.uid;
            resolvedIp = '';
          }
        }
      }
    }

    // 穿透解析帖子底层真实作者、设备指纹、硬件指纹及真实 IP
    if (tweetId && typeof tweetId === 'string') {
      const tweet = getTweetById(tweetId);
      if (tweet) {
        resolvedTargetUid = resolvedTargetUid || tweet.author_id;
        if (tweet.author_device_id) {
          collectedDeviceRules.add(`did:${tweet.author_device_id}`);
        }
        if (tweet.author_hw_fp) {
          collectedDeviceRules.add(`hw:${tweet.author_hw_fp}`);
        }
        if (!resolvedIp && tweet.author_ip && !isLoopbackIp(tweet.author_ip)) {
          resolvedIp = normalizeIp(tweet.author_ip);
        }
      }
    }

    const targetUser = resolvedTargetUid ? findUserByAccountOrUid(resolvedTargetUid) : null;
    if (targetUser && (isProtectedAdminUser(targetUser) || isSystemBotAccount(targetUser))) {
      return res.status(403).json({
        success: false,
        error: '禁止对超级管理员或官方智能体执行设备、IP 或账号封禁',
        code: 'OPERATION_DENIED'
      });
    }

    if (targetUser) {
      if (targetUser.register_device_id) {
        collectedDeviceRules.add(`did:${targetUser.register_device_id}`);
      }
      if (targetUser.last_device_id) {
        collectedDeviceRules.add(`did:${targetUser.last_device_id}`);
      }
      if (targetUser.hw_fingerprint) {
        collectedDeviceRules.add(`hw:${targetUser.hw_fingerprint}`);
      }

      if (!resolvedIp) {
        const candidateIp =
          (targetUser.last_ip && !isLoopbackIp(targetUser.last_ip) ? targetUser.last_ip : '') ||
          (targetUser.register_ip && !isLoopbackIp(targetUser.register_ip)
            ? targetUser.register_ip
            : '');
        if (candidateIp) {
          resolvedIp = normalizeIp(candidateIp);
        } else {
          const lastTweetIpRow = getDb()
            .prepare(
              "SELECT author_ip FROM tweets WHERE author_id = ? AND author_ip IS NOT NULL AND author_ip != '' ORDER BY created_at DESC LIMIT 1"
            )
            .get(targetUser.uid) as { author_ip?: string } | undefined;
          if (lastTweetIpRow?.author_ip && !isLoopbackIp(lastTweetIpRow.author_ip)) {
            resolvedIp = normalizeIp(lastTweetIpRow.author_ip);
          }
        }
      }
    }

    // 若既无外网 IP 也无设备指纹（早期历史遗留账号），降级封禁账号并清帖
    if (
      (!resolvedIp || isLoopbackIp(resolvedIp)) &&
      collectedDeviceRules.size === 0 &&
      targetUser
    ) {
      setBanStatus(targetUser.uid, true);
      const deletedPostsCount = deletePosts ? purgePostsByUserUids([targetUser.uid]) : 0;
      return res.status(200).json({
        success: true,
        ipUnavailable: true,
        ipRule: null,
        bannedDeviceRules: [],
        bannedUsersCount: 1,
        deletedPostsCount,
        message: `该早期账号暂无外网 IP 与设备指纹记录，已封禁账号 @${targetUser.account} 并清理 ${deletedPostsCount} 条动态/评论`
      });
    }

    let normalizedRule: string | null = null;
    if (resolvedIp && !isLoopbackIp(resolvedIp)) {
      const normalized = normalizeIpRule(resolvedIp, Boolean(subnet24));
      if (!normalized.rule) {
        return res.status(400).json({
          success: false,
          error: normalized.error || '无效的 IP 地址或网段格式',
          code: 'INVALID_IP_RULE'
        });
      }
      normalizedRule = normalized.rule;
    } else if (collectedDeviceRules.size === 0) {
      return res.status(400).json({
        success: false,
        error: '请输入有效的 IP / 网段、设备指纹（did:... / hw:...）或 @目标账号',
        code: 'INVALID_BAN_TARGET'
      });
    }

    // 防误伤提醒：若目标 IP 与管理员当前校园网出口一致，提示智能保护机制后二次确认
    if (
      !forceOwnIp &&
      normalizedRule &&
      adminCurrentIp &&
      !isLoopbackIp(adminCurrentIp) &&
      doesIpMatchRule(adminCurrentIp, normalizedRule)
    ) {
      return res.status(409).json({
        success: false,
        code: 'MATCHES_ADMIN_OWN_IP',
        adminCurrentIp,
        ipRule: normalizedRule,
        error: `注意：目标网络 ${normalizedRule} 与您当前使用的出口 IP (${adminCurrentIp}) 相同（常见于同一校园网/基站共享出口）。系统将自动锁定违规者的【设备与硬件指纹】并开启【共享出口保护模式】，绝不误封同网络正常同学与您的超管账号。是否确认继续？`
      });
    }

    try {
      const extraTargetUids = targetUser ? [targetUser.uid] : [];
      const result = banIpAndCleanup({
        ipRule: normalizedRule,
        deviceRules: Array.from(collectedDeviceRules),
        reason: typeof reason === 'string' ? reason : undefined,
        bannedBy: adminAuth.user.account || 'admin',
        durationHours:
          durationHours !== null && durationHours !== undefined && Number(durationHours) > 0
            ? Number(durationHours)
            : null,
        banAssociatedUsers: Boolean(banUsers),
        deleteAssociatedPosts: Boolean(deletePosts),
        extraTargetUids,
        strictIpBan: Boolean(strictIpBan)
      });

      const summaryParts: string[] = [];
      if (result.bannedDeviceRules.length > 0) {
        summaryParts.push(`锁定设备/硬件指纹 ${result.bannedDeviceRules.length} 项（防代理绕过）`);
      }
      if (result.ipRule) {
        summaryParts.push(
          result.banMode === 'shared_protect'
            ? `共享出口 ${result.ipRule} 启用智能保护`
            : `封禁 IP ${result.ipRule}`
        );
      }
      if (banUsers) {
        summaryParts.push(`穿透封号 ${result.bannedUsersCount} 个`);
      }
      if (deletePosts) {
        summaryParts.push(`清理刷屏内容 ${result.deletedPostsCount} 条`);
      }
      if (result.protectedInnocentCount > 0) {
        summaryParts.push(`自动保护同网络正常同学 ${result.protectedInnocentCount} 人`);
      }

      return res.status(200).json({
        success: true,
        ...result,
        message: summaryParts.join('，')
      });
    } catch (err: any) {
      return res.status(400).json({
        success: false,
        error: err?.message || '执行封禁失败',
        code: 'BAN_IP_FAILED'
      });
    }
  }

  return res
    .status(405)
    .json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
}
