import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  FileCode2,
  GitBranchPlus,
  GitCommitHorizontal,
  GitMerge,
  History as HistoryIcon,
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  Undo2,
  X,
} from 'lucide-react';
import { BranchIcon } from './git-icons';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { GitAction, GitDiffSource, GitHistoryRow, GitResetMode } from '../../types/git-types';
import { useGitRead } from './useGitTools';
import { GitFileList } from './GitFileList';
import './styles/git-history.css';

const lanes = ['color-mix(in srgb, var(--accent) 75%, var(--text))', 'var(--info)', 'var(--warning)', 'var(--success)', 'var(--text-2)'];
const rowHeight = 48;
const connectorHeight = 12;
const columnStep = 8;
const listDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const detailDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeStyle: 'short' });
const changeNames: Record<string, string> = { A: '新增', D: '删除', M: '修改', R: '重命名', C: '复制', T: '类型变更' };

// Every row shares the same lane scale, including the connector lines between merges.
function CommitGraph({ row, width, first, last }: { row: GitHistoryRow; width: number; first: boolean; last: boolean }) {
  const height = rowHeight + row.connectors.length * connectorHeight;
  return <svg aria-hidden="true" focusable="false" viewBox={'0 0 ' + width + ' ' + height} style={{ height }}
    preserveAspectRatio="none" className="git-commit-graph">
    {[row.graph, ...row.connectors].map((line, i) => {
      const top = i ? rowHeight + (i - 1) * connectorHeight : 0;
      const bottom = i ? top + connectorHeight : rowHeight;
      const middle = (top + bottom) / 2;
      return [...line.trimEnd()].map((ch, j) => {
        if (ch === ' ') return null;
        const x = j * columnStep + 6;
        const color = lanes[Math.round(j / 2) % lanes.length];
        const start = first && ch === '*' ? middle : top;
        const end = last && ch === '*' && !row.connectors.length ? middle : bottom;
        let d = 'M' + x + ' ' + start + 'V' + end;
        if (ch === '/' || ch === '\\') {
          const step = ch === '/' ? -columnStep : columnStep;
          d = 'M' + (x - step) + ' ' + top + 'C' + (x - step) + ' ' + middle + ' ' + (x + step) + ' ' + middle + ' ' + (x + step) + ' ' + bottom;
        } else if (ch === '-' || ch === '_' || ch === '.') {
          d = 'M' + (x - columnStep / 2) + ' ' + middle + 'h' + columnStep;
        }
        return <g key={i + '-' + j}>
          <path d={d} stroke={color} fill="none" strokeWidth="1.5" />
          {ch === '*' && <circle cx={x} cy={middle} r="3.5" fill="var(--surface)" stroke={color} strokeWidth="2" />}
        </g>;
      });
    })}
  </svg>;
}

function CommitRefs({ refs }: { refs: string }) {
  const entries = refs.split(', ');
  const first = entries[0];
  const current = first === 'HEAD' || first.startsWith('HEAD -> ');
  const tag = first.startsWith('tag: ');
  const Icon = tag ? Tag : BranchIcon;
  return <span className="git-history-refs" aria-label={refs} title={refs}>
    <span className="git-history-ref" data-kind={current ? 'current' : tag ? 'tag' : 'branch'}>
      <Icon aria-hidden="true" /><span>{first.replace(/^(HEAD -> |tag: )/, '')}</span>
    </span>
    {entries.length > 1 && <small>+{entries.length - 1}</small>}
  </span>;
}

type HistoryProps = {
  sessionId: string;
  revision: number;
  repoRoot?: string;
  currentBranch?: string;
  busy?: boolean;
  disabled?: boolean;
  execute?: (action: GitAction, detail?: string) => Promise<boolean>;
  openFile?: (root: string, path: string) => void;
  onOpenDiff: (source: GitDiffSource) => void;
};

const DETAIL_RATIO_KEY = 'pi-studio:git-history-detail-ratio';
const DEFAULT_DETAIL_RATIO = 56;
const MIN_DETAIL_RATIO = 28;
const MAX_DETAIL_RATIO = 82;

function clampRatio(value: number): number {
  return Math.max(MIN_DETAIL_RATIO, Math.min(MAX_DETAIL_RATIO, Math.round(value)));
}

function loadDetailRatio(): number {
  try {
    const raw = Number(localStorage.getItem(DETAIL_RATIO_KEY));
    if (Number.isFinite(raw) && raw >= MIN_DETAIL_RATIO && raw <= MAX_DETAIL_RATIO) {
      return raw;
    }
  } catch { /* ignore */ }
  return DEFAULT_DETAIL_RATIO;
}

function CommitDetailPane({
  sessionId,
  hash,
  revision,
  expanded,
  style,
  onToggleExpand,
  onOpenDiff,
  onClose,
  onContextFile,
}: {
  sessionId: string;
  hash: string;
  revision: number;
  expanded: boolean;
  style?: CSSProperties;
  onToggleExpand: () => void;
  onOpenDiff: (source: GitDiffSource) => void;
  onClose: () => void;
  onContextFile: (event: React.MouseEvent, file: { path: string; previousPath?: string }) => void;
}) {
  const { data, error } = useGitRead(sessionId, 'detail', { hash }, revision);
  const [copied, setCopied] = useState(false);

  function copyHash() {
    void navigator.clipboard.writeText(hash).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  return <section
    className={`git-commit-detail git-history-detail-pane${expanded ? ' is-expanded' : ''}`}
    style={style}
    aria-label="提交详情"
  >
    <div className="git-detail-header">
      <div className="git-detail-navigation">
        <button
          type="button"
          className="git-commit-id-copy"
          title={`点击复制完整哈希 ${hash}`}
          onClick={copyHash}
        >
          <GitCommitHorizontal aria-hidden="true" />
          <code className="git-full-hash">{hash.slice(0, 10)}</code>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </button>
        <div className="git-detail-nav-actions">
          <button
            type="button"
            className="icon-button git-detail-icon-btn"
            aria-label={expanded ? '恢复分栏视图' : '放大详情面板'}
            title={expanded ? '恢复分栏视图' : '放大详情面板'}
            onClick={onToggleExpand}
          >
            {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="icon-button git-detail-icon-btn"
            aria-label="收起提交详情"
            title="收起详情"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      {data && <>
        <header className="git-detail-heading">
          <h3>{data.message.split('\n')[0] || '无提交说明'}</h3>
          <div className="git-detail-byline">
            <span className="git-detail-author">{data.author}</span>
            {data.email && <span className="git-detail-email">{data.email}</span>}
            <time dateTime={data.date}>{detailDate.format(new Date(data.date))}</time>
          </div>
        </header>
        {data.message.includes('\n') && <p className="git-message-body">{data.message.slice(data.message.indexOf('\n')).trim()}</p>}
        {data.parents.length > 1 && <p className="git-detail-parents"><GitMerge aria-hidden="true" />合并提交 · 相对第一父提交 <code>{data.parents[0].slice(0, 8)}</code></p>}
      </>}
    </div>
    {!data && error && <p className="git-history-feedback git-detail-state" role="alert">{error}</p>}
    {!data && !error && <div className="git-detail-state"><LoadingState variant="section">正在读取提交…</LoadingState></div>}
    {data && (
      <section className="git-detail-paths" aria-label="变更文件">
        <h4><span>变更文件</span><small>{data.files.length}</small></h4>
        {!data.files.length && <p className="git-history-feedback git-detail-state">这次提交没有文件变更。</p>}
        {data.files.length > 0 && (
          <GitFileList files={data.files} className="git-detail-file-list">{file => {
            const split = file.path.lastIndexOf('/');
            const directory = file.path.slice(0, split + 1);
            const status = file.code[0];
            return <button
              key={file.path}
              className="git-history-file"
              type="button"
              title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}
              onClick={() => onOpenDiff({ layer: 'commit', hash, path: file.path, previousPath: file.previousPath })}
              onContextMenu={(event) => onContextFile(event, file)}
            >
              <FileKindIcon path={file.path} />
              <span className="git-detail-path"><strong>{file.path.slice(split + 1)}</strong>
                {(file.previousPath || directory) && <small>{file.previousPath ? '原路径 ' + file.previousPath : directory}</small>}
              </span>
              <span className="git-detail-change" data-change={status} title={file.code}>{changeNames[status] || file.code}</span>
            </button>;
          }}</GitFileList>
        )}
      </section>
    )}
  </section>;
}

const RESET_MODES: readonly { value: GitResetMode; label: string; description: string }[] = [
  { value: 'soft', label: 'Soft', description: '仅移动分支指针，保留所有变更在暂存区。' },
  { value: 'mixed', label: 'Mixed（推荐）', description: '移动分支指针并取消暂存，保留工作区文件修改。' },
  { value: 'hard', label: 'Hard（危险）', description: '移动分支指针并彻底丢弃之后所有提交与本地修改！' },
];

export function GitHistory({
  sessionId,
  revision,
  repoRoot,
  currentBranch,
  busy = false,
  disabled = false,
  execute,
  openFile,
  onOpenDiff,
}: HistoryProps) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState<string>('__all__');
  const [offset, setOffset] = useState(0);
  const [jump, setJump] = useState('');
  const [selectedHash, setSelectedHash] = useState('');
  const [detailRatio, setDetailRatio] = useState(loadDetailRatio);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: MenuAction[]; label: string } | null>(null);
  const [branchDialog, setBranchDialog] = useState<{ hash: string; subject: string; name: string } | null>(null);
  const [resetDialog, setResetDialog] = useState<{ hash: string; subject: string; mode: GitResetMode } | null>(null);

  function saveDetailRatio(next: number) {
    const clamped = clampRatio(next);
    setDetailRatio(clamped);
    try { localStorage.setItem(DETAIL_RATIO_KEY, String(clamped)); } catch { /* ignore */ }
  }

  function startSplitDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !splitRef.current) return;
    event.preventDefault();
    const container = splitRef.current;
    const rect = container.getBoundingClientRect();
    if (rect.height <= 0) return;
    setDraggingSplit(true);
    let latest = detailRatio;

    const onMove = (moveEvent: PointerEvent) => {
      const next = ((rect.bottom - moveEvent.clientY) / rect.height) * 100;
      latest = clampRatio(next);
      setDetailRatio(latest);
    };
    const onUp = () => {
      setDraggingSplit(false);
      saveDetailRatio(latest);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  useEffect(() => {
    const timeout = setTimeout(() => { setOffset(0); setJump(''); setSearch(query.trim()); }, 180);
    return () => clearTimeout(timeout);
  }, [query]);

  const { data, error } = useGitRead(sessionId, 'history', { query: search, offset, branch: branchFilter }, revision);

  const branchOptions = [
    { value: '__all__', label: '全部分支' },
    { value: '__current__', label: currentBranch ? `当前分支 (${currentBranch})` : '当前分支 (HEAD)' },
  ];

  let graphColumns = 1;
  for (const row of data?.rows || []) {
    for (const line of [row.graph, ...row.connectors]) graphColumns = Math.max(graphColumns, line.trimEnd().length);
  }
  const graphWidth = (graphColumns - 1) * columnStep + 14;
  const pages = data ? Math.ceil(data.total / data.pageSize) : 0;
  const page = data ? Math.floor(data.offset / data.pageSize) + 1 : 0;
  function go(value: number) {
    if (!data || !Number.isInteger(value) || value < 1 || value > pages) return;
    setJump('');
    setOffset((value - 1) * data.pageSize);
  }

  function openCommitMenu(event: React.MouseEvent, row: GitHistoryRow) {
    event.preventDefault();
    event.stopPropagation();
    setSelectedHash(row.hash);
    const shortHash = row.hash.slice(0, 8);
    const items: MenuAction[] = [
      {
        label: '查看提交详情',
        icon: Eye,
        run: () => setSelectedHash(row.hash),
      },
      {
        label: `复制完整哈希 (${shortHash})`,
        icon: Copy,
        dividerBefore: true,
        run: () => { void navigator.clipboard.writeText(row.hash).catch(() => {}); },
      },
      {
        label: '复制短哈希',
        icon: Copy,
        run: () => { void navigator.clipboard.writeText(shortHash).catch(() => {}); },
      },
      {
        label: '复制提交说明',
        icon: Copy,
        run: () => { void navigator.clipboard.writeText(row.subject || '').catch(() => {}); },
      },
      ...(execute ? [
        {
          label: '基于此提交新建分支…',
          icon: GitBranchPlus,
          dividerBefore: true,
          disabled,
          run: () => setBranchDialog({ hash: row.hash, subject: row.subject, name: '' }),
        },
        {
          label: '检出此提交 (Checkout)',
          icon: HistoryIcon,
          disabled,
          run: () => { void execute({ kind: 'checkoutCommit', hash: row.hash }, shortHash); },
        },
        {
          label: '遴选到当前分支 (Cherry-Pick)',
          icon: Sparkles,
          dividerBefore: true,
          disabled,
          run: () => { void execute({ kind: 'cherryPick', hash: row.hash }, shortHash); },
        },
        {
          label: '还原此提交 (Revert Commit)',
          icon: Undo2,
          disabled,
          run: () => { void execute({ kind: 'revertCommit', hash: row.hash }, shortHash); },
        },
        {
          label: '重置当前分支到此提交…',
          icon: RotateCcw,
          destructive: true,
          dividerBefore: true,
          disabled,
          run: () => setResetDialog({ hash: row.hash, subject: row.subject, mode: 'mixed' }),
        },
      ] : []),
    ];
    setContextMenu({ x: event.clientX, y: event.clientY, items, label: `提交 ${shortHash} 操作` });
  }

  function openCommitFileMenu(event: React.MouseEvent, file: { path: string; previousPath?: string }) {
    event.preventDefault();
    event.stopPropagation();
    const items: MenuAction[] = [
      {
        label: '查看此次提交差异',
        icon: Eye,
        run: () => onOpenDiff({ layer: 'commit', hash: selectedHash, path: file.path, previousPath: file.previousPath }),
      },
      ...(openFile && repoRoot ? [{
        label: '打开当前本地文件',
        icon: FileCode2,
        run: () => openFile(repoRoot, file.path),
      }] : []),
      {
        label: '复制相对路径',
        icon: Copy,
        dividerBefore: true,
        run: () => { void navigator.clipboard.writeText(file.path).catch(() => {}); },
      },
    ];
    setContextMenu({ x: event.clientX, y: event.clientY, items, label: `${file.path} 操作` });
  }

  return <section className={`git-history ${selectedHash ? 'has-detail' : ''}${detailExpanded && selectedHash ? ' is-detail-expanded' : ''}${draggingSplit ? ' is-resizing' : ''}`} aria-label="提交历史">
    <div className="git-history-toolbar">
      <label className="git-search"><Search aria-hidden="true" /><input type="search" value={query} aria-label="搜索提交" placeholder="搜索提交说明或哈希"
        onChange={e => setQuery(e.target.value)} /></label>
      <div className="git-history-branch-filter">
        <Select
          label="按分支筛选提交历史"
          value={branchFilter}
          options={branchOptions}
          onChange={(value) => { setOffset(0); setBranchFilter(value); }}
        />
      </div>
    </div>

    {error && <p className="git-history-feedback" role="alert">{error}</p>}
    {!error && !data && <LoadingState variant="section">正在读取历史…</LoadingState>}
    {data && !data.rows.length && <p className="git-history-feedback">{search ? '没有匹配的提交' : '还没有提交'}</p>}

    {((data && data.rows.length > 0) || selectedHash) && (
      <div className="git-history-split" ref={splitRef}>
        {data && data.rows.length > 0 && !(detailExpanded && selectedHash) && <div className="git-history-list" style={{
          '--git-graph-width': graphWidth + 'px',
          '--git-history-row-height': rowHeight + 'px',
        } as CSSProperties}>
          {data.rows.map((row, i) => <button
            type="button"
            key={row.hash}
            className="git-history-row"
            aria-current={selectedHash === row.hash ? 'true' : undefined}
            onClick={() => {
              if (selectedHash === row.hash) {
                setSelectedHash('');
                setDetailExpanded(false);
              } else {
                setSelectedHash(row.hash);
              }
            }}
            onContextMenu={(event) => openCommitMenu(event, row)}
          >
            <CommitGraph row={row} width={graphWidth} first={!data.offset && i === 0} last={!data.more && i === data.rows.length - 1} />
            <span className="git-history-subject"><strong title={row.subject}>{row.subject || '无提交说明'}</strong>
              <span className="git-history-meta"><span className="git-author">{row.author}</span><span aria-hidden="true">·</span>
                <time dateTime={row.date}>{listDate.format(new Date(row.date))}</time></span>
            </span>
            <span className="git-history-aside">{row.refs && <CommitRefs refs={row.refs} />}<code>{row.hash.slice(0, 8)}</code></span>
          </button>)}
        </div>}

        {selectedHash && !detailExpanded && (
          <div
            className={`git-history-splitter${draggingSplit ? ' is-dragging' : ''}`}
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动调整提交详情高度"
            aria-valuemin={MIN_DETAIL_RATIO}
            aria-valuemax={MAX_DETAIL_RATIO}
            aria-valuenow={detailRatio}
            tabIndex={0}
            title="上下拖动调整详情高度，双击恢复默认比例"
            onPointerDown={startSplitDrag}
            onDoubleClick={() => saveDetailRatio(DEFAULT_DETAIL_RATIO)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') { e.preventDefault(); saveDetailRatio(detailRatio + 6); }
              else if (e.key === 'ArrowDown') { e.preventDefault(); saveDetailRatio(detailRatio - 6); }
              else if (e.key === 'Home') { e.preventDefault(); saveDetailRatio(MAX_DETAIL_RATIO); }
              else if (e.key === 'End') { e.preventDefault(); saveDetailRatio(MIN_DETAIL_RATIO); }
            }}
          >
            <span className="git-history-splitter-handle" aria-hidden="true" />
          </div>
        )}

        {selectedHash && (
          <CommitDetailPane
            sessionId={sessionId}
            hash={selectedHash}
            key={selectedHash}
            revision={revision}
            expanded={detailExpanded}
            style={detailExpanded ? undefined : { flexBasis: `${detailRatio}%` }}
            onToggleExpand={() => setDetailExpanded((v) => !v)}
            onOpenDiff={onOpenDiff}
            onClose={() => { setSelectedHash(''); setDetailExpanded(false); }}
            onContextFile={openCommitFileMenu}
          />
        )}
      </div>
    )}

    {data && pages > 0 && !(detailExpanded && selectedHash) && <nav className="git-pages" aria-label="提交历史分页">
      <span>第 {page} / {pages} 页 · 共 {data.total} 次提交</span>
      {pages > 1 && <div className="git-pages-controls"><button type="button" disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeft />上一页</button>
        <form onSubmit={e => { e.preventDefault(); go(Number(jump)); }}><input inputMode="numeric" aria-label="跳转页码" placeholder={String(page)} value={jump}
          onChange={e => setJump(e.target.value.replace(/[^\d]/g, ''))} /><button type="submit" disabled={!jump}>跳转</button></form>
        <button type="button" disabled={page >= pages} onClick={() => go(page + 1)}>下一页<ChevronRight /></button></div>}
    </nav>}

    {contextMenu && (
      <ActionMenu
        x={contextMenu.x}
        y={contextMenu.y}
        className="git-action-menu"
        label={contextMenu.label}
        items={contextMenu.items}
        onClose={() => setContextMenu(null)}
      />
    )}

    {branchDialog && execute && (
      <SettingsDialog
        title="基于此提交新建分支"
        description={`起点提交：${branchDialog.hash.slice(0, 8)} · ${branchDialog.subject || '无提交说明'}`}
        action="创建并切换"
        busy={busy}
        loading={false}
        unavailable={disabled || !branchDialog.name.trim()}
        error={null}
        onClose={() => setBranchDialog(null)}
        onSubmit={async () => {
          const name = branchDialog.name.trim();
          if (!name) return;
          if (await execute({ kind: 'createBranchAt', hash: branchDialog.hash, name }, name)) {
            setBranchDialog(null);
          }
        }}
      >
        <label className="git-dialog-field">
          <span>新分支名称</span>
          <input
            type="text"
            autoFocus
            placeholder="例如：feat/from-commit"
            value={branchDialog.name}
            onChange={(e) => setBranchDialog({ ...branchDialog, name: e.target.value })}
          />
        </label>
      </SettingsDialog>
    )}

    {resetDialog && execute && (
      <SettingsDialog
        title="重置当前分支到此提交"
        description={`目标提交：${resetDialog.hash.slice(0, 8)} · ${resetDialog.subject || '无提交说明'}`}
        action={`确认 Reset (${resetDialog.mode})`}
        busy={busy}
        loading={false}
        unavailable={disabled}
        error={null}
        onClose={() => setResetDialog(null)}
        onSubmit={async () => {
          if (await execute({ kind: 'resetBranch', hash: resetDialog.hash, mode: resetDialog.mode }, resetDialog.hash.slice(0, 8))) {
            setResetDialog(null);
          }
        }}
      >
        <div className="git-reset-modes" role="radiogroup" aria-label="Reset 模式">
          {RESET_MODES.map((option) => (
            <label key={option.value} className={`git-reset-mode ${resetDialog.mode === option.value ? 'is-selected' : ''}`}>
              <input
                type="radio"
                name="git-reset-mode"
                value={option.value}
                checked={resetDialog.mode === option.value}
                onChange={() => setResetDialog({ ...resetDialog, mode: option.value })}
              />
              <span>
                <strong>{option.label}</strong>
                <small>{option.description}</small>
              </span>
            </label>
          ))}
        </div>
      </SettingsDialog>
    )}
  </section>;
}
