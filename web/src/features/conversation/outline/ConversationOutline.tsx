import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { readableComposerReferences } from '../composer/references';
import type { OutlineItem } from './outline-model';
import {
  buildOutlineSlots,
  formatClusterMeta,
  formatOutlineTime,
  type OutlineSlot,
} from './outline-clusters';

type ConversationOutlineProps = {
  items: OutlineItem[];
  /** Kept for caller compatibility; slot layout now derives directly from items + activeIndex. */
  samples?: number[];
  activeIndex: number;
  onJump: (index: number) => void;
};

type HoverState = {
  key: string;
  anchorTop: number;
};

const POPOVER_EDGE_INSET = 12;

/**
 * 固定槽位上限的对话大纲导航。
 *
 * - 提问数 <= 20 时逐轮展示为圆点；
 * - 超过 20 轮时保持总槽位恒定为 20，将当前视角上方与下方超出部分聚合成胶囊段；
 * - 悬停圆点展示单条预览，悬停胶囊段展开该段内全部提问列表并支持一键跳转。
 */
function ConversationOutlineComponent({
  items,
  activeIndex,
  onJump,
}: ConversationOutlineProps) {
  const nav = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  const [popoverTop, setPopoverTop] = useState<number | null>(null);

  const slots = useMemo(
    () => buildOutlineSlots(items.length, activeIndex),
    [items.length, activeIndex],
  );

  const hoveredSlot: OutlineSlot | null = useMemo(() => {
    if (!hover) return null;
    return slots.find((slot) => slot.key === hover.key) ?? null;
  }, [hover, slots]);

  // 根据浮窗实际高度把 top 钳制在容器内，确保悬停顶部/底部胶囊时不会裁出视口。
  useLayoutEffect(() => {
    if (!hover || !hoveredSlot || !nav.current || !previewRef.current) {
      setPopoverTop(null);
      return;
    }
    const navHeight = nav.current.clientHeight;
    const popHeight = previewRef.current.offsetHeight;
    const ideal = hover.anchorTop - popHeight / 2;
    const maxTop = Math.max(POPOVER_EDGE_INSET, navHeight - popHeight - POPOVER_EDGE_INSET);
    setPopoverTop(Math.max(POPOVER_EDGE_INSET, Math.min(ideal, maxTop)));
  }, [hover, hoveredSlot]);

  function showSlot(slot: OutlineSlot, node: HTMLElement) {
    const tick = node.getBoundingClientRect();
    const host = nav.current?.getBoundingClientRect();
    const anchorTop = tick.top - (host?.top ?? 0) + tick.height / 2;
    setHover({ key: slot.key, anchorTop });
  }

  function hidePreview() {
    setHover(null);
    setPopoverTop(null);
  }

  function jumpTo(index: number) {
    onJump(index);
    hidePreview();
  }

  const resolvedTop = popoverTop ?? Math.max(POPOVER_EDGE_INSET, (hover?.anchorTop ?? 0) - 44);

  return (
    <nav
      ref={nav}
      className="conversation-outline"
      aria-label="对话大纲"
      onMouseLeave={hidePreview}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hidePreview();
      }}
    >
      <div className="outline-track">
        {slots.map((slot) => {
          const isHovered = hoveredSlot?.key === slot.key;
          if (slot.kind === 'dot') {
            const isActive = slot.index === activeIndex;
            return (
              <div
                key={slot.key}
                className={`outline-item is-dot${isHovered ? ' is-hovered' : ''}`}
                onMouseEnter={(event) => showSlot(slot, event.currentTarget)}
              >
                <button
                  type="button"
                  className={`outline-tick is-dot${isActive ? ' is-active' : ''}`}
                  aria-label={`跳转到第 ${slot.index + 1} 条提问`}
                  aria-current={isActive ? 'location' : undefined}
                  onFocus={(event) => showSlot(slot, event.currentTarget)}
                  onClick={() => jumpTo(slot.index)}
                >
                  <span className="outline-line" />
                </button>
              </div>
            );
          }

          return (
            <div
              key={slot.key}
              className={`outline-item is-cluster${isHovered ? ' is-hovered' : ''}`}
              onMouseEnter={(event) => showSlot(slot, event.currentTarget)}
            >
              <button
                type="button"
                className={`outline-tick is-cluster${isHovered ? ' is-hovered' : ''}`}
                aria-label={`第 ${slot.startIndex + 1} 至 ${slot.endIndex + 1} 条提问（共 ${slot.count} 轮）`}
                onFocus={(event) => showSlot(slot, event.currentTarget)}
                onClick={() => jumpTo(slot.startIndex)}
              >
                <span className="outline-line" />
              </button>
            </div>
          );
        })}
      </div>

      {hoveredSlot?.kind === 'dot' && items[hoveredSlot.index] && (() => {
        const hovered = items[hoveredSlot.index];
        const previewText = readableComposerReferences(hovered.text);
        return (
          <button
            ref={previewRef as React.RefObject<HTMLButtonElement>}
            type="button"
            className="outline-preview"
            tabIndex={-1}
            style={{ top: resolvedTop }}
            aria-label={`跳转到第 ${hoveredSlot.index + 1} 条提问：${previewText.slice(0, 100)}`}
            onClick={() => jumpTo(hoveredSlot.index)}
          >
            <span className="outline-preview-role">
              你{hovered.timestamp ? ` · ${formatOutlineTime(hovered.timestamp)}` : ''}
              <span>{hoveredSlot.index + 1} / {items.length}</span>
            </span>
            <span className="outline-preview-text">{previewText}</span>
          </button>
        );
      })()}

      {hoveredSlot?.kind === 'cluster' && (() => {
        const first = items[hoveredSlot.startIndex];
        const last = items[hoveredSlot.endIndex];
        const meta = formatClusterMeta(first?.timestamp, last?.timestamp, hoveredSlot.count);
        return (
          <div
            ref={previewRef as React.RefObject<HTMLDivElement>}
            className="outline-preview is-cluster"
            style={{ top: resolvedTop }}
            role="region"
            aria-label={`第 ${hoveredSlot.startIndex + 1} 至 ${hoveredSlot.endIndex + 1} 轮提问`}
          >
            <div className="outline-cluster-head">
              <strong>第 {hoveredSlot.startIndex + 1} – {hoveredSlot.endIndex + 1} 轮</strong>
              <span>{meta}</span>
            </div>
            <div className="outline-cluster-list">
              {items.slice(hoveredSlot.startIndex, hoveredSlot.endIndex + 1).map((item, offset) => {
                const index = hoveredSlot.startIndex + offset;
                const time = formatOutlineTime(item.timestamp);
                const text = readableComposerReferences(item.text);
                return (
                  <button
                    key={item.sourceIndex}
                    type="button"
                    className="outline-cluster-row"
                    onClick={() => jumpTo(index)}
                  >
                    <span className="outline-cluster-time">{time || `#${index + 1}`}</span>
                    <span className="outline-cluster-text">{text}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}
    </nav>
  );
}

export const ConversationOutline = memo(ConversationOutlineComponent);
