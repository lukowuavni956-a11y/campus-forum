// src/components/ui/rich-text.tsx
import type { ReactNode } from 'react';
import Link from 'next/link';
import { tokenizeRichText } from '@lib/mentions';
import { prefetchUserBundle, prefetchTweetBundle } from '@lib/navigation-cache';
import {
  setSavedHomeScrollY,
  clearFeedScrollSnapshot
} from '@lib/scroll-restoration';

type RichTweetTextProps = {
  text: string;
  /**
   * 当外层自身为纯展示通知项且点击整行需跳转目标动态时设为 true，仅高亮而不拦截跳转
   */
  disableLinks?: boolean;
};

function normalizeInternalHref(rawHref: string): string | null {
  if (rawHref.startsWith('/tweet/') || rawHref.startsWith('/user/')) {
    return rawHref;
  }
  try {
    const u = new URL(rawHref);
    const isCurrentOrigin =
      typeof window !== 'undefined' && u.hostname === window.location.hostname;
    if (
      (u.hostname === 'campus.example.com' ||
        u.hostname === 'www.campus.example.com' ||
        u.hostname === 'campus.example.com' ||
        u.hostname === 'www.campus.example.com' ||
        u.hostname === '203.0.113.10' ||
        u.hostname === '203.0.113.11' ||
        isCurrentOrigin) &&
      (u.pathname.startsWith('/tweet/') || u.pathname.startsWith('/user/'))
    ) {
      return `${u.pathname}${u.search}`;
    }
  } catch {}
  return null;
}

function renderTextSegmentWithLinks(
  text: string,
  disableLinks: boolean,
  keyPrefix: string
): ReactNode {
  if (
    disableLinks ||
    (!text.includes('/tweet/') && !text.includes('/user/') && !text.includes('http'))
  ) {
    return text;
  }

  const urlRegex = /(https?:\/\/[^\s<>()]+|\/(?:tweet\/tw_[A-Za-z0-9_-]+|user\/[A-Za-z0-9_.-]+))/g;
  const parts: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = urlRegex.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    if (start > lastIdx) {
      parts.push(text.slice(lastIdx, start));
    }

    let href = raw;
    let trailing = '';
    const punct = raw.match(/[.,;!?，。；！？、）】]+$/);
    if (punct) {
      trailing = punct[0];
      href = raw.slice(0, -trailing.length);
    }

    const internalPath = normalizeInternalHref(href);
    if (internalPath) {
      const tweetIdMatch = internalPath.match(/^\/tweet\/(tw_[A-Za-z0-9_-]+)/);
      const userHandleMatch = internalPath.match(/^\/user\/([A-Za-z0-9_.-]+)/);
      parts.push(
        <Link href={internalPath} scroll={false} key={`${keyPrefix}-in-${start}`}>
          <a
            onMouseEnter={() => {
              if (tweetIdMatch) prefetchTweetBundle(tweetIdMatch[1]);
              if (userHandleMatch) prefetchUserBundle(userHandleMatch[1]);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (tweetIdMatch) prefetchTweetBundle(tweetIdMatch[1]);
              if (userHandleMatch) prefetchUserBundle(userHandleMatch[1]);
              clearFeedScrollSnapshot(internalPath);
            }}
            className='font-medium text-main-accent hover:underline break-all'
          >
            {href}
          </a>
        </Link>
      );
    } else {
      parts.push(
        <a
          key={`${keyPrefix}-ex-${start}`}
          href={href}
          target='_blank'
          rel='noopener noreferrer'
          onClick={(e) => e.stopPropagation()}
          className='font-medium text-main-accent hover:underline break-all'
        >
          {href}
        </a>
      );
    }

    if (trailing) {
      parts.push(trailing);
    }
    lastIdx = urlRegex.lastIndex;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }

  return parts.length > 0 ? parts : text;
}

export function RichTweetText({
  text,
  disableLinks = false
}: RichTweetTextProps): JSX.Element {
  const segments = tokenizeRichText(text);

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'mention') {
          if (!seg.linkable || disableLinks) {
            return (
              <span key={idx} className='font-medium text-main-accent'>
                {seg.value}
              </span>
            );
          }

          const profilePath = `/user/${encodeURIComponent(seg.handle)}`;

          return (
            <Link href={profilePath} scroll={false} key={idx}>
              <a
                onMouseEnter={() => prefetchUserBundle(seg.handle)}
                onTouchStart={() => prefetchUserBundle(seg.handle)}
                onClick={(e) => {
                  e.stopPropagation();
                  prefetchUserBundle(seg.handle);
                  if (typeof window !== 'undefined') {
                    const path = window.location.pathname;
                    if ((path === '/home' || path === '/') && window.scrollY > 0) {
                      setSavedHomeScrollY(window.scrollY);
                    }
                    clearFeedScrollSnapshot(profilePath);
                  }
                }}
                className='rounded-sm font-medium text-main-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-main-accent'
              >
                {seg.value}
              </a>
            </Link>
          );
        }

        return (
          <span key={idx}>
            {renderTextSegmentWithLinks(seg.value, disableLinks, `seg-${idx}`)}
          </span>
        );
      })}
    </>
  );
}
