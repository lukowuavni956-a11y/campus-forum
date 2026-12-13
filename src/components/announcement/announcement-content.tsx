// src/components/announcement/announcement-content.tsx
// 公告正文（保留换行、网址自动变成链接，不解析任何 HTML）+ 图片九宫格
import cn from 'clsx';

const URL_REGEX = /(https?:\/\/[^\s<>"'，。！？、）)】]+)/g;

function LinkifiedText({ text }: { text: string }): JSX.Element {
  const parts = text.split(URL_REGEX);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            target='_blank'
            rel='noopener noreferrer nofollow'
            className='break-all text-main-accent hover:underline'
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

export function AnnouncementContent({
  content,
  images,
  className,
  clampLines
}: {
  content: string;
  images: string[];
  className?: string;
  /** 列表中折叠显示的行数；不传则完整显示 */
  clampLines?: number;
}): JSX.Element {
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {content && (
        <p
          className='whitespace-pre-wrap break-words text-[15px] leading-relaxed text-light-primary dark:text-dark-primary'
          style={
            clampLines
              ? {
                  display: '-webkit-box',
                  WebkitLineClamp: clampLines,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden'
                }
              : undefined
          }
        >
          <LinkifiedText text={content} />
        </p>
      )}
      {images.length > 0 && (
        <div className={cn('grid gap-1.5 overflow-hidden rounded-2xl', images.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {images.map((src) => (
            <a
              key={src}
              href={src}
              target='_blank'
              rel='noopener noreferrer'
              onClick={(e) => e.stopPropagation()}
              className='block overflow-hidden bg-main-sidebar-background'
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={src}
                alt=''
                loading='lazy'
                className={cn('w-full object-cover', images.length === 1 ? 'max-h-[420px]' : 'aspect-square h-full')}
              />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function formatAnnouncementTime(ts: number, isZh: boolean): string {
  return new Date(ts).toLocaleString(isZh ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}
