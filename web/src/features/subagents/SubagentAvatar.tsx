import { Bot } from 'lucide-react';
import { useVisualStyle } from '../../shared/lib/visual-style';
import './styles/subagent-avatar.css';

const portraits = import.meta.glob<string>('./avatars/*.webp', { eager: true, import: 'default' });
const popPortraits = import.meta.glob<string>('./avatars/pop3d/*.webp', { eager: true, import: 'default' });

export function SubagentAvatar({ id }: { id: string }) {
  const style = useVisualStyle();
  const styledPortrait = style === 'pop3d' ? popPortraits[`./avatars/pop3d/${id}.webp`] : undefined;
  const src = styledPortrait || portraits[`./avatars/${id}.webp`];
  return src
    ? <img className="subagent-avatar" src={src} alt="" draggable={false} />
    : <Bot className="subagent-avatar" aria-hidden="true" />;
}
