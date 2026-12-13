// src/pages/api/admin/stats.ts
import type { NextApiRequest, NextApiResponse } from 'next';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { requireAdmin } from '@server/adminAuth';
import { getAdminUserStats } from '@server/dao/userDao';
import { getAdminPostStats } from '@server/dao/tweetDao';
import { getActiveBannedIpsCount } from '@server/ipBan';
import { getAdminReportCounts } from '@server/dao/reportDao';
import { listSubAdminAuditLogs } from '@server/dao/subAdminAuditDao';

// 缓存目录体积计算（5 秒 TTL），保证高频实时轮询响应在 1ms 内完成
let cachedStorageBreakdown: { uploadsBytes: number; dbBytes: number; ts: number } | null = null;

function getDirectorySizeBytes(dirPath: string): number {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        try {
          total += fs.statSync(fullPath).size;
        } catch {}
      } else if (entry.isDirectory()) {
        total += getDirectorySizeBytes(fullPath);
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function getStorageBreakdown(): { uploadsBytes: number; dbBytes: number } {
  const now = Date.now();
  if (cachedStorageBreakdown && now - cachedStorageBreakdown.ts < 5000) {
    return {
      uploadsBytes: cachedStorageBreakdown.uploadsBytes,
      dbBytes: cachedStorageBreakdown.dbBytes
    };
  }

  const cwd = process.cwd();
  const uploadsBytes = getDirectorySizeBytes(path.join(cwd, 'public', 'uploads'));
  const dbDir = path.join(cwd, 'data');
  let dbBytes = 0;
  try {
    if (fs.existsSync(dbDir)) {
      for (const name of fs.readdirSync(dbDir)) {
        if (name.endsWith('.db') || name.endsWith('.db-wal') || name.endsWith('.db-shm')) {
          try {
            dbBytes += fs.statSync(path.join(dbDir, name)).size;
          } catch {}
        }
      }
    }
  } catch {}

  cachedStorageBreakdown = { uploadsBytes, dbBytes, ts: now };
  return { uploadsBytes, dbBytes };
}

function getRealtimeMemoryStats() {
  let totalBytes = os.totalmem();
  let availableBytes = os.freemem();
  let freeBytes = availableBytes;
  let cachedBytes = 0;
  let swapTotalBytes = 0;
  let swapFreeBytes = 0;

  // Linux 下优先读取 /proc/meminfo 获取精准的 MemAvailable 与 Swap 状态
  try {
    if (fs.existsSync('/proc/meminfo')) {
      const raw = fs.readFileSync('/proc/meminfo', 'utf8');
      const map: Record<string, number> = {};
      for (const line of raw.split('\n')) {
        const match = line.match(/^(\w+):\s+(\d+)\s+kB/);
        if (match) {
          map[match[1]] = Number(match[2]) * 1024;
        }
      }
      if (map.MemTotal > 0) totalBytes = map.MemTotal;
      if (map.MemFree >= 0) freeBytes = map.MemFree;
      if (map.MemAvailable > 0) {
        availableBytes = map.MemAvailable;
      }
      cachedBytes = (map.Buffers || 0) + (map.Cached || 0) + (map.SReclaimable || 0);
      swapTotalBytes = map.SwapTotal || 0;
      swapFreeBytes = map.SwapFree || 0;
    }
  } catch {}

  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
  const swapPercent = swapTotalBytes > 0 ? Number(((swapUsedBytes / swapTotalBytes) * 100).toFixed(1)) : 0;
  const procMem = process.memoryUsage();

  return {
    totalBytes,
    usedBytes,
    availableBytes,
    freeBytes,
    cachedBytes,
    usedPercent,
    swapTotalBytes,
    swapUsedBytes,
    swapPercent,
    processRssBytes: procMem.rss,
    processHeapBytes: procMem.heapUsed
  };
}

function getRealtimeDiskStats() {
  let totalBytes = 0;
  let freeBytes = 0;
  let availableBytes = 0;
  let usedBytes = 0;
  let usedPercent = 0;

  try {
    const statfsFn = (fs as unknown as { statfsSync?: (p: string) => Record<string, number | bigint> }).statfsSync;
    if (typeof statfsFn === 'function') {
      const stat = statfsFn(process.cwd());
      const bsize = Number(stat.bsize);
      totalBytes = Number(stat.blocks) * bsize;
      freeBytes = Number(stat.bfree) * bsize;
      availableBytes = Number(stat.bavail) * bsize;
      usedBytes = Math.max(0, totalBytes - freeBytes);
      usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
    }
  } catch {}

  const { uploadsBytes, dbBytes } = getStorageBreakdown();

  return {
    totalBytes,
    usedBytes,
    availableBytes,
    freeBytes,
    usedPercent,
    uploadsBytes,
    dbBytes
  };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
  }

  const adminAuth = requireAdmin(req, res);
  if (!adminAuth) return;

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const userStats = getAdminUserStats();
  const postStats = getAdminPostStats();
  const reportCounts = getAdminReportCounts();
  const subAuditSummary = listSubAdminAuditLogs({ limit: 1, onlySubAdminActions: true });
  const memory = getRealtimeMemoryStats();
  const disk = getRealtimeDiskStats();
  const loadAvg = os.loadavg();

  return res.status(200).json({
    success: true,
    stats: {
      totalUsers: userStats.totalUsers,
      totalPosts: postStats.totalPosts,
      mutedUsers: userStats.mutedUsers,
      bannedUsers: userStats.bannedUsers,
      bannedIpsCount: getActiveBannedIpsCount(),
      pendingReportsCount: reportCounts.pendingHumanCount,
      totalReportsCount: reportCounts.totalCount,
      subAdminActions24hCount: subAuditSummary.last24hCount,
      subAdminActionsTotalCount: subAuditSummary.total,
      onlineUsersCount: userStats.onlineUsersCount,
      onlineUsers: userStats.onlineUsers,
      dauToday: userStats.dauToday,
      dauYesterday: userStats.dauYesterday,
      wauCurrent: userStats.wauCurrent,
      wauPrev7d: userStats.wauPrev7d,
      mauCurrent: userStats.mauCurrent,
      stickinessRatio: userStats.stickinessRatio,
      avgOnlineSecondsToday: userStats.avgOnlineSecondsToday,
      avgOnlineSeconds7d: userStats.avgOnlineSeconds7d,
      engagementRateToday: userStats.engagementRateToday,
      engagementRate7d: userStats.engagementRate7d,
      actionsPerUserToday: userStats.actionsPerUserToday,
      d1RetentionLatest: userStats.d1RetentionLatest,
      dauSeries: userStats.dauSeries,
      weeklySeries: userStats.weeklySeries,
      verifiedCounts: userStats.verifiedCounts,
      boostedPosts: postStats.boostedPosts,
      throttledPosts: postStats.throttledPosts,
      memory,
      disk,
      system: {
        cpuCores: os.cpus().length,
        loadAvg1m: Number((loadAvg[0] || 0).toFixed(2)),
        loadAvg5m: Number((loadAvg[1] || 0).toFixed(2)),
        uptimeSeconds: Math.floor(os.uptime()),
        updatedAt: Date.now()
      }
    }
  });
}

