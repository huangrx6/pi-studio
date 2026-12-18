import { PathLabel } from '../../shared/files/PathLabel';
import {
  Check,
  ChevronRight,
  Database,
  ChartNoAxesColumn,
  FileCode2,
  GitPullRequest,
  FolderOpen,
  Search,
  FileText,
  GitBranch,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type {
  TeamBlackboardEntry,
  TeamThread,
  TeamThreadDiff,
  WorktreeSetupStatus,
} from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { TeamChangedFileRow } from './TeamChangedFileRow';
import { DISPLAY_STATE_LABEL, formatRelativeTime, workspaceLabel } from './team-display';

export function TeamThreadInspector({
  thread,
  children,
  blackboard,
  diff,
  worktreeSetup,
  onClose,
  onJumpToFile,
  onRefresh,
  onVerify,
  verifying,
}: {
  thread: TeamThread;
  children: TeamThread[];
  blackboard: TeamBlackboardEntry[];
  diff: TeamThreadDiff | null;
  worktreeSetup: WorktreeSetupStatus | null;
  onClose: () => void;
  onJumpToFile: (filePath: string) => void;
  onRefresh: () => Promise<void> | void;
  onVerify: () => Promise<void> | void;
  verifying: boolean;
}) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const files = diff?.files ?? [];
  const filesFirst = !blackboard.length && files.length > 0;
  const term = query.trim().toLowerCase();
  const matching = term ? files.filter(file => file.path.toLowerCase().includes(term)) : files;
  const added = diff?.totalAdded ?? 0;
  const removed = diff?.totalRemoved ?? 0;
  const discard = useActionConfirmation();
  const rootThreadId = thread.parentThreadId || thread.id;
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [savingKey, setSavingKey] = useState('');
  const [rerunningId, setRerunningId] = useState('');
  const [artifactPreview, setArtifactPreview] = useState<{
    ref: string;
    content: string;
    truncated?: boolean;
  } | null>(null);

  async function canLeaveEdit() {
    if (savingKey) return false;
    if (!editingKey) return true;
    const entry = blackboard.find(item => item.key === editingKey);
    if (entry && summaryDraft === (entry.summary || '') && jsonDraft === JSON.stringify(entry.data || {}, null, 2)) return true;
    return discard.confirm({
      title: '放弃黑板条目的修改？', description: `「${editingKey}」的摘要和数据尚未保存。`,
      kind: 'discard', tone: 'danger', confirmLabel: '放弃修改',
    });
  }

  async function startEdit(entry: TeamBlackboardEntry) {
    if (!await canLeaveEdit()) return;
    setEditingKey(entry.key);
    setSummaryDraft(entry.summary || '');
    setJsonDraft(JSON.stringify(entry.data || {}, null, 2));
  }

  async function saveEdit(entry: TeamBlackboardEntry) {
    let parsedData: Record<string, unknown>;
    try {
      const raw = JSON.parse(jsonDraft || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        toast.error('黑板 data 必须是合法 JSON 对象');
        return;
      }
      parsedData = raw as Record<string, unknown>;
    } catch (cause) {
      toast.error(`JSON 解析失败：${errorText(cause)}`);
      return;
    }
    setSavingKey(entry.key);
    try {
      await window.piApi.teamBlackboardUpsert(rootThreadId, {
        key: entry.key,
        producerThreadId: entry.producerThreadId || thread.id,
        summary: summaryDraft.trim() || entry.summary,
        data: parsedData,
        artifacts: entry.artifacts,
        codeRef: entry.codeRef,
      });
      setEditingKey(null);
      toast.success(`已更新黑板条目「${entry.key}」`);
      await onRefresh();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSavingKey('');
    }
  }

  async function handleRerunWorker(targetThreadId: string, label: string) {
    setRerunningId(targetThreadId);
    try {
      await window.piApi.teamThreadRerunBlackboard(targetThreadId);
      toast.success(`已用最新黑板重跑「${label}」`);
      await onRefresh();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setRerunningId('');
    }
  }

  async function handleOpenArtifact(ref: string) {
    try {
      const res = await window.piApi.teamBlackboardReadArtifact(rootThreadId, ref);
      setArtifactPreview({
        ref,
        content: res.content || '',
        truncated: res.truncated,
      });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleTrustSetup() {
    try {
      await window.piApi.teamTrustWorktreeSetup(thread.workspace, true);
      toast.success('已信任此项目的初始化与验证脚本');
      await onRefresh();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  function findDependentWorkers(key: string): TeamThread[] {
    const candidates = children.length > 0 ? children : [thread];
    return candidates.filter((t) =>
      (t.inputKeys || []).some((inputKey) => inputKey === key || inputKey.startsWith(`${key}.`)),
    );
  }

  return (
    <SideDrawer layout="workspace" label="线程检查器" icon={GitPullRequest} onClose={onClose} beforeClose={() => {
      if (artifactPreview) { setArtifactPreview(null); return false; }
      return canLeaveEdit();
    }}>
      <div className="t2-inspector-scroll" id="thread-inspector" data-files-first={filesFirst || undefined}>
        <header className="t2-insp-identity">
          <div>
            <FolderOpen size={14} aria-hidden="true" />
            <span title={thread.workspace}>{workspaceLabel(thread.workspace)}</span>
            <span className="t2-seq">#{thread.seqNo}</span>
            <span className="t2-thread-status-pill" data-tone={thread.displayState === 'needs_you' ? 'warning' : thread.displayState}>
              <span className="t2-status-pill-dot" />
              {DISPLAY_STATE_LABEL[thread.displayState]}
            </span>
          </div>
          <h2>{thread.title}</h2>
        </header>
        <section className="t2-insp-section t2-insp-board">
          <div className="t2-insp-title">
            <Database size={13} />
            <span>共享黑板与产物</span>
            <span className="t2-count-pill">{blackboard.length}</span>
          </div>

          {blackboard.length === 0 ? (
            <p className="t2-insp-empty">
              子任务提交的结果会显示在这里。
            </p>
          ) : (
            <div className="t2-bb-list">
              {blackboard.map((entry) => {
                const editing = editingKey === entry.key;
                const dependents = findDependentWorkers(entry.key);
                return (
                  <div key={entry.key} className="t2-bb-card">
                    <div className="t2-bb-card-head">
                      <code className="t2-bb-key">{entry.key}</code>
                      <div className="t2-bb-head-actions">
                        <span className="t2-muted">{formatRelativeTime(entry.updatedAt)}</span>
                        {!editing && (
                          <button
                            type="button"
                            className="t2-icon-btn"
                            title="人工修改黑板 JSON"
                            onClick={() => void startEdit(entry)}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {editing ? (
                      <div className="t2-bb-editor">
                        <input
                          className="t2-input t2-input-sm"
                          value={summaryDraft}
                          placeholder="一句话结论摘要"
                          onChange={(e) => setSummaryDraft(e.target.value)}
                        />
                        <textarea
                          className="t2-bb-json-input"
                          rows={7}
                          value={jsonDraft}
                          onChange={(e) => setJsonDraft(e.target.value)}
                        />
                        <div className="t2-bb-editor-actions">
                          <button
                            type="button"
                            className="primary-button t2-btn t2-btn-sm"
                            disabled={savingKey === entry.key}
                            onClick={() => void saveEdit(entry)}
                          >
                            <Check size={12} />
                            <span>保存黑板</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-button t2-btn t2-btn-sm"
                            onClick={async () => { if (await canLeaveEdit()) setEditingKey(null); }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {entry.summary && <p className="t2-bb-summary">{entry.summary}</p>}
                        {entry.codeRef?.branch && (
                          <div className="t2-bb-coderef">
                            <GitBranch size={11} aria-hidden="true" />
                            <PathLabel path={entry.codeRef.branch} />
                            {entry.codeRef.commit && <code>{entry.codeRef.commit.slice(0, 7)}</code>}
                          </div>
                        )}
                        {entry.artifacts && entry.artifacts.length > 0 && (
                          <div className="t2-bb-artifacts">
                            {entry.artifacts.map((art) => (
                              <button
                                key={art.ref}
                                type="button"
                                className="t2-chip"
                                title={art.desc || art.ref}
                                onClick={() => void handleOpenArtifact(art.ref)}
                              >
                                <FileText size={11} />
                                <PathLabel path={art.ref} />
                              </button>
                            ))}
                          </div>
                        )}
                        {entry.data && Object.keys(entry.data).length > 0 && (
                          <details className="t2-bb-data">
                            <summary className="t2-bb-data-toggle">
                              <ChevronRight size={12} className="t2-bb-data-chevron" aria-hidden="true" />
                              <span>结构化数据</span>
                              <span className="t2-bb-data-count">{Object.keys(entry.data).length}</span>
                            </summary>
                            <pre className="t2-bb-json">{JSON.stringify(entry.data, null, 2)}</pre>
                          </details>
                        )}
                        {dependents.length > 0 && (
                          <div className="t2-bb-rerun-pills">
                            {dependents.map((dep) => (
                              <button
                                key={dep.id}
                                type="button"
                                className="t2-bb-rerun-pill"
                                title={`用最新黑板重跑「${dep.title}」`}
                                disabled={rerunningId === dep.id}
                                onClick={() => void handleRerunWorker(dep.id, dep.title)}
                              >
                                <RotateCcw size={11} aria-hidden="true" />
                                <span>{rerunningId === dep.id ? `重跑 ${dep.title}…` : `重跑 ${dep.title}`}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {artifactPreview && (
            <div className="t2-artifact-viewer">
              <div className="t2-artifact-viewer-head">
                <PathLabel path={artifactPreview.ref} />
                <button type="button" className="t2-icon-btn" onClick={() => setArtifactPreview(null)}>
                  <X size={12} />
                </button>
              </div>
              <pre className="t2-artifact-content">{artifactPreview.content}</pre>
              {artifactPreview.truncated && (
                <div className="t2-muted">内容已截断展示</div>
              )}
            </div>
          )}
        </section>

        <div className="t2-insp-rail">
          <section className="t2-insp-section t2-insp-changes">
            <div className="t2-insp-title">
              <FileCode2 size={13} />
              <span>变更文件</span>
              <span className="t2-count-pill" aria-live="polite">{term ? matching.length + ' / ' : ''}{files.length}</span>
              {files.length > 0 && (
                <div className="t2-insp-search">
                  <Search size={14} aria-hidden="true" />
                  <input type="search" value={query} onChange={e => setQuery(e.target.value)}
                    aria-label="筛选变更文件" placeholder="搜索文件或目录" />
                  {query && <button type="button" aria-label="清空筛选" onClick={() => setQuery('')}><X size={13} /></button>}
                </div>
              )}
            </div>
            {files.length === 0 ? (
              <p className="t2-insp-empty">{diff?.inspectionError || '暂无文件改动。'}</p>
            ) : (
              <div className="t2-insp-files">
                {matching.length === 0 && <p className="t2-insp-empty">没有匹配的文件。</p>}
                {matching.map(file => (
                  <TeamChangedFileRow key={file.path} file={file} onSelect={onJumpToFile} />
                ))}
              </div>
            )}
          </section>

          <div className="t2-insp-info">
            {files.length > 0 && (
              <section className="t2-insp-section t2-insp-summary">
                <div className="t2-insp-title"><ChartNoAxesColumn size={13} />变更概览</div>
                <div className="t2-insp-totals">
                  <div><span>文件</span><strong>{files.length}</strong></div>
                  <div><span>新增行</span><strong className="t2-diff-add">+{added}</strong></div>
                  <div><span>删除行</span><strong className="t2-diff-del">−{removed}</strong></div>
                  {(added > 0 || removed > 0) && (
                    <div className="t2-insp-meter" aria-hidden="true">
                      {added > 0 && <span className="t2-diff-add" style={{ flexGrow: added }} />}
                      {removed > 0 && <span className="t2-diff-del" style={{ flexGrow: removed }} />}
                    </div>
                  )}
                </div>
              </section>
            )}
            <section className="t2-insp-section">
              <div className="t2-insp-title">
                <GitBranch size={13} />
                <span>环境与验证</span>
              </div>
              <dl className="t2-insp-kv">
                <div>
                  <dt>代码隔离</dt>
                  <dd>{thread.isolation === 'worktree' ? '独立分支副本' : '直接改当前目录'}</dd>
                </div>
                {thread.branchName && (
                  <div>
                    <dt>分支</dt>
                    <dd><PathLabel path={thread.branchName} /></dd>
                  </div>
                )}
                {thread.baseBranch && (
                  <div>
                    <dt>基准分支</dt>
                    <dd><PathLabel path={thread.baseBranch} /></dd>
                  </div>
                )}
                {thread.inputKeys?.length > 0 && (
                  <div>
                    <dt>共享数据项</dt>
                    <dd><code>{thread.inputKeys.join(', ')}</code></dd>
                  </div>
                )}
              </dl>

              {worktreeSetup?.exists && !worktreeSetup.trusted && worktreeSetup.hasCommands && (
                <div className="t2-inline-alert is-warning">
                  <span>检测到项目初始化脚本（尚未信任）</span>
                  <button type="button" className="secondary-button t2-btn t2-btn-sm" onClick={() => void handleTrustSetup()}>
                    <ShieldCheck size={12} />
                    <span>信任脚本</span>
                  </button>
                </div>
              )}

              {(diff?.changedFiles ?? thread.changedFiles) > 0 && worktreeSetup?.trusted && worktreeSetup.config.verifyCommand && (
                <button
                  type="button"
                  className="secondary-button t2-btn t2-btn-sm"
                  disabled={verifying}
                  onClick={() => void onVerify()}
                >
                  <Play size={12} />
                  <span>{verifying ? '正在运行验证…' : `运行：${worktreeSetup.config.verifyCommand}`}</span>
                </button>
              )}
            </section>
          </div>
        </div>
      </div>
      {discard.dialog}
    </SideDrawer>
  );
}
