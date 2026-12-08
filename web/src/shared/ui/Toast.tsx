import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { errorText } from '../lib/error-text';
import '../styles/toast.css';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export type ToastItem = {
  id: string;
  message: string;
  tone: ToastTone;
  duration: number;
  dialog: HTMLDialogElement | null;
};

type ActionToastEntry = {
  message: string;
  tone: ToastTone;
  children?: ReactNode;
  dialog: HTMLDialogElement | null;
};

export type ShowToastFn = (message: string, tone?: ToastTone, duration?: number) => void;

export type ToastApi = ShowToastFn & {
  success: (message: string, duration?: number) => void;
  error: (error: unknown, duration?: number) => void;
  warning: (message: string, duration?: number) => void;
  info: (message: string, duration?: number) => void;
  dismiss: (id?: string) => void;
};

type SetActionToast = (id: string, entry?: ActionToastEntry) => void;

const MAX_TOASTS = 4;
const DEFAULT_DURATIONS: Record<ToastTone, number> = {
  success: 3200,
  info: 3600,
  warning: 4800,
  error: 6000,
};

const activeModalSelector = 'dialog:modal:not([data-modal-closing])';

function activeModal(): HTMLDialogElement | null {
  if (typeof document === 'undefined') return null;
  return document.activeElement?.closest<HTMLDialogElement>(activeModalSelector)
    ?? Array.from(document.querySelectorAll<HTMLDialogElement>(activeModalSelector)).at(-1)
    ?? null;
}

function normalizeMessage(input: unknown, tone: ToastTone): string {
  if (tone === 'error') {
    if (typeof input === 'string') {
      const trimmed = input.trim();
      return trimmed ? errorText(trimmed) : '';
    }
    return errorText(input);
  }
  return typeof input === 'string' ? input.trim() : String(input ?? '').trim();
}

function buildToastApi(
  emit: (message: string, tone?: ToastTone, duration?: number) => void,
  dismiss: (id?: string) => void,
): ToastApi {
  const fn = ((message: string, tone: ToastTone = 'success', duration?: number) => {
    emit(message, tone, duration);
  }) as ToastApi;
  fn.success = (message, duration) => emit(message, 'success', duration);
  fn.error = (error, duration) => {
    const text = normalizeMessage(error, 'error');
    if (text) emit(text, 'error', duration);
  };
  fn.warning = (message, duration) => emit(message, 'warning', duration);
  fn.info = (message, duration) => emit(message, 'info', duration);
  fn.dismiss = dismiss;
  return fn;
}

const noopApi = buildToastApi(() => {}, () => {});

const ToastContext = createContext<ToastApi>(noopApi);
const ActionToastContext = createContext<SetActionToast>(() => {});

let activeGlobalApi: ToastApi = noopApi;

/** 命令式全局 Toast：在 React 组件外或回调中也可直接调用。 */
export const toast: ToastApi = buildToastApi(
  (message, tone, duration) => activeGlobalApi(message, tone, duration),
  (id) => activeGlobalApi.dismiss(id),
);

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [actions, setActions] = useState(() => new Map<string, ActionToastEntry>());
  const seqRef = useRef(0);

  const dismiss = useCallback((id?: string) => {
    if (!id) {
      setItems([]);
      return;
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const emit = useCallback<ShowToastFn>((rawMessage, tone = 'success', duration) => {
    const message = normalizeMessage(rawMessage, tone);
    if (!message) return;
    const modal = activeModal();
    const nextDuration = typeof duration === 'number' && duration > 0 ? duration : DEFAULT_DURATIONS[tone];
    const id = `toast-${++seqRef.current}`;

    setItems((prev) => {
      // Deduplicate identical active message + tone so rapid retries refresh cleanly.
      const filtered = prev.filter((item) => !(item.message === message && item.tone === tone && item.dialog === modal));
      const next = [...filtered, { id, message, tone, duration: nextDuration, dialog: modal }];
      return next.length > MAX_TOASTS ? next.slice(next.length - MAX_TOASTS) : next;
    });
  }, []);

  const api = useMemo(() => buildToastApi(emit, dismiss), [emit, dismiss]);

  useEffect(() => {
    activeGlobalApi = api;
    return () => {
      if (activeGlobalApi === api) activeGlobalApi = noopApi;
    };
  }, [api]);

  // QA-only hook for the isolated tool-window test run (gated by PI_STUDIO_QA=1 in the preload); never set in production.
  useEffect(() => {
    const bridge = (window as unknown as { toolWindowApi?: { qaToast?: boolean } }).toolWindowApi;
    if (!bridge?.qaToast) return;
    const target = window as unknown as { __piQaToast?: typeof api };
    target.__piQaToast = api;
    return () => { if (target.__piQaToast === api) delete target.__piQaToast; };
  }, [api]);

  const setAction = useCallback<SetActionToast>((id, entry) => {
    setActions((previous) => {
      const next = new Map(previous);
      if (entry) next.set(id, entry);
      else next.delete(id);
      return next;
    });
  }, []);

  return (
    <ToastContext.Provider value={api}>
      <ActionToastContext.Provider value={setAction}>
        {children}
        {(items.length > 0 || actions.size > 0) && (
          <ToastViewport items={items} actions={actions} onDismiss={dismiss} />
        )}
      </ActionToastContext.Provider>
    </ToastContext.Provider>
  );
}

/** 声明式带操作按钮的持久提示（例如「刷新会话列表」）。 */
export function ActionToast({ message, tone, children }: { message: string; tone: ToastTone; children?: ReactNode }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const setAction = useContext(ActionToastContext);

  useLayoutEffect(() => {
    setAction(id, { message, tone, children, dialog: anchor.current?.closest('dialog') ?? null });
  }, [setAction, id, message, tone, children]);

  useLayoutEffect(() => () => setAction(id), [setAction, id]);
  return <span hidden ref={anchor} />;
}

function ToastViewport({
  items,
  actions,
  onDismiss,
}: {
  items: ToastItem[];
  actions: Map<string, ActionToastEntry>;
  onDismiss: (id: string) => void;
}) {
  const [host, setHost] = useState<HTMLElement>();
  const layerRef = useRef<HTMLDivElement>(null);
  const modal = host?.matches(activeModalSelector) ? host : null;
  const visibleActions = Array.from(actions).filter(([, entry]) => entry.dialog === modal);
  const visibleItems = items.filter((item) => item.dialog === null || item.dialog === modal);
  const showLayer = visibleItems.length > 0 || visibleActions.length > 0;

  useLayoutEffect(() => {
    const updateHost = () => {
      const next = activeModal() ?? document.body;
      setHost((previous) => (previous === next ? previous : next));
    };
    updateHost();
    const observer = new MutationObserver(updateHost);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'data-modal-closing'],
    });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!modal || !layer?.isConnected) return;
    // A native modal sits in the browser top layer; a manual popover keeps toasts above it.
    layer.setAttribute('popover', 'manual');
    layer.showPopover();
    return () => {
      if (layer.matches(':popover-open')) layer.hidePopover();
    };
  }, [host, modal, showLayer]);

  if (!host || !showLayer) return null;

  return createPortal(
    <div ref={layerRef} className="pi-toast-layer settings-toast-layer">
      {visibleActions.map(([id, entry]) => (
        <ToastCard key={id} message={entry.message} tone={entry.tone}>
          {entry.children}
        </ToastCard>
      ))}
      {visibleItems.map((item) => (
        <AutoDismissToastCard key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>,
    host,
  );
}

function AutoDismissToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss(item.id), item.duration);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duration, paused, onDismiss]);

  return (
    <ToastCard
      message={item.message}
      tone={item.tone}
      onClose={() => onDismiss(item.id)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    />
  );
}

function ToastCard({
  message,
  tone,
  children,
  onClose,
  onMouseEnter,
  onMouseLeave,
}: {
  message: string;
  tone: ToastTone;
  children?: ReactNode;
  onClose?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const Icon = tone === 'success'
    ? CircleCheck
    : tone === 'error'
      ? CircleAlert
      : tone === 'warning'
        ? AlertTriangle
        : Info;

  return (
    <div
      className={`pi-toast settings-toast is-${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <span className="pi-toast-icon settings-toast-icon" aria-hidden="true">
        <Icon />
      </span>
      <span className="pi-toast-message settings-toast-message">{message}</span>
      {children && <div className="pi-toast-action settings-toast-action">{children}</div>}
      {onClose && (
        <button
          type="button"
          className="pi-toast-close"
          aria-label="关闭提示"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
