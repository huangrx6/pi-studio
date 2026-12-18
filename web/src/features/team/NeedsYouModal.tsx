import { LoadingState } from '../../shared/ui/LoadingState';
import { summarizeBoardError } from './thread-error';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight, ArrowUpRight, Check, ChevronRight, Folder, Inbox, Maximize2, RefreshCw, X,
} from 'lucide-react';
import type { TeamAttentionNeedsYouItem, TeamAttentionSnapshot, TeamDecisionOptionDiagram, TeamPlanNode } from '../../types/team';
import { Markdown } from '../../shared/markdown/Markdown';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { errorText } from '../../shared/lib/error-text';
import { attentionChoices, attentionLabels, submitAttentionChoice, type AttentionChoice } from './attention-actions';
import './styles/needs-you-modal.css';

type NeedsYouModalProps = {
  onClose: () => void;
  onOpenBoard: (cwd: string, threadId: string, tab?: 'board' | 'chat' | 'diff') => void;
  onChanged: () => void;
};

const COMPACT_OPTION_LIMIT = 3;

function workspaceLabel(cwd: string): string {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

function kindTone(kind: TeamAttentionNeedsYouItem['kind']): 'error' | 'warning' | 'accent' {
  if (kind === 'failed') return 'error';
  if (kind === 'plan_proposal') return 'accent';
  return 'warning';
}

function permissionSummary(item: TeamAttentionNeedsYouItem): string {
  if (item.kind !== 'permission_request') return '';
  return [item.payload.toolName, item.payload.command, item.payload.path]
    .filter(v => typeof v === 'string' && v)
    .join(' ');
}

function planNodesOf(item: TeamAttentionNeedsYouItem): TeamPlanNode[] {
  if (item.kind !== 'plan_proposal' || !Array.isArray(item.payload?.nodes)) return [];
  return item.payload.nodes as TeamPlanNode[];
}

function AttentionDetailDialog({
  item,
  selected,
  disabled,
  diagrams,
  failedDiagrams,
  onReloadDiagrams,
  onChoose,
  onSubmitNow,
  onOpen,
  onClose,
}: {
  item: TeamAttentionNeedsYouItem;
  selected?: AttentionChoice;
  disabled: boolean;
  diagrams: TeamDecisionOptionDiagram[];
  failedDiagrams: boolean;
  onReloadDiagrams: () => void;
  onChoose: (choice?: AttentionChoice) => void;
  onSubmitNow: (choice: AttentionChoice) => Promise<void>;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const choices = attentionChoices(item);
  const presetLabels = new Set(choices.map(c => c.label));
  const initialCustom = selected?.kind === 'reply' && !presetLabels.has(selected.label) ? selected.label : '';
  const [customReply, setCustomReply] = useState(initialCustom);
  const [showRawError, setShowRawError] = useState(false);

  const tone = kindTone(item.kind);
  const projectName = workspaceLabel(item.workspace);
  const permissions = permissionSummary(item);
  const plan = item.kind === 'plan_proposal';
  const planNodes = planNodesOf(item);
  const summarizedError = item.kind === 'failed' ? summarizeBoardError(item.content) : '';
  const hasDistinctRawError = item.kind === 'failed' && Boolean(item.content.trim()) && item.content.trim() !== summarizedError.trim();

  const trimmedCustom = customReply.trim();
  const effectiveChoice: AttentionChoice | undefined = item.kind === 'escalation' && trimmedCustom
    ? { kind: 'reply', label: trimmedCustom }
    : selected;

  return createPortal(
    <dialog
      ref={dialogRef}
      className="board-modal needs-you-detail-modal"
      aria-label={item.threadTitle}
      onKeyDown={onKeyDown}
      onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget && !disabled) onClose(); }}
      onCancel={e => { e.preventDefault(); if (!disabled) onClose(); }}
    >
      <div className="needs-you-detail-shell">
        <header className="needs-you-detail-header">
          <div className="needs-you-detail-head-main">
            <div className="needs-you-detail-badges">
              <span className="needs-you-kind" data-tone={tone}>{attentionLabels[item.kind]}</span>
              <span className="needs-you-seq">#{item.threadSeqNo}</span>
              <span className="needs-you-workspace" title={item.workspace}>
                <Folder size={12} aria-hidden="true" />
                <span>{projectName}</span>
              </span>
            </div>
            <h3 className="needs-you-detail-title">{item.threadTitle}</h3>
          </div>
          <button type="button" className="needs-you-detail-close" aria-label="关闭" disabled={disabled} onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="needs-you-detail-body">
          <section className="needs-you-detail-content">
            {item.kind === 'failed' ? (
              <>
                <p className="needs-you-detail-summary">{summarizedError}</p>
                {hasDistinctRawError && (
                  <div className="needs-you-detail-raw">
                    <button type="button" className="needs-you-open-btn" onClick={() => setShowRawError(v => !v)}>
                      {showRawError ? '收起原始错误信息' : '查看完整原始错误'}
                    </button>
                    {showRawError && <pre className="needs-you-code">{item.content}</pre>}
                  </div>
                )}
              </>
            ) : (
              <div className="needs-you-detail-markdown">
                <Markdown codeChrome>{item.content}</Markdown>
              </div>
            )}
            {item.kind === 'permission_request' && item.payload.canAllowOnce === false && (
              <p className="needs-you-note">此引擎不支持单次授权，请在引擎中确认。</p>
            )}
            {permissions && <pre className="needs-you-code">{permissions}</pre>}
          </section>

          {plan && planNodes.length > 0 && (
            <section className="needs-you-detail-plan">
              <span className="needs-you-detail-label">待审步骤 · 共 {planNodes.length} 步</span>
              <ol className="needs-you-plan-list">
                {planNodes.map((node, index) => (
                  <li key={node.key || index}>
                    <strong>{node.title}</strong>
                    {node.description && <p>{node.description}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}

          {!plan && choices.length > 0 && (
            <section className="needs-you-detail-choices">
              <div className="needs-you-detail-choices-head">
                <span className="needs-you-detail-label">可选方案 · 共 {choices.length} 项</span>
                {failedDiagrams && (
                  <button type="button" className="needs-you-open-btn" onClick={onReloadDiagrams}>
                    <RefreshCw size={12} /><span>重新加载示意图</span>
                  </button>
                )}
              </div>
              <div className="needs-you-detail-options" role="group" aria-label={attentionLabels[item.kind]}>
                {choices.map(choice => {
                  const active = !trimmedCustom && selected?.label === choice.label;
                  const diagram = diagrams.find(d => d.option === choice.label);
                  return (
                    <button
                      key={choice.label}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      className="needs-you-option-card is-detail"
                      onClick={() => {
                        setCustomReply('');
                        onChoose(active ? undefined : choice);
                      }}
                    >
                      <span className="needs-you-option-main">
                        <i className="needs-you-check-dot" aria-hidden="true">{active && <Check size={11} />}</i>
                        <span>{choice.label}</span>
                      </span>
                      {diagram && (
                        <small>
                          {diagram.nodes.map((node, i) => (
                            <span key={node.id}>{i > 0 && <ArrowRight size={11} />}{node.label}</span>
                          ))}
                        </small>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {item.kind === 'escalation' && (
            <section className="needs-you-detail-custom">
              <label className="needs-you-detail-label" htmlFor={`ny-custom-${item.id}`}>或直接输入自定义回复</label>
              <textarea
                id={`ny-custom-${item.id}`}
                className="needs-you-detail-textarea"
                rows={2}
                disabled={disabled}
                placeholder="输入你的决定或补充要求，确认后立即继续执行…"
                value={customReply}
                onChange={e => {
                  const next = e.target.value;
                  setCustomReply(next);
                  if (next.trim()) onChoose({ kind: 'reply', label: next.trim() });
                  else if (selected?.kind === 'reply' && !presetLabels.has(selected.label)) onChoose(undefined);
                }}
              />
            </section>
          )}
        </div>

        <footer className="needs-you-detail-footer">
          <button
            type="button"
            className="needs-you-open-btn"
            disabled={disabled}
            onClick={() => { onClose(); onOpen(); }}
          >
            <span>{plan ? '在画板中审阅并批准' : '打开画板'}</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <div className="needs-you-footer-actions">
            <button type="button" className="spatial-secondary-btn" disabled={disabled} onClick={onClose}>
              {effectiveChoice ? '仅保存选择' : '关闭'}
            </button>
            {!plan && (
              <button
                type="button"
                className="spatial-primary-btn"
                disabled={disabled || !effectiveChoice}
                onClick={() => { if (effectiveChoice) void onSubmitNow(effectiveChoice); }}
              >
                {disabled ? '提交中…' : '确认执行'}
              </button>
            )}
          </div>
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}

function DecisionItem({
  item,
  selected,
  disabled,
  onChoose,
  onOpen,
  onInspect,
  diagrams,
  failed,
  onReloadDiagrams,
}: {
  item: TeamAttentionNeedsYouItem;
  selected?: AttentionChoice;
  disabled: boolean;
  onChoose: (option?: AttentionChoice) => void;
  onOpen: () => void;
  onInspect: () => void;
  diagrams: TeamDecisionOptionDiagram[];
  failed: boolean;
  onReloadDiagrams: () => void;
}) {
  const permissions = permissionSummary(item);
  const plan = item.kind === 'plan_proposal';
  const planNodes = planNodesOf(item);
  const choices = attentionChoices(item);
  const tone = kindTone(item.kind);
  const projectName = workspaceLabel(item.workspace);
  const visibleChoices = choices.slice(0, COMPACT_OPTION_LIMIT);
  const hiddenCount = Math.max(0, choices.length - visibleChoices.length);
  const selectedIsHidden = Boolean(
    selected && !visibleChoices.some(c => c.label === selected.label),
  );
  const displayChoices = selectedIsHidden && selected
    ? [...visibleChoices.slice(0, COMPACT_OPTION_LIMIT - 1), selected]
    : visibleChoices;

  return <article className="needs-you-item" data-tone={tone} data-selected={Boolean(selected) || undefined}>
    <div className="needs-you-item-top">
      <span className="needs-you-kind" data-tone={tone}>{attentionLabels[item.kind]}</span>
      <span className="needs-you-workspace" title={item.workspace}>
        <Folder size={12} aria-hidden="true" />
        <span>{projectName}</span>
      </span>
      <div className="needs-you-item-top-actions">
        <button
          type="button"
          className="needs-you-open-btn"
          disabled={disabled}
          title="在大弹框中查看完整内容与全部选项"
          onClick={onInspect}
        >
          <Maximize2 size={12} aria-hidden="true" />
          <span>详情</span>
        </button>
        <button type="button" className="needs-you-open-btn" disabled={disabled} onClick={onOpen}>
          <span>{plan ? '审阅计划' : '打开画板'}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </div>
    </div>

    <button type="button" className="needs-you-item-preview" disabled={disabled} onClick={onInspect} title="点击查看完整详情">
      <div className="needs-you-item-title">
        <span className="needs-you-seq">#{item.threadSeqNo}</span>
        <strong title={item.threadTitle}>{item.threadTitle}</strong>
      </div>
      <p className="needs-you-copy">{item.kind === 'failed' ? summarizeBoardError(item.content) : item.content}</p>
    </button>

    {item.kind === 'permission_request' && item.payload.canAllowOnce === false && (
      <p className="needs-you-note">此引擎不支持单次授权，请在引擎中确认。</p>
    )}
    {permissions && <pre className="needs-you-code is-clamped">{permissions}</pre>}
    {plan && planNodes.length > 0 && (
      <button type="button" className="needs-you-more-btn" disabled={disabled} onClick={onInspect}>
        <span>包含 {planNodes.length} 个计划步骤 · 查看详情</span>
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    )}

    {!plan && (
      <div className={`needs-you-options-grid${displayChoices.length === 1 && hiddenCount === 0 ? ' is-single' : ''}`} role="group" aria-label={attentionLabels[item.kind]}>
        {displayChoices.map(choice => {
          const active = selected?.label === choice.label;
          const diagram = diagrams.find(d => d.option === choice.label);
          return <button key={choice.label} type="button" disabled={disabled} aria-pressed={active}
            className="needs-you-option-card" onClick={() => onChoose(active ? undefined : choice)}>
            <span className="needs-you-option-main">
              <i className="needs-you-check-dot" aria-hidden="true">{active && <Check size={11} />}</i>
              <span>{choice.label}</span>
            </span>
            {diagram && <small>{diagram.nodes.map((node, i) => <span key={node.id}>
              {i > 0 && <ArrowRight size={11} />}{node.label}</span>)}</small>}
          </button>;
        })}
      </div>
    )}

    {!plan && hiddenCount > 0 && (
      <button type="button" className="needs-you-more-btn" disabled={disabled} onClick={onInspect}>
        <span>还有 {hiddenCount} 个选项 · 查看全部 {choices.length} 项</span>
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    )}

    {failed && <button type="button" className="needs-you-open-btn" onClick={onReloadDiagrams}>
      <RefreshCw size={13} />重新加载示意图
    </button>}
  </article>;
}

function DecisionItemContainer(props: Omit<Parameters<typeof DecisionItem>[0], 'diagrams' | 'failed' | 'onReloadDiagrams'> & {
  inspected: boolean;
  onCloseInspect: () => void;
  onSubmitSingle: (choice: AttentionChoice) => Promise<void>;
}) {
  const { item, inspected, onCloseInspect, onSubmitSingle } = props;
  const [diagrams, setDiagrams] = useState<TeamDecisionOptionDiagram[]>([]);
  const [failed, setFailed] = useState(false);
  const [seed, setSeed] = useState(0);

  useEffect(() => {
    if (item.kind !== 'escalation') return;
    let current = true;
    setFailed(false);
    void window.piApi.teamDrawDecisionMicroDiagrams({
      question: item.content || item.threadTitle,
      options: attentionChoices(item).map(o => o.label),
      seed,
    }).then(res => { if (current) setDiagrams(res.diagrams); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [item, seed]);

  return <>
    <DecisionItem
      {...props}
      diagrams={diagrams}
      failed={failed}
      onReloadDiagrams={() => setSeed(v => v + 1)}
    />
    {inspected && (
      <AttentionDetailDialog
        item={item}
        selected={props.selected}
        disabled={props.disabled}
        diagrams={diagrams}
        failedDiagrams={failed}
        onReloadDiagrams={() => setSeed(v => v + 1)}
        onChoose={props.onChoose}
        onSubmitNow={onSubmitSingle}
        onOpen={props.onOpen}
        onClose={onCloseInspect}
      />
    )}
  </>;
}

export function NeedsYouModal({ onClose, onOpenBoard, onChanged }: NeedsYouModalProps) {
  const [snapshot, setSnapshot] = useState<TeamAttentionSnapshot | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [choices, setChoices] = useState<Record<string, AttentionChoice | undefined>>({});
  const [inspectedId, setInspectedId] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError('');
    void window.piApi.teamAttention().then(next => { if (current) setSnapshot(next); })
      .catch(cause => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [retry]);

  const permission = useActionConfirmation();
  const decisions = snapshot?.needsYou || [];
  const ready = snapshot?.readyForReview || [];
  const chosen = decisions.filter(item => choices[item.id]);

  const executeItems = async (targets: Array<{ item: TeamAttentionNeedsYouItem; choice: AttentionChoice }>) => {
    if (!targets.length || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      for (const { item, choice } of targets) {
        if (choice.kind !== 'permission' || choice.decision === 'deny') continue;
        const target = permissionSummary(item);
        if (!await permission.confirm({
          title: `授权给「${item.threadTitle}」？`,
          description: [item.content, target, `授权范围为「${choice.label}」`].filter(Boolean).join('\n'),
          kind: 'risk', confirmLabel: choice.label, cancelLabel: '返回待处理',
        })) return;
      }
      const latest = await window.piApi.teamAttention();
      for (const { item, choice } of targets) {
        const valid = latest.needsYou.some(next => next.id === item.id && next.kind === item.kind
          && next.createdAt === item.createdAt && next.content === item.content && next.threadId === item.threadId
          && JSON.stringify(next.payload) === JSON.stringify(item.payload));
        if (!valid) {
          setSnapshot(latest);
          setChoices({});
          setInspectedId(null);
          setError('待处理事项已更新，请重新确认。');
          return;
        }
        await submitAttentionChoice(item, choice);
        setChoices(prev => ({ ...prev, [item.id]: undefined }));
        setSnapshot(prev => prev && ({ ...prev, needsYou: prev.needsYou.filter(t => t.id !== item.id) }));
        if (inspectedId === item.id) setInspectedId(null);
      }
      const next = await window.piApi.teamAttention();
      if (next.needsYou.length || next.readyForReview.length) setSnapshot(next);
      else onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSubmitting(false);
      onChanged();
    }
  };

  const submit = () => executeItems(chosen.map(item => ({ item, choice: choices[item.id]! })));

  return <SideDrawer layout="list" label="待处理事项" icon={Inbox} className="needs-you-dialog" beforeClose={() => !submitting} onClose={onClose}>
    <div className="needs-you-inner">
      <div className="needs-you-body">
        {!snapshot && !error && <div className="needs-you-empty"><LoadingState variant="section">正在读取待处理事项…</LoadingState></div>}
        {snapshot && !decisions.length && !ready.length && (
          <div className="needs-you-empty" role="status">
            <span className="needs-you-empty-icon" aria-hidden="true"><Inbox size={20} /></span>
            <strong>暂无待处理事项</strong>
            <p>所有画板与任务均处于正常状态。</p>
          </div>
        )}
        {decisions.length > 0 && <div className="needs-you-decisions">
          {decisions.map(item => (
            <DecisionItemContainer
              key={item.id}
              item={item}
              disabled={submitting}
              selected={choices[item.id]}
              inspected={inspectedId === item.id}
              onInspect={() => setInspectedId(item.id)}
              onCloseInspect={() => setInspectedId(null)}
              onChoose={choice => setChoices(prev => ({ ...prev, [item.id]: choice }))}
              onSubmitSingle={choice => executeItems([{ item, choice }])}
              onOpen={() => { onOpenBoard(item.workspace, item.threadId, item.kind === 'plan_proposal' ? 'board' : 'chat'); }}
            />
          ))}
        </div>}
        {ready.length > 0 && <section className="needs-you-ready-group">
          <h3 className="needs-you-group-title">待审阅 · {ready.length}</h3>
          {ready.map(item => <button key={item.threadId} type="button" className="needs-you-ready" disabled={submitting}
            onClick={() => { onOpenBoard(item.workspace, item.threadId, 'diff'); }}>
            <span className="needs-you-seq">#{item.seqNo}</span>
            <strong title={item.title}>{item.title}</strong>
            <span className="needs-you-ready-stat">
              <span>{item.changedFiles} 文件</span>
              <span className="spatial-diff-add">+{item.addedLines}</span>
              <span className="spatial-diff-del">−{item.removedLines}</span>
            </span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>)}
        </section>}
      </div>
      {error && <div role="alert" className="needs-you-error">
        <span>{error}</span>
        <button type="button" className="needs-you-open-btn" onClick={() => { setChoices({}); setRetry(value => value + 1); }}>重新加载</button>
      </div>}
      {decisions.some(item => item.kind !== 'plan_proposal') && <footer className="needs-you-footer">
        <span className="needs-you-footer-hint">{chosen.length ? `已选 ${chosen.length} 项` : '点击选项或查看详情'}</span>
        <div className="needs-you-footer-actions">
          <button type="button" className="spatial-secondary-btn" disabled={submitting} onClick={onClose}>稍后</button>
          <button type="button" className="spatial-primary-btn" disabled={submitting || !chosen.length} onClick={() => void submit()}>
            {submitting ? '提交中…' : '确认执行'}
          </button>
        </div>
      </footer>}
    </div>
    {permission.dialog}
  </SideDrawer>;
}
