import { PageLoading } from '../../shared/ui/PageLoading';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { ChevronDown, ChevronRight, GripVertical, Layers, Trash2 } from 'lucide-react';
import type { TeamBot, TeamEngineInfo, TeamThread, TeamThreadCreateInput, TeamThreadLaunchMode } from '../../types/team';
import { BoardThumbnailSvg } from '../../shared/sketch/BoardThumbnailSvg';
import { Select } from '../../shared/ui/Select';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { ENGINE_META, TeamEngineIcon } from '../../features/team/TeamEngineBadge';
import { formatRelativeTime } from '../../features/team/team-display';
import { boardLabels, indexBoards, reorderBoardIds, sortGalleryBoards, type GallerySortDir, type GallerySortMode } from './boards';
import { summarizeBoardError } from '../../features/team/thread-error';
import { ThreadModelPicker, type Executor, type ExecutorChoice } from '../../features/team/ThreadModelPicker';
import { BoardStyleProvider } from '../../features/team/BoardStyle';
import type { BoardStyle } from '../../types/team';
import { BoardDrawToggle } from '../../features/team/BoardDrawToggle';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from '../../features/team/TeamRichComposer';
import { BoardStatus } from './BoardStatus';

type ProjectGalleryViewProps = {
  cwd: string;
  projectName: string;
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
  { value: 'direct', label: '直接执行', description: '由一位执行者立即开始任务', placeholder: '描述要完成的任务…' },
  { value: 'plan', label: '先做计划', description: '先拆分步骤，等你批准后再分派', placeholder: '描述目标，先生成可修改的执行计划…' },
  { value: 'autonomous', label: '自动交付', description: '全自动主控分派任务，测试及独立审查通过后合入本地分支', placeholder: '描述需求和验收标准，主控会自动拆解并在本地交付…' },
  { value: 'race', label: '对比两种方案', description: '两位执行者并行工作，由你选择结果', placeholder: '描述任务，两个方案将在独立工作区并行执行…' },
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
  input,
}: Pick<ProjectGalleryViewProps, 'cwd' | 'drafts' | 'bots' | 'focusComposer' | 'onQuickCreate'> & {
  input: RefObject<TeamRichComposerHandle>;
}) {
  const [prompt, setPrompt] = useState(() => drafts.get(cwd) || '');
  const [mode, setMode] = useState<TeamThreadLaunchMode>('direct');
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [defaultEngineId, setDefaultEngineId] = useState('');
  const [actor, setActor] = useState<ExecutorChoice>({ actor: '', model: '' });
  const [pair, setPair] = useState<ExecutorChoice[]>([]);
  const [boardStyle, setBoardStyle] = useState<BoardStyle>('sketch');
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
        boardStyle,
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
      setBoardStyle('sketch');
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
      ref={input}
      scope={`launch:${cwd}`}
      cwd={cwd}
      value={prompt}
      onChange={value => {
        setPrompt(value);
        if (value) drafts.set(cwd, value);
        else drafts.delete(cwd);
      }}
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
          <BoardStyleProvider style={boardStyle} select={setBoardStyle}>
            <BoardDrawToggle disabled={creating} />
          </BoardStyleProvider>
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

const filters = { all: '全部', needs_you: '待处理', running: '进行中', answered: '已回复', ready: '待审阅', pending: '待启动', settled: '已完成' };

const SORT_OPTIONS: Array<{ value: GallerySortMode; label: string }> = [
  { value: 'updated', label: '按更新时间' },
  { value: 'created', label: '按创建时间' },
  { value: 'name', label: '按名称' },
  { value: 'status', label: '状态优先' },
  { value: 'manual', label: '手动排序' },
];

const SORT_PREF_KEY = 'studio.gallery.sort.v1';

function readSortPref(): { mode: GallerySortMode; dir: GallerySortDir } {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_PREF_KEY) || 'null');
    const mode = SORT_OPTIONS.some(opt => opt.value === raw?.mode) ? raw.mode as GallerySortMode : 'updated';
    const dir: GallerySortDir = raw?.dir === 'asc' ? 'asc' : 'desc';
    return { mode, dir };
  } catch {
    return { mode: 'updated', dir: 'desc' };
  }
}

function readManualOrder(cwd: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem('studio.gallery.order:' + cwd) || 'null');
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function ProjectGalleryView({ cwd, projectName, threads, onOpenBoard, onDeleteBoard, loadingBoards, ...launch }: ProjectGalleryViewProps) {
  const input = useRef<TeamRichComposerHandle>(null);
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [showSettled, setShowSettled] = useState(false);
  const [sortPref, setSortPref] = useState(readSortPref);
  const [manualOrder, setManualOrder] = useState<string[]>(() => readManualOrder(cwd));
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const { projects, children } = useMemo(() => indexBoards(threads), [threads]);
  const roots = projects.get(cwd) || [];
  const stateOf = (t: TeamThread) => t.internalSubstate === 'answered' ? 'answered' : t.displayState;
  const settled = useMemo(
    () => sortGalleryBoards(roots.filter(t => t.displayState === 'settled'), sortPref.mode, sortPref.dir, manualOrder),
    [roots, sortPref.mode, sortPref.dir, manualOrder],
  );
  const visible = useMemo(
    () => sortGalleryBoards(
      roots.filter(t => filter === 'all' ? t.displayState !== 'settled' : stateOf(t) === filter),
      sortPref.mode,
      sortPref.dir,
      manualOrder,
    ),
    [roots, filter, sortPref.mode, sortPref.dir, manualOrder],
  );

  const updateSortPref = (next: { mode: GallerySortMode; dir: GallerySortDir }) => {
    setSortPref(next);
    try { localStorage.setItem(SORT_PREF_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const commitReorder = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const nextOrder = reorderBoardIds(visible.map(t => t.id), manualOrder, sourceId, targetId);
    setManualOrder(nextOrder);
    try { localStorage.setItem('studio.gallery.order:' + cwd, JSON.stringify(nextOrder)); } catch { /* ignore */ }
    if (sortPref.mode !== 'manual') {
      updateSortPref({ mode: 'manual', dir: sortPref.dir });
    }
  };

  const handleDeleteBoard = async (thread: TeamThread) => {
    if (!onDeleteBoard || deletingId) return;
    const ok = await confirmation.confirm({
      title: `永久删除画板「${thread.title}」？`,
      description: '将终止所有关联进程并删除该画板的线程记录、子线程、隔离 Worktree 及共享黑板产物。此操作无法恢复。',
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
          title={thread.title}
          aria-label={`打开画板 ${thread.title}`}
          onClick={() => { if (!dragId) onOpenBoard(thread.id); }}
        />
        <span className="spatial-board-top">
          <BoardStatus board={thread} />
          <span className="spatial-board-top-right">
            <time>{formatRelativeTime(thread.updatedAt)}</time>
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
        </span>
        <span className="spatial-board-content">
          <span className="spatial-board-copy">
            <strong title={thread.title}>{thread.title}</strong>
            {thread.lastError && thread.displayState === 'needs_you' ? <span>{summarizeBoardError(thread.lastError)}</span>
              : <span>{thread.resultEnvelope?.summary || (thread.description !== thread.title && thread.description)
                || thread.branchName || (thread.internalSubstate === 'answered' ? '已回复' : boardLabels[thread.displayState])}</span>}
          </span>
          {!!workers.length && <BoardThumbnailSvg data={{
            state: thread.displayState, hasWinner: !!thread.winnerThreadId, childCount: workers.length,
          }} />}
        </span>
        <span className="spatial-board-footer">
          <TeamEngineIcon engineId={thread.engineId} size={15} />
          <span>{launch.bots.find(bot => bot.id === thread.botPresetId)?.name || engine}</span>
          {!!workers.length && <><Layers size={13} />{workers.length}</>}
          {thread.changedFiles > 0 && <span className="spatial-diff-stat">
            <span className="spatial-diff-add">+{thread.addedLines}</span>
            <span className="spatial-diff-del">−{thread.removedLines}</span>
          </span>}
          <span className="spatial-board-number">#{thread.seqNo}</span>
        </span>
      </article>
    );
  }
  const hasDirection = sortPref.mode === 'updated' || sortPref.mode === 'created' || sortPref.mode === 'name';
  return (
    <div className="spatial-canvas-scroll" role="main" aria-label={projectName}>
      <div className="spatial-container">
        <QuickLaunch cwd={cwd} {...launch} input={input} />
        {!!roots.length && <div className="spatial-section-bar">
          <span className="spatial-section-label" title={cwd}>{!loadingBoards && roots.length + ' 张画板'}</span>
          <div className="spatial-filters" role="group" aria-label="按状态筛选画板">
            {(Object.keys(filters) as (keyof typeof filters)[]).map(key => {
              const count = roots.filter(t => stateOf(t) === key).length;
              return (count || key === 'all' || filter === key) ? (
                <button key={key} type="button" aria-pressed={key === filter} onClick={() => setFilter(key)}>
                  {filters[key]}{key !== 'all' && ' ' + count}
                </button>
              ) : null;
            })}
          </div>
          <span className="spatial-action-divider" aria-hidden="true" />
          <div className="spatial-sort-controls">
            <Select
              label="画板排序"
              value={sortPref.mode}
              options={SORT_OPTIONS}
              onChange={(next) => {
                const mode = next as GallerySortMode;
                const dir: GallerySortDir = mode === 'name' ? 'asc' : 'desc';
                updateSortPref({ mode, dir });
              }}
            />
            {hasDirection && (
              <button
                type="button"
                className="spatial-sort-dir"
                aria-label={sortPref.dir === 'desc' ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序'}
                title={sortPref.dir === 'desc' ? '点击切换为升序' : '点击切换为降序'}
                onClick={() => updateSortPref({ mode: sortPref.mode, dir: sortPref.dir === 'desc' ? 'asc' : 'desc' })}
              >
                {sortPref.mode === 'name'
                  ? (sortPref.dir === 'asc' ? 'A–Z' : 'Z–A')
                  : (sortPref.dir === 'desc' ? '最新' : '最早')}
              </button>
            )}
          </div>
        </div>}
        {loadingBoards ? <PageLoading>正在读取画板…</PageLoading> : visible.length ? <div className="spatial-board-grid">{visible.map((t, i) => renderCard(t, true, i))}</div>
          : filter === 'all' && settled.length ? null : roots.length ? (
            <div className="spatial-empty-card spatial-filter-empty">
              <strong>没有符合条件的画板</strong>
              <span>当前筛选条件下暂无画板记录。</span>
              <button type="button" className="spatial-secondary-btn" onClick={() => setFilter('all')}>显示全部</button>
            </div>
          ) : (
            <section className="spatial-gallery-empty" aria-label="空白画板">
              <GalleryEmptyArt />
              <p className="spatial-gallery-empty-quote">空白是所有分支的起点</p>
            </section>
          )}
        {filter === 'all' && !!settled.length && <>
          <button type="button" className="spatial-settled" aria-expanded={showSettled} onClick={() => setShowSettled(prev => !prev)}>
            {showSettled ? <ChevronDown size={16} /> : <ChevronRight size={16} />}已完成 · {settled.length}
          </button>
          {showSettled && <div className="spatial-board-grid">{settled.map((t, i) => renderCard(t, false, i))}</div>}
        </>}
      </div>
      {confirmation.dialog}
    </div>
  );
}
