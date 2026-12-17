import type { AgentTabStateProjection, AgentTabStatusKind, ToolTab } from '../../types/tool-window';

export const TOOL_SIDEBAR_PINNED_STORAGE_KEY = 'studio.tool-window.sidebar.pinned';

export type SidebarAiTone = 'running' | 'needs_you' | 'error' | 'paused' | 'done' | 'interrupted';

export type SidebarAiStatus = {
  tone: SidebarAiTone;
  text: string;
  tabId: string;
  canResume: boolean;
  count: number;
};

export type SidebarEntry =
  | {
      kind: 'browser-group';
      id: string;
      tabs: ToolTab[];
      targetTab: ToolTab;
      active: boolean;
      hasAgentTabs: boolean;
      label: string;
      aiStatus?: SidebarAiStatus;
    }
  | {
      kind: 'tab';
      id: string;
      tab: ToolTab;
      active: boolean;
    };

export type SidebarPartition = {
  entries: SidebarEntry[];
  browserTabs: ToolTab[];
  activeBrowserTab?: ToolTab;
  isBrowserActive: boolean;
};

const AI_STATE_PRIORITY: Record<SidebarAiTone, number> = {
  error: 6,
  needs_you: 5,
  running: 4,
  paused: 3,
  done: 2,
  interrupted: 1,
};

export function loadSidebarPinned(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): boolean {
  try {
    const raw = storage?.getItem(TOOL_SIDEBAR_PINNED_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveSidebarPinned(pinned: boolean, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  try {
    storage?.setItem(TOOL_SIDEBAR_PINNED_STORAGE_KEY, String(pinned));
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

export function compactAgentStatusLabel(status?: AgentTabStateProjection, interrupted = false): { tone: SidebarAiTone; text: string } | undefined {
  if (status && status.state !== 'idle') {
    const state: Exclude<AgentTabStatusKind, 'idle'> = status.state;
    if (state === 'paused') return { tone: 'paused', text: '已接管此页' };
    if (state === 'needs_you') return { tone: 'needs_you', text: (status.needsYou || status.label || '需要你处理').trim() };
    if (state === 'error') return { tone: 'error', text: (status.error || status.label || '任务出错').trim() };
    if (state === 'done') return { tone: 'done', text: status.label ? `已完成 · ${status.label.trim()}` : 'AI 已完成' };
    const rawLabel = (status.label || '').trim();
    if (rawLabel) return { tone: 'running', text: rawLabel };
    if (status.step > 0 && status.total > 0) return { tone: 'running', text: `第 ${status.step}/${status.total} 步` };
    return { tone: 'running', text: 'AI 运行中' };
  }
  if (interrupted) return { tone: 'interrupted', text: '上次中断' };
  return undefined;
}

function summarizeBrowserAiStatus(
  browserTabs: ToolTab[],
  activeId: string,
  agentTabStates?: Record<string, AgentTabStateProjection>,
): SidebarAiStatus | undefined {
  const agentTabs = browserTabs.filter(tab => Boolean(tab.agentOwnerKey));
  if (agentTabs.length === 0) return undefined;

  const candidates: Array<{ tab: ToolTab; tone: SidebarAiTone; text: string; priority: number }> = [];
  for (const tab of agentTabs) {
    const compact = compactAgentStatusLabel(agentTabStates?.[tab.id], Boolean(tab.interrupted));
    if (!compact) continue;
    candidates.push({
      tab,
      tone: compact.tone,
      text: compact.text,
      priority: AI_STATE_PRIORITY[compact.tone],
    });
  }
  if (candidates.length === 0) return undefined;

  // Prefer the currently active AI tab if it has a non-idle state; otherwise highest priority.
  const activeCandidate = candidates.find(item => item.tab.id === activeId);
  const runningCount = candidates.filter(item => item.tone === 'running').length;
  const needsCount = candidates.filter(item => item.tone === 'needs_you').length;
  const errorCount = candidates.filter(item => item.tone === 'error').length;

  if (activeCandidate) {
    return {
      tone: activeCandidate.tone,
      text: activeCandidate.text,
      tabId: activeCandidate.tab.id,
      canResume: activeCandidate.tone === 'paused',
      count: candidates.length,
    };
  }

  candidates.sort((a, b) => b.priority - a.priority);
  const top = candidates[0];
  let text = top.text;
  if (candidates.length > 1) {
    if (errorCount > 1) text = `${errorCount} 个任务出错`;
    else if (needsCount > 1) text = `${needsCount} 个需要处理`;
    else if (runningCount > 1 && top.tone === 'running') text = `${runningCount} 个运行中 · ${top.text}`;
  }
  return {
    tone: top.tone,
    text,
    tabId: top.tab.id,
    canResume: top.tone === 'paused',
    count: candidates.length,
  };
}

export function resolveBrowserGroupTarget(
  browserTabs: ToolTab[],
  activeId: string,
  lastBrowserTabId?: string,
  agentTabStates?: Record<string, AgentTabStateProjection>,
): ToolTab {
  const current = browserTabs.find(tab => tab.id === activeId);
  if (current) return current;
  if (lastBrowserTabId) {
    const remembered = browserTabs.find(tab => tab.id === lastBrowserTabId);
    if (remembered) return remembered;
  }
  let bestTab: ToolTab | undefined;
  let bestPriority = 0;
  for (const tab of browserTabs) {
    const st = tab.agentOwnerKey ? agentTabStates?.[tab.id]?.state : undefined;
    if (st !== 'error' && st !== 'needs_you' && st !== 'running') continue;
    const priority = AI_STATE_PRIORITY[st];
    if (priority > bestPriority) {
      bestPriority = priority;
      bestTab = tab;
    }
  }
  return bestTab || browserTabs[0];
}

export function partitionSidebarItems(
  tabs: ToolTab[],
  activeId: string,
  lastBrowserTabId?: string,
  agentTabStates?: Record<string, AgentTabStateProjection>,
): SidebarPartition {
  const browserTabs = tabs.filter(tab => tab.kind === 'browser');
  const activeBrowserTab = browserTabs.find(tab => tab.id === activeId);
  const isBrowserActive = Boolean(activeBrowserTab);
  const entries: SidebarEntry[] = [];
  let browserInserted = false;

  for (const tab of tabs) {
    if (tab.kind === 'browser') {
      if (browserInserted) continue;
      browserInserted = true;
      const agentTabs = browserTabs.filter(item => Boolean(item.agentOwnerKey));
      const aiStatus = summarizeBrowserAiStatus(browserTabs, activeId, agentTabStates);
      const targetTab = resolveBrowserGroupTarget(browserTabs, activeId, lastBrowserTabId, agentTabStates);
      const showAiLabel = Boolean(
        activeBrowserTab?.agentOwnerKey
        || (agentTabs.length > 0 && agentTabs.length === browserTabs.length)
        || (aiStatus && (aiStatus.tone === 'running' || aiStatus.tone === 'needs_you' || aiStatus.tone === 'error' || aiStatus.tone === 'paused')),
      );
      entries.push({
        kind: 'browser-group',
        id: 'sidebar:browser',
        tabs: browserTabs,
        targetTab,
        active: isBrowserActive,
        hasAgentTabs: agentTabs.length > 0,
        label: showAiLabel ? 'AI 浏览器' : '浏览器',
        aiStatus,
      });
      continue;
    }
    entries.push({
      kind: 'tab',
      id: tab.id,
      tab,
      active: tab.id === activeId,
    });
  }

  return {
    entries,
    browserTabs,
    activeBrowserTab,
    isBrowserActive,
  };
}
