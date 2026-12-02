import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Copy,
  Edit3,
  FolderGit2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useToast } from '../../shared/ui/Toast';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamBot,
  TeamBotInput,
  TeamBotResources,
  TeamBotTemplateInput,
  TeamBotTemplateRecord,
  TeamEngineInfo,
  TeamExecutionHost,
} from '../../types/team';
import { ROLE_KIND_LABEL } from './team-display';
import {
  TEAM_BOT_TEMPLATES,
  TEAM_BOT_TEMPLATE_CATEGORIES,
  TEMPLATE_CATEGORY_LABEL,
  botToTemplateDraft,
  type TeamBotTemplateCategory,
} from './team-bot-templates';
import { ROLE_WATERMARK_TEXT, resolveBotCardTone } from './team-card-tones';
import { resolveTemplateDisplayAvatar, useTeamVisualTheme } from './team-visual-theme';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamBotTemplateEditorModal } from './TeamBotTemplateEditorModal';
import { TeamTemplateDetailDrawer } from './TeamDetailDrawers';
import { TeamEngineBadge } from './TeamEngineBadge';
import { BotEditorDialog } from './TeamMembersView';
import { TeamHeroSculpture, TeamWorkspaceShell, type TeamOpsMetric } from './TeamStage';
import { useTeamWorkspace } from './useTeamWorkspace';

type SourceFilter = 'all' | 'custom' | 'builtin';

type TemplateEditorState = {
  mode: 'create' | 'edit' | 'from_bot' | 'clone';
  initial: Partial<TeamBotTemplateInput> | null;
};

function ExtractFromBotDialog({
  bots,
  onSelect,
  onClose,
}: {
  bots: TeamBot[];
  onSelect: (bot: TeamBot) => void;
  onClose: () => void;
}) {
  return (
    <SettingsDialog
      title="从现有 AI 成员提取模板"
      description="选择任意已配置的 AI 成员，系统会复制其头像、引擎、模型、权限与角色指令，供你微调后保存为可复用模板。"
      action="关闭"
      busy={false}
      loading={false}
      error={null}
      unavailable={true}
      onClose={onClose}
      onSubmit={async (dismiss) => {
        await dismiss(onClose);
      }}
    >
      <div className="tm-extract-list" role="list" aria-label="选择要提取为模板的 AI 成员">
        {bots.map((bot) => (
          <button
            key={bot.id}
            type="button"
            className="tm-extract-item"
            onClick={() => onSelect(bot)}
          >
            <TeamBotAvatar id={bot.avatarId} />
            <span className="tm-extract-copy">
              <strong>{bot.name}</strong>
              <small>{bot.title || bot.description || '点击提取为自定义模板'}</small>
            </span>
            <TeamEngineBadge
              engineId={bot.engineId || 'pi-studio'}
              engineModel={bot.engineId && bot.engineId !== 'pi-studio' ? bot.engineModel : bot.model}
            />
          </button>
        ))}
      </div>
    </SettingsDialog>
  );
}

export function TeamTemplatesView({
  workspaces,
  onOpenMembers,
}: {
  workspaces: PiWorkspace[];
  onOpenMembers?: () => void;
}) {
  const toast = useToast();
  const [visualTheme] = useTeamVisualTheme();
  const { overview, loading: loadingOverview, error: overviewError, reload: reloadOverview } = useTeamWorkspace();
  const [customTemplates, setCustomTemplates] = useState<TeamBotTemplateRecord[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [templateError, setTemplateError] = useState('');
  const [resources, setResources] = useState<TeamBotResources | null>(null);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [hosts, setHosts] = useState<TeamExecutionHost[]>([]);

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<TeamBotTemplateCategory>('all');
  const [query, setQuery] = useState('');

  const [templateEditor, setTemplateEditor] = useState<TemplateEditorState | null>(null);
  const [inspectingTemplateId, setInspectingTemplateId] = useState<string | null>(null);
  const [extractPickerOpen, setExtractPickerOpen] = useState(false);
  const [creatingFromTemplate, setCreatingFromTemplate] = useState<TeamBotTemplateRecord | null>(null);

  const loadTemplates = useCallback(async (silent = false) => {
    if (!silent) setLoadingTemplates(true);
    setTemplateError('');
    try {
      const list = typeof window.piApi.teamListBotTemplates === 'function'
        ? await window.piApi.teamListBotTemplates()
        : [];
      setCustomTemplates(Array.isArray(list) ? list : []);
    } catch (cause) {
      setTemplateError(errorText(cause));
    } finally {
      if (!silent) setLoadingTemplates(false);
    }
  }, []);

  const loadResources = useCallback(async () => {
    try {
      const res = await window.piApi.teamBotResources(workspaces[0]?.cwd);
      setResources(res);
      if (Array.isArray(res.engines)) setEngines(res.engines);
      if (Array.isArray(res.hosts)) setHosts(res.hosts);
    } catch {
      // ignore auxiliary resource fetch failure
    }
  }, [workspaces]);

  useEffect(() => {
    void loadTemplates(false);
    void loadResources();
  }, [loadTemplates, loadResources]);

  useEffect(() => {
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      void loadTemplates(true);
      if (event?.kind === 'settings') {
        void loadResources();
      }
    });
    return () => unsub?.();
  }, [loadTemplates, loadResources]);

  const allTemplates = useMemo<TeamBotTemplateRecord[]>(
    () => [...customTemplates, ...TEAM_BOT_TEMPLATES],
    [customTemplates],
  );

  const inspectingTemplate = useMemo(
    () => (inspectingTemplateId ? allTemplates.find((t) => t.id === inspectingTemplateId) || null : null),
    [inspectingTemplateId, allTemplates],
  );

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allTemplates.filter((tpl) => {
      if (sourceFilter === 'custom' && tpl.builtin) return false;
      if (sourceFilter === 'builtin' && !tpl.builtin) return false;
      if (categoryFilter !== 'all' && tpl.category !== categoryFilter) return false;
      if (q) {
        const hay = `${tpl.name} ${tpl.title} ${tpl.description} ${tpl.instructions} ${tpl.tags.join(' ')} ${tpl.engineId || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allTemplates, sourceFilter, categoryFilter, query]);

  const enginePrefs = overview?.settings?.engines || {};

  const enabledEngines = useMemo(
    () => engines.filter((e) => e.id === 'pi-studio' || enginePrefs[e.id]?.enabled !== false),
    [engines, enginePrefs],
  );

  const preferredEngineId = useMemo(() => {
    const externalReady = enabledEngines.find((e) => e.group !== 'custom' && e.id !== 'pi-studio' && e.available);
    return externalReady?.id || 'pi-studio';
  }, [enabledEngines]);

  const existingBots = overview?.bots || [];

  const opsMetrics: TeamOpsMetric[] = useMemo(() => {
    const boundEngineCount = customTemplates.filter((t) => Boolean(t.engineId)).length;
    return [
      {
        key: 'total',
        label: '模板总数',
        value: (
          <>
            {allTemplates.length}
            <small>个</small>
          </>
        ),
        badge: `${TEAM_BOT_TEMPLATES.length} 官方内置`,
        badgeTone: 'neutral',
        sub: `自定义 ${customTemplates.length} 个 · 内置 ${TEAM_BOT_TEMPLATES.length} 个`,
      },
      {
        key: 'custom',
        label: '我的自定义模板',
        value: (
          <>
            {customTemplates.length}
            <small>个</small>
          </>
        ),
        badge: customTemplates.length > 0 ? '跨项目复用' : '支持沉淀',
        badgeTone: customTemplates.length > 0 ? 'accent' : 'neutral',
        sub: customTemplates.length > 0
          ? `其中 ${boundEngineCount} 个已预设专属官方 CLI 与模型`
          : '可从零新建，或从「AI 成员」一键保存为模板',
      },
      {
        key: 'bots',
        label: '现有 AI 成员',
        value: (
          <>
            {existingBots.length}
            <small>名</small>
          </>
        ),
        badge: existingBots.length > 0 ? '可提取沉淀' : '待创建',
        badgeTone: existingBots.length > 0 ? 'success' : 'neutral',
        sub: existingBots.length > 0
          ? '可将表现优秀的成员配置提取为标准模板'
          : '点击任意模板即可一键生成首位上岗成员',
      },
    ];
  }, [allTemplates.length, customTemplates, existingBots.length]);

  async function handleSaveTemplate(input: TeamBotTemplateInput) {
    await window.piApi.teamSaveBotTemplate(input);
    await loadTemplates(true);
    toast.success(input.id ? '已更新自定义模板' : '已保存到模板库');
  }

  async function handleDeleteTemplate(tpl: TeamBotTemplateRecord) {
    if (tpl.builtin) return;
    try {
      await window.piApi.teamDeleteBotTemplate(tpl.id);
      if (inspectingTemplateId === tpl.id) setInspectingTemplateId(null);
      await loadTemplates(true);
      toast.success(`已删除模板「${tpl.name}」`);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleDuplicateTemplate(tpl: TeamBotTemplateRecord) {
    setTemplateEditor({
      mode: tpl.builtin ? 'clone' : 'create',
      initial: {
        name: tpl.builtin ? `${tpl.name}（自定义）` : `${tpl.name} 副本`,
        title: tpl.title,
        category: tpl.category,
        avatarId: resolveTemplateDisplayAvatar(tpl, visualTheme),
        roleKind: tpl.roleKind,
        engineId: tpl.engineId || '',
        engineModel: tpl.engineModel || '',
        engineReasoning: tpl.engineReasoning || 'default',
        enginePermissionMode: tpl.enginePermissionMode || 'cli_default',
        engineLaunchMode: tpl.engineLaunchMode || 'chat',
        executionHostId: tpl.executionHostId || 'local',
        capabilityMode: tpl.capabilityMode || 'cli_native',
        enableTeamMcp: tpl.enableTeamMcp !== false,
        defaultIsolation: tpl.defaultIsolation,
        tags: tpl.tags,
        description: tpl.description,
        instructions: tpl.instructions,
      },
    });
  }

  async function handleCreateBotFromTemplate(input: TeamBotInput) {
    await window.piApi.teamSaveBot(input);
    await reloadOverview(true);
    toast.success(`已基于模板创建 AI 成员「${input.name}」`);
  }

  const effectiveError = templateError || overviewError;
  if (effectiveError) {
    return (
      <TeamWorkspaceShell art="templates">
        <div role="alert" className="team-notice">
          <span>{effectiveError}</span>
          <button type="button" className="secondary-button" onClick={() => { void loadTemplates(false); void reloadOverview(); }}>
            重试
          </button>
        </div>
      </TeamWorkspaceShell>
    );
  }

  if (loadingTemplates && loadingOverview && !allTemplates.length) {
    return (
      <TeamWorkspaceShell art="templates">
        <LoadingState variant="section">正在读取模板库…</LoadingState>
      </TeamWorkspaceShell>
    );
  }

  return (
    <TeamWorkspaceShell
      art="templates"
      count={allTemplates.length}
      opsMetrics={opsMetrics}
      opsColumns={3}
      opsAriaLabel="模板库概览"
      statusPill={
        <span className="tm-status-pill" data-tone={customTemplates.length > 0 ? 'accent' : 'neutral'}>
          <Sparkles size={12} aria-hidden="true" />
          {customTemplates.length > 0 ? `${customTemplates.length} 个自定义模板` : `${TEAM_BOT_TEMPLATES.length} 个官方蓝图就绪`}
        </span>
      }
      actions={
        <>
          {existingBots.length > 0 && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => setExtractPickerOpen(true)}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
              从现有成员提取
            </button>
          )}
          <button
            type="button"
            className="primary-button"
            onClick={() => setTemplateEditor({ mode: 'create', initial: null })}
          >
            <Plus size={14} aria-hidden="true" />
            新建模板
          </button>
        </>
      }
    >
      {/* Filter & Search Bar */}
      <section className="tm-template-toolbar" aria-label="筛选模板">
        <div className="tm-template-toolbar-left">
          <div className="tm-segmented" role="tablist" aria-label="按来源筛选">
            {([
              { id: 'all', label: `全部 (${allTemplates.length})` },
              { id: 'custom', label: `我的模板 (${customTemplates.length})` },
              { id: 'builtin', label: `官方内置 (${TEAM_BOT_TEMPLATES.length})` },
            ] as { id: SourceFilter; label: string }[]).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={sourceFilter === item.id}
                className={sourceFilter === item.id ? 'is-active' : ''}
                onClick={() => setSourceFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="tm-segmented" role="tablist" aria-label="按岗位筛选">
            {TEAM_BOT_TEMPLATE_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={categoryFilter === cat.id}
                className={categoryFilter === cat.id ? 'is-active' : ''}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <label className="tm-template-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            placeholder="搜索模板名、标签或指令…"
            aria-label="搜索模板"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </section>

      {/* Template Grid or Filtered Empty State */}
      <section className="team-section" aria-label="Team Bot 模板列表">
        {filteredTemplates.length > 0 ? (
          <div className="tm-char-grid">
            {filteredTemplates.map((tpl) => {
              const displayAvatarId = resolveTemplateDisplayAvatar(tpl, visualTheme);
              const tone = resolveBotCardTone(displayAvatarId, tpl.roleKind);
              return (
                <article
                  key={tpl.id}
                  className="tm-char-card is-template is-clickable"
                  data-tone={tone}
                  tabIndex={0}
                  aria-label={`查看模板 ${tpl.name} 详情`}
                  onClick={() => setInspectingTemplateId(tpl.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setInspectingTemplateId(tpl.id);
                    }
                  }}
                >
                  <div className="tm-char-stage">
                    <span className="tm-char-watermark" aria-hidden="true">
                      {ROLE_WATERMARK_TEXT[tpl.roleKind]}
                    </span>
                    <div className="tm-char-stage-top">
                      <span className="tm-char-role-pill">
                        {ROLE_KIND_LABEL[tpl.roleKind]}
                      </span>
                      <div className="tm-char-actions" onClick={(e) => e.stopPropagation()}>
                        <span className={'tm-template-origin' + (tpl.builtin ? '' : ' is-custom')}>
                          {tpl.builtin ? '内置' : '自定义'}
                        </span>
                        {tpl.builtin ? (
                          <button
                            type="button"
                            className="tm-char-action-btn"
                            title="复制定制"
                            aria-label={`复制定制 ${tpl.name}`}
                            onClick={() => void handleDuplicateTemplate(tpl)}
                          >
                            <Copy size={13} />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="tm-char-action-btn"
                              title="编辑模板"
                              aria-label={`编辑模板 ${tpl.name}`}
                              onClick={() => setTemplateEditor({ mode: 'edit', initial: tpl })}
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              type="button"
                              className="tm-char-action-btn"
                              title="复制模板"
                              aria-label={`复制模板 ${tpl.name}`}
                              onClick={() => void handleDuplicateTemplate(tpl)}
                            >
                              <Copy size={13} />
                            </button>
                            <button
                              type="button"
                              className="tm-char-action-btn is-danger"
                              title="删除模板"
                              aria-label={`删除模板 ${tpl.name}`}
                              onClick={() => void handleDeleteTemplate(tpl)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="tm-char-halo" aria-hidden="true" />
                    <div className="tm-char-portrait">
                      <TeamBotAvatar id={displayAvatarId} />
                    </div>
                  </div>

                  <div className="tm-char-body">
                    <div className="tm-char-identity">
                      <h3 className="tm-char-name">{tpl.name}</h3>
                      <span className="tm-char-title">{tpl.title || TEMPLATE_CATEGORY_LABEL[tpl.category]}</span>
                    </div>
                    <p className="tm-char-bio">{tpl.description || '尚未填写模板简介'}</p>

                    <div className="tm-char-tags">
                      {tpl.engineId ? (
                        <TeamEngineBadge
                          engineId={tpl.engineId}
                          engineModel={tpl.engineModel || undefined}
                        />
                      ) : (
                        <span className="team-pill">通用官方 CLI</span>
                      )}
                      {tpl.tags.slice(0, 2).map((tag) => (
                        <span key={tag} className="team-pill">{tag}</span>
                      ))}
                    </div>

                    <div className="tm-char-footer">
                      <span className="tm-char-spec">
                        <FolderGit2 size={12} aria-hidden="true" />
                        {tpl.defaultIsolation === 'workspace' ? '共享工作区' : '隔离 Worktree'}
                      </span>
                      <button
                        type="button"
                        className="tm-char-cta"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCreatingFromTemplate(tpl);
                        }}
                      >
                        <UserPlus size={13} aria-hidden="true" />
                        创建成员
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="tm-empty-stage">
            <TeamHeroSculpture art="templates" />
            <h3>{sourceFilter === 'custom' && !query ? '还没有自定义模板' : '没有匹配的模板'}</h3>
            <p>
              {sourceFilter === 'custom' && !query
                ? '你可以直接新建自己的岗位模板，或把「AI 成员」里配置好的角色一键提取保存为模板，跨项目随时复用。'
                : '试试切换其他来源或岗位分类，或者直接创建一个新的自定义模板。'}
            </p>
            <div className="tm-empty-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => setTemplateEditor({ mode: 'create', initial: null })}
              >
                <Plus size={14} aria-hidden="true" />
                新建模板
              </button>
              {existingBots.length > 0 && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setExtractPickerOpen(true)}
                >
                  <BookmarkPlus size={14} aria-hidden="true" />
                  从现有成员提取
                </button>
              )}
              {onOpenMembers && existingBots.length === 0 && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onOpenMembers}
                >
                  查看 AI 成员
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {inspectingTemplate && (
        <TeamTemplateDetailDrawer
          template={inspectingTemplate}
          onClose={() => setInspectingTemplateId(null)}
          onCreateBot={() => {
            const target = inspectingTemplate;
            setInspectingTemplateId(null);
            setCreatingFromTemplate(target);
          }}
          onEdit={inspectingTemplate.builtin ? undefined : () => {
            const target = inspectingTemplate;
            setInspectingTemplateId(null);
            setTemplateEditor({ mode: 'edit', initial: target });
          }}
          onDuplicate={() => {
            const target = inspectingTemplate;
            setInspectingTemplateId(null);
            void handleDuplicateTemplate(target);
          }}
          onDelete={inspectingTemplate.builtin ? undefined : () => void handleDeleteTemplate(inspectingTemplate)}
        />
      )}

      {extractPickerOpen && (
        <ExtractFromBotDialog
          bots={existingBots}
          onSelect={(bot) => {
            setExtractPickerOpen(false);
            setTemplateEditor({ mode: 'from_bot', initial: botToTemplateDraft(bot) });
          }}
          onClose={() => setExtractPickerOpen(false)}
        />
      )}

      {templateEditor && (
        <TeamBotTemplateEditorModal
          mode={templateEditor.mode}
          initial={templateEditor.initial}
          resources={resources}
          engines={engines}
          onSave={handleSaveTemplate}
          onClose={() => setTemplateEditor(null)}
        />
      )}

      {creatingFromTemplate && (
        <BotEditorDialog
          bot={null}
          template={{
            ...creatingFromTemplate,
            avatarId: resolveTemplateDisplayAvatar(creatingFromTemplate, visualTheme),
          }}
          initialEngineId={creatingFromTemplate.engineId || preferredEngineId}
          resources={resources}
          engines={engines.filter((e) => (
            e.id === 'pi-studio'
            || e.id === creatingFromTemplate.engineId
            || enginePrefs[e.id]?.enabled !== false
          ))}
          hosts={hosts}
          teamSettings={overview?.settings}
          onSave={handleCreateBotFromTemplate}
          onClose={() => setCreatingFromTemplate(null)}
        />
      )}
    </TeamWorkspaceShell>
  );
}
