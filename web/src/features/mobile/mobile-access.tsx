import { useId } from 'react';
import { Check, Eye, MessagesSquare, PanelsTopLeft } from 'lucide-react';
import type { RemoteControlScope } from '../../types/remote-control';

export type AccessPresetId = 'readonly' | 'standard' | 'full';

export const ACCESS_MODES: Array<{
  id: AccessPresetId;
  label: string;
  hint: string;
  scopes: RemoteControlScope[];
}> = [
  { id: 'readonly', label: '仅监看', hint: '查看对话输出和任务进度', scopes: ['read'] },
  { id: 'standard', label: '日常对话', hint: '还可发送消息、停止运行', scopes: ['read', 'write'] },
  { id: 'full', label: '完整协作', hint: '可新建会话、切换模型、控制防休眠', scopes: ['read', 'write', 'control'] },
];

export function getDevicePreset(scopes: RemoteControlScope[]): AccessPresetId {
  if (scopes.includes('control')) return 'full';
  if (scopes.includes('write')) return 'standard';
  return 'readonly';
}

export function AccessOptions({ className, value, disabled, onChange }: {
  className?: string;
  value: AccessPresetId;
  disabled?: boolean;
  onChange: (preset: AccessPresetId) => void;
}) {
  const group = useId();
  return <div className={className} role="radiogroup" aria-label="访问权限">
    {ACCESS_MODES.map(({ id, label, hint }) => {
      const Icon = { readonly: Eye, standard: MessagesSquare, full: PanelsTopLeft }[id];
      return <label key={id} className="rc-perm-option">
        <input type="radio" name={group} disabled={disabled} checked={value === id} onChange={() => onChange(id)} />
        <Icon aria-hidden="true" />
        <span><strong>{label}</strong>{hint}</span>
        {value === id && <Check aria-hidden="true" />}
      </label>;
    })}
  </div>;
}
