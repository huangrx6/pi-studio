import {
  Check,
  Database,
  FileCode2,
  FileText,
  GitBranch,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type {
  TeamBlackboardEntry,
  TeamThread,
  TeamThreadDiff,
  WorktreeSetupStatus,
} from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { formatRelativeTime } from './team-display';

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

  function startEdit(entry: TeamBlackboardEntry) {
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
      toast.success('已信任此项目的 Worktree Setup / Verify 脚本');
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
    <aside className="t2-inspector" aria-label="线程检查器">
      <div className="t2-inspector-head">
        <strong>线程检查器</strong>
        <button type="button" className="t2-icon-btn" aria-label="关闭检查器" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      <div className="t2-inspector-scroll">
        {/* Section 1: Shared Blackboard & Artifacts (Section 4.6) */}
        <section className="t2-insp-section">
          <div className="t2-insp-title">
            <Database size={13} />
            <span>共享黑板 & 产物</span>
            <span className="t2-count-pill">{blackboard.length}</span>
          </div>

          {blackboard.length === 0 ? (
            <p className="t2-insp-empty">
              暂无结构化契约条目。子线程调用 <code>team_publish_result</code> 后将在此实时聚合，支持人工审计与改值重跑。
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
                            onClick={() => startEdit(entry)}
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
                            className="t2-btn t2-btn-sm t2-btn-primary"
                            disabled={savingKey === entry.key}
                            onClick={() => void saveEdit(entry)}
                          >
                            <Check size={12} />
                            <span>保存黑板</span>
                          </button>
                          <button
                            type="button"
                            className="t2-btn t2-btn-sm"
                            onClick={() => setEditingKey(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {entry.summary && <p className="t2-bb-summary">{entry.summary}</p>}
                        {entry.data && Object.keys(entry.data).length > 0 && (
                          <pre className="t2-bb-json">{JSON.stringify(entry.data, null, 2)}</pre>
                        )}
                        {entry.codeRef?.branch && (
                          <div className="t2-bb-coderef">
                            <GitBranch size={11} />
                            <span>{entry.codeRef.branch}</span>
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
                                <span>{art.ref}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {dependents.length > 0 && (
                          <div className="t2-bb-rerun-row">
                            {dependents.map((dep) => (
                              <button
                                key={dep.id}
                                type="button"
                                className="t2-btn t2-btn-sm"
                                disabled={rerunningId === dep.id}
                                onClick={() => void handleRerunWorker(dep.id, dep.title)}
                              >
                                <RotateCcw size={11} />
                                <span>用新黑板重跑「{dep.title}」</span>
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
                <code>{artifactPreview.ref}</code>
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

        {/* Section 2: Changed Files Quick Jump */}
        <section className="t2-insp-section">
          <div className="t2-insp-title">
            <FileCode2 size={13} />
            <span>变更文件</span>
            <span className="t2-count-pill">{diff?.files?.length || 0}</span>
          </div>
          {!diff || diff.files.length === 0 ? (
            <p className="t2-insp-empty">暂无文件改动。</p>
          ) : (
            <div className="t2-insp-files">
              {diff.files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  className="t2-insp-file-row"
                  onClick={() => onJumpToFile(file.path)}
                  title={file.path}
                >
                  <span className={`t2-file-status is-${file.status}`}>
                    {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M'}
                  </span>
                  <span className="t2-insp-file-path">{file.path}</span>
                  <span className="t2-diff-file-stats">
                    {file.added > 0 && <span className="t2-diff-add">+{file.added}</span>}
                    {file.removed > 0 && <span className="t2-diff-del">-{file.removed}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Section 3: Worktree & Verification */}
        <section className="t2-insp-section">
          <div className="t2-insp-title">
            <GitBranch size={13} />
            <span>环境与验证</span>
          </div>
          <dl className="t2-insp-kv">
            <div>
              <dt>隔离模式</dt>
              <dd>{thread.isolation === 'worktree' ? 'Git Worktree 隔离' : '共享主工作目录'}</dd>
            </div>
            {thread.branchName && (
              <div>
                <dt>分支</dt>
                <dd><code>{thread.branchName}</code></dd>
              </div>
            )}
            {thread.baseBranch && (
              <div>
                <dt>基线</dt>
                <dd><code>{thread.baseBranch}</code></dd>
              </div>
            )}
            {thread.inputKeys?.length > 0 && (
              <div>
                <dt>订阅黑板键</dt>
                <dd><code>{thread.inputKeys.join(', ')}</code></dd>
              </div>
            )}
          </dl>

          {worktreeSetup?.exists && !worktreeSetup.trusted && worktreeSetup.hasCommands && (
            <div className="t2-inline-alert is-warning">
              <span>检测到项目 Worktree 脚本（尚未信任）</span>
              <button type="button" className="t2-btn t2-btn-sm" onClick={() => void handleTrustSetup()}>
                <ShieldCheck size={12} />
                <span>信任脚本</span>
              </button>
            </div>
          )}

          {worktreeSetup?.trusted && worktreeSetup.config.verifyCommand && (
            <button
              type="button"
              className="t2-btn t2-btn-sm"
              disabled={verifying}
              onClick={() => void onVerify()}
            >
              <Play size={12} />
              <span>{verifying ? '正在运行验证…' : `运行：${worktreeSetup.config.verifyCommand}`}</span>
            </button>
          )}
        </section>
      </div>
    </aside>
  );
}
