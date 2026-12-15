import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import '../styles/page-loading.css';

type Wait = { label: string; retry?: () => void };
const PendingPage = createContext<((wait: Wait) => () => void) | null>(null);

/** The mask outlives individual Suspense and data fallbacks, including the first paint of the result. */
export function PageRegion({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Wait[]>([]);
  const register = useCallback((wait: Wait) => {
    setPending(current => [...current, wait]);
    return () => setPending(current => current.filter(item => item !== wait));
  }, []);
  return <PendingPage.Provider value={register}>
    {children}
    <PageMask pending={pending[0] ?? null} />
  </PendingPage.Provider>;
}

/** Readiness signal from a lazy module or an initial fetch. Background refreshes keep the page usable. */
export function PageLoading({ children, onRetry }: { children: string; onRetry?: () => void }) {
  const register = useContext(PendingPage);
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const canRetry = !!onRetry;
  useLayoutEffect(() => {
    if (!register) return;
    return register({ label: children, retry: canRetry ? () => retry.current?.() : undefined });
  }, [register, children, canRetry]);
  return register ? null : <PageMask pending={{ label: children, retry: onRetry }} />;
}

function PageMask({ pending }: { pending: Wait | null }) {
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!pending) return;
    const timer = window.setTimeout(() => setSlow(true), 6000);
    return () => window.clearTimeout(timer);
  }, [pending?.label, attempt]);

  return <div className="page-mask" data-loading={!!pending} aria-hidden={!pending}>
    <div className="page-mask-content">
      <div className="page-mask-orbit" aria-hidden="true"><span className="studio-weave" /></div>
      <div role="status">{pending?.label}</div>
      {pending && slow && <div className="page-mask-wait">
        <div role="status">加载时间较长，可以先切换到其他页面</div>
        {pending.retry && <button type="button" className="secondary-button"
          onClick={() => { setAttempt(n => n + 1); pending.retry?.(); }}>重新读取</button>}
      </div>}
    </div>
  </div>;
}
