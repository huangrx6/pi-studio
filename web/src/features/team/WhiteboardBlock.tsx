import { createContext, useContext, type ReactNode } from 'react';
import { GripVertical, Pin } from 'lucide-react';
import type { WhiteboardDocument } from './whiteboard';

export const BlockLayout = createContext<{
  offsets: WhiteboardDocument['offsets'];
  pins?: WhiteboardDocument['pins'];
  movable: boolean;
  reveal: (target: HTMLElement) => void;
  onTogglePin?: (id: string, revision: number) => void;
} | null>(null);

export function WhiteboardBlock({ id, kind, className, children, revision = 1, highlighted }: {
  id: string; kind?: string; revision?: number; highlighted?: boolean; className: string; children: ReactNode;
}) {
  const layout = useContext(BlockLayout);
  const offset = layout?.offsets[id];
  const pinned = Boolean(layout?.pins && Object.prototype.hasOwnProperty.call(layout.pins, id));
  return <div className={className} data-kind={kind} data-wb-block={layout ? id : undefined}
    data-highlighted={highlighted || undefined}
    data-pinned={pinned || undefined}
    style={offset ? { transform: 'translate(' + offset[0] + 'px,' + offset[1] + 'px)', zIndex: 1 } : undefined}>
    {layout?.movable && <button type="button" className="wb-grip" data-wb-move={id}
      aria-label="移动内容块" title="拖动或按方向键移动，双击归位"><GripVertical size={16} /></button>}
    {layout?.onTogglePin && (
      <button
        type="button"
        className="wb-pin"
        aria-pressed={pinned}
        aria-label={pinned ? '取消固定此内容块' : '固定此内容块（定稿时保持原位与版本）'}
        title={pinned ? '已固定（点击取消）' : '固定内容块（定稿不收纳、不覆盖）'}
        onClick={e => { e.stopPropagation(); layout.onTogglePin?.(id, revision); }}
      >
        <Pin size={13} />
      </button>
    )}
    {children}
  </div>;
}
