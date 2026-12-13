// src/components/clubs/club-skeletons.tsx

export function ClubCardGridSkeleton({ count = 4 }: { count?: number }): JSX.Element {
  return (
    <div className='grid grid-cols-1 gap-3.5 sm:grid-cols-2' aria-hidden='true'>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className='flex h-[184px] flex-col justify-between rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
        >
          <div className='flex items-start gap-3'>
            <div
              className='skeleton-shimmer h-12 w-12 shrink-0'
              style={{ borderRadius: '22%' }}
            />
            <div className='min-w-0 flex-1 space-y-2 pt-0.5'>
              <div className='skeleton-shimmer h-4 w-2/3 rounded-md' />
              <div className='skeleton-shimmer h-3 w-1/2 rounded-md' />
            </div>
          </div>
          <div className='space-y-1.5'>
            <div className='skeleton-shimmer h-3 w-full rounded-md' />
            <div className='skeleton-shimmer h-3 w-4/5 rounded-md' />
          </div>
          <div className='flex items-center justify-between pt-1'>
            <div className='skeleton-shimmer h-5 w-24 rounded-full' />
            <div className='skeleton-shimmer h-7 w-16 rounded-full' />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ClubPostFeedSkeleton({ count = 3 }: { count?: number }): JSX.Element {
  return (
    <div className='divide-y divide-zinc-200/80 dark:divide-zinc-800/90' aria-hidden='true'>
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className='flex gap-3 px-4 py-4'>
          <div className='skeleton-shimmer h-10 w-10 shrink-0 rounded-full' />
          <div className='min-w-0 flex-1 space-y-2.5'>
            <div className='flex items-center gap-2'>
              <div className='skeleton-shimmer h-3.5 w-28 rounded-md' />
              <div className='skeleton-shimmer h-3.5 w-16 rounded-full' />
            </div>
            <div className='space-y-1.5'>
              <div className='skeleton-shimmer h-3.5 w-full rounded-md' />
              <div className='skeleton-shimmer h-3.5 w-5/6 rounded-md' />
            </div>
            <div className='skeleton-shimmer h-36 w-full rounded-xl' />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ClubProfileHeroSkeleton(): JSX.Element {
  return (
    <div aria-hidden='true'>
      <div className='skeleton-shimmer aspect-[16/6] w-full sm:aspect-[16/5]' />
      <div className='px-4 pb-5'>
        <div className='-mt-8 flex items-end justify-between gap-3 sm:-mt-10'>
          <div
            className='skeleton-shimmer h-16 w-16 ring-4 ring-white dark:ring-[#09090B] sm:h-20 sm:w-20'
            style={{ borderRadius: '22%' }}
          />
          <div className='flex gap-2 pt-10'>
            <div className='skeleton-shimmer h-9 w-20 rounded-full' />
            <div className='skeleton-shimmer h-9 w-24 rounded-full' />
          </div>
        </div>
        <div className='mt-3 space-y-2'>
          <div className='skeleton-shimmer h-5 w-48 rounded-md' />
          <div className='skeleton-shimmer h-3.5 w-36 rounded-md' />
          <div className='skeleton-shimmer h-3.5 w-full max-w-md rounded-md' />
        </div>
      </div>
    </div>
  );
}

export function ClubManageSkeleton(): JSX.Element {
  return (
    <div className='space-y-4 p-4 sm:p-6' aria-hidden='true'>
      <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className='rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/90 dark:bg-[#121215]'
          >
            <div className='skeleton-shimmer h-3 w-20 rounded-md' />
            <div className='skeleton-shimmer mt-3 h-7 w-16 rounded-md' />
          </div>
        ))}
      </div>
      <div className='rounded-2xl border border-zinc-200/80 bg-white p-5 dark:border-zinc-800/90 dark:bg-[#121215]'>
        <div className='skeleton-shimmer h-5 w-40 rounded-md' />
        <div className='mt-4 space-y-3'>
          <div className='skeleton-shimmer h-11 w-full rounded-xl' />
          <div className='skeleton-shimmer h-11 w-full rounded-xl' />
          <div className='skeleton-shimmer h-11 w-full rounded-xl' />
        </div>
      </div>
    </div>
  );
}
