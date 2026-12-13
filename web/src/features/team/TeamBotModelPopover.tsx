import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronUp, Search } from 'lucide-react';
import type { ModelCatalog, ModelOption } from '../../types/model-types';
import type { TeamBot, TeamEnginePermissionMode, TeamEngineReasoning } from '../../types/team';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';

const REASONING_CHOICES: Array<{ id: TeamEngineReasoning; label: string }> = [
  { id: 'default', label: '默认' },
  { id: 'off', label: '关' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'max', label: 'Max' },
];

const PERMISSION_CHOICES: Array<{ id: TeamEnginePermissionMode; label: string; title: string }> = [
  { id: 'cli_default', label: '按需确认', title: '每次需要授权的工具操作弹出确认' },
  { id: 'workspace_auto', label: '工作区自动', title: '工作区内的读写与常规操作自动放行' },
  { id: 'full_auto', label: '全自动', title: '全部操作自动放行，不再逐条拦截' },
];

const BUILTIN_PERMISSION_CHOICES: Array<{ id: TeamEnginePermissionMode; label: string; title: string }> = [
  { id: 'cli_default', label: '跟随设置', title: '沿用 Pi Studio 全局与工作区权限策略' },
  { id: 'workspace_auto', label: '工作区自动', title: '工作区内的安全读写与常规操作自动放行，高危操作仍需确认' },
  { id: 'full_auto', label: '全自动', title: '除系统安全边界外全部操作自动放行' },
];

const EXTERNAL_MODEL_PRESETS: Record<string, Array<{ id: string; label: string }>> = {
  'claude-code': [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  codex: [
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
    { id: 'o3', label: 'o3' },
  ],
  'gemini-cli': [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  ],
  'antigravity-cli': [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  ],
  opencode: [
    { id: 'opencode-go/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash (Go)' },
    { id: 'opencode-go/deepseek-v4-pro', label: 'DeepSeek V4 Pro (Go)' },
    { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash (Free)' },
    { id: 'opencode/big-pickle', label: 'Big Pickle' },
  ],
  'qwen-code': [
    { id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' },
    { id: 'qwen3-coder-flash', label: 'Qwen3 Coder Flash' },
  ],
  'kimi-cli': [
    { id: 'kimi-k2', label: 'Kimi K2' },
    { id: 'kimi-k2-thinking', label: 'Kimi K2 Thinking' },
  ],
};

function shortModelName(raw?: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '默认模型';
  const slash = clean.indexOf('/');
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

export function TeamBotModelPopover({
  bots,
  preferredBotId,
  openRequest,
  disabled = false,
}: {
  bots: TeamBot[];
  preferredBotId: string;
  openRequest?: { botId: string; token: number } | null;
  disabled?: boolean;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState(preferredBotId);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [query, setQuery] = useState('');
  const [customDraft, setCustomDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastHandledTokenRef = useRef(0);

  // Follow preferredBotId when closed (e.g. when typing @BotName in composer).
  useEffect(() => {
    if (!open && preferredBotId) {
      setSelectedBotId(preferredBotId);
    }
  }, [open, preferredBotId]);

  // Open immediately when a Bot's header model label is clicked in chat.
  useEffect(() => {
    if (!openRequest || openRequest.token === lastHandledTokenRef.current) return;
    lastHandledTokenRef.current = openRequest.token;
    if (openRequest.botId) setSelectedBotId(openRequest.botId);
    setOpen(true);
  }, [openRequest]);

  const activeBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) || bots.find((b) => b.id === preferredBotId) || bots[0] || null,
    [bots, preferredBotId, selectedBotId],
  );

  const isBuiltin = !activeBot?.engineId || activeBot.engineId === 'pi-studio';
  const activeEngineId = activeBot?.engineId || 'pi-studio';
  const activeEngineMeta = ENGINE_META[activeEngineId] || ENGINE_META['pi-studio'];
  const currentModelValue = isBuiltin ? (activeBot?.model || '') : (activeBot?.engineModel || '');
  const currentReasoning: TeamEngineReasoning = activeBot?.engineReasoning || 'default';
  const currentPermission: TeamEnginePermissionMode = activeBot?.enginePermissionMode || 'cli_default';

  // Sync external custom model draft whenever the selected bot changes.
  useEffect(() => {
    if (!open) return;
    setCustomDraft(isBuiltin ? '' : (activeBot?.engineModel || ''));
    setQuery('');
  }, [open, activeBot?.id, activeBot?.engineModel, isBuiltin]);

  // Load Studio model catalog lazily when inspecting a pi-studio bot.
  useEffect(() => {
    if (!open || !isBuiltin) return;
    let alive = true;
    setLoadingCatalog(true);
    void window.piApi.models()
      .then((next) => {
        if (alive) setCatalog(next);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingCatalog(false);
      });
    return () => { alive = false; };
  }, [open, isBuiltin]);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const groupedStudioModels = useMemo(() => {
    if (!catalog) return [];
    const enabledSet = new Set(catalog.enabled || []);
    const base = enabledSet.size > 0
      ? catalog.models.filter((m) => enabledSet.has(m.id))
      : catalog.models;
    const q = query.trim().toLowerCase();
    const filtered = q
      ? base.filter((m) =>
        m.name.toLowerCase().includes(q)
        || m.id.toLowerCase().includes(q)
        || m.providerName.toLowerCase().includes(q))
      : base;
    const groups = new Map<string, { providerName: string; items: ModelOption[] }>();
    for (const item of filtered) {
      const key = item.provider || 'other';
      const existing = groups.get(key);
      if (existing) existing.items.push(item);
      else groups.set(key, { providerName: item.providerName || item.provider || '模型', items: [item] });
    }
    return [...groups.values()];
  }, [catalog, query]);

  const totalStudioModels = useMemo(() => {
    if (!catalog) return 0;
    return catalog.enabled?.length ? catalog.enabled.length : catalog.models.length;
  }, [catalog]);

  async function saveBotUpdate(
    bot: TeamBot,
    patch: {
      model?: string;
      engineModel?: string;
      engineReasoning?: TeamEngineReasoning;
      enginePermissionMode?: TeamEnginePermissionMode;
    },
  ) {
    if (saving) return;
    setSaving(true);
    try {
      const builtin = !bot.engineId || bot.engineId === 'pi-studio';
      await window.piApi.teamSaveBot({
        ...bot,
        model: builtin ? (patch.model !== undefined ? patch.model : (bot.model || '')) : '',
        engineModel: builtin ? '' : (patch.engineModel !== undefined ? patch.engineModel : (bot.engineModel || '')),
        engineReasoning: patch.engineReasoning ?? bot.engineReasoning ?? 'default',
        enginePermissionMode: patch.enginePermissionMode ?? bot.enginePermissionMode ?? 'cli_default',
      });
      if (patch.model !== undefined || patch.engineModel !== undefined) {
        const nextVal = builtin ? patch.model : patch.engineModel;
        toast.success(`「${bot.name}」已切换为 ${nextVal ? shortModelName(nextVal) : '默认模型'}`);
      } else if (patch.engineReasoning !== undefined) {
        const label = REASONING_CHOICES.find((r) => r.id === patch.engineReasoning)?.label || patch.engineReasoning;
        toast.success(`「${bot.name}」推理强度已设为 ${label}`);
      } else if (patch.enginePermissionMode !== undefined) {
        const choices = builtin ? BUILTIN_PERMISSION_CHOICES : PERMISSION_CHOICES;
        const label = choices.find((p) => p.id === patch.enginePermissionMode)?.label || patch.enginePermissionMode;
        toast.success(`「${bot.name}」权限策略已设为「${label}」（立即生效）`);
      }
    } catch (cause) {
      toast.error(cause);
    } finally {
      setSaving(false);
    }
  }

  if (!activeBot) return null;

  const triggerBot = bots.find((b) => b.id === preferredBotId) || activeBot;
  const triggerIsBuiltin = !triggerBot.engineId || triggerBot.engineId === 'pi-studio';
  const triggerModelText = shortModelName(triggerIsBuiltin ? triggerBot.model : triggerBot.engineModel);
  const externalPresets = EXTERNAL_MODEL_PRESETS[activeEngineId] || [];

  return (
    <div className="tr-model-picker" ref={rootRef}>
      <button
        type="button"
        className={`model-label tr-model-trigger${open ? ' is-active' : ''}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={bots.length > 1
          ? `切换各 Bot 模型（当前聚焦：${triggerBot.name} · ${triggerModelText}）`
          : `切换 ${triggerBot.name} 的模型（当前：${triggerModelText}）`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <TeamBotAvatar id={triggerBot.avatarId} />
        <span>{bots.length > 1 ? `${triggerBot.name} · ${triggerModelText}` : triggerModelText}</span>
        <ChevronUp size={13} className={open ? 'is-open' : undefined} aria-hidden="true" />
      </button>

      {open && (
        <div className="tr-model-popover" role="dialog" aria-label="切换 Bot 模型">
          {bots.length > 1 && (
            <div className="tr-model-bot-tabs" role="tablist" aria-label="选择要切换模型的 Bot">
              {bots.map((bot) => {
                const selected = bot.id === activeBot.id;
                return (
                  <button
                    key={bot.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={`tr-model-bot-tab${selected ? ' is-active' : ''}`}
                    onClick={() => setSelectedBotId(bot.id)}
                  >
                    <TeamBotAvatar id={bot.avatarId} />
                    <span>{bot.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="tr-model-head">
            <span className="tr-model-head-bot">
              <TeamEngineIcon engineId={activeEngineId} size={12} />
              <strong>{activeBot.name}</strong>
              <small>{activeEngineMeta.shortName}</small>
            </span>
            <span className="tr-model-head-current" title={currentModelValue || '默认模型'}>
              {shortModelName(currentModelValue)}
            </span>
          </div>

          {isBuiltin ? (
            <div className="tr-model-body">
              {totalStudioModels > 6 && (
                <div className="tr-model-search">
                  <Search size={13} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    placeholder="搜索模型…"
                    aria-label="搜索模型"
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              <div className="tr-model-list" role="listbox" aria-label="可选模型列表">
                {loadingCatalog && !catalog && (
                  <LoadingState className="tr-model-empty">正在读取模型列表…</LoadingState>
                )}
                {!query.trim() && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={!currentModelValue}
                    className={`tr-model-option${!currentModelValue ? ' is-selected' : ''}`}
                    disabled={saving}
                    onClick={() => {
                      void saveBotUpdate(activeBot, { model: '' });
                      setOpen(false);
                    }}
                  >
                    <span className="tr-model-option-name">跟随项目默认模型</span>
                    {!currentModelValue && <Check size={13} aria-hidden="true" />}
                  </button>
                )}
                {groupedStudioModels.map((group) => (
                  <div key={group.providerName} className="tr-model-group">
                    <div className="tr-model-group-label">{group.providerName}</div>
                    {group.items.map((item) => {
                      const selected = currentModelValue === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`tr-model-option${selected ? ' is-selected' : ''}`}
                          disabled={saving}
                          onClick={() => {
                            void saveBotUpdate(activeBot, { model: item.id });
                            setOpen(false);
                          }}
                        >
                          <span className="tr-model-option-name">{item.name}</span>
                          {selected && <Check size={13} aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                ))}
                {!loadingCatalog && catalog && groupedStudioModels.length === 0 && (
                  <div className="tr-model-empty">没有匹配的模型</div>
                )}
              </div>
            </div>
          ) : (
            <div className="tr-model-body is-external">
              <div className="tr-model-list">
                <button
                  type="button"
                  className={`tr-model-option${!currentModelValue ? ' is-selected' : ''}`}
                  disabled={saving}
                  onClick={() => {
                    void saveBotUpdate(activeBot, { engineModel: '' });
                    setOpen(false);
                  }}
                >
                  <span className="tr-model-option-name">沿用 {activeEngineMeta.shortName} 默认模型</span>
                  {!currentModelValue && <Check size={13} aria-hidden="true" />}
                </button>
                {externalPresets.map((preset) => {
                  const selected = currentModelValue === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`tr-model-option${selected ? ' is-selected' : ''}`}
                      disabled={saving}
                      onClick={() => {
                        void saveBotUpdate(activeBot, { engineModel: preset.id });
                        setOpen(false);
                      }}
                    >
                      <span className="tr-model-option-name">{preset.label}</span>
                      <code className="tr-model-option-id">{preset.id}</code>
                      {selected && <Check size={13} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>

              <form
                className="tr-model-custom-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveBotUpdate(activeBot, { engineModel: customDraft.trim() }).then(() => setOpen(false));
                }}
              >
                <input
                  type="text"
                  value={customDraft}
                  maxLength={140}
                  disabled={saving}
                  aria-label="自定义模型标识"
                  placeholder="输入任意模型 ID，如 provider/model…"
                  onChange={(e) => setCustomDraft(e.target.value)}
                />
                <button
                  type="submit"
                  className="secondary-button"
                  disabled={saving || customDraft.trim() === currentModelValue}
                >
                  应用
                </button>
              </form>
            </div>
          )}

          <div className="tr-model-reasoning" role="radiogroup" aria-label="推理强度">
            <span className="tr-model-reasoning-label">推理</span>
            <div className="tr-model-reasoning-pills">
              {REASONING_CHOICES.map((choice) => {
                const active = currentReasoning === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={saving}
                    className={active ? 'is-active' : undefined}
                    onClick={() => void saveBotUpdate(activeBot, { engineReasoning: choice.id })}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="tr-model-reasoning" role="radiogroup" aria-label="权限策略">
            <span className="tr-model-reasoning-label">权限</span>
            <div className="tr-model-reasoning-pills">
              {(isBuiltin ? BUILTIN_PERMISSION_CHOICES : PERMISSION_CHOICES).map((choice) => {
                const active = currentPermission === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={saving}
                    title={choice.title}
                    className={active ? 'is-active' : undefined}
                    onClick={() => void saveBotUpdate(activeBot, { enginePermissionMode: choice.id })}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
