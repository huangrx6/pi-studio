import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  Columns3,
  GitBranch,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import type { TeamMergeConflictFile, TeamMergeConflictReport } from '../../types/team';
import {
  buildMergeHunks,
  composeMergedText,
  countUnresolvedHunks,
  hasRawConflictMarkers,
  type MergeHunk,
  type MergeHunkChoice,
} from './team-merge-hunks';

const CONFLICT_KIND_LABEL: Record<string, string> = {
  both_modified: '双方修改',
  both_added: '双方新增',
  deleted_by_us: '本地已删除',
  deleted_by_them: '任务已删除',
  added_by_us: '本地新增',
  added_by_them: '任务新增',
  both_deleted: '双方删除',
};

function formatHunkRange(startLine: number, lineCount: number): string {
  if (lineCount <= 0) return '空（已删除）';
  const endLine = startLine + lineCount - 1;
  return startLine === endLine ? `L${startLine}（1 行）` : `L${startLine}–${endLine}（${lineCount} 行）`;
}

type FileResolveState = {
  hunks: MergeHunk[];
  trailingNewline: boolean;
  choices: Record<string, MergeHunkChoice>;
  manualMode: boolean;
  manualText: string;
  manualDirty: boolean;
};

function createInitialFileState(file: TeamMergeConflictFile): FileResolveState {
  const { hunks, trailingNewline } = buildMergeHunks(file.oursContent, file.theirsContent);
  const choices: Record<string, MergeHunkChoice> = {};
  for (const h of hunks) {
    if (h.kind === 'conflict') choices[h.id] = 'pending';
  }
  return {
    hunks,
    trailingNewline,
    choices,
    manualMode: false,
    manualText: composeMergedText(hunks, choices, trailingNewline),
    manualDirty: false,
  };
}

function isFileResolved(state: FileResolveState): boolean {
  if (state.manualMode) {
    return !hasRawConflictMarkers(state.manualText);
  }
  return countUnresolvedHunks(state.hunks, state.choices) === 0;
}

function getFileFinalText(state: FileResolveState): string {
  if (state.manualMode) return state.manualText;
  return composeMergedText(state.hunks, state.choices, state.trailingNewline);
}

export function TeamMergeConflictModal({
  taskSeqNo,
  taskTitle,
  report,
  busy = false,
  onClose,
  onDiscardWorktree,
  onApplyResolved,
}: {
  taskSeqNo: number;
  taskTitle: string;
  report: TeamMergeConflictReport;
  busy?: boolean;
  onClose: () => void;
  onDiscardWorktree?: () => void;
  onApplyResolved: (resolvedFiles: Record<string, string>) => Promise<void>;
}) {
  const confirmation = useActionConfirmation();
  const [selectedPath, setSelectedPath] = useState(report.conflicts[0]?.filePath || '');
  const [statesByFile, setStatesByFile] = useState<Record<string, FileResolveState>>(() => {
    const initial: Record<string, FileResolveState> = {};
    for (const file of report.conflicts) {
      initial[file.filePath] = createInitialFileState(file);
    }
    return initial;
  });

  const hasUnsavedProgress = useMemo(
    () => Object.values(statesByFile).some((st) => (
      st.manualDirty || Object.values(st.choices).some((choice) => choice !== 'pending')
    )),
    [statesByFile],
  );

  const requestClose = useCallback(async () => {
    if (busy) return;
    if (hasUnsavedProgress) {
      const accepted = await confirmation.confirm({
        title: '放弃当前的冲突解决进度？',
        description: '关闭后已采纳的代码块选择与手工编辑内容不会被保留。',
        confirmLabel: '放弃并关闭',
        tone: 'danger',
        kind: 'discard',
      });
      if (!accepted) return;
    }
    onClose();
  }, [busy, confirmation, hasUnsavedProgress, onClose]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) {
        if (document.querySelector('[role="alertdialog"]')) return;
        event.preventDefault();
        void requestClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, requestClose]);

  const activeFile = useMemo(
    () => report.conflicts.find((f) => f.filePath === selectedPath) || report.conflicts[0] || null,
    [report.conflicts, selectedPath],
  );
  const activeState = activeFile ? statesByFile[activeFile.filePath] : null;

  const resolvedFileCount = useMemo(
    () => report.conflicts.filter((f) => {
      const st = statesByFile[f.filePath];
      return st ? isFileResolved(st) : false;
    }).length,
    [report.conflicts, statesByFile],
  );
  const allResolved = report.conflicts.length > 0 && resolvedFileCount === report.conflicts.length;

  function updateActiveState(updater: (prev: FileResolveState) => FileResolveState) {
    if (!activeFile) return;
    setStatesByFile((prev) => {
      const current = prev[activeFile.filePath];
      if (!current) return prev;
      return { ...prev, [activeFile.filePath]: updater(current) };
    });
  }

  function setHunkChoice(hunkId: string, choice: MergeHunkChoice) {
    updateActiveState((prev) => {
      const nextChoices = { ...prev.choices, [hunkId]: choice };
      return {
        ...prev,
        manualMode: false,
        manualDirty: false,
        choices: nextChoices,
        manualText: composeMergedText(prev.hunks, nextChoices, prev.trailingNewline),
      };
    });
  }

  function applyAllForActiveFile(choice: 'ours' | 'theirs' | 'pending') {
    updateActiveState((prev) => {
      const nextChoices: Record<string, MergeHunkChoice> = {};
      for (const h of prev.hunks) {
        if (h.kind === 'conflict') nextChoices[h.id] = choice;
      }
      return {
        ...prev,
        manualMode: false,
        manualDirty: false,
        choices: nextChoices,
        manualText: composeMergedText(prev.hunks, nextChoices, prev.trailingNewline),
      };
    });
  }

  function toggleManualMode(nextManual: boolean) {
    updateActiveState((prev) => ({
      ...prev,
      manualMode: nextManual,
      manualText: nextManual && !prev.manualDirty
        ? composeMergedText(prev.hunks, prev.choices, prev.trailingNewline)
        : prev.manualText,
    }));
  }

  async function handleConfirmMerge() {
    if (!allResolved || busy) return;
    const resolvedFiles: Record<string, string> = {};
    for (const file of report.conflicts) {
      const st = statesByFile[file.filePath];
      if (st) resolvedFiles[file.filePath] = getFileFinalText(st);
    }
    await onApplyResolved(resolvedFiles);
  }

  const activePendingCount = activeState
    ? (activeState.manualMode
      ? (hasRawConflictMarkers(activeState.manualText) ? 1 : 0)
      : countUnresolvedHunks(activeState.hunks, activeState.choices))
    : 0;

  return createPortal(
    <>
    <div className="tmc-backdrop" role="presentation" onClick={() => void requestClose()}>
      <section
        className="tmc-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`解决任务 #${taskSeqNo} 合并冲突`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="tmc-header">
          <div className="tmc-header-left">
            <span className="td-seq-badge">#{taskSeqNo}</span>
            <div className="tmc-title-group">
              <h2>三栏可视化合并冲突</h2>
              <p title={taskTitle}>{taskTitle}</p>
            </div>
            <span className="team-branch-pill">
              <GitBranch size={12} aria-hidden="true" />
              {report.baseBranch} ⇄ {report.branchName}
            </span>
          </div>
          <div className="tmc-header-right">
            <span className={`tmc-progress-pill ${allResolved ? 'is-done' : ''}`}>
              {allResolved ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
              已解决 {resolvedFileCount} / {report.conflicts.length} 个文件
            </span>
            <button
              type="button"
              className="td-close-btn"
              aria-label="关闭合并冲突窗口"
              disabled={busy}
              onClick={() => void requestClose()}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Conflict File Tabs */}
        <div className="tmc-file-tabs" role="tablist" aria-label="冲突文件列表">
          {report.conflicts.map((file) => {
            const st = statesByFile[file.filePath];
            const solved = st ? isFileResolved(st) : false;
            const pending = st && !st.manualMode ? countUnresolvedHunks(st.hunks, st.choices) : (solved ? 0 : 1);
            const isSelected = activeFile?.filePath === file.filePath;
            return (
              <button
                key={file.filePath}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`tmc-file-tab ${isSelected ? 'is-active' : ''} ${solved ? 'is-solved' : ''}`}
                onClick={() => setSelectedPath(file.filePath)}
              >
                <FileKindIcon path={file.filePath} />
                <span className="tmc-file-name" title={file.filePath}>{file.filePath}</span>
                <span className="tmc-file-kind">{CONFLICT_KIND_LABEL[file.kind] || file.kind}</span>
                {solved ? (
                  <CheckCircle2 size={13} className="tmc-solved-icon" aria-label="已解决" />
                ) : (
                  <span className="tmc-pending-badge">{pending} 处冲突</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Column Action Bar */}
        {activeFile && activeState && (
          <>
            <div className="tmc-pane-headers">
              <div className="tmc-pane-head is-left">
                <div className="tmc-pane-label">
                  <strong>{activeFile.oursLabel}</strong>
                  <span>左侧（本地当前代码）</span>
                </div>
                <button
                  type="button"
                  className="tmc-mini-btn"
                  title="当前文件全部采用左侧代码"
                  onClick={() => applyAllForActiveFile('ours')}
                >
                  全部采用左侧
                  <ChevronsRight size={13} aria-hidden="true" />
                </button>
              </div>

              <div className="tmc-pane-head is-center">
                <div className="tmc-pane-label">
                  <strong>合并结果</strong>
                  <span>
                    {activeState.manualMode
                      ? (activePendingCount ? '请删除残留冲突标记' : '手工编辑就绪')
                      : (activePendingCount ? `还有 ${activePendingCount} 处冲突待采纳` : '当前文件所有冲突已解决')}
                  </span>
                </div>
                <div className="tmc-center-tools">
                  <button
                    type="button"
                    className={`tmc-mini-btn ${!activeState.manualMode ? 'is-active' : ''}`}
                    onClick={() => toggleManualMode(false)}
                  >
                    <Columns3 size={12} aria-hidden="true" />
                    逐块合并
                  </button>
                  <button
                    type="button"
                    className={`tmc-mini-btn ${activeState.manualMode ? 'is-active' : ''}`}
                    onClick={() => toggleManualMode(true)}
                  >
                    <Code2 size={12} aria-hidden="true" />
                    手工编辑全文
                  </button>
                  <button
                    type="button"
                    className="tmc-mini-btn"
                    title="重置当前文件选择"
                    aria-label="重置当前文件选择"
                    onClick={() => applyAllForActiveFile('pending')}
                  >
                    <RotateCcw size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="tmc-pane-head is-right">
                <button
                  type="button"
                  className="tmc-mini-btn"
                  title="当前文件全部采用右侧任务代码"
                  onClick={() => applyAllForActiveFile('theirs')}
                >
                  <ChevronsLeft size={13} aria-hidden="true" />
                  全部采用右侧
                </button>
                <div className="tmc-pane-label is-end">
                  <strong>{activeFile.theirsLabel}</strong>
                  <span>右侧（任务分支改动）</span>
                </div>
              </div>
            </div>

            {/* 3-Pane Synchronized Body */}
            <div className="tmc-body">
              {activeState.manualMode ? (
                <div className="tmc-manual-grid">
                  <pre className="tmc-ref-code" aria-label="左侧参考代码">
                    {activeFile.oursContent || '（左侧无此文件）'}
                  </pre>
                  <div className="tmc-manual-editor-wrap">
                    <textarea
                      className="tmc-manual-editor"
                      spellCheck={false}
                      value={activeState.manualText}
                      onChange={(event) => {
                        const next = event.target.value;
                        updateActiveState((prev) => ({ ...prev, manualText: next, manualDirty: true }));
                      }}
                    />
                  </div>
                  <pre className="tmc-ref-code" aria-label="右侧参考代码">
                    {activeFile.theirsContent || '（右侧无此文件）'}
                  </pre>
                </div>
              ) : (
                <div className="tmc-hunk-list">
                  {activeState.hunks.map((hunk) => {
                    if (hunk.kind === 'equal') {
                      const collapsed = hunk.oursLines.length > 10;
                      const previewLines = collapsed
                        ? [...hunk.oursLines.slice(0, 3), `··· 省略 ${hunk.oursLines.length - 6} 行相同代码 ···`, ...hunk.oursLines.slice(-3)]
                        : hunk.oursLines;
                      return (
                        <div key={hunk.id} className="tmc-row is-equal">
                          <pre className="tmc-cell is-left">{previewLines.join('\n')}</pre>
                          <pre className="tmc-cell is-center">{previewLines.join('\n')}</pre>
                          <pre className="tmc-cell is-right">{previewLines.join('\n')}</pre>
                        </div>
                      );
                    }

                    const choice = activeState.choices[hunk.id] || 'pending';
                    const isResolved = choice !== 'pending';
                    const resolvedLines = isResolved
                      ? (choice === 'ours'
                        ? hunk.oursLines
                        : choice === 'theirs'
                          ? hunk.theirsLines
                          : choice === 'both_lt'
                            ? [...hunk.oursLines, ...hunk.theirsLines]
                            : choice === 'both_tl'
                              ? [...hunk.theirsLines, ...hunk.oursLines]
                              : [])
                      : null;

                    return (
                      <div key={hunk.id} className={`tmc-row is-conflict ${isResolved ? 'is-resolved' : ''}`}>
                        {/* Left (Ours) Pane + IDEA-style >> arrow */}
                        <div className={`tmc-cell is-left ${choice === 'ours' || choice === 'both_lt' || choice === 'both_tl' ? 'is-picked' : ''}`}>
                          <div className="tmc-hunk-bar">
                            <span className="tmc-line-range">
                              {formatHunkRange(hunk.oursStartLine, hunk.oursLines.length)}
                            </span>
                            <button
                              type="button"
                              className={`tmc-pick-btn ${choice === 'ours' ? 'is-selected' : ''}`}
                              title="采纳左侧（当前分支）代码块"
                              onClick={() => setHunkChoice(hunk.id, 'ours')}
                            >
                              采纳左侧
                              <ChevronsRight size={13} aria-hidden="true" />
                            </button>
                          </div>
                          <pre className="tmc-code-block">
                            {hunk.oursLines.length ? hunk.oursLines.join('\n') : '（左侧为空 / 已删除）'}
                          </pre>
                        </div>

                        {/* Center (Live Merged Result) Pane */}
                        <div className={`tmc-cell is-center ${isResolved ? 'is-resolved' : 'is-pending'}`}>
                          <div className="tmc-hunk-bar">
                            <span className="tmc-status-tag">
                              {choice === 'pending' && '待选择合并方式'}
                              {choice === 'ours' && '已采纳左侧'}
                              {choice === 'theirs' && '已采纳右侧'}
                              {choice === 'both_lt' && '已保留：左 + 右'}
                              {choice === 'both_tl' && '已保留：右 + 左'}
                              {choice === 'none' && '已忽略此块'}
                            </span>
                            <div className="tmc-center-pick-group">
                              <button
                                type="button"
                                className={`tmc-chip-btn ${choice === 'both_lt' ? 'is-selected' : ''}`}
                                onClick={() => setHunkChoice(hunk.id, 'both_lt')}
                              >
                                左+右
                              </button>
                              <button
                                type="button"
                                className={`tmc-chip-btn ${choice === 'both_tl' ? 'is-selected' : ''}`}
                                onClick={() => setHunkChoice(hunk.id, 'both_tl')}
                              >
                                右+左
                              </button>
                              {isResolved && (
                                <button
                                  type="button"
                                  className="tmc-chip-btn"
                                  title="撤销选择"
                                  onClick={() => setHunkChoice(hunk.id, 'pending')}
                                >
                                  撤销
                                </button>
                              )}
                            </div>
                          </div>
                          {isResolved ? (
                            <pre className="tmc-code-block is-result">
                              {resolvedLines && resolvedLines.length ? resolvedLines.join('\n') : '（已删除此代码块）'}
                            </pre>
                          ) : (
                            <div className="tmc-pending-placeholder">
                              点击左侧 <strong>采纳左侧 »</strong>、右侧 <strong>« 采纳右侧</strong>，或上方 <strong>左+右</strong> 实时生成合并代码
                            </div>
                          )}
                        </div>

                        {/* Right (Theirs) Pane + IDEA-style << arrow */}
                        <div className={`tmc-cell is-right ${choice === 'theirs' || choice === 'both_lt' || choice === 'both_tl' ? 'is-picked' : ''}`}>
                          <div className="tmc-hunk-bar">
                            <button
                              type="button"
                              className={`tmc-pick-btn ${choice === 'theirs' ? 'is-selected' : ''}`}
                              title="采纳右侧（任务分支）代码块"
                              onClick={() => setHunkChoice(hunk.id, 'theirs')}
                            >
                              <ChevronsLeft size={13} aria-hidden="true" />
                              采纳右侧
                            </button>
                            <span className="tmc-line-range">
                              {formatHunkRange(hunk.theirsStartLine, hunk.theirsLines.length)}
                            </span>
                          </div>
                          <pre className="tmc-code-block">
                            {hunk.theirsLines.length ? hunk.theirsLines.join('\n') : '（右侧为空 / 已删除）'}
                          </pre>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        <footer className="tmc-footer">
          <div className="tmc-footer-left">
            {onDiscardWorktree && (
              <button
                type="button"
                className="td-danger-btn"
                disabled={busy}
                onClick={onDiscardWorktree}
              >
                <Trash2 size={14} aria-hidden="true" />
                放弃并丢弃工作树
              </button>
            )}
          </div>
          <div className="tmc-footer-right">
            <button type="button" className="secondary-button" disabled={busy} onClick={() => void requestClose()}>
              取消
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={!allResolved || busy}
              onClick={() => void handleConfirmMerge()}
            >
              <Check size={14} aria-hidden="true" />
              {busy ? '正在提交合并…' : allResolved ? '应用解决并完成合并' : `还有 ${report.conflicts.length - resolvedFileCount} 个文件未解决`}
            </button>
          </div>
        </footer>
      </section>
    </div>
    {confirmation.dialog}
    </>,
    document.body,
  );
}
