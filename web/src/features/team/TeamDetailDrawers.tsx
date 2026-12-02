import { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Copy,
  Edit3,
  FolderGit2,
  Layers,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  TeamBot,
  TeamBotTemplateRecord,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamExecutionHost,
} from '../../types/team';
import { ROLE_KIND_LABEL } from './team-display';
import { TEMPLATE_CATEGORY_LABEL } from './team-bot-templates';
import { ROLE_WATERMARK_TEXT, resolveBotCardTone } from './team-card-tones';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineBadge } from './TeamEngineBadge';

const PERMISSION_LABEL: Record<TeamEnginePermissionMode, string> = {
  cli_default: '沿用 CLI 默认权限',
  workspace_auto: '工作区自动编辑',
  full_auto: 'Worktree 全自动',
};

const REASONING_LABEL: Record<TeamEngineReasoning, string> = {
  default: '默认',
  off: '关闭',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

function useEscapeClose(onClose: () => void) {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);
}

function PromptPreviewBlock({
  label,
  content,
  emptyText,
}: {
  label: string;
  content?: string;
  emptyText: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const clean = (content || '').trim();

  return (
    <section className="tm-detail-section">
      <div className="tm-detail-section-head">
        <h4>{label}</h4>
        {clean && (
          <button
            type="button"
            className="tm-detail-copy-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(clean).then(() => setCopied(true)).catch(() => {});
            }}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span>{copied ? '已复制' : '复制指令'}</span>
          </button>
        )}
      </div>
      {clean ? (
        <pre className="tm-detail-prompt">{clean}</pre>
      ) : (
        <p className="tm-detail-empty">{emptyText}</p>
      )}
    </section>
  );
}

export function TeamBotDetailDrawer({
  bot,
  engine,
  host,
  onClose,
  onEdit,
  onSaveAsTemplate,
  onDelete,
}: {
  bot: TeamBot;
  engine?: TeamEngineInfo;
  host?: TeamExecutionHost;
  onClose: () => void;
  onEdit: () => void;
  onSaveAsTemplate: () => void;
  onDelete: () => void;
}) {
  useEscapeClose(onClose);

  const eId = bot.engineId || 'pi-studio';
  const role = bot.roleKind || 'worker';
  const tone = resolveBotCardTone(bot.avatarId, role);
  const isBuiltinEngine = eId === 'pi-studio';
  const isOnline = engine ? engine.available : isBuiltinEngine;
  const shownModel = isBuiltinEngine ? (bot.model || '跟随项目默认') : (bot.engineModel || '沿用 CLI 默认');
  const engineName = ENGINE_META[eId]?.shortName || engine?.name || eId;
  const maxConcurrent = Number(bot.runtimeOverrides?.maxConcurrent ?? 1);
  const skills = Array.isArray(bot.skills) ? bot.skills : [];
  const mcpServers = Array.isArray(bot.mcpServers) ? bot.mcpServers : [];

  return (
    <div
      className="tm-float-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="tm-float-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`AI 成员详情 · ${bot.name}`}
        data-tone={tone}
      >
        <div className="tm-detail-hero">
          <span className="tm-detail-watermark" aria-hidden="true">
            {ROLE_WATERMARK_TEXT[role]}
          </span>
          <div className="tm-detail-hero-top">
            <span className="tm-char-role-pill">
              <span className={'tm-char-status-dot' + (isOnline ? ' is-online' : '')} aria-hidden="true" />
              {ROLE_KIND_LABEL[role]} · {isOnline ? '引擎就绪' : '未检测到 CLI'}
            </span>
            <button
              type="button"
              className="tm-detail-close-btn"
              aria-label="关闭详情抽屉"
              onClick={onClose}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="tm-detail-hero-main">
            <div className="tm-detail-avatar-frame">
              <TeamBotAvatar id={bot.avatarId} />
            </div>
            <div className="tm-detail-hero-copy">
              <h3>{bot.name}</h3>
              {bot.title && <p className="tm-detail-subtitle">{bot.title}</p>}
              <div className="tm-detail-badges">
                <TeamEngineBadge
                  engineId={eId}
                  engineModel={isBuiltinEngine ? (bot.model || undefined) : (bot.engineModel || undefined)}
                  available={engine?.available}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="tm-detail-scroll">
          <section className="tm-detail-section">
            <div className="tm-detail-section-head">
              <h4>运行规格</h4>
            </div>
            <dl className="tm-detail-spec-grid">
              <div className="tm-detail-spec-card">
                <dt>官方 CLI 引擎</dt>
                <dd>{engineName}{engine?.version ? ` · ${engine.version}` : ''}</dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>模型与思考强度</dt>
                <dd>{shownModel} · {REASONING_LABEL[bot.engineReasoning || 'default']}</dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>执行主机</dt>
                <dd>
                  <Server size={12} aria-hidden="true" />
                  <span>{host && host.kind === 'remote_ssh' ? `${host.name} (${host.host || 'SSH'})` : '本地电脑'}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>工作区隔离</dt>
                <dd>
                  <FolderGit2 size={12} aria-hidden="true" />
                  <span>{bot.defaultIsolation === 'workspace' ? '共享当前工作区' : '独立 Git Worktree'}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>权限模式</dt>
                <dd>
                  <ShieldCheck size={12} aria-hidden="true" />
                  <span>{PERMISSION_LABEL[bot.enginePermissionMode || 'cli_default']}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>能力与并发</dt>
                <dd>
                  <Layers size={12} aria-hidden="true" />
                  <span>
                    {bot.capabilityMode === 'overlay_studio' && !isBuiltinEngine ? '叠加 Studio 能力' : isBuiltinEngine ? 'Studio 托管' : '沿用 CLI 原生'}
                    {' · '}并发 ×{maxConcurrent}
                  </span>
                </dd>
              </div>
            </dl>
          </section>

          <section className="tm-detail-section">
            <div className="tm-detail-section-head">
              <h4>职责说明</h4>
            </div>
            <p className={bot.description ? 'tm-detail-desc' : 'tm-detail-empty'}>
              {bot.description || '尚未填写该 AI 成员的职责说明。'}
            </p>
          </section>

          {(skills.length > 0 || mcpServers.length > 0 || bot.enableTeamMcp !== false) && (
            <section className="tm-detail-section">
              <div className="tm-detail-section-head">
                <h4>协作与能力挂载</h4>
              </div>
              <div className="tm-detail-chip-row">
                <span className="team-pill">
                  <Sparkles size={11} aria-hidden="true" />
                  {bot.enableTeamMcp !== false ? 'Team MCP 协作桥接已开启' : 'Team MCP 协作桥接已关闭'}
                </span>
                {skills.map((s) => (
                  <span key={`skill-${s}`} className="team-pill">Skill · {s}</span>
                ))}
                {mcpServers.map((m) => (
                  <span key={`mcp-${m}`} className="team-pill">MCP · {m}</span>
                ))}
              </div>
            </section>
          )}

          <PromptPreviewBlock
            label="角色指令（System Prompt）"
            content={bot.instructions}
            emptyText="未配置额外角色指令，执行时将沿用引擎与项目默认上下文。"
          />
        </div>

        <footer className="tm-detail-footer">
          <button
            type="button"
            className="tm-detail-danger-btn"
            onClick={onDelete}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>删除成员</span>
          </button>
          <div className="tm-detail-footer-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={onSaveAsTemplate}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
              保存为模板
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={onEdit}
            >
              <Edit3 size={14} aria-hidden="true" />
              编辑成员
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}

export function TeamTemplateDetailDrawer({
  template,
  onClose,
  onCreateBot,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  template: TeamBotTemplateRecord;
  onClose: () => void;
  onCreateBot: () => void;
  onEdit?: () => void;
  onDuplicate: () => void;
  onDelete?: () => void;
}) {
  useEscapeClose(onClose);

  const tone = resolveBotCardTone(template.avatarId, template.roleKind);
  const engineLabel = template.engineId
    ? (ENGINE_META[template.engineId]?.shortName || template.engineId)
    : '通用（创建时自动推荐本机 CLI）';

  return (
    <div
      className="tm-float-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="tm-float-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`模板详情 · ${template.name}`}
        data-tone={tone}
      >
        <div className="tm-detail-hero">
          <span className="tm-detail-watermark" aria-hidden="true">
            {ROLE_WATERMARK_TEXT[template.roleKind]}
          </span>
          <div className="tm-detail-hero-top">
            <div className="tm-detail-hero-pills">
              <span className="tm-char-role-pill">{ROLE_KIND_LABEL[template.roleKind]}</span>
              <span className={'tm-template-origin' + (template.builtin ? '' : ' is-custom')}>
                {template.builtin ? '官方内置' : '我的自定义'}
              </span>
              <span className="tm-template-origin">
                {TEMPLATE_CATEGORY_LABEL[template.category]}
              </span>
            </div>
            <button
              type="button"
              className="tm-detail-close-btn"
              aria-label="关闭模板详情"
              onClick={onClose}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="tm-detail-hero-main">
            <div className="tm-detail-avatar-frame">
              <TeamBotAvatar id={template.avatarId} />
            </div>
            <div className="tm-detail-hero-copy">
              <h3>{template.name}</h3>
              {template.title && <p className="tm-detail-subtitle">{template.title}</p>}
              <div className="tm-detail-badges">
                {template.engineId ? (
                  <TeamEngineBadge
                    engineId={template.engineId}
                    engineModel={template.engineModel || undefined}
                  />
                ) : (
                  <span className="team-pill">通用官方 CLI 蓝图</span>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="tm-detail-scroll">
          <section className="tm-detail-section">
            <div className="tm-detail-section-head">
              <h4>蓝图预设规格</h4>
            </div>
            <dl className="tm-detail-spec-grid">
              <div className="tm-detail-spec-card">
                <dt>预设官方 CLI</dt>
                <dd>{engineLabel}</dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>预设模型</dt>
                <dd>{template.engineModel || '创建成员时自由选择或沿用默认'}</dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>默认权限档位</dt>
                <dd>
                  <ShieldCheck size={12} aria-hidden="true" />
                  <span>{PERMISSION_LABEL[template.enginePermissionMode || 'cli_default']}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>默认工作区隔离</dt>
                <dd>
                  <FolderGit2 size={12} aria-hidden="true" />
                  <span>{template.defaultIsolation === 'workspace' ? '共享当前工作区' : '独立 Git Worktree'}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>能力叠加策略</dt>
                <dd>
                  <Layers size={12} aria-hidden="true" />
                  <span>{template.capabilityMode === 'overlay_studio' ? '叠加 Studio 能力' : '沿用 CLI 原生配置'}</span>
                </dd>
              </div>
              <div className="tm-detail-spec-card">
                <dt>协作桥接</dt>
                <dd>
                  <Sparkles size={12} aria-hidden="true" />
                  <span>{template.enableTeamMcp !== false ? '默认启用 Team MCP' : '默认关闭'}</span>
                </dd>
              </div>
            </dl>
          </section>

          <section className="tm-detail-section">
            <div className="tm-detail-section-head">
              <h4>模板简介</h4>
            </div>
            <p className={template.description ? 'tm-detail-desc' : 'tm-detail-empty'}>
              {template.description || '尚未填写模板简介。'}
            </p>
            {template.tags.length > 0 && (
              <div className="tm-detail-chip-row">
                {template.tags.map((tag) => (
                  <span key={tag} className="team-pill">{tag}</span>
                ))}
              </div>
            )}
          </section>

          <PromptPreviewBlock
            label="默认角色指令（System Prompt）"
            content={template.instructions}
            emptyText="该模板未预设系统指令。"
          />
        </div>

        <footer className="tm-detail-footer">
          {template.builtin ? (
            <span className="tm-detail-foot-hint">官方内置蓝图 · 支持另存定制</span>
          ) : (
            <button
              type="button"
              className="tm-detail-danger-btn"
              onClick={onDelete}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>删除模板</span>
            </button>
          )}
          <div className="tm-detail-footer-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={onDuplicate}
            >
              <Copy size={14} aria-hidden="true" />
              {template.builtin ? '另存为我的模板' : '复制模板'}
            </button>
            {!template.builtin && onEdit && (
              <button
                type="button"
                className="secondary-button"
                onClick={onEdit}
              >
                <Edit3 size={14} aria-hidden="true" />
                编辑模板
              </button>
            )}
            <button
              type="button"
              className="primary-button"
              onClick={onCreateBot}
            >
              <UserPlus size={14} aria-hidden="true" />
              基于此创建成员
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
