import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  GitBranch,
  GitCommitHorizontal,
  X,
} from 'lucide-react';
import type { GitCommit, GitHistoryRow } from '../../types/git-types';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';

type RefChip = { label: string; kind: 'head' | 'tag' | 'remote' | 'local' };

function parseCommitRefs(raw: string): RefChip[] {
  if (!raw || !raw.trim()) return [];
  const chips: RefChip[] = [];
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item || item === 'origin/HEAD') continue;
    if (item.startsWith('HEAD -> ')) {
      chips.push({ label: item.slice('HEAD -> '.length).trim(), kind: 'head' });
    } else if (item === 'HEAD') {
      chips.push({ label: 'HEAD', kind: 'head' });
    } else if (item.startsWith('tag: ')) {
      chips.push({ label: item.slice('tag: '.length).trim(), kind: 'tag' });
    } else if (item.includes('/')) {
      chips.push({ label: item, kind: 'remote' });
    } else {
      chips.push({ label: item, kind: 'local' });
    }
  }
  return chips.slice(0, 3);
}

function formatRelativeDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 7) return `${diffDay} 天前`;
  const date = new Date(ms);
  const now = new Date();
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function formatExactDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function commitFileStatus(code: string): { label: string; tone: 'add' | 'del' | 'mod' | 'rename' } {
  const ch = (code || 'M')[0]?.toUpperCase() || 'M';
  if (ch === 'A') return { label: 'A', tone: 'add' };
  if (ch === 'D') return { label: 'D', tone: 'del' };
  if (ch === 'R' || ch === 'C') return { label: ch, tone: 'rename' };
  return { label: 'M', tone: 'mod' };
}

function splitPath(filePath: string): { name: string; dir: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx < 0) return { name: filePath, dir: '' };
  return { name: filePath.slice(idx + 1), dir: filePath.slice(0, idx) };
}

export function StatusBarGitHistory({
  cwd,
  repository,
  branchFilter,
  refreshSeq,
  selectedHash,
  onBranchFilterChange,
  onSelectHash,
  onOpenCommitDiff,
  onLoadingChange,
}: {
  cwd: string;
  repository: string;
  branchFilter: string;
  refreshSeq: number;
  selectedHash: string;
  onBranchFilterChange: (next: string) => void;
  onSelectHash: (hash: string) => void;
  onOpenCommitDiff: (commit: GitCommit, filePath?: string) => void;
  onLoadingChange?: (loading: boolean) => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [rows, setRows] = useState<GitHistoryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const [detail, setDetail] = useState<GitCommit | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');

  const searchRef = useRef<HTMLInputElement>(null);
  const listReqRef = useRef(0);
  const detailReqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    onLoadingChange?.(loading || loadingDetail);
  }, [loading, loadingDetail, onLoadingChange]);

  const fetchHistory = useCallback(async (offset: number, append: boolean) => {
    if (!cwd || !window.piApi?.gitWorkspaceRead) return;
    const seq = ++listReqRef.current;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const res = await window.piApi.gitWorkspaceRead(cwd, {
        kind: 'history',
        repository,
        branch: branchFilter,
        query: debouncedQuery || undefined,
        offset,
      });
      if (seq !== listReqRef.current) return;
      setRows((prev) => (append ? [...prev, ...res.rows] : res.rows));
      setTotal(res.total);
      setMore(res.more);
    } catch (cause) {
      if (seq !== listReqRef.current) return;
      setError(errorText(cause));
      if (!append) {
        setRows([]);
        setTotal(0);
        setMore(false);
      }
    } finally {
      if (seq === listReqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [cwd, repository, branchFilter, debouncedQuery]);

  useEffect(() => {
    void fetchHistory(0, false);
  }, [fetchHistory, refreshSeq]);

  useEffect(() => {
    if (!selectedHash) {
      setDetail(null);
      setDetailError('');
      setLoadingDetail(false);
      return;
    }
    if (!cwd || !window.piApi?.gitWorkspaceRead) return;
    const seq = ++detailReqRef.current;
    setLoadingDetail(true);
    setDetailError('');
    void window.piApi.gitWorkspaceRead(cwd, {
      kind: 'detail',
      repository,
      hash: selectedHash,
    }).then((next) => {
      if (seq !== detailReqRef.current) return;
      setDetail(next);
    }).catch((cause) => {
      if (seq !== detailReqRef.current) return;
      setDetail(null);
      setDetailError(errorText(cause));
    }).finally(() => {
      if (seq === detailReqRef.current) setLoadingDetail(false);
    });
  }, [cwd, repository, selectedHash, refreshSeq]);

  const isCustomBranch = branchFilter !== '__current__' && branchFilter !== '__all__';

  if (selectedHash) {
    const shortHash = selectedHash.slice(0, 7);
    const lines = detail ? detail.message.split(/\r?\n/) : [];
    const subject = lines[0] || '';
    const body = lines.slice(1).join('\n').trim();
    return (
      <div className="statusbar-git-history-detail">
        <div className="statusbar-git-detail-bar">
          <button
            type="button"
            className="statusbar-git-back-btn"
            onClick={() => onSelectHash('')}
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>返回列表</span>
          </button>
          <button
            type="button"
            className="statusbar-git-hash-btn"
            title={`复制完整 Hash：${selectedHash}`}
            onClick={() => {
              void navigator.clipboard.writeText(selectedHash).catch(() => {});
              toast.success(`已复制 ${shortHash}`);
            }}
          >
            <GitCommitHorizontal size={12} aria-hidden="true" />
            <code>{shortHash}</code>
            <Copy size={11} aria-hidden="true" />
          </button>
        </div>

        <div className="statusbar-git-list">
          {loadingDetail && !detail ? (
            <div className="statusbar-git-empty">
              <LoadingIndicator />
              <span>正在读取提交详情…</span>
            </div>
          ) : detailError ? (
            <div className="statusbar-git-empty" role="alert">
              <span>{detailError}</span>
            </div>
          ) : detail ? (
            <>
              <div className="statusbar-git-commit-card">
                <h4 className="statusbar-git-commit-subject">{subject || '(无提交说明)'}</h4>
                {body && <p className="statusbar-git-commit-body">{body}</p>}
                <div className="statusbar-git-commit-meta">
                  <span>{detail.author}</span>
                  <span aria-hidden="true">·</span>
                  <span title={formatExactDate(detail.date)}>{formatExactDate(detail.date)}</span>
                </div>
              </div>

              <section className="statusbar-git-group">
                <h3 className="statusbar-git-group-title">
                  改动文件（{detail.files.length}）
                </h3>
                {detail.files.length === 0 ? (
                  <div className="statusbar-git-empty">此次提交无文件改动</div>
                ) : (
                  detail.files.map((file) => {
                    const badge = commitFileStatus(file.code);
                    const { name, dir } = splitPath(file.path);
                    return (
                      <button
                        key={file.path}
                        type="button"
                        className="statusbar-git-file-row"
                        title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                        onClick={() => onOpenCommitDiff(detail, file.path)}
                      >
                        <span className={`git-commit-code is-${badge.tone}`} aria-hidden="true">{badge.label}</span>
                        <span className="statusbar-git-file-copy">
                          <span className="statusbar-git-file-name">{name}</span>
                          {dir && <span className="statusbar-git-file-dir">{dir}</span>}
                        </span>
                        <ChevronRight className="statusbar-git-row-arrow" size={12} aria-hidden="true" />
                      </button>
                    );
                  })
                )}
              </section>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="statusbar-git-history">
      <div className="statusbar-git-search-row statusbar-git-history-toolbar">
        <input
          ref={searchRef}
          type="search"
          className="statusbar-git-search"
          value={query}
          placeholder="搜索提交说明或 Hash…"
          aria-label="搜索提交历史"
          onChange={(event) => setQuery(event.target.value)}
        />
        {isCustomBranch ? (
          <button
            type="button"
            className="statusbar-git-branch-chip"
            title={`当前筛选分支：${branchFilter}（点击重置为当前分支）`}
            onClick={() => onBranchFilterChange('__current__')}
          >
            <GitBranch size={11} aria-hidden="true" />
            <span>{branchFilter}</span>
            <X size={11} aria-hidden="true" />
          </button>
        ) : (
          <div className="statusbar-git-scope-toggle" role="group" aria-label="提交范围">
            <button
              type="button"
              aria-pressed={branchFilter === '__current__'}
              onClick={() => onBranchFilterChange('__current__')}
            >
              当前
            </button>
            <button
              type="button"
              aria-pressed={branchFilter === '__all__'}
              onClick={() => onBranchFilterChange('__all__')}
            >
              全部
            </button>
          </div>
        )}
      </div>

      <div className="statusbar-git-list" role="list" aria-label="提交历史列表">
        {loading && rows.length === 0 ? (
          <div className="statusbar-git-empty">
            <LoadingIndicator />
            <span>正在读取提交历史…</span>
          </div>
        ) : error ? (
          <div className="statusbar-git-empty" role="alert">
            <span>{error}</span>
          </div>
        ) : rows.length === 0 ? (
          <div className="statusbar-git-empty">
            {debouncedQuery ? '没有匹配的提交记录' : '暂无提交记录'}
          </div>
        ) : (
          <>
            {rows.map((row) => {
              const refs = parseCommitRefs(row.refs);
              const shortHash = row.hash.slice(0, 7);
              return (
                <button
                  key={row.hash}
                  type="button"
                  role="listitem"
                  className="statusbar-git-history-row"
                  title={`${row.subject}\n${shortHash} · ${row.author} · ${formatExactDate(row.date)}`}
                  onClick={() => onSelectHash(row.hash)}
                >
                  <div className="statusbar-git-history-main">
                    <span className="statusbar-git-history-subject">{row.subject || '(无提交说明)'}</span>
                    {refs.length > 0 && (
                      <span className="statusbar-git-history-refs">
                        {refs.map((chip) => (
                          <span key={`${chip.kind}:${chip.label}`} className={`statusbar-git-ref-pill is-${chip.kind}`}>
                            {chip.label}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                  <div className="statusbar-git-history-sub">
                    <code>{shortHash}</code>
                    <span aria-hidden="true">·</span>
                    <span className="statusbar-git-history-author">{row.author}</span>
                    <span className="statusbar-git-history-date">{formatRelativeDate(row.date)}</span>
                  </div>
                </button>
              );
            })}
            {more && (
              <button
                type="button"
                className="statusbar-git-load-more"
                disabled={loadingMore}
                onClick={() => void fetchHistory(rows.length, true)}
              >
                {loadingMore ? <LoadingIndicator /> : null}
                <span>{loadingMore ? '正在加载…' : `加载更多（已显示 ${rows.length} / ${total}）`}</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
