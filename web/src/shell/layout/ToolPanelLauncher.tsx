import { PanelsTopLeft } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HintButton } from '../../shared/ui/HintButton';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { getActivePreferences } from '../../shared/lib/preferences';
import { formatShortcut, normalizeShortcuts } from '../../shared/lib/shortcuts';
import type { FloatingWorkspacePreferences } from '../../types/tool-window';

const DEFAULT_PREFS: FloatingWorkspacePreferences = {
  enabled: true,
  launcherPosition: 'statusbar',
  defaultTerminalCwd: '~',
  terminalCwdPolicy: 'workspace-first',
  emptyPanelAction: 'picker',
  defaultSizePreset: 'standard',
  rememberPlacement: true,
  scopeMode: 'per-session',
  autoHideOnDialog: true,
  quitPolicy: 'ask',
};

let cachedPrefs: FloatingWorkspacePreferences = DEFAULT_PREFS;
let loadedOnce = false;
const prefListeners = new Set<(next: FloatingWorkspacePreferences) => void>();

export function publishFloatingWorkspacePrefs(next: FloatingWorkspacePreferences) {
  cachedPrefs = next;
  for (const listener of prefListeners) listener(next);
}

let cachedVisibility: boolean | undefined;
let visibilitySubscribed = false;
const visibilityListeners = new Set<(next: boolean) => void>();

function publishVisibility(next: boolean) {
  cachedVisibility = next;
  for (const listener of visibilityListeners) listener(next);
}

function useFloatingWorkspacePrefs(): FloatingWorkspacePreferences {
  const [prefs, setPrefs] = useState<FloatingWorkspacePreferences>(() => cachedPrefs);
  useEffect(() => {
    prefListeners.add(setPrefs);
    const off = window.piApi?.onFloatingWorkspaceChanged?.((next) => {
      if (next) publishFloatingWorkspacePrefs(next);
    });
    if (!loadedOnce && window.piApi?.floatingWorkspaceSettings) {
      loadedOnce = true;
      void window.piApi.floatingWorkspaceSettings().then((next) => {
        if (next) publishFloatingWorkspacePrefs(next);
      }).catch(() => {
        loadedOnce = false;
      });
    }
    return () => {
      prefListeners.delete(setPrefs);
      off?.();
    };
  }, []);
  return prefs;
}

function useToolWindowVisibility() {
  const [visible, setVisible] = useState<boolean | undefined>(() => cachedVisibility);
  const toast = useSettingsToast();
  useEffect(() => {
    visibilityListeners.add(setVisible);
    if (cachedVisibility !== undefined) setVisible(cachedVisibility);
    if (!visibilitySubscribed) {
      visibilitySubscribed = true;
      let received = false;
      window.piApi.onToolWindowVisibility((value) => {
        received = true;
        publishVisibility(Boolean(value));
      });
      void window.piApi.toolWindowVisible()
        .then((value) => {
          if (!received) publishVisibility(Boolean(value));
        })
        .catch((error) => {
          if (received) return;
          publishVisibility(false);
          toast(errorText(error), 'error');
        });
    }
    return () => {
      visibilityListeners.delete(setVisible);
    };
  }, [toast]);
  return visible;
}

/** The native tool panel shares one set of bounds across the editors and workspace side panel. */
export function ToolPanelAnchor() {
  const anchor = useRef<HTMLSpanElement>(null);
  const toast = useSettingsToast();
  const prefs = useFloatingWorkspacePrefs();
  const autoHideRef = useRef(prefs.autoHideOnDialog);
  autoHideRef.current = prefs.autoHideOnDialog;

  useLayoutEffect(() => {
    const element = anchor.current;
    if (!element || !window.piApi?.setToolWindowAnchor) return;
    const measure = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      if (width && height) void window.piApi.setToolWindowAnchor({ x, y, width, height })
        .catch(error => toast(errorText(error), 'error'));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [toast]);

  useEffect(() => {
    const dismissForDialog = (event: Event) => {
      if (!autoHideRef.current) return;
      if (event.target instanceof HTMLDialogElement && (event as ToggleEvent).newState === 'open') {
        void window.piApi.hideToolWindow().catch(error => toast(errorText(error), 'error'));
      }
    };
    document.addEventListener('beforetoggle', dismissForDialog, true);
    return () => document.removeEventListener('beforetoggle', dismissForDialog, true);
  }, [toast]);

  return <span ref={anchor} className="tool-panel-anchor" aria-hidden="true" />;
}

export function ToolPanelLauncher() {
  const prefs = useFloatingWorkspacePrefs();
  const visible = useToolWindowVisibility();
  const toast = useSettingsToast();

  if (!prefs.enabled || (prefs.launcherPosition !== 'statusbar' && prefs.launcherPosition !== 'both')) {
    return null;
  }

  const shortcuts = normalizeShortcuts(getActivePreferences().shortcuts);
  const toggleHint = formatShortcut(shortcuts.toggleToolWindow);
  const label = visible ? '收起浮动工作区' : '打开浮动工作区';
  // The native tools view can cover the area above the status bar while open.
  return <HintButton className="tools-window-entry icon-button" placement={visible ? 'left' : 'above-end'}
    aria-label={label} hint={`${label} (${toggleHint})`} aria-expanded={visible} aria-busy={visible === undefined}
    onPointerDown={event => { if (event.pointerType === 'mouse') event.preventDefault(); }}
    onClick={() => void window.piApi.toggleToolWindow().catch(error => toast(errorText(error), 'error'))}>
    <PanelsTopLeft aria-hidden="true"/>
  </HintButton>;
}

/** Elevated bottom-right floating pill launcher when user selects "floating" or "both". */
export function FloatingWorkspaceFab() {
  const prefs = useFloatingWorkspacePrefs();
  const visible = useToolWindowVisibility();
  const toast = useSettingsToast();

  if (!prefs.enabled || (prefs.launcherPosition !== 'floating' && prefs.launcherPosition !== 'both')) {
    return null;
  }

  const shortcuts = normalizeShortcuts(getActivePreferences().shortcuts);
  const toggleHint = formatShortcut(shortcuts.toggleToolWindow);
  const label = visible ? '收起浮动工作区' : '打开浮动工作区';

  return (
    <HintButton
      className={`floating-workspace-fab${visible ? ' is-open' : ''}`}
      placement="left"
      aria-label={label}
      hint={`${label} (${toggleHint})`}
      aria-expanded={visible}
      onPointerDown={(event) => { if (event.pointerType === 'mouse') event.preventDefault(); }}
      onClick={() => void window.piApi.toggleToolWindow().catch((error) => toast(errorText(error), 'error'))}
    >
      <span className="floating-workspace-fab-dot" aria-hidden="true" />
      <PanelsTopLeft aria-hidden="true" />
      <span className="floating-workspace-fab-label">工作区</span>
    </HintButton>
  );
}
