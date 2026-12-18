import { Bot, BookOpen, BookmarkPlus, Copy, Edit3, Trash2, UserPlus } from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type {
  TeamBot,
  TeamBotTemplateRecord,
  TeamEngineInfo,
  TeamExecutionHost,
} from '../../types/team';
import { ROLE_KIND_LABEL } from './team-display';
import { TeamBotAvatar } from './TeamBotAvatar';
import { TeamEngineBadge } from './TeamEngineBadge';
import './styles/team-threads.css';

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
  return (
    <SideDrawer itemKey={bot.id} label="智能体预设" icon={Bot} onClose={onClose}>
      <div className="t2-drawer-body panel-body-scroll">
        <div className="t2-drawer-hero">
          <TeamBotAvatar id={bot.avatarId} className="t2-drawer-avatar" />
          <div className="t2-drawer-hero-copy">
            <h3>{bot.name}</h3>
            <div className="t2-drawer-hero-meta">
              <span className="t2-drawer-role">{bot.title || ROLE_KIND_LABEL[bot.roleKind || 'worker']}</span>
              <TeamEngineBadge
                engineId={bot.engineId || 'pi-studio'}
                engineModel={bot.engineId && bot.engineId !== 'pi-studio' ? bot.engineModel : bot.model}
              />
            </div>
          </div>
        </div>

        {bot.description && <p className="t2-inbox-content">{bot.description}</p>}

        <dl className="t2-insp-kv">
          <div><dt>引擎</dt><dd>{engine?.name || bot.engineId || 'Weave'}</dd></div>
          <div><dt>执行主机</dt><dd>{host?.name || '本机'}</dd></div>
          <div><dt>默认修改方式</dt><dd>{bot.defaultIsolation === 'workspace' ? '直接改当前目录' : '独立分支副本'}</dd></div>
        </dl>

        {bot.instructions && (
          <div className="t2-insp-section">
            <div className="t2-insp-title">系统指令</div>
            <pre className="t2-code-snippet">{bot.instructions}</pre>
          </div>
        )}
      </div>
      <footer className="t2-event-card-actions panel-footer">
        <button type="button" className="primary-button t2-btn" onClick={onEdit}>
          <Edit3 size={13} />
          <span>编辑预设</span>
        </button>
        <button type="button" className="secondary-button t2-btn" onClick={onSaveAsTemplate}>
          <BookmarkPlus size={13} />
          <span>另存模板</span>
        </button>
        <button type="button" className="secondary-button t2-btn t2-btn-danger is-danger" onClick={onDelete}>
          <Trash2 size={13} />
          <span>删除</span>
        </button>
      </footer>
    </SideDrawer>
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
  return (
    <SideDrawer itemKey={template.id} label="智能体模板" icon={BookOpen} onClose={onClose}>
      <div className="t2-drawer-body panel-body-scroll">
        <div className="t2-drawer-hero">
          <TeamBotAvatar id={template.avatarId} className="t2-drawer-avatar" />
          <div className="t2-drawer-hero-copy">
            <h3>{template.name}</h3>
            <div className="t2-drawer-hero-meta">
              <span className="t2-drawer-role">{template.title || ROLE_KIND_LABEL[template.roleKind || 'worker']}</span>
              {template.engineId && (
                <TeamEngineBadge
                  engineId={template.engineId}
                  engineModel={template.engineModel || undefined}
                />
              )}
            </div>
          </div>
        </div>

        {template.description && <p className="t2-inbox-content">{template.description}</p>}

        {template.instructions && (
          <div className="t2-insp-section">
            <div className="t2-insp-title">角色提示词</div>
            <pre className="t2-code-snippet">{template.instructions}</pre>
          </div>
        )}
      </div>
      <footer className="t2-event-card-actions panel-footer">
        <button type="button" className="primary-button t2-btn" onClick={onCreateBot}>
          <UserPlus size={13} />
          <span>以此创建 Bot</span>
        </button>
        {onEdit && (
          <button type="button" className="secondary-button t2-btn" onClick={onEdit}>
            <Edit3 size={13} />
            <span>编辑</span>
          </button>
        )}
        <button type="button" className="secondary-button t2-btn" onClick={onDuplicate}>
          <Copy size={13} />
          <span>复制模板</span>
        </button>
        {onDelete && (
          <button type="button" className="secondary-button t2-btn t2-btn-danger is-danger" onClick={onDelete}>
            <Trash2 size={13} />
            <span>删除</span>
          </button>
        )}
      </footer>
    </SideDrawer>
  );
}
