import { useEffect, useMemo, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ComposerCommand } from '../../types/chat-types';
import type { PiSessionSummary, PiWorkspace } from '../layout/app-types';
import type { SidebarAction } from '../sidebar/SidebarActions';
import type { Preferences } from '../../shared/lib/preferences';
import {
  conversationActions,
  type ConversationAction,
} from '../../features/conversation/actions/conversation-actions';
import { matchesShortcut, normalizeShortcuts, isTextEntry } from '../../shared/lib/shortcuts.ts';

type Setter<T> = Dispatch<SetStateAction<T>>;

type AppCommandPaletteDependencies = {
  preferences: Preferences;
  visibleWorkspaces: PiWorkspace[];
  session?: { id: string } | null;
  workspace: string;
  settingsOpen: boolean;
  filesOpen: boolean;
  turnActive: boolean;
  compactionActive: boolean;
  stateLoading: boolean;
  sessionLoading: boolean;
  messageCount: number;
  subagentCount: number;
  extensionCount: number;
  prompt: string;
  conversationNavigationRef: MutableRefObject<{
    open: (item: PiSessionSummary, reportError?: boolean) => Promise<boolean>;
    start: () => Promise<void>;
  }>;
  setComposerMenu: (value: null) => void;
  setSidebarCollapsed: Setter<boolean>;
  openSettings: () => Promise<void>;
  closePanel: () => void;
  openPanel: () => void;
  toggleToolWindow: () => void;
  toggleToolWindowMaximize: () => void;
  openBrowserTab: () => void;
  openTerminalTab: () => void;
  stopFocusedGeneration: () => void;
  focusConversation: () => void;
  openAgentOverview: () => void;
  openExtensions: () => void;
  openProgress: () => void;
  openRequestEvents: () => void;
  openGit: () => void;
  openTemporaryChat: () => void;
  openFilesTab: () => void;
  sendPromptFromExtension: (prompt: string, submit: boolean) => void;
  executeExtensionCommand: (commandId: string, input?: string) => Promise<boolean>;
  sidebarAction: (
    kind: 'workspace' | 'session',
    id: string,
    action: SidebarAction,
    name?: string,
    options?: { preserveCurrentView?: boolean; notify?: boolean },
  ) => Promise<unknown>;
  openSettingsPage: (page: 'models' | 'mcp' | 'speech') => Promise<void>;
};

export function useAppCommandPalette({
  preferences,
  visibleWorkspaces,
  session,
  workspace,
  settingsOpen,
  filesOpen,
  turnActive,
  compactionActive,
  stateLoading,
  sessionLoading,
  messageCount,
  subagentCount,
  extensionCount,
  prompt,
  conversationNavigationRef,
  setComposerMenu,
  setSidebarCollapsed,
  openSettings,
  closePanel,
  openPanel,
  toggleToolWindow,
  toggleToolWindowMaximize,
  openBrowserTab,
  openTerminalTab,
  stopFocusedGeneration,
  focusConversation,
  openAgentOverview,
  openExtensions,
  openProgress,
  openRequestEvents,
  openGit,
  openTemporaryChat,
  openFilesTab,
  sendPromptFromExtension,
  executeExtensionCommand,
  sidebarAction,
  openSettingsPage,
}: AppCommandPaletteDependencies) {
  const [actionPaletteOpen, setActionPaletteOpen] = useState(false);
  const [actionCommands, setActionCommands] = useState<ComposerCommand[]>([]);
  const [actionResourcesLoading, setActionResourcesLoading] = useState(false);
  const [actionResourcesError, setActionResourcesError] = useState('');

  const shortcuts = useMemo<Record<string, string>>(
    () => normalizeShortcuts(preferences.shortcuts) as Record<string, string>,
    [preferences.shortcuts],
  );
  const shortcutSessions = useMemo(
    () => visibleWorkspaces.flatMap((item) => item.sessions),
    [visibleWorkspaces],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
      if (document.querySelector('dialog[open]')) return;
      const run = (id: string) => {
        event.preventDefault();
        setComposerMenu(null);
        switch (id) {
          case 'palette':
            setActionPaletteOpen(true);
            return;
          case 'settings':
            void openSettings();
            return;
          case 'toggleSidebar':
            setSidebarCollapsed((value) => !value);
            return;
          case 'togglePanel':
            if (filesOpen) closePanel(); else openPanel();
            return;
          case 'newChat':
            void conversationNavigationRef.current.start();
            return;
          case 'toggleToolWindow':
            toggleToolWindow();
            return;
          case 'toggleToolWindowMaximize':
            toggleToolWindowMaximize();
            return;
          case 'openBrowser':
            openBrowserTab();
            return;
          case 'openTerminal':
          case 'newToolTerminal':
            openTerminalTab();
            return;
          case 'stopGeneration':
            stopFocusedGeneration();
            return;
          case 'nextSession':
          case 'prevSession': {
            const index = shortcutSessions.findIndex((entry) => entry.id === session?.id);
            const delta = id === 'nextSession' ? 1 : -1;
            const target = shortcutSessions[index < 0
              ? (delta > 0 ? 0 : shortcutSessions.length - 1)
              : (index + delta + shortcutSessions.length) % shortcutSessions.length];
            if (target) void conversationNavigationRef.current.open(target);
            return;
          }
          default:
        }
      };
      for (const id of Object.keys(shortcuts)) {
        if (settingsOpen && id !== 'settings' && id !== 'toggleSidebar') continue;
        if (matchesShortcut(event, shortcuts[id])) {
          // Bare typing never matches (bindings require a modifier), so only
          // text-entry shortcuts such as Mod+K need the guard.
          if (isTextEntry(event.target) && !event.metaKey && !event.ctrlKey) return;
          run(id);
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts, settingsOpen, filesOpen, closePanel, openPanel, toggleToolWindow, toggleToolWindowMaximize, openBrowserTab, openTerminalTab, stopFocusedGeneration, shortcutSessions, session?.id]);

  useEffect(() => { setActionPaletteOpen(false); }, [session?.id, workspace, settingsOpen]);

  useEffect(() => {
    if (!actionPaletteOpen) return;
    let disposed = false;
    setActionCommands([]);
    setActionResourcesError('');
    setActionResourcesLoading(true);
    void window.piApi.composerResources({ sessionId: session?.id, cwd: workspace })
      .then(resources => { if (!disposed) setActionCommands(resources.commands); })
      .catch(() => { if (!disposed) setActionResourcesError('扩展动作暂时不可用，重新打开可重试'); })
      .finally(() => { if (!disposed) setActionResourcesLoading(false); });
    return () => { disposed = true; };
  }, [actionPaletteOpen, session?.id, workspace]);

  const availableConversationActions = conversationActions({
    sessionId: session?.id,
    workspace,
    running: turnActive || compactionActive,
    loading: stateLoading || sessionLoading,
    hasMessages: messageCount > 0,
    hasChildren: subagentCount > 0,
    hasExtensions: extensionCount > 0,
  }, actionCommands);

  async function executeConversationAction(action: ConversationAction) {
    const current = availableConversationActions.find(item => item.id === action.id);
    if (!current || current.disabledReason) {
      throw new Error(current?.disabledReason || '这个动作已不可用，请重新打开动作面板');
    }
    if (current.command) {
      if (current.command.argumentHint) {
        if (prompt.trim()) throw new Error('输入框里还有草稿，请先发送或清空，再填写扩展命令');
        sendPromptFromExtension(`/${current.command.name} `, false);
        return;
      }
      if (!await executeExtensionCommand(current.command.id, '')) {
        throw new Error('扩展动作未完成，请查看错误提示。');
      }
      return;
    }
    switch (current.id) {
      case 'fork': await sidebarAction('session', session!.id, 'fork'); break;
      case 'goal':
        focusConversation();
        sendPromptFromExtension(prompt.trimStart().startsWith('/goal ') ? prompt : `/goal ${prompt}`, false);
        break;
      case 'subagents': openAgentOverview(); break;
      case 'extensions': openExtensions(); break;
      case 'progress': openProgress(); break;
      case 'request-events': openRequestEvents(); break;
      case 'git': openGit(); break;
      case 'temporary': openTemporaryChat(); break;
      case 'files': openFilesTab(); break;
      case 'models': await openSettingsPage('models'); break;
      case 'mcp': await openSettingsPage('mcp'); break;
      case 'speech-toggle': window.dispatchEvent(new CustomEvent('pi-speech:toggle-dictation')); break;
      case 'speech-settings': await openSettingsPage('speech'); break;
    }
  }

  return {
    actionPaletteOpen,
    setActionPaletteOpen,
    availableConversationActions,
    actionResourcesLoading,
    actionResourcesError,
    executeConversationAction,
  };
}
