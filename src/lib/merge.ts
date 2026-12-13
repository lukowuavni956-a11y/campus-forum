type DataWithDate<T> = T & { createdAt: number | string | Date | { toDate?: () => Date } };

export function mergeData<T>(
  sortData: boolean,
  ...tweets: (DataWithDate<T>[] | null)[]
): DataWithDate<T>[] | null {
  const validData = tweets.filter(Boolean) as DataWithDate<T>[][];
  const merged = validData.reduce((acc, curr) => [...acc, ...curr], []);

  if (!merged.length) return null;
  if (!sortData) return merged;

  return merged.sort((a, b) => {
    const getTime = (val: any) => {
      if (typeof val === 'number') return val;
      if (val && typeof val === 'object' && typeof val.toDate === 'function') {
        return val.toDate().getTime();
      }
      return new Date(val).getTime();
    };
    return getTime(b.createdAt) - getTime(a.createdAt);
  });
}
