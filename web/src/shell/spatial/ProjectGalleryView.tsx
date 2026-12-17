import { PageLoading } from '../../shared/ui/PageLoading';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ChevronLeft, GripVertical, Search, Trash2 } from 'lucide-react';
import type { TeamBot, TeamEngineInfo, TeamThread, TeamThreadCreateInput, TeamThreadLaunchMode } from '../../types/team';
import { BoardThumbnailSvg } from '../../shared/sketch/BoardThumbnailSvg';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { ENGINE_META } from '../../features/team/TeamEngineBadge';
import { formatRelativeTime } from '../../features/team/team-display';
import { indexBoards, reorderBoardIds, sortGalleryBoards, type GallerySortDir, type GallerySortMode } from './boards';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { summarizeBoardError } from '../../features/team/thread-error';
import { ThreadModelPicker, type Executor, type ExecutorChoice } from '../../features/team/ThreadModelPicker';
import { BoardDrawToggle } from '../../features/team/BoardDrawToggle';
import { TeamRichComposer, type TeamComposerSubmitPayload } from '../../features/team/TeamRichComposer';
import { BoardStatus } from './BoardStatus';
import { ProjectCover } from './ProjectCover';
import { boardCover } from './project-covers';
import plates from './covers/boards.webp';

type ProjectGalleryViewProps = {
  cwd: string;
  projectName: string;
  cover?: number;
  onBack: () => void;
  loadingBoards: boolean;
  threads: TeamThread[];
  bots: TeamBot[];
  focusComposer: boolean;
  drafts: Map<string, string>;
  onOpenBoard: (threadId: string) => void;
  onQuickCreate: (input: TeamThreadCreateInput) => Promise<void>;
  onDeleteBoard?: (thread: TeamThread) => Promise<void>;
};

const modes: Array<{ value: TeamThreadLaunchMode; label: string; description: string; placeholder: string }> = [
  { value: 'direct', label: '直接执行', description: '立即开始执行，不先出计划', placeholder: '描述要完成的任务…' },
  { value: 'plan', label: '先做计划', description: '先拆解步骤，确认后再推进', placeholder: '描述目标，先生成可修改的执行计划…' },
  { value: 'autonomous', label: '自动交付', description: '自动拆解并行，验收通过后合入', placeholder: '描述需求和验收标准，系统会自动拆解并在本地交付…' },
  { value: 'race', label: '对比两种方案', description: '并行生成两套方案，由你择优', placeholder: '描述任务，两个方案将在独立副本中并行执行…' },
];

function GalleryEmptyArt() {
  return (
    <div className="spatial-gallery-empty-art" aria-hidden="true">
      <div className="spatial-empty-orbit" />
      <svg className="spatial-empty-wires" viewBox="0 0 260 124" fill="none">
        <path d="M130 34 C130 56, 76 52, 68 72" stroke="var(--border-strong)" strokeWidth="1.2" strokeDasharray="3.5 3.5" strokeLinecap="round" />
        <path d="M130 34 C130 56, 184 52, 192 72" stroke="var(--accent-border)" strokeWidth="1.25" strokeLinecap="round" />
        <circle cx="130" cy="34" r="3" fill="var(--spatial-card)" stroke="var(--accent-border)" strokeWidth="1.25" />
      </svg>
      <div className="spatial-empty-node is-root">
        <span className="spatial-empty-dot" />
        <span className="spatial-empty-bar is-wide" />
      </div>
      <div className="spatial-empty-node is-left">
        <span className="spatial-empty-bar is-short" />
        <span className="spatial-empty-bar" />
      </div>
      <div className="spatial-empty-node is-right">
        <span className="spatial-empty-bar is-accent" />
        <span className="spatial-empty-bar is-mid" />
      </div>
    </div>
  );
}

function QuickLaunch({
  bots,
  cwd,
  drafts,
  focusComposer,
  onQuickCreate,
}: Pick<ProjectGalleryViewProps, 'cwd' | 'drafts' | 'bots' | 'focusComposer' | 'onQuickCreate'>) {
  const [prompt, setPrompt] = useState(() => drafts.get(cwd) || '');
  const [mode, setMode] = useState<TeamThreadLaunchMode>('direct');
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [defaultEngineId, setDefaultEngineId] = useState('');
  const [actor, setActor] = useState<ExecutorChoice>({ actor: '', model: '' });
  const [pair, setPair] = useState<ExecutorChoice[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void Promise.all([
      window.piApi.teamEngines(),
      window.piApi.teamSettings().catch(() => null),
    ]).then(([list, settings]) => {
      if (!active) return;
      setEngines(list.filter(engine => engine.available && engine.group !== 'custom'));
      if (settings?.defaultEngineId !== undefined) setDefaultEngineId(settings.defaultEngineId || '');
    }).catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, []);

  const options: Executor[] = [
    ...bots.map(bot => ({ value: 'bot:' + bot.id, label: bot.name, engineId: bot.engineId || 'pi-studio',
      avatarId: bot.avatarId,
      remote: !!bot.executionHostId && bot.executionHostId !== 'local', preset: bot.engineModel || '', presetReasoning: bot.engineReasoning })),
    ...engines.map(engine => ({ value: engine.id, engineId: engine.id, label: engine.group === 'builtin' ? 'Weave' : engine.name })),
  ];
  const actorInput = ({ actor, model, reasoning }: ExecutorChoice) => {
    const item = options.find(o => o.value === actor);
    const bot = bots.find(b => 'bot:' + b.id === actor);
    return { engineId: item?.engineId || '', model: model || item?.preset || '',
      reasoning: reasoning ?? (!model ? item?.presetReasoning : undefined) ?? 'default',
      ...(bot && { botPresetId: bot.id, executionHostId: bot.executionHostId, permissionMode: bot.enginePermissionMode }) };
  };
  const choices = [0, 1].map(i => pair[i] ?? { actor: options[i]?.value || '', model: '' });
  const validPair = choices.every(c => options.some(o => o.value === c.actor))
    && (choices[0].actor !== choices[1].actor || actorInput(choices[0]).model !== actorInput(choices[1]).model
      || actorInput(choices[0]).reasoning !== actorInput(choices[1]).reasoning);
  const canSubmit = !!prompt.trim() && !creating && (mode !== 'race' || validPair);
  const submit = async (payload: TeamComposerSubmitPayload) => {
    if (!payload.text || creating || (mode === 'race' && !validPair)) return false;
    if (mode !== 'race' && actor.actor.startsWith('bot:') && !options.some(option => option.value === actor.actor)) {
      setError('所选智能体已被删除，请重新选择执行者。');
      return false;
    }
    setCreating(true);
    setError('');
    try {
      await onQuickCreate({
        prompt: payload.text,
        launchMode: mode,
        autoStart: true,
        ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
        ...(payload.images.length > 0 ? { images: payload.images } : {}),
        ...(mode === 'race' ? {
          isolation: 'worktree',
          variants: choices.map(value => ({ ...actorInput(value), label: options.find(option => option.value === value.actor)?.label })),
        } : actorInput(actor)),
      });
      if (drafts.get(cwd) === prompt) drafts.delete(cwd);
      setPrompt('');
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setCreating(false);
    }
  };

  const activePlaceholder = (modes.find(item => item.value === mode)?.placeholder || '描述要完成的任务…') + '（# 智能体 · @ 文件 · $ 技能/MCP/插件）';

  return (
    <TeamRichComposer
      scope={`launch:${cwd}`}
      cwd={cwd}
      value={prompt}
      onChange={value => {
        setPrompt(value);
        if (value) drafts.set(cwd, value);
        else drafts.delete(cwd);
      }}
      collapsible={mode !== 'race' && mode !== 'autonomous' && !error}
      collapsedPlaceholder="描述任务，新建画板…"
      placeholder={activePlaceholder}
      ariaLabel="新画板任务"
      disabled={creating}
      canSubmit={canSubmit}
      submitting={creating}
      autoFocus={focusComposer}
      showDictation
      variant="launch"
      className="spatial-quick-launch"
      submitAriaLabel={creating ? '正在创建…' : mode === 'autonomous' ? '开始自动交付' : mode === 'plan' ? '生成计划' : mode === 'race' ? '开始对比' : '开始任务'}
      tools={
        <>
          <Select label="执行方式" menuClassName="spatial-picker" value={mode} options={modes}
            disabled={creating} onChange={value => {
              setMode(value as TeamThreadLaunchMode);
              if (value === 'autonomous' && !actor.actor) {
                const leaders = bots.filter(b => b.roleKind === 'lead' && b.engineId === 'pi-studio' && b.enginePermissionMode === 'full_auto' && (!b.executionHostId || b.executionHostId === 'local'));
                if (leaders.length === 1) setActor({ actor: 'bot:' + leaders[0].id, model: '' });
              }
            }} />
          <BoardDrawToggle disabled={creating} />
        </>
      }
      footerExtra={
        mode === 'race' ? choices.map((value, i) => (
          <div key={i} className="spatial-actor">
            <span>{i === 0 ? 'A' : 'B'}</span>
            <ThreadModelPicker cwd={cwd} disabled={creating} label={'方案 ' + (i === 0 ? 'A' : 'B')} value={value}
              executors={options} onChange={next => setPair(choices.map((v, index) => index === i ? next : v))} />
          </div>
        )) : <ThreadModelPicker cwd={cwd} disabled={creating} label="选择执行者" value={actor} onChange={setActor}
          defaultEngineId={defaultEngineId} onDefaultEngineChange={setDefaultEngineId}
          executors={[{ value: '', label: '默认引擎', engineId: '' }, ...options]} />
      }
      statusRow={
        <>
          {mode === 'autonomous' && <span className="spatial-launch-hint">自动分派并合入当前本地分支。使用受信任的验收命令，未配置时运行 node --test。</span>}
          {mode === 'race' && !validPair && <span className="spatial-launch-hint" role="status">请为 A 和 B 选择不同的执行者或模型。</span>}
          {error && <span className="spatial-error" role="alert">{error}</span>}
        </>
      }
      onSubmit={submit}
    />
  );
}

// The four 957 × 266 artwork windows share one sheet, with uneven gutters.
const platePositions = [6.10, 34.69, 62.70, 90.93];

const filters = { all: '全部', needs_you: '待处理', running: '进行中', answered: '已回复', ready: '待审阅', pending: '待启动', settled: '已完成' };

type SortPreference = { mode: GallerySortMode; dir: GallerySortDir };
const SORT_OPTIONS = [
  { mode: 'updated', dir: 'desc', label: '最近更新' },
  { mode: 'updated', dir: 'asc', label: '最早更新' },
  { mode: 'created', dir: 'desc', label: '最近创建' },
  { mode: 'created', dir: 'asc', label: '最早创建' },
  { mode: 'name', dir: 'asc', label: '名称 A–Z' },
  { mode: 'name', dir: 'desc', label: '名称 Z–A' },
  { mode: 'status', dir: 'desc', label: '状态优先' },
  { mode: 'manual', dir: 'desc', label: '手动排序' },
] as const;

const SORT_PREF_KEY = 'studio.gallery.sort.v1';
const sortKey = ({ mode, dir }: SortPreference) => mode + '-' + dir;
const sortOptions = SORT_OPTIONS.map(item => ({ value: sortKey(item), label: item.label }));

function readSortPref(): SortPreference {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_PREF_KEY) || 'null');
    const match = SORT_OPTIONS.find(item => item.mode === raw?.mode
      && (item.mode === 'manual' || item.mode === 'status' || item.dir === raw?.dir));
    if (match) return { mode: match.mode, dir: match.dir };
  } catch { /* Ignore invalid local preferences. */ }
  return { mode: 'updated', dir: 'desc' };
}

function readManualOrder(cwd: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem('studio.gallery.order:' + cwd) || 'null');
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function ProjectGalleryView({ cwd, projectName, onBack, threads, onOpenBoard, onDeleteBoard, loadingBoards, ...launch }: ProjectGalleryViewProps) {
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [sortPref, setSortPref] = useState(readSortPref);
  const [manualOrder, setManualOrder] = useState<string[]>(() => readManualOrder(cwd));
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const { projects, children } = useMemo(() => indexBoards(threads), [threads]);
  const roots = projects.get(cwd) || [];
  const stateOf = (t: TeamThread) => t.internalSubstate === 'answered' ? 'answered' : t.displayState;
  const matches = useMemo(() => search ? roots.filter(t =>
    [t.title, t.description, t.resultEnvelope?.summary, t.branchName, '#' + t.seqNo]
      .some(text => text?.toLocaleLowerCase().includes(search))) : roots, [roots, search]);
  const visible = useMemo(
    () => sortGalleryBoards(
      matches.filter(t => filter === 'all' || stateOf(t) === filter),
      sortPref.mode,
      sortPref.dir,
      manualOrder,
    ),
    [matches, filter, sortPref.mode, sortPref.dir, manualOrder],
  );

  const updateSortPref = (next: SortPreference) => {
    setSortPref(next);
    try { localStorage.setItem(SORT_PREF_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const commitReorder = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const nextOrder = reorderBoardIds(visible.map(t => t.id), manualOrder, sourceId, targetId);
    setManualOrder(nextOrder);
    try { localStorage.setItem('studio.gallery.order:' + cwd, JSON.stringify(nextOrder)); } catch { /* ignore */ }
    if (sortPref.mode !== 'manual') {
      updateSortPref({ mode: 'manual', dir: 'desc' });
    }
  };

  const handleDeleteBoard = async (thread: TeamThread) => {
    if (!onDeleteBoard || deletingId) return;
    const ok = await confirmation.confirm({
      title: `永久删除画板「${thread.title}」？`,
      description: '将停止运行中的任务并删除该画板的对话记录、子任务与临时代码副本。此操作无法恢复。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    setDeletingId(thread.id);
    try {
      await onDeleteBoard(thread);
      toast.success('已删除画板');
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setDeletingId(null);
    }
  };

  function renderCard(thread: TeamThread, allowDrag = false, index = 0) {
    const workers = children.get(thread.id) || [];
    const engine = ENGINE_META[thread.engineId]?.shortName || thread.engineId;
    const executor = launch.bots.find(bot => bot.id === thread.botPresetId)?.name || engine;
    const summary = (thread.lastError && thread.displayState === 'needs_you' && summarizeBoardError(thread.lastError))
      || thread.resultEnvelope?.summary || (thread.description !== thread.title && thread.description)
      || thread.branchName || (executor + ' · #' + thread.seqNo);
    const artwork = boardCover(thread.id, thread.title);
    const isDragging = dragId === thread.id;
    const isDropTarget = dropTargetId === thread.id && dragId !== null && dragId !== thread.id;
    return (
      <article
        key={thread.id}
        draggable={allowDrag}
        data-card-state={stateOf(thread)}
        style={{ '--card-i': index } as CSSProperties}
        className={`spatial-board-card${isDragging ? ' is-dragging' : ''}${isDropTarget ? ' is-drop-target' : ''}`}
        onDragStart={allowDrag ? (e) => {
          setDragId(thread.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', thread.id);
        } : undefined}
        onDragOver={allowDrag ? (e) => {
          if (!dragId || dragId === thread.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropTargetId !== thread.id) setDropTargetId(thread.id);
        } : undefined}
        onDragLeave={allowDrag ? () => {
          if (dropTargetId === thread.id) setDropTargetId(null);
        } : undefined}
        onDrop={allowDrag ? (e) => {
          e.preventDefault();
          const sourceId = dragId || e.dataTransfer.getData('text/plain');
          commitReorder(sourceId, thread.id);
          setDragId(null);
          setDropTargetId(null);
        } : undefined}
        onDragEnd={allowDrag ? () => {
          setDragId(null);
          setDropTargetId(null);
        } : undefined}
      >
        <button
          type="button"
          className="spatial-board-open"
          title={`${thread.title} · #${thread.seqNo} · ${executor}\n${summary}`}
          aria-label={`打开画板 ${thread.title}`}
          onClick={() => { if (!dragId) onOpenBoard(thread.id); }}
        />
        <div className="gallery-preview">
          {workers.length ? <>
            <BoardThumbnailSvg data={{ state: thread.displayState, hasWinner: !!thread.winnerThreadId, childCount: workers.length }} />
            <div className="gallery-workers">
              {workers.slice(0, 3).map(worker => <span key={worker.id}>
                <i className="spatial-state-dot" data-state={stateOf(worker)} />
                <span>{worker.title}</span>
                <small>{filters[stateOf(worker)]}</small>
              </span>)}
              {workers.length > 3 && <small>另有 {workers.length - 3} 个分支</small>}
            </div>
          </> : artwork.plate !== undefined
            ? <span className="gallery-plate" aria-hidden="true" style={{
                backgroundImage: `url("${plates}")`, backgroundPositionY: platePositions[artwork.plate] + '%',
              }} />
            : <ProjectCover value={artwork.cover} />}
        </div>
        <span className="gallery-actions">
          {allowDrag && <GripVertical size={13} className="spatial-board-grip" aria-hidden="true" />}
          {onDeleteBoard && (
            <button
              type="button"
              className="spatial-card-delete spatial-board-delete"
              aria-label={`删除画板 ${thread.title}`}
              title="删除画板"
              draggable={false}
              disabled={deletingId === thread.id}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void handleDeleteBoard(thread);
              }}
            >
              <Trash2 size={13} />
            </button>
          )}
        </span>
        <div className="gallery-caption">
          <strong>{thread.title}</strong>
          <BoardStatus board={thread} />
          <span className="gallery-summary">
            <span>{summary}</span>
            {thread.changedFiles > 0 && <span className="spatial-diff-stat">
              <span className="spatial-diff-add">+{thread.addedLines}</span>
              <span className="spatial-diff-del">−{thread.removedLines}</span>
            </span>}
          </span>
          <time dateTime={new Date(thread.updatedAt).toISOString()}>{formatRelativeTime(thread.updatedAt)}</time>
        </div>
      </article>
    );
  }
  const statusOptions = (Object.keys(filters) as (keyof typeof filters)[]).flatMap<SelectOption>(key => {
    if (key === 'all') return [{ value: key, label: '全部状态' }];
    const count = matches.filter(t => stateOf(t) === key).length;
    return count || filter === key ? [{ value: key, label: filters[key] + ' ' + count }] : [];
  });
  const activeSummary = useMemo(() => {
    let running = 0;
    let needsYou = 0;
    for (const board of roots) {
      if (board.displayState === 'running') running += 1;
      else if (board.displayState === 'needs_you') needsYou += 1;
    }
    return { running, needsYou };
  }, [roots]);
  return (
    <div className="project-gallery" role="main" aria-label={projectName}>
      <div className="project-gallery-stage">
        <header className="gallery-header">
          <div className="gallery-identity">
            <button className="gallery-back" type="button" aria-label="返回项目空间" title="返回项目空间" onClick={onBack}>
              <ChevronLeft size={16} />
            </button>
            <div className="gallery-project-chip" title={cwd}>
              <h1>{projectName}</h1>
              {!loadingBoards && (
                <>
                  <span className="gallery-chip-sep" aria-hidden="true" />
                  <span className="gallery-chip-count">
                    {search || filter !== 'all' ? `${visible.length} / ${roots.length}` : roots.length}
                  </span>
                </>
              )}
            </div>
            {activeSummary.needsYou > 0 && (
              <span className="spatial-folder-pill" data-state="needs_you">
                <i className="spatial-state-dot" data-state="needs_you" />待处理 · {activeSummary.needsYou}
              </span>
            )}
            {activeSummary.running > 0 && (
              <span className="spatial-folder-pill" data-state="running">
                <LiveIndicatorGlyph />运行中 · {activeSummary.running}
              </span>
            )}
          </div>
          {!!roots.length && (
            <div className="gallery-list-actions">
              <label className="gallery-search">
                <Search size={14} aria-hidden="true" />
                <input type="search" aria-label="搜索画板" placeholder="搜索画板" value={query}
                  onChange={event => setQuery(event.target.value)} />
              </label>
              <div className="gallery-controls">
                <Select label="筛选画板状态" value={filter} options={statusOptions}
                  onChange={value => setFilter(value as keyof typeof filters)} />
                <Select label="画板排序" value={sortKey(sortPref)} options={sortOptions}
                  onChange={value => {
                    const next = SORT_OPTIONS.find(item => sortKey(item) === value);
                    if (next) updateSortPref({ mode: next.mode, dir: next.dir });
                  }} />
              </div>
            </div>
          )}
        </header>

        <div className="gallery-launch-wrap">
          <QuickLaunch cwd={cwd} {...launch} />
        </div>

        <div className="gallery-scroll" key={filter + ':' + search}>
          {loadingBoards ? <PageLoading>正在读取画板…</PageLoading> : visible.length ? (
            <div className="spatial-board-grid">
              {visible.map((t, i) => renderCard(t, true, i))}
            </div>
          ) : roots.length ? (
            <div className="spatial-empty-card spatial-filter-empty">
              <strong>没有符合条件的画板</strong>
              <span>当前筛选条件下暂无画板记录。</span>
              <button type="button" className="spatial-secondary-btn" onClick={() => { setQuery(''); setFilter('all'); }}>显示全部</button>
            </div>
          ) : (
            <section className="spatial-gallery-empty" aria-label="空白画板">
              <GalleryEmptyArt />
              <p className="spatial-gallery-empty-quote">空白是所有分支的起点</p>
            </section>
          )}
        </div>
      </div>
      {confirmation.dialog}
    </div>
  );
}
