import { ArrowDown, ArrowUpCircle, CircleCheck } from 'lucide-react';
import type { UpdateSnapshot } from '../../types/update-types';

export function UpdateEntry({ state, progress, onOpen }: {
  state: UpdateSnapshot['state'];
  progress: number | null;
  onOpen: () => void;
}) {
  if (state !== 'available' && state !== 'downloading' && state !== 'downloaded') return null;
  const label = state === 'available' ? '查看应用更新' : state === 'downloaded' ? '更新已就绪，查看安装选项'
    : progress === null ? '查看下载进度' : `查看下载进度 · ${Math.round(progress)}%`;
  return <button className={`window-nav-btn update-entry is-${state}`} type="button" aria-label={label} title={label} onClick={onOpen}>
    {state === 'downloading' ? <>
      <svg className={progress === null ? 'update-ring is-waiting' : 'update-ring'} viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <circle cx="12" cy="12" r="10" pathLength="100" strokeDasharray={`${progress ?? 28} 100`} />
      </svg>
      <ArrowDown aria-hidden="true" />
    </> : state === 'available' ? <ArrowUpCircle aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
  </button>;
}
