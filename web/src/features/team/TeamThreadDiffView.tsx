import {
  CheckCircle2,
  FileCode2,
  GitBranch,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TurnDiffFile } from '../../types/chat-types';
import type {
  ReviewAnnotation,
  ReviewSeverity,
  TeamReviewProgress,
  TeamThread,
  TeamThreadDiff,
} from '../../types/team';
import { DiffView, type NewDiffAnnotationPayload } from '../../shared/ui/DiffView';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { AnnotationDraftBar } from '../../features/conversation/diff-and-trace/AnnotationDraftBar';
import { TeamChangedFileRow } from './TeamChangedFileRow';
import { splitUnifiedPatchByFile } from './team-display';

export function TeamThreadDiffView({
  thread,
  diff,
  loading,
  reviewProgress,
  reviewResult,
  onDismissReviewResult,
  selectedFilePath,
  onSelectFilePath,
  onRefreshDiff,
  onSubmittedBatch,
}: {
  thread: TeamThread;
  diff: TeamThreadDiff | null;
  loading: boolean;
  reviewProgress?: TeamReviewProgress | null;
  reviewResult?: { verdict: string; summary: string; notesCount: number } | null;
  onDismissReviewResult?: () => void;
  selectedFilePath?: string;
  onSelectFilePath?: (filePath: string) => void;
  onRefreshDiff: () => Promise<void> | void;
  onSubmittedBatch?: () => void;
}) {
  const toast = useToast();
  const [annotations, setAnnotations] = useState<ReviewAnnotation[]>([]);
  const [fileFilter, setFileFilter] = useState<'all' | 'annotated'>('all');
  const [internalSelected, setInternalSelected] = useState('');
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [reviewElapsedSec, setReviewElapsedSec] = useState(0);

  useEffect(() => {
    if (!reviewProgress?.active) {
      setReviewElapsedSec(0);
      return;
    }
    const startedAt = reviewProgress.startedAt || Date.now();
    const update = () => setReviewElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [reviewProgress?.active, reviewProgress?.startedAt]);

  const loadAnnotations = useCallback(async () => {
    if (!window.piApi?.reviewListAnnotations) return;
    try {
      const list = await window.piApi.reviewListAnnotations('team_thread', thread.id);
      setAnnotations(list || []);
    } catch {
      // Ignore transient errors.
    }
  }, [thread.id]);

  useEffect(() => {
    void loadAnnotations();
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (!event?.id || event.id === thread.id) {
        void loadAnnotations();
      }
    });
    return () => { off?.(); };
  }, [loadAnnotations, thread.id]);

  const patchesByFile = useMemo(
    () => splitUnifiedPatchByFile(diff?.patch || ''),
    [diff?.patch],
  );

  const annotationsByFile = useMemo(() => {
    const map = new Map<string, ReviewAnnotation[]>();
    for (const item of annotations) {
      const list = map.get(item.filePath) || [];
      list.push(item);
      map.set(item.filePath, list);
    }
    return map;
  }, [annotations]);

  const draftAnnotations = useMemo(
    () => annotations.filter((a) => a.status === 'draft'),
    [annotations],
  );

  const files = diff?.files || [];
  const visibleFiles = useMemo(() => {
    if (fileFilter === 'all') return files;
    return files.filter((f) => (annotationsByFile.get(f.path)?.length || 0) > 0);
  }, [files, fileFilter, annotationsByFile]);

  const activePath = selectedFilePath || internalSelected || visibleFiles[0]?.path || files[0]?.path || '';

  useEffect(() => {
    if (!activePath && files[0]?.path) {
      setInternalSelected(files[0].path);
    }
  }, [activePath, files]);

  const activeFileEntry = useMemo(
    () => files.find((f) => f.path === activePath) || files[0] || null,
    [files, activePath],
  );

  const activeDiffFile = useMemo<TurnDiffFile | null>(() => {
    if (!activeFileEntry) return null;
    return {
      path: activeFileEntry.path,
      label: activeFileEntry.path,
      status: activeFileEntry.status,
      added: activeFileEntry.added,
      removed: activeFileEntry.removed,
      binary: activeFileEntry.binary,
      patch: patchesByFile[activeFileEntry.path] || '',
    };
  }, [activeFileEntry, patchesByFile]);

  async function handleAddAnnotation(payload: NewDiffAnnotationPayload) {
    try {
      await window.piApi.reviewSaveAnnotation({
        scopeKind: 'team_thread',
        scopeId: thread.id,
        targetKind: 'diff_line',
        filePath: payload.filePath,
        side: payload.side,
        startLine: payload.startLine,
        endLine: payload.endLine,
        codeSnippet: payload.codeSnippet,
        body: payload.body,
        severity: payload.severity,
        status: 'draft',
      });
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleUpdateAnnotation(id: string, patch: { body: string; severity: ReviewSeverity }) {
    try {
      const existing = annotations.find((a) => a.id === id);
      if (!existing) return;
      await window.piApi.reviewSaveAnnotation({
        id,
        scopeKind: 'team_thread',
        scopeId: thread.id,
        targetKind: existing.targetKind,
        filePath: existing.filePath,
        side: existing.side,
        startLine: existing.startLine,
        endLine: existing.endLine,
        codeSnippet: existing.codeSnippet,
        body: patch.body,
        severity: patch.severity,
        status: existing.status,
      });
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDeleteAnnotation(id: string) {
    try {
      await window.piApi.reviewDeleteAnnotation(id);
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleResolveAnnotation(id: string, status: ReviewAnnotation['status']) {
    try {
      await window.piApi.reviewResolveAnnotation(id, status);
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleSubmitBatch(summaryNote: string) {
    if (draftAnnotations.length === 0 || submittingBatch) return;
    setSubmittingBatch(true);
    try {
      const res = await window.piApi.reviewSubmitBatch('team_thread', thread.id, {
        summaryNote: summaryNote || undefined,
      });
      toast.success(`已发送 ${res.count} 条批注，线程正在原地精修`);
      await loadAnnotations();
      onSubmittedBatch?.();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSubmittingBatch(false);
    }
  }

  function selectFile(path: string) {
    setInternalSelected(path);
    onSelectFilePath?.(path);
  }

  if (loading && !diff) {
    return <LoadingState>正在检查工作树代码变更…</LoadingState>;
  }

  if (diff?.inspectionError) {
    return (
      <div className="t2-diff-empty">
        <p className="t2-inline-alert is-danger">{diff.inspectionError}</p>
        <button type="button" className="secondary-button t2-btn" onClick={() => void onRefreshDiff()}>
          <RefreshCw size={13} />
          <span>重新检查</span>
        </button>
      </div>
    );
  }

  if (!diff || files.length === 0) {
    return (
      <div className="t2-diff-empty">
        <FileCode2 size={26} />
        <h3>暂无文件变更</h3>
        <p>
          {thread.branchName
            ? `分支 ${thread.branchName} 相对 ${thread.baseBranch || 'HEAD'} 尚未产生改动。`
            : '当前工作目录尚未检测到未提交或新增改动。'}
        </p>
        <button type="button" className="secondary-button t2-btn" onClick={() => void onRefreshDiff()}>
          <RefreshCw size={13} />
          <span>刷新变更</span>
        </button>
      </div>
    );
  }

  const formatElapsed = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}分 ${String(s).padStart(2, '0')}秒` : `${s}秒`;
  };

  const reviewVerdictLabel = reviewResult
    ? (reviewResult.verdict === 'approved' ? '审查通过' : reviewResult.verdict === 'changes_requested' ? '建议修改' : '已批注')
    : '';

  return (
    <div className="t2-diff-shell">
      {reviewProgress?.active ? (
        <div className="t2-diff-review-banner is-running" role="status" aria-live="polite">
          <LoadingIndicator size={13} />
          <span className="t2-diff-review-title">
            AI 代码初审{reviewProgress.reviewerName ? ` · ${reviewProgress.reviewerName}` : ''}
          </span>
          <span className="t2-diff-review-detail">
            {reviewProgress.detail || '正在分析代码变更…'}
          </span>
          <span className="t2-diff-review-meta">
            {(reviewProgress.filesCount ?? files.length) > 0 && `${reviewProgress.filesCount ?? files.length} 个文件`}
            {reviewProgress.chars && reviewProgress.chars > 0 ? ` · ${reviewProgress.chars.toLocaleString()} 字` : ''}
            {` · ${formatElapsed(reviewElapsedSec)}`}
          </span>
        </div>
      ) : reviewResult ? (
        <div
          className={`t2-diff-review-banner is-done${reviewResult.verdict === 'approved' ? ' is-approved' : ''}`}
          role="status"
        >
          {reviewResult.verdict === 'approved'
            ? <CheckCircle2 size={13} aria-hidden="true" />
            : <Sparkles size={13} aria-hidden="true" />}
          <span className="t2-diff-review-title">AI 代码初审 · {reviewVerdictLabel}</span>
          <span className="t2-diff-review-detail" title={reviewResult.summary}>
            {reviewResult.summary}
          </span>
          {reviewResult.notesCount > 0 && (
            <button
              type="button"
              className="t2-diff-review-action"
              onClick={() => {
                setFileFilter('annotated');
                const firstAnnotated = files.find((f) => (annotationsByFile.get(f.path)?.length || 0) > 0);
                if (firstAnnotated) selectFile(firstAnnotated.path);
              }}
            >
              查看批注 ({reviewResult.notesCount})
            </button>
          )}
          {onDismissReviewResult && (
            <button
              type="button"
              className="t2-diff-review-close"
              aria-label="关闭初审提示"
              onClick={onDismissReviewResult}
            >
              <X size={12} />
            </button>
          )}
        </div>
      ) : null}
      <div className="t2-diff-layout">
        <aside className="t2-diff-files" aria-label="变更文件列表">
          <div className="t2-diff-files-head">
            <div className="t2-seg-row">
              <button
                type="button"
                className={`t2-seg-pill${fileFilter === 'all' ? ' is-active' : ''}`}
                onClick={() => setFileFilter('all')}
              >
                全部 ({files.length})
              </button>
              <button
                type="button"
                className={`t2-seg-pill${fileFilter === 'annotated' ? ' is-active' : ''}`}
                onClick={() => setFileFilter('annotated')}
              >
                含批注 ({annotationsByFile.size})
              </button>
            </div>
            <button
              type="button"
              className="t2-icon-btn"
              title="静默刷新 Diff"
              aria-label="刷新变更"
              onClick={() => void onRefreshDiff()}
            >
              <RefreshCw size={12} />
            </button>
          </div>

          <div className="t2-diff-files-list">
            {visibleFiles.map(file => (
              <TeamChangedFileRow
                key={file.path}
                file={file}
                selected={activeFileEntry?.path === file.path}
                annotations={annotationsByFile.get(file.path)?.length}
                onSelect={selectFile}
              />
            ))}
          </div>
        </aside>

        <div className="t2-diff-viewer">
          <div className="t2-diff-viewer-head">
            <div className="t2-diff-viewer-file">
              {activeFileEntry ? (
                <>
                  <FileCode2 size={13} aria-hidden="true" />
                  <code className="t2-diff-viewer-path" title={activeFileEntry.path}>
                    {activeFileEntry.path}
                  </code>
                  {(activeFileEntry.added > 0 || activeFileEntry.removed > 0) && (
                    <span className="t2-diff-viewer-stats">
                      {activeFileEntry.added > 0 && <span className="t2-diff-add">+{activeFileEntry.added}</span>}
                      {activeFileEntry.removed > 0 && <span className="t2-diff-del">−{activeFileEntry.removed}</span>}
                    </span>
                  )}
                </>
              ) : (
                <span className="t2-muted">未选择文件</span>
              )}
            </div>
            {diff.branchName && (
              <div
                className="t2-diff-branch-meta"
                title={`${diff.branchName} ← ${diff.baseBranch || 'main'}`}
              >
                <GitBranch size={11} aria-hidden="true" />
                <span className="t2-diff-branch-name">{diff.branchName}</span>
                <span className="t2-muted">← {diff.baseBranch || 'main'}</span>
              </div>
            )}
          </div>
          <div className="t2-diff-viewer-body">
            {activeDiffFile ? (
              <DiffView
                file={activeDiffFile}
                embedded
                responsive
                annotations={annotationsByFile.get(activeDiffFile.path) || []}
                onAddAnnotation={handleAddAnnotation}
                onUpdateAnnotation={handleUpdateAnnotation}
                onDeleteAnnotation={handleDeleteAnnotation}
                onResolveAnnotation={handleResolveAnnotation}
              />
            ) : (
              <div className="t2-diff-empty">选择左侧文件查看差异并添加行级批注</div>
            )}
          </div>
        </div>
      </div>

      <AnnotationDraftBar
        drafts={draftAnnotations}
        busy={submittingBatch}
        submitLabel="发给 Agent 原地精修"
        onSubmit={handleSubmitBatch}
      />
    </div>
  );
}
