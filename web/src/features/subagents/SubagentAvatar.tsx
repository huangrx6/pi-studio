import { memo } from 'react';
import { avatarSrc } from './role-avatars';
import './styles/subagent-avatar.css';

export const SubagentAvatar = memo(function SubagentAvatar({ id }: { id: string }) {
  return <img className="subagent-avatar" src={avatarSrc(id)} alt="" width={36} height={36} decoding="async" draggable={false} />;
});
