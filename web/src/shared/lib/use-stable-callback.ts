import { useCallback, useRef } from 'react';

/**
 * Returns a referentially stable callback that always invokes the latest
 * closure. Prevents downstream `useMemo` and `React.memo` barriers from
 * invalidating on every render of high-level controller hooks.
 */
export function useStableCallback<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(((...args: Parameters<T>) => ref.current(...args)) as T, []);
}
