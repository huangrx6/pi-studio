import { Image, MessagesSquare, Target, UsersRound, type LucideIcon } from 'lucide-react';
import { PackageIcon } from '../../shared/ui/PackageIcon';
import { studioIcons } from '../../shared/ui/studio-icons';
import type { ExtensionHostItem } from '../../types/extension-types';

// Built-ins without package artwork use the same glyphs as their destinations.
const builtinIcons: Record<string, LucideIcon> = {
  'builtin:studio-permissions': studioIcons.permissions,
  'builtin:studio-long-task': Target,
  'builtin:durable-coding-tools': studioIcons.terminal,
  'builtin:studio-tool-search': studioIcons.mcp,
  'builtin:studio-harness': studioIcons.harness,
  'builtin:studio-desktop-control': studioIcons['desktop-control'],
  'builtin:studio-team': UsersRound,
  'builtin:studio-workbench-tools': studioIcons.apps,
  'builtin:studio-browser-tools': studioIcons.browser,
  'builtin:studio-subagents': studioIcons.bots,
  'builtin:studio-subagent-channel': MessagesSquare,
  'builtin:studio-metrics': studioIcons.usage,
  'builtin:studio-skills': studioIcons.skills,
  'builtin:studio-request-trace': studioIcons['request-events'],
  'builtin:studio-todo': studioIcons.plans,
  'builtin:studio-filesystem-tools': studioIcons.search,
  'builtin:studio-image-fit': Image,
};

export function ExtensionIdentityIcon({ item }: { item: ExtensionHostItem }) {
  if (item.scope !== 'builtin' || item.iconDataUrl) return <PackageIcon source={item.iconDataUrl} />;
  const Icon = builtinIcons[item.id] ?? studioIcons.extensions;
  return <Icon aria-hidden="true" />;
}
