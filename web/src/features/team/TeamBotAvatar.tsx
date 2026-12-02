import { Bot } from 'lucide-react';
import './styles/team-bot-avatar.css';

const portraits = import.meta.glob<string>('./avatars/*.webp', { eager: true, import: 'default' });
const portraitEntries = Object.entries(portraits).sort(([a], [b]) => a.localeCompare(b));

function fallbackPortraitFor(id?: string): string | undefined {
  if (!portraitEntries.length) return undefined;
  const key = id || 'bot-cobalt-visor';
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash * 31) + key.charCodeAt(i)) >>> 0;
  }
  return portraitEntries[hash % portraitEntries.length]?.[1];
}

export function TeamBotAvatar({ id, className = '' }: { id?: string; className?: string }) {
  const src = (id ? portraits[`./avatars/${id}.webp`] : undefined) || fallbackPortraitFor(id);
  const cls = className ? `team-bot-avatar ${className}` : 'team-bot-avatar';
  return src
    ? <img className={cls} src={src} alt="" draggable={false} />
    : <Bot className={cls} aria-hidden="true" />;
}
