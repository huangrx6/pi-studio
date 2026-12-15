import { useState } from 'react';
import {
  ArrowUpRight, Check, ChevronDown, Circle, Eraser, Hand, Highlighter, Maximize, Minus, MousePointer2,
  PanelLeftClose, Pencil, Plus, Redo2, Square, StickyNote, Trash2, Type, Undo2,
} from 'lucide-react';
import { BoardDrawToggle } from './BoardDrawToggle';
import { useBoardStyle } from './BoardStyle';
import type { Ink, Mark } from './whiteboard';

export type Tool = 'select' | 'hand' | 'erase' | Mark['kind'];

const navTools = [
  ['select', '选择', MousePointer2],
  ['hand', '平移（按住空格）', Hand],
] as const;

const drawTools = [
  ['pen', '画笔', Pencil],
  ['marker', '荧光笔', Highlighter],
  ['arrow', '箭头', ArrowUpRight],
  ['box', '矩形', Square],
  ['ellipse', '椭圆', Circle],
  ['text', '文字', Type],
  ['note', '便签', StickyNote],
  ['erase', '橡皮擦', Eraser],
] as const;

const allTools = [...navTools, ...drawTools] as const;
const inks = [['ink', '墨色'], ['blue', '蓝色'], ['red', '朱红'], ['green', '青绿'], ['gold', '金黄']] as const;
const RAIL_COLLAPSED_KEY = 'pi-studio.wb-rail-collapsed';
const VIEW_COLLAPSED_KEY = 'pi-studio.wb-view-collapsed';

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function WhiteboardToolbar({ tool, choose, color, changeColor, zoom, zoomBy, home, fit,
  ready, canUndo, canRedo, undo, redo, remove, hasDiagram, generating, onRegenerate, error, saving }: {
  tool: Tool; choose: (tool: Tool) => void; color: Ink; changeColor: (color: Ink) => void;
  zoom: number; zoomBy: (ratio: number) => void; home: () => void; fit: () => void;
  ready: boolean; canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void;
  remove?: () => void; hasDiagram?: boolean; generating?: boolean; onRegenerate?: () => void;
  error: string; saving: boolean;
}) {
  const choice = useBoardStyle();
  const [railCollapsed, setRailCollapsed] = useState(() => readFlag(RAIL_COLLAPSED_KEY));
  const [viewCollapsed, setViewCollapsed] = useState(() => readFlag(VIEW_COLLAPSED_KEY));
  const coloring = !!remove || !['select', 'hand', 'erase'].includes(tool);
  const ActiveIcon = allTools.find(([id]) => id === tool)?.[2] || Pencil;
  const zoomText = `${Math.round(zoom * 100)}%`;

  const toggleRail = () => {
    setRailCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem(RAIL_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const toggleView = () => {
    setViewCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem(VIEW_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  return <>
    <div
      className={`wb-tools wb-controls${railCollapsed ? ' is-collapsed' : ''}`}
      role="group"
      aria-label="白板工具"
    >
      {railCollapsed ? (
        <button
          type="button"
          className="wb-rail-toggle"
          aria-label="展开白板工具栏"
          title="展开白板工具栏"
          aria-expanded={false}
          onClick={toggleRail}
        >
          <ActiveIcon />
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
          <i />
          {drawTools.map(([id, name, Icon]) => (
            <button
              type="button"
              key={id}
              disabled={!ready}
              aria-label={name}
              title={name}
              aria-pressed={id === tool}
              onClick={() => choose(id)}
            >
              <Icon />
            </button>
          ))}
          {choice && <><i /><BoardDrawToggle iconOnly scope="card" side hasDiagram={hasDiagram} onRegenerate={onRegenerate} /></>}
          <i />
          <button
            type="button"
            className="wb-rail-toggle"
            aria-label="收起白板工具栏"
            title="收起工具栏"
            aria-expanded={true}
            onClick={toggleRail}
          >
            <PanelLeftClose />
          </button>
        </>
      )}
    </div>

    {coloring && (!railCollapsed || !!remove) && (
      <div className="wb-colors wb-controls" role="group" aria-label="笔迹颜色">
        {inks.map(([id, name]) => (
          <button
            type="button"
            key={id}
            title={name}
            aria-label={name}
            onClick={() => changeColor(id)}
            aria-pressed={id === color}
            data-ink={id}
          >
            <span>{id === color && <Check />}</span>
          </button>
        ))}
        {remove && (
          <>
            <i />
            <button type="button" title="删除批注" aria-label="删除批注" onClick={remove}>
              <Trash2 />
            </button>
          </>
        )}
      </div>
    )}

    <div
      className={`wb-view-dock wb-controls${viewCollapsed ? ' is-collapsed' : ''}`}
      role="group"
      aria-label="画布视图与历史控制"
    >
      {viewCollapsed ? (
        <button
          type="button"
          className="wb-view-pill"
          aria-label="展开撤销与缩放控制"
          title="展开撤销与缩放控制"
          aria-expanded={false}
          onClick={toggleView}
        >
          {zoomText}
        </button>
      ) : (
        <>
          <button type="button" aria-label="撤销" title="撤销 (⌘/Ctrl Z)" disabled={!canUndo} onClick={undo}><Undo2 /></button>
          <button type="button" aria-label="重做" title="重做 (⌘/Ctrl Shift Z)" disabled={!canRedo} onClick={redo}><Redo2 /></button>
          <i />
          <button type="button" aria-label="放大" title="放大" onClick={() => zoomBy(1.25)}><Plus /></button>
          <button type="button" className="wb-zoom-readout" aria-label="恢复初始视图" title="恢复初始视图" onClick={home}>{zoomText}</button>
          <button type="button" aria-label="缩小" title="缩小" onClick={() => zoomBy(.8)}><Minus /></button>
          <button type="button" aria-label="适应窗口" title="查看全部内容和批注" onClick={fit}><Maximize /></button>
          <i />
          <button
            type="button"
            className="wb-rail-toggle"
            aria-label="收起视图控制"
            title="收起视图控制"
            aria-expanded={true}
            onClick={toggleView}
          >
            <ChevronDown />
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
