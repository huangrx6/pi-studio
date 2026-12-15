import { useId } from 'react';
import { Check } from 'lucide-react';
import { avatarEntries, avatarId } from './role-avatars';
import { SubagentAvatar } from './SubagentAvatar';
import './styles/agent-avatar-grid.css';

export function AgentAvatarGrid({ value, label, onChange, onConfirm }: {
  value: string;
  label: string;
  onChange: (id: string) => void;
  onConfirm?: () => void;
}) {
  const name = useId();
  const current = avatarId(value);
  return <div className="agent-avatar-picker">
    <div className="agent-avatar-grid" role="radiogroup" aria-label={label}>
      {avatarEntries.map(([id, title]) => (
        <label key={id} title={title}>
          <input type="radio" name={name} aria-label={title} checked={id === current}
            onChange={() => onChange(id)}
            onClick={event => {
              if (event.detail > 0) onConfirm?.();
            }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onChange(id);
                onConfirm?.();
              }
            }} />
          <SubagentAvatar id={id} />
          {id === current && <Check aria-hidden="true" />}
        </label>
      ))}
    </div>
  </div>;
}
