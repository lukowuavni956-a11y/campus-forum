// src/pages/api/clubs/[clubKey]/members/index.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getOptionalClubViewer, handleClubApiError } from '@server/clubsAuth';
import { listClubMembersAndApplicants } from '@server/clubsCore';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method Not Allowed' });
    return;
  }

  try {
    const viewer = getOptionalClubViewer(req, res);
    const data = listClubMembersAndApplicants({
      clubKey: String(req.query.clubKey || ''),
      viewerUid: viewer?.user.uid ?? null,
      isSysAdmin: viewer?.isSysAdmin ?? false,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      roleFilter: typeof req.query.roleFilter === 'string' ? req.query.roleFilter : undefined
    });
    res.status(200).json({
      success: true,
      members: data.members,
      pendingApplicants: data.pendingApplicants,
      canManageMembers: data.canManageMembers
    });
  } catch (err) {
    handleClubApiError(res, err);
  }
}
