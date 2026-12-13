// src/pages/api/trends/place/[id].ts
import type { NextApiRequest, NextApiResponse } from 'next';
import { getDb } from '@server/db';
import {
  isYhfBotHidden,
  buildExcludeYhfTweetSql,
  doesTagsContainYhfTrace
} from '@server/yhfFilter';

export default async function placeIdEndpoint(
  req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  try {
    const limitParam = req.query.limit ? parseInt(String(req.query.limit), 10) : 10;
    const maxItems = Math.min(limitParam || 10, 50);
    const db = getDb();

    // 1. 从真实公开帖子中实时提取 #话题#、【栏目】与 tags，确保每个热门趋势点击后都能跳转到真实关联帖子
    const recentTweets = db
      .prepare(
        `SELECT text, tags, like_count, reply_count, repost_count
         FROM tweets
         WHERE parent_id IS NULL
           AND (visibility IS NULL OR visibility = 'public')
           AND ${buildExcludeYhfTweetSql('tweets')}
         ORDER BY created_at DESC
         LIMIT 500`
      )
      .all() as {
      text: string | null;
      tags: string | null;
      like_count: number;
      reply_count: number;
      repost_count: number;
    }[];

    const topicStats = new Map<
      string,
      { name: string; query: string; count: number; engagement: number }
    >();

    const addTopicHit = (
      displayTopic: string,
      searchKeyword: string,
      row: { like_count: number; reply_count: number; repost_count: number },
      seenInPost: Set<string>
    ) => {
      if (!searchKeyword || seenInPost.has(searchKeyword)) return;
      seenInPost.add(searchKeyword);
      const prev = topicStats.get(searchKeyword) || {
        name: displayTopic,
        query: searchKeyword,
        count: 0,
        engagement: 0
      };
      prev.count += 1;
      prev.engagement +=
        1 +
        (row.like_count || 0) * 2 +
        (row.reply_count || 0) * 3 +
        (row.repost_count || 0) * 2;
      topicStats.set(searchKeyword, prev);
    };

    for (const row of recentTweets) {
      const text = row.text || '';
      const seenInPost = new Set<string>();

      // 提取 #话题#
      const hashMatches = text.match(/#([^#\s]{2,20})#?/g);
      if (hashMatches) {
        for (const raw of hashMatches) {
          const clean = raw.replace(/^#+|#+$/g, '').trim();
          if (clean) {
            addTopicHit(`#${clean}#`, clean, row, seenInPost);
          }
        }
      }

      // 提取 【栏目/专题】
      const bracketMatches = text.match(/【([^】\s]{2,16})】/g);
      if (bracketMatches) {
        for (const raw of bracketMatches) {
          const clean = raw.replace(/^【+|】+$/g, '').trim();
          if (clean) {
            addTopicHit(`#${clean}#`, clean, row, seenInPost);
          }
        }
      }

      // 提取 tags 字段中的标签
      if (row.tags) {
        try {
          const parsedTags: string[] = JSON.parse(row.tags);
          if (Array.isArray(parsedTags)) {
            for (const t of parsedTags) {
              const clean = String(t || '').replace(/^#+|#+$/g, '').trim();
              if (clean) {
                addTopicHit(`#${clean}#`, clean, row, seenInPost);
              }
            }
          }
        } catch {}
      }
    }

    // 2. 检查 trends 表中的话题是否在帖子中有匹配结果
    const dbTrends = (
      db
        .prepare(
          `SELECT name, category, tweet_count, score
           FROM trends
           ORDER BY score DESC, tweet_count DESC
           LIMIT 50`
        )
        .all() as {
        name: string;
        category: string;
        tweet_count: number;
        score: number;
      }[]
    ).filter((r) => !isYhfBotHidden() || !doesTagsContainYhfTrace(r.name));

    for (const r of dbTrends) {
      const cleanKeyword = r.name.replace(/^#+|#+$/g, '').trim();
      if (!cleanKeyword || topicStats.has(cleanKeyword)) continue;

      const matchedCount = recentTweets.filter(
        (t) =>
          (t.text && t.text.toLowerCase().includes(cleanKeyword.toLowerCase())) ||
          (t.tags && t.tags.toLowerCase().includes(cleanKeyword.toLowerCase()))
      ).length;

      if (matchedCount > 0) {
        topicStats.set(cleanKeyword, {
          name: r.name.startsWith('#') ? r.name : `#${cleanKeyword}#`,
          query: cleanKeyword,
          count: matchedCount,
          engagement: matchedCount * 10 + (r.score || 0)
        });
      }
    }

    // 3. 若高频词数量不足，从校园帖子常见核心主题词中补充有真实帖子的趋势
    const campusCoreKeywords = [
      '保送',
      '示例校园',
      '多语种',
      '国际课程',
      '校园活动',
      '讲座',
      '社团',
      '志愿服务',
      '外语节',
      '运动会'
    ];
    for (const kw of campusCoreKeywords) {
      if (topicStats.has(kw)) continue;
      const matchedCount = recentTweets.filter(
        (t) => t.text && t.text.includes(kw)
      ).length;
      if (matchedCount > 0) {
        topicStats.set(kw, {
          name: `#${kw}#`,
          query: kw,
          count: matchedCount,
          engagement: matchedCount * 8
        });
      }
    }

    let finalList = Array.from(topicStats.values()).sort(
      (a, b) => b.count - a.count || b.engagement - a.engagement
    );

    if (finalList.length === 0) {
      finalList = dbTrends.map((r) => {
        const clean = r.name.replace(/^#+|#+$/g, '').trim() || r.name;
        return {
          name: r.name,
          query: clean,
          count: Math.max(r.tweet_count, 1),
          engagement: r.score || 10
        };
      });
    }

    const trends = finalList.slice(0, maxItems).map((item) => ({
      name: item.name,
      query: item.query,
      url: `/explore?q=${encodeURIComponent(item.query)}`,
      promoted_content: null,
      tweet_volume: item.count
    }));

    res.status(200).json({
      trends,
      location: 'JW'
    });
  } catch (err) {
    console.error('[Trends API] error:', err);
    res.status(200).json({
      trends: [],
      location: 'JW'
    });
  }
}
