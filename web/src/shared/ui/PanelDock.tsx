import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

type Entry = { id: string; label: string; dismiss?: (replaced?: boolean) => void };
type OutletLayout = { source: string; railOpen: boolean };
type Dock = {
  sourceActions: HTMLElement | null;
  setSourceActions: (target: HTMLElement | null) => void;
  layout: OutletLayout;
  setLayout: (layout: OutletLayout) => void;
  host: HTMLElement | null;
  setHost: (host: HTMLElement | null) => void;
  entries: Entry[];
  register: (entry: Entry) => () => void;
  activate: (entry: Entry) => void;
};

const Context = createContext<Dock | null>(null);

/** Right dock holds a single active panel at a time: opening a new panel replaces any previous one. */
export function PanelProvider({ children }: { children: ReactNode }) {
  const [sourceActions, setSourceActions] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<OutletLayout>({ source: '工作区', railOpen: false });
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const entriesRef = useRef<Entry[]>([]);

  const replaceActive = useCallback((entry: Entry) => {
    const displaced = entriesRef.current.filter(item => item.id !== entry.id);
    entriesRef.current = [...displaced, entry];
    setEntries(items => [...items.filter(item => item.id !== entry.id), entry]);
    for (const item of displaced) item.dismiss?.(true);
  }, []);

  const register = useCallback((entry: Entry) => {
    replaceActive(entry);
    return () => {
      entriesRef.current = entriesRef.current.filter(item => item.id !== entry.id);
      setEntries(items => items.filter(item => item.id !== entry.id));
    };
  }, [replaceActive]);

  return <Context.Provider value={{ layout, setLayout, sourceActions, setSourceActions, host, setHost, entries, register, activate: replaceActive }}>{children}</Context.Provider>;
}

export function PanelOutlet({ source, railOpen }: OutletLayout) {
  const dock = useContext(Context);
  // Some inspectors mount outside the shell. Publish both values before paint.
  const setLayout = dock?.setLayout;
  useLayoutEffect(() => { setLayout?.({ source, railOpen }); }, [source, railOpen, setLayout]);
  return <div className="studio-panel-outlet" ref={dock?.setHost} />;
}

export function usePanelNavigation() {
  const dock = useContext(Context);
  const active = dock?.entries.at(-1);
  const activate = useCallback((label: string) => {
    const item = dock?.entries.find(entry => entry.label === label);
    if (item) dock?.activate(item);
  }, [dock]);
  return { sourceActions: dock?.sourceActions, activeLabel: active?.label, dismissActive: active?.dismiss, activate };
}

export function usePanelEntry(label: string, enabled = true, itemKey?: string, onDismiss?: Entry['dismiss']) {
  const id = useId();
  const dock = useContext(Context);
  const register = dock?.register;
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const current = dock?.entries.find(item => item.id === id);

  useLayoutEffect(() => {
    if (!enabled) return;
    return register?.({ id, label, dismiss: replaced => dismissRef.current?.(replaced) });
  }, [id, label, enabled, register]);

  const active = !dock || (enabled && dock.entries.at(-1)?.id === id);
  const previousKey = useRef(itemKey);
  const activateEntry = dock?.activate;
  useLayoutEffect(() => {
    if (enabled && !active && current && previousKey.current !== itemKey) activateEntry?.(current);
    previousKey.current = itemKey;
  }, [itemKey, enabled, active, current, activateEntry]);

  return { active, source: dock?.layout.source, railOpen: dock?.layout.railOpen, setSourceActions: dock?.setSourceActions, host: dock?.host, activate: () => current && dock?.activate(current) };
}
