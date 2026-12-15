import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  FolderGit2,
  GitBranch,
  Layers,
  Mic,
  MicOff,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamBot,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamIsolationMode,
  TeamRaceVariantInput,
  TeamRoute,
  TeamThreadLaunchMode,
} from '../../types/team';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { useDictation } from '../speech/DictationProvider';
import { InlineDictationBar } from '../speech/InlineDictationBar';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { PERMISSION_MODE_LABEL, workspaceLabel } from './team-display';

import { ThreadModelPicker } from './ThreadModelPicker';
const PERMISSION_OPTIONS: TeamEnginePermissionMode[] = ['cli_default', 'workspace_auto', 'full_auto'];

const LAUNCH_MODES: Array<{
  id: TeamThreadLaunchMode;
  label: string;
  hint: string;
  icon: typeof Zap;
}> = [
  { id: 'direct', label: '直接执行', hint: '单线程立即在独立环境编码交付', icon: Zap },
  { id: 'plan', label: '主控拆解', hint: '先规划多子线程 DAG，经你批准后并行执行', icon: Workflow },
  { id: 'autonomous', label: '自动交付', hint: '全自动主控分派，测试及独立审查通过后合入当前本地分支', icon: Workflow },
  { id: 'race', label: '方案竞速 ×N', hint: '用多个引擎/预设并行实现，完成后对比择优', icon: Swords },
];

type ActorSelection =
  | { kind: 'bot'; botId: string }
  | { kind: 'engine'; engineId: string };

export function TeamNewThreadComposer({
  workspaces,
  initialCwd,
  onNavigate,
  onOpenSettings,
}: {
  workspaces: PiWorkspace[];
  initialCwd?: string;
  onNavigate: (route: TeamRoute) => void;
  onOpenSettings?: (page: 'team-engines' | 'team-orchestration') => void;
}) {
  const toast = useToast();
  const dictation = useDictation();
  const [cwd, setCwd] = useState(() => initialCwd || workspaces[0]?.cwd || '');
  const [bots, setBots] = useState<TeamBot[]>([]);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [actor, setActor] = useState<ActorSelection>({ kind: 'engine', engineId: 'pi-studio' });
  const [model, setModel] = useState('');
  const [reasoning, setReasoning] = useState<TeamEngineReasoning>('default');
  const [permissionMode, setPermissionMode] = useState<TeamEnginePermissionMode>('workspace_auto');
  const [isolation, setIsolation] = useState<TeamIsolationMode>('worktree');
  const [launchMode, setLaunchMode] = useState<TeamThreadLaunchMode>('direct');
  const [raceEngineIds, setRaceEngineIds] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actorPopoverOpen, setActorPopoverOpen] = useState(false);
  const [modePopoverOpen, setModePopoverOpen] = useState(false);
  const composingRef = useRef(false);
  const composerCardRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const actorPopoverRef = useRef<HTMLDivElement | null>(null);
  const modePopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialCwd) setCwd(initialCwd);
    else if (!cwd && workspaces[0]?.cwd) setCwd(workspaces[0].cwd);
  }, [initialCwd, workspaces, cwd]);

  useEffect(() => {
    let active = true;
    async function loadResources() {
      try {
        const [botList, engineList, settings] = await Promise.all([
          window.piApi.teamBotsList ? window.piApi.teamBotsList() : Promise.resolve([]),
          window.piApi.teamEngines ? window.piApi.teamEngines() : Promise.resolve([]),
          window.piApi.teamSettings ? window.piApi.teamSettings() : Promise.resolve(null),
        ]);
        if (!active) return;
        const nextBots = botList || [];
        const nextEngines = engineList || [];
        setBots(nextBots);
        setEngines(nextEngines);
        if (settings?.defaultIsolation) {
          setIsolation(settings.defaultIsolation);
        }
        const availableEngines = nextEngines.filter((e) => e.available);
        if (nextBots.length > 0) {
          const firstBot = nextBots[0];
          setActor({ kind: 'bot', botId: firstBot.id });
          setModel(firstBot.engineModel || '');
          setReasoning(firstBot.engineReasoning || 'default');
          setPermissionMode(firstBot.enginePermissionMode || 'cli_default');
          setIsolation(firstBot.defaultIsolation || 'worktree');
        } else if (availableEngines.length > 0) {
          setActor({ kind: 'engine', engineId: availableEngines[0].id });
        }
        const initialRace = availableEngines.slice(0, 2).map((e) => e.id);
        setRaceEngineIds(initialRace.length >= 2 ? initialRace : ['pi-studio', 'pi-studio']);
      } catch {
        // Ignore startup errors.
      }
    }
    void loadResources();
    const off = window.piApi.onTeamStateChanged?.(event => {
      if (event.kind === 'bot') void window.piApi.teamBotsList().then(rows => { if (active) setBots(rows); }).catch(toast.error);
    });
    return () => { active = false; off?.(); };
  }, []);

  // Dismiss popovers on outside click
  useEffect(() => {
    if (!actorPopoverOpen && !modePopoverOpen) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('dialog.thread-picker')) return;
      const target = event.target as Node;
      if (actorPopoverOpen && actorPopoverRef.current && !actorPopoverRef.current.contains(target)) {
        setActorPopoverOpen(false);
      }
      if (modePopoverOpen && modePopoverRef.current && !modePopoverRef.current.contains(target)) {
        setModePopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [actorPopoverOpen, modePopoverOpen]);

  // Auto-grow textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 108), 320)}px`;
  }, [prompt]);

  const selectedBot = useMemo(
    () => (actor.kind === 'bot' ? bots.find((b) => b.id === actor.botId) || null : null),
    [actor, bots],
  );
  const selectedEngineId = actor.kind === 'bot'
    ? (selectedBot?.engineId || 'pi-studio')
    : actor.engineId;
  const selectedEngineMeta = ENGINE_META[selectedEngineId] || ENGINE_META['pi-studio'];
  const availableEngines = useMemo(
    () => engines.filter((e) => e.available),
    [engines],
  );
  const currentLaunchMeta = LAUNCH_MODES.find((m) => m.id === launchMode) || LAUNCH_MODES[0];

  function selectBot(bot: TeamBot) {
    setActor({ kind: 'bot', botId: bot.id });
    setModel(bot.engineModel || '');
    setReasoning(bot.engineReasoning || 'default');
    setPermissionMode(bot.enginePermissionMode || 'cli_default');
    setIsolation(bot.defaultIsolation || 'worktree');
  }

  function selectEngine(engineId: string) {
    setActor({ kind: 'engine', engineId });
    setPermissionMode('cli_default');
    setModel('');
    setReasoning('default');
  }

  function toggleRaceEngine(engineId: string) {
    setRaceEngineIds((prev) => {
      if (prev.includes(engineId)) {
        return prev.length <= 2 ? prev : prev.filter((id) => id !== engineId);
      }
      if (prev.length >= 4) return prev;
      return [...prev, engineId];
    });
  }

  const handleSubmit = useCallback(async () => {
    const text = prompt.trim();
    if (!text || !cwd || submitting) return;
    setSubmitting(true);
    try {
      if (actor.kind === 'bot' && !selectedBot) throw new Error('所选智能体已被删除，请重新选择执行者。');
      const variants: TeamRaceVariantInput[] | undefined = launchMode === 'race'
        ? (raceEngineIds.length >= 2 ? raceEngineIds : [selectedEngineId, selectedEngineId]).map((engineId, idx) => ({
          label: `${(ENGINE_META[engineId]?.shortName || engineId)} #${idx + 1}`,
          engineId,
          permissionMode,
          reasoning,
        }))
        : undefined;

      const created = await window.piApi.teamThreadCreate(cwd, {
        launchMode,
        prompt: text,
        botPresetId: selectedBot?.id || '',
        executionHostId: selectedBot?.executionHostId,
        engineId: selectedEngineId,
        model: model.trim() || undefined,
        reasoning,
        permissionMode,
        isolation,
        autoStart: true,
        ...(variants ? { variants } : {}),
      });
      const createdThread = 'thread' in created ? created.thread : created;
      setPrompt('');
      onNavigate({ view: 'thread', cwd, threadId: createdThread.id });
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSubmitting(false);
    }
  }, [
    actor,
    prompt,
    cwd,
    submitting,
    launchMode,
    raceEngineIds,
    selectedEngineId,
    permissionMode,
    reasoning,
    selectedBot,
    model,
    isolation,
    onNavigate,
    toast,
  ]);

  function onTextareaKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void handleSubmit();
    }
  }

  const dictationBusy = Boolean(dictation?.isActive);
  const isInlineDictating = Boolean(
    dictation?.isActive
    && dictation.activeTargetElement
    && composerCardRef.current?.contains(dictation.activeTargetElement),
  );
  const dictationMode = isInlineDictating
    ? (dictation?.phase === 'transcribing' || dictation?.phase === 'cleaning' ? 'processing' : 'listening')
    : undefined;
  const wasInlineDictatingRef = useRef(false);
  useEffect(() => {
    if (wasInlineDictatingRef.current && !isInlineDictating) {
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    }
    wasInlineDictatingRef.current = isInlineDictating;
  }, [isInlineDictating]);

  return (
    <div className="t2-page t2-new-page">
      <div className="t2-new-shell">
        <div className="t2-new-header">
          <span className="t2-new-eyebrow">
            <Sparkles size={13} />
            <span>多智能体研发工作台</span>
          </span>
          <h1>发派一条新的协作线程</h1>
          <p>
            无需先建群或建任务卡：选好引擎或 Bot 预设、描述目标即可在隔离 Worktree 中启动。
          </p>
        </div>

        <div className="t2-new-project-bar">
          <FolderGit2 size={14} />
          <span className="t2-new-project-label">目标项目</span>
          {workspaces.length > 0 ? (
            <Select
              label="选择目标项目"
              value={cwd}
              onChange={(val) => setCwd(val)}
              options={workspaces.map((ws) => ({
                value: ws.cwd,
                label: ws.name || workspaceLabel(ws.cwd),
              }))}
            />
          ) : (
            <span className="t2-muted">请先在左侧添加本地项目目录</span>
          )}
        </div>

        <div ref={composerCardRef} className="t2-composer-card" data-dictating={dictationMode}>
          {isInlineDictating && <InlineDictationBar hasExistingText={Boolean(prompt.trim())} />}
          <textarea
            ref={textareaRef}
            className="t2-composer-textarea"
            value={prompt}
            placeholder={
              launchMode === 'autonomous' ? '描述需求，主控将自动分派并合入本地分支。使用项目验收命令，未配置时运行 node --test。'
                : launchMode === 'plan'
                ? '描述复杂研发目标：主控将先拆解 DAG 方案，经你批准后并行派发子线程…'
                : launchMode === 'race'
                  ? '描述需要多个引擎同时探索的实现方案，完成后并排对比 Diff 与测试结果…'
                  : '描述要完成的任务、Bug 修复或代码改造… (Enter 发送，Shift+Enter 换行)'
            }
            disabled={submitting || !cwd}
            onChange={(e) => setPrompt(e.target.value)}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={onTextareaKeyDown}
          />

          <div className="t2-composer-bar">
            <div className="t2-composer-bar-left">
              {/* Control 1: Unified Engine / Bot + Model + Reasoning + Permission */}
              <div className="t2-popover-anchor" ref={actorPopoverRef}>
                <button
                  type="button"
                  className={`t2-ctrl-btn${actorPopoverOpen ? ' is-open' : ''}`}
                  onClick={() => {
                    setActorPopoverOpen((v) => !v);
                    setModePopoverOpen(false);
                  }}
                >
                  {selectedBot?.avatarId ? (
                    <TeamBotAvatar id={selectedBot.avatarId} className="t2-ctrl-avatar" />
                  ) : (
                    <TeamEngineIcon engineId={selectedEngineId} size={14} />
                  )}
                  <span className="t2-ctrl-label">
                    {selectedBot ? selectedBot.name : selectedEngineMeta.shortName}
                  </span>
                  <span className="t2-ctrl-sub">
                    {model ? model.split('/').pop() : PERMISSION_MODE_LABEL[permissionMode]}
                  </span>
                  <ChevronDown size={12} />
                </button>

                {actorPopoverOpen && (
                  <div className="t2-popover t2-actor-popover">
                    {bots.length > 0 && (
                      <div className="t2-pop-group">
                        <div className="t2-pop-title">Bot 预设</div>
                        <div className="t2-pop-list">
                          {bots.map((bot) => {
                            const active = actor.kind === 'bot' && actor.botId === bot.id;
                            return (
                              <button
                                key={bot.id}
                                type="button"
                                className={`t2-pop-item${active ? ' is-active' : ''}`}
                                onClick={() => selectBot(bot)}
                              >
                                <TeamBotAvatar id={bot.avatarId} className="t2-avatar-xs" />
                                <span className="t2-pop-item-name">{bot.name}</span>
                                <span className="t2-pop-item-meta">
                                  {ENGINE_META[bot.engineId || 'pi-studio']?.shortName || bot.engineId}
                                </span>
                                {active && <Check size={13} />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="t2-pop-group">
                      <div className="t2-pop-title">
                        <span>直连本地引擎</span>
                        {onOpenSettings && (
                          <button
                            type="button"
                            className="t2-link-btn"
                            onClick={() => {
                              setActorPopoverOpen(false);
                              onOpenSettings('team-engines');
                            }}
                          >
                            <SlidersHorizontal size={11} />
                            <span>引擎设置</span>
                          </button>
                        )}
                      </div>
                      <div className="t2-pop-list">
                        {(availableEngines.length > 0 ? availableEngines : engines.slice(0, 6)).map((engine) => {
                          const active = actor.kind === 'engine' && actor.engineId === engine.id;
                          return (
                            <button
                              key={engine.id}
                              type="button"
                              className={`t2-pop-item${active ? ' is-active' : ''}`}
                              disabled={!engine.available && engine.id !== 'pi-studio'}
                              onClick={() => selectEngine(engine.id)}
                            >
                              <TeamEngineIcon engineId={engine.id} size={14} />
                              <span className="t2-pop-item-name">{engine.name}</span>
                              <span className="t2-pop-item-meta">
                                {engine.available ? '就绪' : '未安装'}
                              </span>
                              {active && <Check size={13} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="t2-pop-divider" />

                    <div className="t2-pop-grid">
                      <div className="t2-pop-field">
                        <span>模型与思考强度</span>
                        <ThreadModelPicker locked cwd={cwd} label="选择模型"
                          executors={[{ value: selectedEngineId, engineId: selectedEngineId,
                            preset: selectedBot?.engineModel, presetReasoning: selectedBot?.engineReasoning,
                            label: selectedEngineMeta.shortName, remote: !!selectedBot?.executionHostId && selectedBot.executionHostId !== 'local' }]}
                          value={{ actor: selectedEngineId, model, reasoning }}
                          onChange={next => { setModel(next.model); setReasoning(next.reasoning ?? 'default'); }} />
                      </div>

                      <div className="t2-pop-field">
                        <span>权限级别</span>
                        <div className="t2-seg-row">
                          {PERMISSION_OPTIONS.map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              className={`t2-seg-pill${permissionMode === mode ? ' is-active' : ''}`}
                              onClick={() => setPermissionMode(mode)}
                            >
                              {PERMISSION_MODE_LABEL[mode]}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Control 2: Worktree / Workspace isolation */}
              <button
                type="button"
                className="t2-ctrl-btn"
                title={isolation === 'worktree' ? '在独立 Git Worktree 隔离分支中运行' : '直接在当前主工作目录运行'}
                onClick={() => setIsolation((prev) => (prev === 'worktree' ? 'workspace' : 'worktree'))}
              >
                {isolation === 'worktree' ? <GitBranch size={13} /> : <Layers size={13} />}
                <span>{isolation === 'worktree' ? 'Worktree 隔离' : '共享主目录'}</span>
              </button>

              {/* Control 3: Launch Mode */}
              <div className="t2-popover-anchor" ref={modePopoverRef}>
                <button
                  type="button"
                  className={`t2-ctrl-btn${modePopoverOpen ? ' is-open' : ''}`}
                  onClick={() => {
                    setModePopoverOpen((v) => !v);
                    setActorPopoverOpen(false);
                  }}
                >
                  <currentLaunchMeta.icon size={13} />
                  <span>{currentLaunchMeta.label}</span>
                  <ChevronDown size={12} />
                </button>
                {modePopoverOpen && (
                  <div className="t2-popover t2-mode-popover">
                    {LAUNCH_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`t2-mode-option${launchMode === m.id ? ' is-active' : ''}`}
                        onClick={() => {
                          setLaunchMode(m.id);
                          setModePopoverOpen(false);
                        }}
                      >
                        <m.icon size={14} />
                        <div>
                          <strong>{m.label}</strong>
                          <span>{m.hint}</span>
                        </div>
                        {launchMode === m.id && <Check size={13} />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Control 4: Voice dictation + Send */}
            <div className="t2-composer-bar-right">
              {dictation && (
                <button
                  type="button"
                  className={`t2-icon-btn${dictationBusy ? ' is-recording' : ''}`}
                  aria-label={dictationBusy ? '停止语音输入' : '语音输入'}
                  title={dictationBusy ? '停止语音输入' : '语音输入'}
                  onClick={() => {
                    dictation.toggleFromButton({ preferElement: textareaRef.current });
                  }}
                >
                  {dictationBusy ? <MicOff size={14} /> : <Mic size={14} />}
                </button>
              )}
              <button
                type="button"
                className="t2-send-btn"
                disabled={submitting || !prompt.trim() || !cwd}
                aria-label="发送并启动线程"
                onClick={() => void handleSubmit()}
              >
                <ArrowUp size={15} />
              </button>
            </div>
          </div>
        </div>

        {launchMode === 'race' && (
          <div className="t2-race-picker">
            <div className="t2-race-picker-head">
              <Swords size={13} />
              <span>选择 2–4 个引擎同时竞速实现（已选 {raceEngineIds.length} 个）</span>
            </div>
            <div className="t2-race-chips">
              {(availableEngines.length > 0 ? availableEngines : engines.slice(0, 6)).map((engine) => {
                const picked = raceEngineIds.includes(engine.id);
                return (
                  <button
                    key={engine.id}
                    type="button"
                    className={`t2-chip${picked ? ' is-active' : ''}`}
                    onClick={() => toggleRaceEngine(engine.id)}
                  >
                    <TeamEngineIcon engineId={engine.id} size={13} />
                    <span>{engine.name}</span>
                    {picked && <Check size={11} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="t2-new-footer-hint">
          <button
            type="button"
            className="t2-link-btn"
            onClick={() => onNavigate({ view: 'members' })}
          >
            <Bot size={13} />
            <span>管理 Bot 预设与角色模板</span>
          </button>
          <span>·</span>
          <span>每条线程默认独立 Worktree，交付前不污染主分支</span>
        </div>
      </div>
    </div>
  );
}
