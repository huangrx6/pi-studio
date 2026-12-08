import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type Ref } from 'react';
import { AppWindow, ArrowLeft, Bot, CornerUpLeft, ExternalLink, Filter, Globe, House, Lock, Maximize2, Minus, Minimize2, PanelsTopLeft, Pencil, Plus, RotateCcw, Server, SquareTerminal, Unlock } from 'lucide-react';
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
import type { ToolTab, ToolWindowCommand, ToolWindowGroup, ToolWindowState } from '../../types/tool-window';
import type { ExtensionUiSnapshot } from '../../types/extension-types';
import type { RemoteHost } from '../../types/remote-hosts';
import { useExtensionUiSnapshot } from '../extensions/use-extension-ui';
import type { ExtensionNotice } from '../extensions/ExtensionSlot';
import { ToolWindowFrame } from './ToolWindowFrame';
import { ToolTabList } from './ToolTabList';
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
      visible={state.visible} detached={state.detached} maximized={state.maximized} preferences={preferences} onFontSizeChange={onFontSizeChange} />
  )}</ToolWindowFrame>;
}

function AgentBrowserStage({ state }: { state: ToolWindowState }) {
  const { visible, stageDocked, detached, maximized } = state;
  const group = state.groups[0];
  const tab = group.tabs[0];
  const { context } = group;
  const toast = useSettingsToast();
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  const title = useCallback((title: string) => command({ kind: 'update', id: tab.id, title }), [command, tab.id]);
  const url = useCallback((url: string) => command({ kind: 'update', id: tab.id, url }), [command, tab.id]);
  const placementLabel = stageDocked ? '弹出为独立窗口' : '移回浮动工作区';
  const originTag = tab.originWorkspaceName || tab.originTitle;
  const stageTitle = originTag ? `${originTag} · ${tab.customTitle || tab.title}` : (tab.customTitle || tab.title);
  const jumpOwnerKey = tab.originKey || tab.agentOwnerKey;
  const canJump = canJumpToOwner(jumpOwnerKey);
  // Inside the panel the tab strip belongs to the panel renderer; the stage only renders the page.
  const inPanel = Boolean(state.stageInPanel);
  return <section className="tool-group" data-stage-in-panel={inPanel || undefined} aria-label="AI 浏览器">
    {!inPanel && <header className="tool-tabs" data-tool-drag={detached || maximized ? undefined : 'move'}>
      {stageDocked && <button type="button" className="icon-button" title="返回工具标签" aria-label="返回工具标签"
        onClick={() => command({ kind: 'return-to-tabs' })}><ArrowLeft /></button>}
      <span className="tool-stage-title" title={stageTitle}><Bot aria-hidden="true" /><span>{stageTitle}</span></span>
      <div className="tool-window-controls">
        {canJump && jumpOwnerKey && (
          <button type="button" className="icon-button tool-placement-button" title={tab.originTitle ? `跳转到所属会话「${tab.originTitle}」` : '跳转到所属会话'} aria-label="跳转到所属会话"
            onClick={() => command({ kind: 'action', action: { kind: 'focus-owner', targetOwnerKey: jumpOwnerKey, cwd: tab.originCwd } })}>
            <CornerUpLeft aria-hidden="true" /><span>所属会话</span>
          </button>
        )}
        <button type="button" className="icon-button tool-placement-button" title={placementLabel} aria-label={placementLabel}
          onClick={() => command({ kind: stageDocked ? 'detach' : 'embed' })}>
          {stageDocked ? <ExternalLink aria-hidden="true" /> : <PanelsTopLeft aria-hidden="true" />}<span>{placementLabel}</span>
        </button>
        {!detached && <button type="button" className="icon-button" title="收起工具面板" aria-label="收起工具面板"
          onClick={() => command({ kind: 'hide' })}><Minus /></button>}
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

function ToolGroup({ group, selected, visible, detached, maximized, ...appearance }: WindowPreferences & {
  group: ToolWindowGroup; selected: boolean; visible: boolean; detached: boolean; maximized: boolean;
}) {
  const { tabs, active, context } = group;
  const [menu, setMenu] = useState<ToolMenu | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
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
    if (menu?.kind !== 'add' && active) return;
    let alive = true;
    void window.piApi.remoteHostsList?.()
      .then((res) => { if (alive && Array.isArray(res?.hosts)) setRemoteHosts(res.hosts); })
      .catch(() => {});
    return () => { alive = false; };
  }, [shown, menu?.kind, active]);
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  // Spike: the active agent tab is covered by its native stage view. Report the slot rect (rAF-coalesced) and
  // hide the stage only while a DOM menu is open, since the native view sits above every portal.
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
  // Any tool-view-level overlay (menu, toast, dialog) is DOM under the native stage view; hide the stage while one is open.
  const [portalOverlayOpen, setPortalOverlayOpen] = useState(false);
  useEffect(() => {
    const selector = '[role="menu"], .pi-toast-layer, dialog[open], [role="dialog"]:not([hidden])';
    const update = () => setPortalOverlayOpen(Boolean(document.querySelector(selector)));
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    update();
    return () => observer.disconnect();
  }, []);
  const overlayOpen = menuOpen || portalOverlayOpen;
  useEffect(() => {
    if (!activeIsAgentStage && !overlayOpen) return;
    void window.toolWindowApi.command(context.key, { kind: 'overlay', open: overlayOpen }).catch(() => {});
  }, [activeIsAgentStage, overlayOpen, context.key]);
  // Freeze frame: the main process sends the last painted frame right before the native view hides.
  const [stageFreeze, setStageFreeze] = useState<string | null>(null);
  useEffect(() => window.toolWindowApi?.onStageFreeze?.((dataUrl: string | null) => {
    setStageFreeze(dataUrl);
    if (dataUrl) requestAnimationFrame(() => requestAnimationFrame(() => window.toolWindowApi.stageFrozen().catch(() => {})));
  }), []);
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
      if (active && event.target instanceof Element &&
        (event.target.closest('.xterm, input, textarea, [contenteditable="true"]') || document.querySelector('.tool-content:not([hidden]) .browser-popover'))) return;
      if (!active && tabs.some(tab => tab.id === returnTab.current)) command({ kind: 'activate', id: returnTab.current });
      else command({ kind: 'hide' });
      event.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [active, command, editingTabId, selected, shortcuts, tabs, visible]);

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
  const menuTargetTab = menu?.kind === 'tabs' ? tabs.find(tab => tab.id === menu.tabId) : undefined;
  const lockWorkspaceLabel = menuTargetTab?.originWorkspaceName || currentWorkspaceName;
  const canToggleContextLock = Boolean(
    menuTargetTab?.kind === 'extension'
    && (menuTargetTab.contextLocked || menuTargetTab.originCwd || context.cwd),
  );
  const jumpTargetOwnerKey = menuTargetTab?.originKey || menuTargetTab?.agentOwnerKey;
  const canJumpMenuTarget = Boolean(menuTargetTab && canJumpToOwner(jumpTargetOwnerKey));
  const tabActions: MenuAction[] = menu?.kind === 'tabs'
    ? [
        ...(menuTargetTab ? [{
          id: 'rename',
          label: '重命名标签页',
          icon: Pencil,
          run: () => setEditingTabId(menuTargetTab.id),
        }] : []),
        ...(menuTargetTab?.customTitle ? [{
          id: 'reset-title',
          label: '恢复默认名称',
          icon: RotateCcw,
          run: () => command({ kind: 'rename', id: menuTargetTab.id, title: '' }),
        }] : []),
        ...(canJumpMenuTarget && jumpTargetOwnerKey ? [{
          id: 'jump-owner',
          label: menuTargetTab?.originTitle ? `跳转到「${menuTargetTab.originTitle}」` : '跳转到所属会话',
          icon: CornerUpLeft,
          run: () => command({
            kind: 'action',
            action: { kind: 'focus-owner', targetOwnerKey: jumpTargetOwnerKey, cwd: menuTargetTab?.originCwd },
          }),
        }] : []),
        ...(canToggleContextLock && menuTargetTab ? [{
          id: 'toggle-context-lock',
          label: menuTargetTab.contextLocked
            ? '解除项目锁定（跟随当前项目）'
            : `锁定到项目「${lockWorkspaceLabel || '当前项目'}」`,
          icon: menuTargetTab.contextLocked ? Unlock : Lock,
          run: () => command({ kind: 'toggle-context-lock', id: menuTargetTab.id }),
        }] : []),
        ...tabCloseActions(filteredTabs, menu.tabId, (ids, keepId) => command({ kind: 'close-tabs', ids, keepId })),
      ]
    : [];
  const maximizeHint = formatShortcut(shortcuts.toggleToolWindowMaximize);
  const toggleHint = formatShortcut(shortcuts.toggleToolWindow);
  const placementLabel = detached ? '移回主窗口' : '弹出为独立窗口';
  return <section className="tool-group" hidden={!selected} {...(!selected && { inert: '' })} aria-label={context.title} data-menu-open={menu ? true : undefined}>
    <header className="tool-tabs" data-tool-drag={detached || maximized ? undefined : 'move'}
      onDoubleClick={event => { if (!detached && !(event.target as Element).closest('button, .tool-tab, input')) command({ kind: 'maximize' }); }}>
      <ToolTabList tabs={filteredTabs} active={active} visible={shown} editingId={editingTabId}
        showOriginBadges={showOriginBadges} currentCwd={context.cwd}
        onClose={id => command({ kind: 'close', id })}
        onMenu={(tabId, anchor) => setMenu({ kind: 'tabs', tabId, anchor })}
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
        onOpen={anchor => setMenu({ kind: 'tabs', tabId: active, anchor })} onClose={() => setMenu(null)} />}
      {tabs.length > 0 && <button type="button" className="icon-button" title="新建工具标签页" aria-label="新建工具标签页" aria-haspopup="menu"
        aria-expanded={menu?.kind === 'add'} aria-controls={menu?.kind === 'add' ? menuId : undefined}
        onClick={event => setMenu(menu?.kind === 'add' ? null : { kind: 'add', anchor: event.currentTarget })}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setMenu({ kind: 'add', anchor: event.currentTarget }); } }}><Plus/></button>}
      {shown && menu && <ActionMenu id={menuId} className={menu.kind === 'tabs' ? 'tool-tabs-menu tab-close-menu' : 'tool-tabs-menu'} placement="below" anchor={menu.anchor}
        label={menu.kind === 'add' ? '新建工具标签页' : '标签页操作'} onClose={() => setMenu(null)} items={menu.kind === 'tabs' ? tabActions : active ? [...tools, {
          id: 'start', label: '打开起始页', icon: House, dividerBefore: true,
          run: () => { if (active) returnTab.current = active; command({ kind: 'start' }); },
        }] : tools} />}
      <div className="tool-window-controls">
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
