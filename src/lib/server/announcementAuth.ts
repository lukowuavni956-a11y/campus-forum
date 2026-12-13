// src/lib/server/announcementAuth.ts
// 公告 / 置顶相关接口共用：解析操作者权限、子管理员操作写入审计日志
import { recordSubAdminAuditLog } from './dao/subAdminAuditDao';
import type { SubAdminAuditActionType } from './dao/subAdminAuditDao';
import type { UserEntity } from './types/db';

export interface ModeratorAuth {
  user: UserEntity;
  isFullAdmin: boolean;
  isSubAdmin: boolean;
}

/** 管理员可编辑 / 删除所有公告；子管理员只能编辑 / 删除自己发布的公告 */
export function canEditAnnouncement(auth: ModeratorAuth, authorUid: string): boolean {
  return auth.isFullAdmin || (auth.isSubAdmin && authorUid === auth.user.uid);
}

/** 仅记录子管理员的操作（管理员操作不写审计日志，与现有审计面板口径一致） */
export function auditSubAdminAction(
  auth: ModeratorAuth,
  actionType: SubAdminAuditActionType,
  actionLabel: string,
  extra: { targetTweetId?: string | null; snippet?: string; targetAuthorUid?: string | null; detail?: string } = {}
): void {
  if (!auth.isSubAdmin) return;
  recordSubAdminAuditLog({
    operator: auth.user,
    actionType,
    actionLabel,
    targetTweetId: extra.targetTweetId ?? null,
    targetTweetSnippet: extra.snippet ?? '',
    targetAuthorUid: extra.targetAuthorUid ?? null,
    detailText: extra.detail ?? ''
  });
}

export function parseIdParam(raw: string | string[] | undefined): number | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s || !/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
