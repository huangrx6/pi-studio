import { memo } from 'react';
import { avatarSrc } from '../subagents/role-avatars';
import './styles/team-bot-avatar.css';

export const TeamBotAvatar = memo(function TeamBotAvatar({ id, className = '' }: { id?: string; className?: string }) {
  const cls = className ? `team-bot-avatar ${className}` : 'team-bot-avatar';
  return <img className={cls} src={avatarSrc(id)} alt="" width={36} height={36} decoding="async" draggable={false} />;
});
