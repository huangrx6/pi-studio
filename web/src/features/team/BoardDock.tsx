import type { ReactNode, Ref } from 'react';
import {
  TeamRichComposer,
  type TeamComposerSubmitPayload,
  type TeamRichComposerHandle,
} from './TeamRichComposer';

export type BoardDockProps = {
  scope?: string;
  cwd?: string;
  context?: ReactNode;
  input?: Ref<TeamRichComposerHandle>;
  draft: string;
  onDraft: (text: string) => void;
  busy: boolean;
  ready?: boolean;
  running?: boolean;
  runningCount?: number;
  runningLabel?: string;
  onStop?: () => Promise<void> | void;
  onSend: (payload: TeamComposerSubmitPayload) => Promise<boolean>;
  rightTools?: ReactNode;
  children?: ReactNode;
};

export function BoardDock({
  scope = 'board',
  cwd,
  input,
  draft,
  onDraft,
  busy,
  ready = true,
  running = false,
  runningCount = 0,
  runningLabel,
  onStop,
  onSend,
  rightTools,
  children,
  context,
}: BoardDockProps) {
  const collapsedPlaceholder = running
    ? (runningCount > 1
      ? `${runningCount} 个分支正在生成 · 点击切换分支继续提问…`
      : '当前分支生成中 · 点击聚焦或切换分支继续提问…')
    : '补充要求或继续提问…';

  const expandedPlaceholder = running
    ? '补充要求，或在上方选择其他分支 / 纯净提问并行继续（@ 文件 · $ 技能/MCP/插件）…'
    : '补充要求或继续提问（@ 文件 · $ 技能/MCP/插件 · Shift + Enter 换行）';

  return (
    <TeamRichComposer
      ref={input}
      scope={scope}
      cwd={cwd}
      value={draft}
      onChange={onDraft}
      placeholder={expandedPlaceholder}
      collapsedPlaceholder={collapsedPlaceholder}
      ariaLabel="画板追问与指令"
      disabled={busy}
      canSubmit={ready}
      submitting={busy}
      running={running}
      runningCount={runningCount}
      runningLabel={runningLabel}
      collapsible
      showDictation
      variant="board"
      header={context}
      tools={children}
      footerExtra={rightTools}
      onStop={onStop}
      onSubmit={onSend}
    />
  );
}
