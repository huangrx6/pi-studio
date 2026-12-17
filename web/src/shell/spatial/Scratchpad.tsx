import { SquarePen } from 'lucide-react';
import type { ReactNode } from 'react';

export function ScratchpadNavigation({ onNew, history }: { onNew: () => void; history: ReactNode }) {
  return <>
    <button type="button" className="spatial-pill-btn spatial-scratch-new" aria-label="新建草稿" onClick={onNew}>
      <SquarePen size={16} /><span>新建草稿</span>
    </button>
    {history}
  </>;
}
