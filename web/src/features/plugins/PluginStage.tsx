import type { ReactNode, Ref } from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import { useVisualStyle } from '../../shared/lib/visual-style';
import type { PluginWorkspaceSection } from '../../shell/layout/app-shell-config';
import catalogDarkUrl from './assets/catalog-hero-dark.webp';
import catalogLightUrl from './assets/catalog-hero-light.webp';
import mcpDarkUrl from './assets/mcp-hero-dark.webp';
import mcpLightUrl from './assets/mcp-hero-light.webp';
import skillsDarkUrl from './assets/skills-hero-dark.webp';
import skillsLightUrl from './assets/skills-hero-light.webp';
import extensionsDarkUrl from './assets/extensions-hero-dark.webp';
import extensionsLightUrl from './assets/extensions-hero-light.webp';
import popCatalogDarkUrl from './assets/pop-catalog-hero-dark.webp';
import popCatalogLightUrl from './assets/pop-catalog-hero-light.webp';
import popMcpDarkUrl from './assets/pop-mcp-hero-dark.webp';
import popMcpLightUrl from './assets/pop-mcp-hero-light.webp';
import popSkillsDarkUrl from './assets/pop-skills-hero-dark.webp';
import popSkillsLightUrl from './assets/pop-skills-hero-light.webp';
import popExtensionsDarkUrl from './assets/pop-extensions-hero-dark.webp';
import popExtensionsLightUrl from './assets/pop-extensions-hero-light.webp';
import './styles/plugin-stage.css';

export const PLUGIN_HERO_ARTS: Record<PluginWorkspaceSection, { dark: string; light: string }> = {
  plugins: { dark: catalogDarkUrl, light: catalogLightUrl },
  mcp: { dark: mcpDarkUrl, light: mcpLightUrl },
  skills: { dark: skillsDarkUrl, light: skillsLightUrl },
  extensions: { dark: extensionsDarkUrl, light: extensionsLightUrl },
};

export const PLUGIN_POP_HERO_ARTS: Record<PluginWorkspaceSection, { dark: string; light: string }> = {
  plugins: { dark: popCatalogDarkUrl, light: popCatalogLightUrl },
  mcp: { dark: popMcpDarkUrl, light: popMcpLightUrl },
  skills: { dark: popSkillsDarkUrl, light: popSkillsLightUrl },
  extensions: { dark: popExtensionsDarkUrl, light: popExtensionsLightUrl },
};

const PLUGIN_SECTION_META: Record<
  PluginWorkspaceSection,
  { title: string; description: string; hint?: string }
> = {
  plugins: {
    title: '插件目录',
    description: '查找、安装和更新插件。',
  },
  mcp: {
    title: '外部工具 (MCP)',
    description: '连接本机或网上的工具。',
  },
  skills: {
    title: '技能',
    description: '让 AI 按指定的步骤处理常见任务。',
    hint: '项目里的技能需要你确认信任。内容改动后需要再确认一次。',
  },
  extensions: {
    title: '扩展',
    description: '管理 Pi Studio 的内置功能和已安装的扩展。',
  },
};

export function PluginHeroSculpture({
  section,
  className = '',
}: {
  section: PluginWorkspaceSection;
  className?: string;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLUGIN_POP_HERO_ARTS[section] : PLUGIN_HERO_ARTS[section];
  return (
    <div className={`plg-sculpture-wrap ${className}`.trim()} aria-hidden="true">
      <img src={pair.dark} alt="" className="plg-hero-art is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="plg-hero-art is-light-art" decoding="async" />
    </div>
  );
}

export function PluginWorkspaceShell({
  section,
  showHeaderArt = true,
  statusPill,
  actions,
  actionsRef,
  children,
}: {
  section: PluginWorkspaceSection;
  showHeaderArt?: boolean;
  statusPill?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLUGIN_POP_HERO_ARTS[section] : PLUGIN_HERO_ARTS[section];
  const meta = PLUGIN_SECTION_META[section];
  return (
    <div className="plg-workspace plugin-workspace" data-section={section}>
      {showHeaderArt && <div className="plg-workspace-ambient" aria-hidden="true">
        <img src={pair.dark} alt="" className="plg-ambient-art is-dark-art" decoding="async" />
        <img src={pair.light} alt="" className="plg-ambient-art is-light-art" decoding="async" />
      </div>}

      <div className="plg-workspace-shell">
        <header className="plg-workspace-hero">
          <div className="plg-workspace-hero-left">
            <div className="plg-workspace-title-row">
              <h1>{meta.title}</h1>
              {statusPill}
            </div>
            <div className="plg-workspace-sub">
              <span>{meta.description}</span>
              {meta.hint && <InfoHint label={meta.hint} />}
            </div>
          </div>
          {(actions || actionsRef) && (
            <div
              ref={actionsRef}
              className="plg-workspace-actions plugin-workspace-actions"
              role="group"
              aria-label={`${meta.title}操作`}
            >
              {actions}
            </div>
          )}
        </header>

        <div className="plg-workspace-body">{children}</div>
      </div>
    </div>
  );
}
