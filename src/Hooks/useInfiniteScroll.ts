import React from 'react';
import { useLocation } from 'react-router';

// How much of a list each place in the history had shown, so that going Back
// finds the page as long as it was and the browser can restore the scroll
const shownAt = new Map<string, { resetKey: string; limit: number }>();

/**
 * Reveals a long list a page at a time as the reader scrolls. Put
 * `sentinelRef` on an element after the list; when it comes within 600px of
 * the screen the next page is shown. `resetKey` starts the list over from the
 * first page when it changes, such as when a filter does.
 */
export function useInfiniteScroll(
  total: number,
  pageSize: number,
  resetKey = ''
) {
  const { key } = useLocation();
  const [limit, setLimit] = React.useState(() => {
    const before = shownAt.get(key);
    return before?.resetKey === resetKey ? before.limit : pageSize;
  });
  const [node, setNode] = React.useState<HTMLElement | null>(null);

  const [prevKey, setPrevKey] = React.useState(resetKey);
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setLimit(pageSize);
  }
  React.useEffect(() => {
    shownAt.set(key, { resetKey, limit });
  }, [key, resetKey, limit]);

  const hasMore = limit < total;
  React.useEffect(() => {
    if (!node || !hasMore || typeof IntersectionObserver === 'undefined')
      return;
    // a new observer per page, so a sentinel that is still on screen asks for the next one
    const observer = new IntersectionObserver(
      ([entry]) =>
        entry.isIntersecting && setLimit((l) => Math.min(l + pageSize, total)),
      { rootMargin: '600px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, hasMore, limit, total, pageSize]);

  return {
    limit,
    hasMore,
    sentinelRef: setNode,
    /** Shows the rest at once; used where there is no IntersectionObserver */
    showAll: () => setLimit(total),
    /** Makes sure at least the first `count` are shown, such as to jump to one further down */
    showUpTo: (count: number) =>
      setLimit((l) => Math.max(l, Math.min(count, total))),
  };
}
