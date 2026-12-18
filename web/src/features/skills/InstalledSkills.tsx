import { createPortal } from 'react-dom';
import { useResourceFilter } from '../../shared/ui/ResourceFilter';
import { PathLabel } from '../../shared/files/PathLabel';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { useState } from 'react';
import { ArrowUpRight, BookOpen, FileText, Folder, FolderOpen, Folders, Library, Puzzle, RotateCw, Trash2 } from 'lucide-react';
import { Accordion } from '../../shared/ui/Accordion';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import '../../shared/styles/resource-list.css';
import {
  isPluginOwnedResource,
  pluginOwnershipBadge,
} from '../../shared/lib/plugin-ownership.ts';
import { installedSkillStatus } from './installed-skill-status';
import './styles/skill-library.css';
import './styles/installed-skills.css';

const DEFAULT_OPEN_GROUP_LIMIT = 8;
const SKILL_GROUPS = [
  { key: 'userStudio', pathKey: 'userStudio', title: 'Studio 应用技能', scope: 'user', origin: 'studio', icon: BookOpen },
  { key: 'userPlugin', pathKey: null, title: '插件技能', scope: 'user', origin: 'plugin', icon: Puzzle },
  { key: 'userAgents', pathKey: 'userAgents', title: '共享技能', scope: 'user', origin: 'agents', icon: Library },
  { key: 'projectStudio', pathKey: 'projectStudio', title: 'Studio 项目技能', scope: 'project', origin: 'studio', icon: Folder },
  { key: 'projectAgents', pathKey: 'projectAgents', title: '项目共享技能', scope: 'project', origin: 'agents', icon: Folders },
] as const;

export type InstalledSkill = {
  name: string;
  description: string;
  path: string;
  scope: 'user' | 'project';
  origin: 'studio' | 'agents' | 'plugin';
  finderAliasPath?: string;
  ownerPluginId?: string;
  managed?: boolean;
  userOverride?: boolean;
  available: boolean;
  trusted: boolean;
  trustChanged: boolean;
  disableModelInvocation: boolean;
};

export function InstalledSkills<T extends InstalledSkill>({ toolsHost, skills, errors, paths, workspaceName, busy, refreshing = false, onRefresh, onOpen, onTrust, onDelete }: {
  toolsHost?: HTMLDivElement | null;
  skills: readonly T[];
  errors: readonly { path: string; message: string }[];
  paths: { userStudio: string; userAgents: string; projectStudio: string; projectAgents: string };
  workspaceName?: string;
  busy: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  onOpen: (skill: T) => void;
  onTrust: (skill: T) => void;
  onDelete: (skill: T) => void;
}) {
  const [showDirectories, setShowDirectories] = useState(false);
  const directories = SKILL_GROUPS.flatMap(({ pathKey, title }) =>
    pathKey && paths[pathKey] ? [{ title, path: paths[pathKey] }] : []);
  const { visible, toolbar, noResults, active } = useResourceFilter(skills, '已安装技能', [
    { label: '全局', matches: s => s.scope === 'user' },
    { label: '项目', matches: s => s.scope === 'project' },
    { label: '待信任', matches: s => !s.trusted },
  ], s => [s.name, s.path, s.description, s.ownerPluginId]);
  const groups = SKILL_GROUPS.map(group => ({
    ...group,
    items: visible.filter(skill => skill.scope === group.scope && skill.origin === group.origin),
  })).filter(group => group.items.length > 0);

  const tools = <>
    {directories.length > 0 && (
      <button type="button" className="skill-library-action" aria-label="技能目录" title="技能目录" aria-haspopup="dialog" onClick={() => setShowDirectories(true)}>
        <FolderOpen aria-hidden="true" /><span>技能目录</span>
      </button>
    )}
    {onRefresh && (
      <button type="button" className="skill-library-action" aria-label="刷新已安装技能" title="刷新已安装技能" disabled={busy || refreshing} onClick={onRefresh}>
        <RotateCw aria-hidden="true" className={refreshing ? 'spin' : undefined} />
        <span>{refreshing ? '正在刷新…' : '刷新'}</span>
      </button>
    )}
  </>;
  return (
    <section className="installed-skills" aria-label="已安装技能">
      {toolsHost === undefined ? (
        <header className="skill-library-heading">
          <h2>已安装技能{groups.length > 1 && <span>{skills.length}</span>}</h2>
          <div className="skill-library-actions">{tools}</div>
        </header>
      ) : toolsHost && createPortal(tools, toolsHost)}

      {toolbar}
      {!skills.length ? (
        <SettingsEmptyState
          heading="h3"
          scene="skills"
          title="尚未安装技能"
          description="从本地或下方技能源安装技能，让 AI 按既定步骤处理常见任务。"
        />
      ) : (
        noResults || <div className="skill-groups-stack" key={active ? 'filtered' : 'all'}>
          {groups.map(group => {
            const { key, title, icon: Icon, scope, items } = group;
            return (
              <section className="installed-skill-group" aria-label={title} key={key}>
                <Accordion
                  summaryClassName="installed-skill-group-heading"
                  defaultOpen={active || groups.length === 1 || items.length <= DEFAULT_OPEN_GROUP_LIMIT}
                  badge={`${items.length} 个`}
                  summary={<>
                    <span className="skill-group-badge" data-origin={group.origin} aria-hidden="true"><Icon /></span>
                    <strong>{title}</strong>
                    {scope === 'project' && workspaceName && <small title={workspaceName}>{workspaceName}</small>}
                  </>}
                >
                  <ul className="installed-skill-list resource-list">
                    {items.map(skill => {
                      const status = installedSkillStatus(skill);
                      const pluginOwned = isPluginOwnedResource(skill);
                      const pluginManaged = pluginOwned && skill.managed && !skill.userOverride;
                      const statusTone = !skill.available ? 'pending' : skill.disableModelInvocation ? 'explicit' : 'ready';
                      const origin = pluginOwned ? pluginOwnershipBadge(skill)
                        : skill.finderAliasPath ? 'Finder 替身' : skill.scope === 'project' ? '当前工作区' : '全局';
                      return (
                        <li
                          className="installed-skill-row resource-item"
                          data-availability={skill.available ? 'available' : 'unavailable'}
                          data-invocation={skill.disableModelInvocation ? 'explicit' : 'auto'}
                          key={skill.path}
                        >
                          <div className="resource-row">
                            <div className="resource-heading">
                              <span className="resource-mark" aria-hidden="true"><FileText /></span>
                              <button
                                type="button"
                                className="installed-skill-open resource-name resource-open"
                                title={skill.path}
                                aria-label={`查看技能 ${skill.name}`}
                                aria-haspopup="dialog"
                                onClick={() => onOpen(skill)}
                              >
                                {skill.name}
                              </button>
                              <ArrowUpRight aria-hidden="true" />
                            </div>
                            <div className="installed-skill-copy">
                              <p className="resource-description" title={skill.description}>
                                {skill.description || '查看技能说明与指令'}
                              </p>
                            </div>
                            <div className="installed-skill-info">
                              <small className="resource-info" title={skill.finderAliasPath || origin}>{origin}</small>
                              <span className="installed-skill-status resource-state" data-tone={statusTone}>
                                {status.label}
                              </span>
                            </div>
                            <div className="installed-skill-actions resource-actions">
                              {status.canTrust && (
                                <button type="button" className="settings-text-button" disabled={busy} onClick={() => onTrust(skill)}>
                                  {status.trustLabel}
                                </button>
                              )}
                              {!skill.finderAliasPath && !pluginManaged && <button
                                type="button"
                                className="icon-button"
                                data-destructive="true"
                                aria-label={`删除技能 ${skill.name}`}
                                title="删除技能"
                                disabled={busy}
                                onClick={() => onDelete(skill)}
                              >
                                <Trash2 />
                              </button>}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </Accordion>
              </section>
            );
          })}
        </div>
      )}

      {showDirectories && (
        <DetailDialog side layout="list" closeLabel="关闭技能目录" label="技能目录" className="skill-directories-dialog" onClose={() => setShowDirectories(false)}>
          <div className="detail-body"><dl className="skill-directory-list">
            {directories.map(({ title, path }) => <div key={title}><dt>{title}</dt><dd><PathLabel path={path} /></dd></div>)}
          </dl></div>
        </DetailDialog>
      )}

      {errors.length > 0 && (
        <section className="installed-skill-diagnostics" aria-label="技能检查提示">
          <h3>检查提示</h3>
          <ul>{errors.map(error => <li key={`${error.path}:${error.message}`}><code>{error.path}</code><p>{error.message}</p></li>)}</ul>
        </section>
      )}
    </section>
  );
}
