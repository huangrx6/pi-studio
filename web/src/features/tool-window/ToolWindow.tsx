import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type Ref } from 'react';
import { AppWindow, Bot, CornerUpLeft, ExternalLink, Filter, Globe, House, Lock, Maximize2, Minus, Minimize2, PanelsTopLeft, Pencil, Pin, PinOff, Plus, RotateCcw, Server, SquareTerminal, Unlock } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { TabActionsButton } from '../../shared/ui/ScrollableTabList';
import { tabCloseActions } from '../../shared/lib/tab-close-actions';
import { formatShortcut, formatShortcutParts, matchesShortcut, normalizeShortcuts } from '../../shared/lib/shortcuts';
import { trackDismissFocus } from '../../shared/lib/keyboard-navigation';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { SurfaceActiveContext } from '../../shared/lib/surface-visibility';
import { applyWindowAppearance, loadPreferences, resolveTheme, savePreferences, setActivePreferences, type Preferences } from '../../shared/lib/preferences';
import { resolveEffectiveTerminalThemeId } from '../terminal/terminal-themes';
import type { AgentTabStateProjection, ToolTab, ToolWindowCommand, ToolWindowGroup, ToolWindowNativeMenuItem, ToolWindowState } from '../../types/tool-window';
import type { ExtensionUiSnapshot } from '../../types/extension-types';
import type { RemoteHost } from '../../types/remote-hosts';
import { useExtensionUiSnapshot } from '../extensions/use-extension-ui';
import type { ExtensionNotice } from '../extensions/ExtensionSlot';
import { ToolWindowFrame } from './ToolWindowFrame';
import { ToolTabList } from './ToolTabList';
import { isToolViewOverlayPresent } from './tool-view-overlay';
import './styles/tool-window.css';

const loadTerminalPanel = () => import('../terminal/TerminalPanel').then(module => ({ default: module.TerminalPanel }));
const TerminalPanel = lazy(loadTerminalPanel);
const BrowserPanel = lazy(() => import('../browser/BrowserPanel').then(module => ({ default: module.BrowserPanel })));
const ExtensionSlot = lazy(() => import('../extensions/ExtensionSlot').then(module => ({ default: module.ExtensionSlot })));
const ExtensionViewPanel = lazy(() => import('../extensions/ExtensionViewPanel').then(module => ({ default: module.ExtensionViewPanel })));

function canJumpToOwner(ownerKey?: string): boolean {
  return typeof ownerKey === 'string' && /^(?:conversation|temporary|room):.+$/.test(ownerKey);
}

function workspaceShortName(cwd?: string, workspaces?: Array<{ name: string; path: string }>): string {
  const clean = typeof cwd === 'string' ? cwd.trim() : '';
  if (!clean) return '';
  const matched = workspaces?.find(item => item.path === clean && item.name?.trim());
  if (matched) return matched.name.trim();
  const normalized = clean.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

function Shortcut({ keys }: { keys: string[] }) {
  return <span className="tool-shortcut" aria-hidden="true">
    {keys.map((key, index) => <kbd key={`${key}-${index}`}>{key}</kbd>)}
  </span>;
}

type WindowPreferences = {
  preferences: Preferences;
  onFontSizeChange: (size: number) => void;
};
type ToolMenu = { kind: 'add'; anchor: HTMLButtonElement } | { kind: 'tabs'; anchor: HTMLButtonElement; tabId: string };

export function ToolWindow() {
  const [state, setState] = useState<ToolWindowState>();
  const [preferences, setPreferences] = useState(loadPreferences);
  const toast = useSettingsToast();
  const pickerVisible = state?.visible && state.groups.some(group => group.context.key === state.key && !group.active);
  useEffect(() => {
    if (pickerVisible) void loadTerminalPanel().catch(() => {});
  }, [pickerVisible]);
  useEffect(trackDismissFocus, []);
  useEffect(() => {
    let live = true;
    let received = false;
    const refresh = () => setPreferences(loadPreferences());
    const onVisibility = () => { if (!document.hidden) refresh(); };
    const off = window.toolWindowApi.onState(next => {
      received = true;
      setState(next);
      if (next.visible) refresh();
    });
    void window.toolWindowApi.state().then(next => { if (live && !received) setState(next); })
      .catch(error => { if (live) toast(errorText(error), 'error'); });
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live = false;
      off();
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [toast]);
  useEffect(() => {
    setActivePreferences(preferences);
    const apply = () => applyWindowAppearance(preferences);
    apply();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [preferences]);
  const onFontSizeChange = useCallback((size: number) => {
    const next = { ...loadPreferences(), terminalFontSize: size };
    if (!savePreferences(next)) toast('终端字号保存失败', 'error');
    setPreferences(next);
  }, [toast]);
  if (state?.browserStage) {
    return <ToolWindowFrame detached={state.detached} maximized={state.maximized} bare={state.stageInPanel}>
      <AgentBrowserStage state={state} />
    </ToolWindowFrame>;
  }
  return <ToolWindowFrame detached={Boolean(state?.detached)} maximized={Boolean(state?.maximized)}>{state?.groups.map(group =>
    <ToolGroup key={group.mountId} group={group} selected={group.context.key === state.key}
      visible={state.visible} detached={state.detached} alwaysOnTop={Boolean(state.alwaysOnTop)} globalPaused={Boolean(state.globalPaused)} maximized={state.maximized}
      agentTabStates={state.agentTabStates}
      preferences={preferences} onFontSizeChange={onFontSizeChange} />
  )}</ToolWindowFrame>;
}

function AgentBrowserStage({ state }: { state: ToolWindowState }) {
  const { visible } = state;
  const group = state.groups[0];
  const tab = group.tabs[0];
  const { context } = group;
  const toast = useSettingsToast();
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  const title = useCallback((title: string) => command({ kind: 'update', id: tab.id, title }), [command, tab.id]);
  const url = useCallback((url: string) => command({ kind: 'update', id: tab.id, url }), [command, tab.id]);
  const originTag = tab.originWorkspaceName || tab.originTitle;
  const stageTitle = originTag ? `${originTag} · ${tab.customTitle || tab.title}` : (tab.customTitle || tab.title);
  const jumpOwnerKey = tab.originKey || tab.agentOwnerKey;
  const canJump = canJumpToOwner(jumpOwnerKey);
  // Inside the panel the tab strip belongs to the panel renderer; the stage only renders the page.
  // The standalone window keeps a minimal header: the OS traffic lights close (hide) it.
  const inPanel = Boolean(state.stageInPanel);
  return <section className="tool-group" aria-label="AI 浏览器">
    {!inPanel && <header className="tool-tabs">
      <span className="tool-stage-title" title={stageTitle}><Bot aria-hidden="true" /><span>{stageTitle}</span></span>
      <div className="tool-window-controls">
        {canJump && jumpOwnerKey && (
          <button type="button" className="icon-button tool-placement-button" title={tab.originTitle ? `跳转到所属会话「${tab.originTitle}」` : '跳转到所属会话'} aria-label="跳转到所属会话"
            onClick={() => command({ kind: 'action', action: { kind: 'focus-owner', targetOwnerKey: jumpOwnerKey, cwd: tab.originCwd } })}>
            <CornerUpLeft aria-hidden="true" /><span>所属会话</span>
          </button>
        )}
      </div>
    </header>}
    <div className="tool-content">
      <Suspense fallback={<div className="tool-message" role="status">正在打开浏览器…</div>}>
        <BrowserPanel id={tab.id} url={tab.url || 'about:blank'} visible={visible} autoFocusAddress={false} loadRequest={tab.loadRequest}
          workspaceKey={context.cwd || context.key} onTitleChange={title} onUrlChange={url}
          onNewTab={url => command({ kind: 'open', request: { kind: 'browser', url } })}
          onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'browser' } })}
          onClose={() => command({ kind: 'close', id: tab.id })} />
      </Suspense>
    </div>
  </section>;
}

function formatAgentStepText(status?: AgentTabStateProjection): string {
  if (!status) return 'AI 后台待命';
  if (status.state === 'paused') return '已接管此页';
  if (status.state === 'needs_you') return status.needsYou || status.label || '需要你处理';
  if (status.state === 'error') return status.error || status.label || '任务出错';
  if (status.state === 'done') return status.label ? `已完成 · ${status.label}` : 'AI 任务已完成';
  if (status.state === 'running') {
    const label = status.label || 'AI 运行中…';
    if (status.step > 0 && status.total > 0 && !label.startsWith('第 ')) {
      return `第 ${status.step}/${status.total} 步：${label}`;
    }
    return label;
  }
  return 'AI 页面就绪';
}

function summarizeAgentTabs(agentTabs: ToolTab[], states?: Record<string, AgentTabStateProjection>): {
  running: number;
  needsYou: number;
  error: number;
  paused: number;
  summaryText: string;
  tone: 'normal' | 'warning' | 'error';
} {
  let running = 0;
  let needsYou = 0;
  let error = 0;
  let paused = 0;
  for (const tab of agentTabs) {
    const st = states?.[tab.id]?.state;
    if (st === 'running') running += 1;
    else if (st === 'needs_you') needsYou += 1;
    else if (st === 'error') error += 1;
    else if (st === 'paused') paused += 1;
  }
  const parts: string[] = [];
  if (running > 0) parts.push(`${running} 个运行中`);
  if (needsYou > 0) parts.push(`${needsYou} 个需要你`);
  if (error > 0) parts.push(`${error} 个出错`);
  if (paused > 0) parts.push(`${paused} 个已暂停`);
  const tone = error > 0 ? 'error' : needsYou > 0 ? 'warning' : 'normal';
  return { running, needsYou, error, paused, summaryText: parts.join(' · '), tone };
}

function ToolGroup({ group, selected, visible, detached, alwaysOnTop, globalPaused, maximized, agentTabStates, ...appearance }: WindowPreferences & {
  group: ToolWindowGroup; selected: boolean; visible: boolean; detached: boolean; alwaysOnTop: boolean; globalPaused: boolean; maximized: boolean;
  agentTabStates?: Record<string, AgentTabStateProjection>;
}) {
  const { tabs, active, context } = group;
  const [menu, setMenu] = useState<ToolMenu | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [workspaceFilter, setWorkspaceFilter] = useState<'all' | 'current'>('all');
  const [remoteHosts, setRemoteHosts] = useState<RemoteHost[]>([]);
  const shortcuts = normalizeShortcuts(appearance.preferences.shortcuts);
  const tabMenuButton = useRef<HTMLButtonElement>(null);
  const tabMenuExpanded = menu?.kind === 'tabs' && menu.anchor === tabMenuButton.current;
  const menuId = useId();
  const focusTerminal = useRef<() => void>(() => {});
  const returnTab = useRef('');
  const toast = useSettingsToast();
  const shown = selected && visible;
  const isGlobalGroup = context.key === 'studio';
  const currentWorkspaceName = workspaceShortName(context.cwd, context.workspaces);
  const activeTab = tabs.find(tab => tab.id === active);
  const extensionSnapshotCwd = context.cwd
    || activeTab?.originCwd
    || tabs.find(tab => tab.kind === 'extension' && tab.originCwd)?.originCwd
    || '';
  const { snapshot } = useExtensionUiSnapshot(extensionSnapshotCwd, shown || tabs.some(tab => tab.kind === 'extension'));
  const distinctOriginCwds = useMemo(() => {
    const set = new Set<string>();
    for (const tab of tabs) {
      if (tab.originCwd) set.add(tab.originCwd);
    }
    return set;
  }, [tabs]);
  const showOriginBadges = isGlobalGroup || distinctOriginCwds.size > 1;
  const currentProjectTabCount = useMemo(() => {
    if (!context.cwd) return 0;
    return tabs.filter(tab => tab.originCwd === context.cwd).length;
  }, [context.cwd, tabs]);
  const currentFilterVisibleCount = useMemo(() => {
    if (!context.cwd) return tabs.length;
    return tabs.filter(tab => !tab.originCwd || tab.originCwd === context.cwd).length;
  }, [context.cwd, tabs]);
  const canFilterByWorkspace = isGlobalGroup
    && Boolean(context.cwd)
    && currentProjectTabCount > 0
    && currentFilterVisibleCount < tabs.length;
  useEffect(() => {
    if (!canFilterByWorkspace && workspaceFilter !== 'all') setWorkspaceFilter('all');
  }, [canFilterByWorkspace, workspaceFilter]);
  const filteredTabs = useMemo(() => {
    if (!canFilterByWorkspace || workspaceFilter !== 'current' || !context.cwd) return tabs;
    return tabs.filter(tab => !tab.originCwd || tab.originCwd === context.cwd);
  }, [canFilterByWorkspace, context.cwd, tabs, workspaceFilter]);
  useEffect(() => {
    if (!shown) return;
    let alive = true;
    void window.piApi.remoteHostsList?.()
      .then((res) => { if (alive && Array.isArray(res?.hosts)) setRemoteHosts(res.hosts); })
      .catch(() => {});
    return () => { alive = false; };
  }, [shown, menu?.kind, active]);
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  // The active agent tab is covered by its native stage view: report the slot rect (rAF-coalesced) and hide the
  // stage while any tool-view overlay is open, since the native view sits above every portal (tool-view-overlay.ts).
  const activeIsAgentStage = Boolean(activeTab?.agentOwnerKey);
  const stageSlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stageSlot.current;
    const report = window.toolWindowApi?.stageAnchor;
    if (!el || !activeIsAgentStage || !shown || !report) return;
    let frame = 0;
    let last = '';
    const send = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const signature = [rect.x, rect.y, rect.width, rect.height].join(',');
      if (signature === last) return;
      last = signature;
      void report({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }).catch(() => {});
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(send); };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [activeIsAgentStage, shown, active]);
  const menuOpen = menu !== null;
  const [portalOverlayOpen, setPortalOverlayOpen] = useState(false);
  useEffect(() => {
    const update = () => setPortalOverlayOpen(isToolViewOverlayPresent());
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    update();
    return () => observer.disconnect();
  }, []);
  const overlayOpen = menuOpen || portalOverlayOpen;
  useEffect(() => {
    if (!selected) return;
    if (!activeIsAgentStage && !overlayOpen) return;
    void window.toolWindowApi.command(context.key, { kind: 'overlay', open: overlayOpen }).catch(() => {});
  }, [selected, active, activeIsAgentStage, overlayOpen, context.key]);
  // Freeze frame: the main process sends the last painted frame right before the native view hides.
  const [stageFreeze, setStageFreeze] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    let raf1 = 0;
    let raf2 = 0;
    const off = window.toolWindowApi?.onStageFreeze?.((dataUrl: string | null) => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      setStageFreeze(dataUrl);
      if (dataUrl) {
        raf1 = requestAnimationFrame(() => {
          raf1 = 0;
          raf2 = requestAnimationFrame(() => {
            raf2 = 0;
            window.toolWindowApi.stageFrozen().catch(() => {});
          });
        });
      }
    });
    return () => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      off?.();
    };
  }, [selected]);
  useEffect(() => { setStageFreeze(null); }, [active, activeIsAgentStage, shown]);
  useEffect(() => { setMenu(null); }, [active, shown]);
  useEffect(() => { if (!shown) setEditingTabId(null); }, [shown, context.key]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [menu]);
  useEffect(() => {
    if (!selected) return;
    document.title = context.title + ' · 工具面板';
  }, [context.title, selected]);
  useEffect(() => {
    if (!selected || !visible) return;
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || editingTabId || document.querySelector('dialog[open]')) return;
      if (matchesShortcut(event, shortcuts.toggleToolWindow)) {
        event.preventDefault();
        command({ kind: 'hide' });
        return;
      }
      if (matchesShortcut(event, shortcuts.toggleToolWindowMaximize)) {
        event.preventDefault();
        command({ kind: 'maximize' });
        return;
      }
      if (matchesShortcut(event, shortcuts.newToolTerminal) || matchesShortcut(event, shortcuts.openTerminal)) {
        event.preventDefault();
        command({ kind: 'open', request: { kind: 'terminal' } });
        return;
      }
      if (matchesShortcut(event, shortcuts.openBrowser)) {
        event.preventDefault();
        command({ kind: 'open', request: { kind: 'browser' } });
        return;
      }
      if (event.key !== 'Escape') return;
      if (pendingCloseTabId) {
        setPendingCloseTabId(null);
        event.preventDefault();
        return;
      }
      if (active && event.target instanceof Element &&
        (event.target.closest('.xterm, input, textarea, [contenteditable="true"]') || document.querySelector('.tool-content:not([hidden]) .browser-popover'))) return;
      if (!active && tabs.some(tab => tab.id === returnTab.current)) command({ kind: 'activate', id: returnTab.current });
      else command({ kind: 'hide' });
      event.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [active, command, editingTabId, pendingCloseTabId, selected, shortcuts, tabs, visible]);

  const remoteHostActions: MenuAction[] = remoteHosts.map((host, idx) => ({
    id: `remote-host:${host.id}`,
    label: `SSH · ${host.name}`,
    icon: Server,
    dividerBefore: idx === 0,
    run: () => command({ kind: 'open', request: { kind: 'terminal', remoteHostId: host.id, title: host.name } }),
  }));
  const tools: MenuAction[] = [
    { id: 'terminal', label: '新终端', icon: SquareTerminal, shortcut: formatShortcutParts(shortcuts.newToolTerminal),
      run: () => command({ kind: 'open', request: { kind: 'terminal' } }) },
    { id: 'browser', label: '新浏览器标签页', icon: Globe, shortcut: formatShortcutParts(shortcuts.openBrowser),
      run: () => command({ kind: 'open', request: { kind: 'browser' } }) },
    ...snapshot.items.filter(item => item.slot === 'tool.view' && (item.view?.scope !== 'session' || context.sessionId))
      .map(item => ({ id: item.id, label: item.title, icon: AppWindow, iconUrl: item.iconDataUrl,
        run: () => command({ kind: 'open', request: { kind: 'extension', panelId: item.id, title: item.title } }) })),
    ...remoteHostActions,
  ];
  const requestCloseTab = useCallback((tabId: string) => {
    const target = tabs.find(item => item.id === tabId);
    const status = target?.agentOwnerKey ? agentTabStates?.[tabId] : undefined;
    if (target?.agentOwnerKey && status?.state === 'running') {
      setPendingCloseTabId(tabId);
      return;
    }
    setPendingCloseTabId(current => (current === tabId ? null : current));
    command({ kind: 'close', id: tabId });
  }, [agentTabStates, command, tabs]);

  const confirmCloseRunningAgentTab = useCallback(() => {
    if (!pendingCloseTabId) return;
    const id = pendingCloseTabId;
    setPendingCloseTabId(null);
    void window.piApi.browserControlPause?.({ paused: true, tabId: id }).catch(() => {});
    command({ kind: 'close', id });
  }, [command, pendingCloseTabId]);

  useEffect(() => {
    if (pendingCloseTabId && !tabs.some(item => item.id === pendingCloseTabId)) {
      setPendingCloseTabId(null);
    }
  }, [pendingCloseTabId, tabs]);

  const buildTabActionsFor = useCallback((targetTabId: string): MenuAction[] => {
    const target = tabs.find(tab => tab.id === targetTabId);
    const lockLabel = target?.originWorkspaceName || currentWorkspaceName;
    const canLock = Boolean(target?.kind === 'extension' && (target.contextLocked || target.originCwd || context.cwd));
    const ownerKey = target?.originKey || target?.agentOwnerKey;
    const canJump = Boolean(target && canJumpToOwner(ownerKey));
    return [
      ...(target ? [{
        id: 'rename',
        label: '重命名标签页',
        icon: Pencil,
        run: () => setEditingTabId(target.id),
      }] : []),
      ...(target?.customTitle ? [{
        id: 'reset-title',
        label: '恢复默认名称',
        icon: RotateCcw,
        run: () => command({ kind: 'rename', id: target.id, title: '' }),
      }] : []),
      ...(canJump && ownerKey ? [{
        id: 'jump-owner',
        label: target?.originTitle ? `跳转到「${target.originTitle}」` : '跳转到所属会话',
        icon: CornerUpLeft,
        run: () => command({
          kind: 'action',
          action: { kind: 'focus-owner', targetOwnerKey: ownerKey, cwd: target?.originCwd },
        }),
      }] : []),
      ...(target?.agentOwnerKey ? [{
        id: 'open-stage-window',
        label: '在单独窗口中打开',
        icon: ExternalLink,
        run: () => command({ kind: 'open-stage-window', id: target.id }),
      }] : []),
      ...(canLock && target ? [{
        id: 'toggle-context-lock',
        label: target.contextLocked
          ? '解除项目锁定（跟随当前项目）'
          : `锁定到项目「${lockLabel || '当前项目'}」`,
        icon: target.contextLocked ? Unlock : Lock,
        run: () => command({ kind: 'toggle-context-lock', id: target.id }),
      }] : []),
      ...tabCloseActions(filteredTabs, targetTabId, (ids, keepId) => {
        if (ids.length === 1 && keepId === undefined) {
          requestCloseTab(ids[0]);
          return;
        }
        for (const closeId of ids) {
          if (closeId === keepId) continue;
          const candidate = tabs.find(item => item.id === closeId);
          if (candidate?.agentOwnerKey && agentTabStates?.[closeId]?.state === 'running') {
            void window.piApi.browserControlPause?.({ paused: true, tabId: closeId }).catch(() => {});
          }
        }
        command({ kind: 'close-tabs', ids, keepId });
      }),
    ];
  }, [agentTabStates, command, context.cwd, currentWorkspaceName, filteredTabs, requestCloseTab, tabs]);

  const tabActions: MenuAction[] = menu?.kind === 'tabs' ? buildTabActionsFor(menu.tabId) : [];

  const openNativeOrFallbackMenu = useCallback((kind: 'add' | 'tabs', anchor: HTMLButtonElement, tabId = active) => {
    const addItems: MenuAction[] = active
      ? [...tools, {
        id: 'start', label: '打开起始页', icon: House, dividerBefore: true,
        run: () => { if (active) returnTab.current = active; command({ kind: 'start' }); },
      }]
      : tools;
    const actionItems = kind === 'add' ? addItems : buildTabActionsFor(tabId);
    // 仅在 AI 浏览器原生 WebContentsView 覆盖内容区时改用系统原生菜单，避免被原生视图遮挡；
    // 常规标签（终端、普通浏览器、扩展、起始页）保留自定义主题 ActionMenu（含图标与快捷键）。
    const popup = activeIsAgentStage ? window.toolWindowApi?.popupMenu : undefined;
    if (popup && actionItems.length > 0) {
      const rect = anchor.getBoundingClientRect();
      const nativeItems: ToolWindowNativeMenuItem[] = actionItems.map(item => ({
        id: item.id,
        label: item.label,
        dividerBefore: item.dividerBefore,
        disabled: item.disabled,
      }));
      void popup({ x: rect.left, y: rect.bottom + 2, items: nativeItems }).then((res) => {
        if (!res?.clickedId) return;
        actionItems.find(item => item.id === res.clickedId)?.run();
      }).catch(() => {});
      return;
    }
    setMenu(current => (
      kind === 'add' && current?.kind === 'add'
        ? null
        : (kind === 'add' ? { kind: 'add', anchor } : { kind: 'tabs', tabId, anchor })
    ));
  }, [active, activeIsAgentStage, buildTabActionsFor, command, tools]);

  const agentTabs = useMemo(() => tabs.filter(tab => Boolean(tab.agentOwnerKey)), [tabs]);
  const agentSummary = useMemo(() => summarizeAgentTabs(agentTabs, agentTabStates), [agentTabs, agentTabStates]);
  const activeAgentStatus = activeIsAgentStage && activeTab ? agentTabStates?.[activeTab.id] : undefined;
  const lastManualTab = useMemo(() => {
    if (!activeIsAgentStage) return undefined;
    if (group.lastManualActive) {
      const found = tabs.find(tab => tab.id === group.lastManualActive && !tab.agentOwnerKey);
      if (found) return found;
    }
    return tabs.find(tab => !tab.agentOwnerKey);
  }, [activeIsAgentStage, group.lastManualActive, tabs]);
  const singleBackgroundAgentTab = useMemo(() => {
    if (activeIsAgentStage || agentTabs.length === 0) return undefined;
    return agentTabs.find(tab => {
      const st = agentTabStates?.[tab.id]?.state;
      return st === 'needs_you' || st === 'error' || st === 'running' || st === 'paused';
    });
  }, [activeIsAgentStage, agentTabStates, agentTabs]);
  const showAgentStatusBar = activeIsAgentStage
    || agentSummary.running > 0
    || agentSummary.needsYou > 0
    || agentSummary.error > 0
    || agentSummary.paused > 0;
  const statusBarTone = activeIsAgentStage
    ? (activeAgentStatus?.state === 'error' ? 'error' : activeAgentStatus?.state === 'needs_you' ? 'warning' : 'normal')
    : agentSummary.tone;
  const pendingCloseTab = pendingCloseTabId ? tabs.find(tab => tab.id === pendingCloseTabId) : undefined;

  const openAgentSwitcherMenu = useCallback((anchor: HTMLButtonElement) => {
    const items = agentTabs.map(tab => {
      const st = agentTabStates?.[tab.id];
      const title = tab.customTitle || tab.title;
      const suffix = st ? ` — ${formatAgentStepText(st)}` : '';
      return { id: tab.id, label: `${title}${suffix}` };
    });
    const popup = window.toolWindowApi?.popupMenu;
    if (popup && items.length > 0) {
      const rect = anchor.getBoundingClientRect();
      void popup({ x: rect.left, y: rect.bottom + 2, items }).then((res) => {
        if (res?.clickedId) command({ kind: 'activate', id: res.clickedId });
      }).catch(() => {});
      return;
    }
    if (agentTabs[0]) command({ kind: 'activate', id: agentTabs[0].id });
  }, [agentTabStates, agentTabs, command]);

  const maximizeHint = formatShortcut(shortcuts.toggleToolWindowMaximize);
  const toggleHint = formatShortcut(shortcuts.toggleToolWindow);
  const placementLabel = detached ? '移回主窗口' : '弹出为独立窗口';
  return <section className="tool-group" hidden={!selected} {...(!selected && { inert: '' })} aria-label={context.title} data-menu-open={menu ? true : undefined}>
    <header className="tool-tabs" data-tool-drag={detached || maximized ? undefined : 'move'}
      onDoubleClick={event => { if (!detached && !(event.target as Element).closest('button, .tool-tab, input')) command({ kind: 'maximize' }); }}>
      <ToolTabList tabs={filteredTabs} active={active} visible={shown} editingId={editingTabId}
        showOriginBadges={showOriginBadges} currentCwd={context.cwd} agentTabStates={agentTabStates}
        onClose={requestCloseTab}
        onMenu={(tabId, anchor) => openNativeOrFallbackMenu('tabs', anchor, tabId)}
        onStartRename={id => setEditingTabId(id)}
        onCommitRename={(id, nextTitle) => {
          setEditingTabId(null);
          const trimmed = nextTitle.trim();
          const currentTab = tabs.find(item => item.id === id);
          if (!currentTab) return;
          if (trimmed === (currentTab.customTitle || currentTab.title)) return;
          command({ kind: 'rename', id, title: trimmed === currentTab.title ? '' : trimmed });
        }}
        onCancelRename={() => setEditingTabId(null)}
        onSelect={tab => {
          if (tab.kind === 'terminal' && active === tab.id) focusTerminal.current?.();
          command({ kind: 'activate', id: tab.id });
        }} />
      {canFilterByWorkspace && (
        <button
          type="button"
          className="tool-scope-filter"
          data-active={workspaceFilter === 'current' || undefined}
          aria-pressed={workspaceFilter === 'current'}
          title={workspaceFilter === 'current'
            ? `仅显示「${currentWorkspaceName}」和通用标签（${filteredTabs.length}/${tabs.length}），点击显示全部`
            : `当前显示全部项目标签（${tabs.length}），点击仅看「${currentWorkspaceName}」`}
          onClick={() => {
            const nextFilter = workspaceFilter === 'all' ? 'current' : 'all';
            setWorkspaceFilter(nextFilter);
            if (nextFilter === 'current' && context.cwd) {
              const matching = tabs.filter(tab => !tab.originCwd || tab.originCwd === context.cwd);
              if (active && !matching.some(tab => tab.id === active)) {
                const fallback = matching.find(tab => !tab.agentOwnerKey);
                if (fallback) command({ kind: 'activate', id: fallback.id });
              }
            }
          }}
        >
          <Filter aria-hidden="true" />
          <span>{workspaceFilter === 'current' ? `${currentWorkspaceName} (${filteredTabs.length}/${tabs.length})` : '全部'}</span>
        </button>
      )}
      {tabs.length > 0 && <TabActionsButton buttonRef={tabMenuButton} expanded={tabMenuExpanded} menuId={menuId}
        onOpen={anchor => openNativeOrFallbackMenu('tabs', anchor, active)} onClose={() => setMenu(null)} />}
      {tabs.length > 0 && <button type="button" className="icon-button" title="新建工具标签页" aria-label="新建工具标签页" aria-haspopup="menu"
        aria-expanded={menu?.kind === 'add'} aria-controls={menu?.kind === 'add' ? menuId : undefined}
        onClick={event => openNativeOrFallbackMenu('add', event.currentTarget)}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); openNativeOrFallbackMenu('add', event.currentTarget); } }}><Plus/></button>}
      {shown && menu && <ActionMenu id={menuId} className={menu.kind === 'tabs' ? 'tool-tabs-menu tab-close-menu' : 'tool-tabs-menu'} placement="below" anchor={menu.anchor}
        label={menu.kind === 'add' ? '新建工具标签页' : '标签页操作'} onClose={() => setMenu(null)} items={menu.kind === 'tabs' ? tabActions : active ? [...tools, {
          id: 'start', label: '打开起始页', icon: House, dividerBefore: true,
          run: () => { if (active) returnTab.current = active; command({ kind: 'start' }); },
        }] : tools} />}
      <div className="tool-window-controls">
        {detached && (
          <button
            type="button"
            className="icon-button tool-pin-button"
            title={alwaysOnTop ? '取消独立窗口置顶' : '置顶独立窗口'}
            aria-label={alwaysOnTop ? '取消独立窗口置顶' : '置顶独立窗口'}
            aria-pressed={alwaysOnTop}
            onClick={() => command({ kind: 'toggle-always-on-top' })}
          >
            {alwaysOnTop ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          </button>
        )}
        <button type="button" className="icon-button tool-placement-button" title={placementLabel} aria-label={placementLabel}
          onClick={() => command({ kind: detached ? 'embed' : 'detach' })}>
          {detached ? <PanelsTopLeft aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}
          <span>{detached ? '移回主窗口' : '弹出窗口'}</span>
        </button>
        {!detached && <>
          <button className="icon-button" title={`${maximized ? '还原面板大小' : '放大工具面板'} (${maximizeHint})`} aria-label={maximized ? '还原面板大小' : '放大工具面板'} aria-pressed={maximized}
            onClick={() => command({ kind: 'maximize' })}>{maximized ? <Minimize2/> : <Maximize2/>}</button>
          <button className="icon-button" title={`收起工具面板 (${toggleHint})`} aria-label="收起工具面板" onClick={() => command({ kind: 'hide' })}><Minus/></button>
        </>}
      </div>
    </header>
    {pendingCloseTab && (
      <div className="tool-inline-confirm-bar" role="alertdialog" aria-label="关闭运行中的 AI 标签">
        <span className="tool-inline-confirm-text">
          关闭运行中的 AI 标签「{pendingCloseTab.customTitle || pendingCloseTab.title}」？关闭将停止当前任务。
        </span>
        <div className="tool-inline-confirm-actions">
          <button type="button" className="tool-bar-btn is-danger" onClick={confirmCloseRunningAgentTab}>关闭</button>
          <button type="button" className="tool-bar-btn" onClick={() => setPendingCloseTabId(null)}>取消</button>
        </div>
      </div>
    )}
    {showAgentStatusBar && (
      <div className="tool-agent-status-bar" data-tone={statusBarTone} role="status">
        <span
          className="tool-tab-agent-dot"
          data-state={activeIsAgentStage ? (activeAgentStatus?.state || 'idle') : (agentSummary.error > 0 ? 'error' : agentSummary.needsYou > 0 ? 'needs_you' : agentSummary.running > 0 ? 'running' : 'paused')}
          aria-hidden="true"
        />
        <span className="tool-agent-status-text">
          {activeIsAgentStage
            ? formatAgentStepText(activeAgentStatus)
            : (agentTabs.length > 1 && agentSummary.summaryText
              ? agentSummary.summaryText
              : (singleBackgroundAgentTab
                ? `${singleBackgroundAgentTab.customTitle || singleBackgroundAgentTab.title} · ${formatAgentStepText(agentTabStates?.[singleBackgroundAgentTab.id])}`
                : agentSummary.summaryText))}
        </span>
        <div className="tool-agent-status-actions">
          {activeIsAgentStage && activeAgentStatus?.state === 'paused' && activeTab && (
            <button
              type="button"
              className="tool-bar-btn is-primary"
              onClick={() => void window.piApi.browserControlPause?.(globalPaused ? { paused: false } : { paused: false, tabId: activeTab.id }).catch(() => {})}
            >继续 AI</button>
          )}
          {activeIsAgentStage && lastManualTab && (
            <button
              type="button"
              className="tool-bar-btn"
              title={`回到「${lastManualTab.customTitle || lastManualTab.title}」`}
              onClick={() => command({ kind: 'activate', id: lastManualTab.id })}
            >
              <CornerUpLeft aria-hidden="true" />
              <span>回到 {lastManualTab.customTitle || lastManualTab.title}</span>
            </button>
          )}
          {!activeIsAgentStage && agentTabs.length === 1 && singleBackgroundAgentTab && (
            <button
              type="button"
              className="tool-bar-btn is-primary"
              onClick={() => command({ kind: 'activate', id: singleBackgroundAgentTab.id })}
            >查看</button>
          )}
          {!activeIsAgentStage && agentTabs.length > 1 && (
            <button
              type="button"
              className="tool-bar-btn"
              onClick={event => openAgentSwitcherMenu(event.currentTarget)}
            >查看列表</button>
          )}
        </div>
      </div>
    )}
    {selected && <div id="pi-tool-toast-bar" className="tool-top-toast-bar" />}
    {!active && <section className="tool-picker" aria-label="工具起始页">
      <div className="tool-picker-list">
        {tools.map(({ id, label, icon: Icon, iconUrl, shortcut, run }) => <button key={id} type="button"
          className={id === 'terminal' || id === 'browser' ? 'tool-picker-primary' : undefined} onClick={run}>
          {iconUrl ? <img src={iconUrl} alt=""/> : Icon && <Icon/>}{label}{shortcut && <Shortcut keys={shortcut}/>}
        </button>)}
      </div>
    </section>}
    {activeIsAgentStage && <div className="tool-content tool-agent-stage-slot" ref={stageSlot} aria-hidden="true">
      {stageFreeze && <img className="tool-agent-stage-freeze" src={stageFreeze} alt="" />}
    </div>}
    {tabs.filter(tab => !tab.agentOwnerKey).map(tab => <ToolContent key={tab.id} tab={tab} context={context} snapshot={snapshot}
      selected={active === tab.id} keepRenderer={selected && active === tab.id}
      active={shown && active === tab.id} command={command} focusTerminal={focusTerminal} {...appearance}/>)}
  </section>;
}

function ToolContent({ context, tab, snapshot, selected, keepRenderer, active, command, preferences: p, onFontSizeChange, focusTerminal }: WindowPreferences & {
  context: ToolWindowGroup['context']; tab: ToolTab; snapshot: ExtensionUiSnapshot; focusTerminal: Ref<() => void>;
  selected: boolean; keepRenderer: boolean; active: boolean; command: (value: ToolWindowCommand) => void;
}) {
  const visited = useRef(false);
  useEffect(() => {
    if (!tab.suspended && (active || tab.loadGuest)) visited.current = true;
  }, [active, tab.loadGuest, tab.suspended]);
  const toast = useSettingsToast();
  const title = useCallback((title: string) => command({ kind: 'update', id: tab.id, title }), [command, tab.id]);
  const url = useCallback((url: string) => command({ kind: 'update', id: tab.id, url }), [command, tab.id]);
  const acknowledged = useCallback((requestId: string) => command({ kind: 'update', id: tab.id, acknowledged: requestId }), [command, tab.id]);
  const close = () => command({ kind: 'close', id: tab.id });
  const browser = (url?: string) => command({ kind: 'open', request: { kind: 'browser', url } });
  const notify = (notice: ExtensionNotice) => toast(notice.message, notice.tone === 'error' ? 'error' : notice.tone === 'success' ? 'success' : 'info');
  const prompt = (text: string, submit: boolean) => command({ kind: 'action', action: { kind: 'prompt', text, submit } });
  const panel = tab.kind === 'extension' ? snapshot.items.find(item => item.slot === 'tool.view' && item.id === tab.panelId) : undefined;
  useEffect(() => { if (!tab.suspended && panel?.title) title(panel.title); }, [panel?.title, tab.suspended, title]);
  if (tab.suspended) return active ? <div className="tool-content">
    <div className="tool-message">
      <button type="button" className="settings-outline" onClick={() => command({ kind: 'activate', id: tab.id })}>打开此标签页</button>
    </div>
  </div> : null;
  if (!visited.current && !active && !tab.loadGuest) return null;
  const effectiveTerminalThemeId = resolveEffectiveTerminalThemeId({
    themeMode: p.terminalThemeMode,
    darkTheme: p.terminalDarkTheme,
    lightTheme: p.terminalLightTheme,
    legacyTheme: p.terminalTheme,
    appTone: resolveTheme(p.theme),
  });
  const terminalCwd = tab.originCwd || context.cwd || '';
  const browserWorkspaceKey = tab.originCwd || context.cwd || context.key;
  const extensionCwd = tab.contextLocked ? (tab.originCwd || context.cwd) : (context.cwd || tab.originCwd);
  const extensionSessionId = tab.contextLocked ? (tab.originSessionId || context.sessionId) : (context.sessionId || tab.originSessionId);
  return <div className="tool-content" hidden={!selected} {...(!selected && { inert: '' })} data-browser-live={tab.kind === 'browser' || undefined}>
    <SurfaceActiveContext.Provider value={active}><Suspense fallback={<div className="tool-message" role="status">正在打开工具…</div>}>
      {tab.kind === 'terminal' && <TerminalPanel id={tab.id} cwd={terminalCwd} remoteHostId={tab.remoteHostId} active={active} keepRenderer={keepRenderer} focusRef={active ? focusTerminal : undefined} onTitle={title}
        appearance={{
          fontSize: p.terminalFontSize,
          fontFamily: p.terminalFontFamily,
          lineHeight: p.terminalLineHeight,
          letterSpacing: p.terminalLetterSpacing,
          cursorStyle: p.terminalCursorStyle,
          cursorBlink: p.terminalCursorBlink,
          padding: p.terminalPadding,
          themeId: effectiveTerminalThemeId,
          customThemes: p.terminalCustomThemes,
          backgroundMode: p.terminalBackgroundMode,
          customBackground: p.terminalCustomBackground,
          gpuAcceleration: p.terminalGpuAcceleration,
          contrastMode: p.terminalContrastMode,
          contrastRatio: p.terminalContrastRatio,
          fontLigatures: p.terminalFontLigatures,
        }}
        behavior={{
          copyOnSelect: p.terminalCopyOnSelect,
          rightClickBehavior: p.terminalRightClickBehavior,
          macOptionIsMeta: p.terminalMacOptionIsMeta,
          macOptionMode: p.terminalMacOptionMode,
          confirmMultiLinePaste: p.terminalConfirmMultiLinePaste,
          scrollback: p.terminalScrollback,
          scrollSensitivity: p.terminalScrollSensitivity,
          fastScrollSensitivity: p.terminalFastScrollSensitivity,
          smoothScrollDuration: p.terminalSmoothScrollDuration,
          scrollOnUserInput: p.terminalScrollOnUserInput,
          focusFollowsMouse: p.terminalFocusFollowsMouse,
          allowOsc52Clipboard: p.terminalAllowOsc52Clipboard,
          wordSeparator: p.terminalWordSeparator,
          bellStyle: p.terminalBellStyle,
          shellPath: p.terminalShellPath,
          shellArgs: p.terminalShellArgs,
          envVars: p.terminalEnvVars,
        }}
        shellIntegration={p.terminalShellIntegration} onFontSizeChange={onFontSizeChange}
        newTerminalShortcut={normalizeShortcuts(p.shortcuts).newToolTerminal}
        onNewTerminal={() => command({ kind: 'open', request: { kind: 'terminal' } })}
        onRestartTerminal={() => command({ kind: 'restart', id: tab.id })}
        onSendToChat={prompt}
        onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'terminal' } })}
        onOpenFile={path => command({ kind: 'action', action: { kind: 'file', path } })} onOpenUrl={browser}/>}
      {tab.kind === 'browser' && <BrowserPanel id={tab.id} url={tab.url || 'about:blank'} visible={active}
        workspaceKey={browserWorkspaceKey}
        onTitleChange={title} onUrlChange={url} onNewTab={browser} onClose={close}
        onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'browser' } })}
        libraryRequest={tab.libraryRequest} onLibraryOpened={acknowledged}/>}
      {tab.kind === 'extension' && (panel?.view ? <ExtensionViewPanel view={panel.view} title={panel.title}
        cwd={extensionCwd} sessionId={extensionSessionId} workspaces={context.workspaces || []} generation={snapshot.syncedAt}
        onSendPrompt={prompt} onNotify={notify} onClose={close}
        onOpenTemporaryChat={options => command({ kind: 'action', action: { kind: 'temporary', options: options || {} } })}/>
        : panel ? <ExtensionSlot slot="tool.view" snapshot={snapshot} selectedItemId={panel.id} cwd={extensionCwd}
          sessionId={extensionSessionId} presentation="page" onSendPrompt={prompt} onNotify={notify}
          onOpenSettings={page => command({ kind: 'action', action: { kind: 'settings', page: page || 'extensions' } })}
          onOpenPanel={panelId => {
            const detail = snapshot.items.find(item => item.id === panelId && item.slot === 'status.detail');
            command(detail ? { kind: 'status-detail', panelId } : { kind: 'open', request: { kind: 'extension', panelId } });
          }}/>
          : <div className="tool-message" role="status">{snapshot.syncedAt ? '此插件在当前会话中不可用' : '正在读取插件…'}</div>)}
    </Suspense></SurfaceActiveContext.Provider>
  </div>;
}
