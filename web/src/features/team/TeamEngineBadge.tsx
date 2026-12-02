import {
  Bot,
  Box,
  Cpu,
  GitBranch,
  Layers3,
  Orbit,
  Sparkles,
  Terminal,
  TerminalSquare,
  Wand2,
  Workflow,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

export const ENGINE_META: Record<string, { shortName: string; icon: LucideIcon; badge: string }> = {
  'pi-studio': { shortName: 'Pi Studio', icon: Orbit, badge: '内置' },
  'claude-code': { shortName: 'Claude', icon: Sparkles, badge: 'Anthropic' },
  codex: { shortName: 'Codex', icon: Cpu, badge: 'OpenAI' },
  'gemini-cli': { shortName: 'Gemini', icon: Wand2, badge: 'Google' },
  'antigravity-cli': { shortName: 'Antigravity', icon: Layers3, badge: 'Google' },
  opencode: { shortName: 'OpenCode', icon: TerminalSquare, badge: 'OSS' },
  'qwen-code': { shortName: 'Qwen', icon: Sparkles, badge: '阿里' },
  'kimi-cli': { shortName: 'Kimi', icon: Orbit, badge: '月之暗面' },
  'codebuddy-cli': { shortName: 'CodeBuddy', icon: Bot, badge: '腾讯' },
  'cursor-agent': { shortName: 'Cursor', icon: Box, badge: 'Cursor' },
  'kiro-cli': { shortName: 'Kiro', icon: Workflow, badge: 'AWS ACP' },
  'copilot-cli': { shortName: 'Copilot', icon: GitBranch, badge: 'GitHub' },
  'factory-droid': { shortName: 'Droid', icon: Cpu, badge: 'Factory' },
  'pi-cli': { shortName: 'Pi CLI', icon: Terminal, badge: '外部' },
  aider: { shortName: 'Aider', icon: Terminal, badge: 'OSS' },
  'custom-acp': { shortName: 'ACP', icon: Workflow, badge: '自定义' },
  'custom-cli': { shortName: 'CLI', icon: Wrench, badge: '自定义' },
};

export function TeamEngineIcon({ engineId, size = 14 }: { engineId?: string; size?: number }) {
  const entry = ENGINE_META[engineId || 'pi-studio'] || ENGINE_META['pi-studio'];
  const Icon = entry.icon;
  return <Icon size={size} aria-hidden={true} />;
}

export function TeamEngineBadge({
  engineId = 'pi-studio',
  engineModel,
  available,
}: {
  engineId?: string;
  engineModel?: string;
  available?: boolean;
}) {
  const entry = ENGINE_META[engineId] || ENGINE_META['pi-studio'];
  return (
    <span className="tm-engine-pill" title={engineModel ? `${entry.shortName} · ${engineModel}` : entry.shortName}>
      {available !== undefined && (
        <span className={`tm-engine-dot ${available ? 'is-online' : 'is-missing'}`} aria-hidden="true" />
      )}
      <TeamEngineIcon engineId={engineId} size={12} />
      <span>{entry.shortName}</span>
      {engineModel && <small>{engineModel}</small>}
    </span>
  );
}
