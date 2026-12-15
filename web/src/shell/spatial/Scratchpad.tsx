import { SquarePen } from 'lucide-react';
import type { ReactNode } from 'react';
import { StudioSidebar } from './StudioSidebar';

export function Scratchpad({ onNew, history, children }: {
  onNew: () => void;
  history: ReactNode;
  children: ReactNode;
}) {
  return <section className="spatial-scratch" aria-label="草稿纸">
    <StudioSidebar name="scratch" label="历史记录">
      <button type="button" className="spatial-pill-btn spatial-scratch-new" aria-label="新建草稿" onClick={onNew}>
        <SquarePen size={16} /><span>新建草稿</span>
      </button>
      {history}
    </StudioSidebar>
    {children}
  </section>;
}
