import { useState } from 'react';
import {
  ChevronRight, Hand, Maximize, Minus, MousePointer2, Plus, Trash2,
} from 'lucide-react';
import type { Ink, Mark } from './whiteboard';

export type Tool = 'select' | 'hand' | 'erase' | Mark['kind'];

const navTools = [
  ['select', '选择', MousePointer2],
  ['hand', '平移（按住空格）', Hand],
] as const;

const VIEW_COLLAPSED_KEY = 'pi-studio.wb-view-collapsed';

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function WhiteboardToolbar({
  tool,
  choose,
  zoom,
  zoomBy,
  home,
  fit,
  remove,
  generating,
  error,
  saving,
}: {
  tool: Tool;
  choose: (tool: Tool) => void;
  color?: Ink;
  changeColor?: (color: Ink) => void;
  zoom: number;
  zoomBy: (ratio: number) => void;
  home: () => void;
  fit: () => void;
  ready?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  undo?: () => void;
  redo?: () => void;
  remove?: () => void;
  hasDiagram?: boolean;
  generating?: boolean;
  onRegenerate?: () => void;
  error: string;
  saving: boolean;
}) {
  const [viewCollapsed, setViewCollapsed] = useState(() => readFlag(VIEW_COLLAPSED_KEY));
  const zoomText = `${Math.round(zoom * 100)}%`;

  const toggleView = () => {
    setViewCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem(VIEW_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  return <>
    <div
      className={`wb-view-dock wb-controls${viewCollapsed ? ' is-collapsed' : ''}`}
      role="group"
      aria-label="画布导航与缩放控制"
    >
      {viewCollapsed ? (
        <button
          type="button"
          className="wb-view-pill"
          aria-label="展开画布控制"
          title="展开画布控制"
          aria-expanded={false}
          onClick={toggleView}
        >
          {zoomText}
        </button>
      ) : (
        <>
          {navTools.map(([id, name, Icon]) => (
            <button
              type="button"
              key={id}
              aria-label={name}
              title={name}
              aria-pressed={id === tool}
              onClick={() => choose(id)}
            >
              <Icon />
            </button>
          ))}
          {remove && (
            <button type="button" title="删除已选批注" aria-label="删除已选批注" onClick={remove}>
              <Trash2 />
            </button>
          )}
          <i aria-hidden="true" />
          <button type="button" aria-label="缩小" title="缩小" onClick={() => zoomBy(0.8)}><Minus /></button>
          <button type="button" className="wb-zoom-readout" aria-label="恢复初始视图" title="恢复初始视图" onClick={home}>{zoomText}</button>
          <button type="button" aria-label="放大" title="放大" onClick={() => zoomBy(1.25)}><Plus /></button>
          <button type="button" aria-label="适应窗口" title="适应窗口" onClick={fit}><Maximize /></button>
          <i aria-hidden="true" />
          <button
            type="button"
            className="wb-rail-toggle"
            aria-label="收起画布控制"
            title="收起控制条"
            aria-expanded={true}
            onClick={toggleView}
          >
            <ChevronRight />
          </button>
        </>
      )}
    </div>

    {(error || saving || generating) && (
      <div role="status" className="wb-status" data-error={!!error} data-generating={(!error && !!generating) || undefined}>
        {!error && generating && <span className="turn-status-dot is-pulse" aria-hidden="true" />}
        <span>{error || (generating ? '正在生成图解…' : '正在保存…')}</span>
      </div>
    )}
  </>;
}
