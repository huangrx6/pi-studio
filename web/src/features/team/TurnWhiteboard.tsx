import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useBoardStyle } from './BoardStyle';
import { BlockLayout } from './WhiteboardBlock';
import { WhiteboardMarks } from './WhiteboardMarks';
import { WhiteboardToolbar, type Tool } from './WhiteboardToolbar';
import { useWhiteboard } from './useWhiteboard';
import { useWhiteboardCamera } from './useWhiteboardCamera';
import {
  moveMark, putMark, roundCoord, worldPoint, type Annotation, type Camera, type Ink, type Mark, type Point,
  type Stroke, type WhiteboardDocument,
} from './whiteboard';
import './styles/turn-whiteboard.css';

type Gesture = { pointer: number; start: Point; original: WhiteboardDocument; next?: WhiteboardDocument } & (
  | { type: 'pan'; from: Camera }
  | { type: 'move'; mark: Mark }
  | { type: 'draw'; mark: Stroke }
  | { type: 'block'; id: string }
  | { type: 'erase' }
);
const interactive = 'button, a, input, textarea, select, summary, [role="button"], .oui-flow, .oui-table, pre';

function offsetBlock(doc: WhiteboardDocument, id: string, dx: number, dy: number) {
  const [x, y] = doc.offsets[id] || [0, 0];
  const offset: Point = [roundCoord(x + dx), roundCoord(y + dy)];
  return { ...doc, offsets: { ...doc.offsets, [id]: offset } };
}

export function TurnWhiteboard({ threadId, answerId, hasDiagram, generating, onRegenerate, children }: {
  threadId: string;
  answerId?: string;
  hasDiagram?: boolean;
  generating?: boolean;
  onRegenerate?: () => void;
  children: ReactNode;
}) {
  const style = useBoardStyle()?.style || 'sketch';
  const board = useWhiteboard(threadId, answerId);
  const { camera, setCamera, ref, pageWidth, home, fit, zoomBy, reveal } = useWhiteboardCamera(board.doc?.width, answerId);
  const gesture = useRef<Gesture>();
  const blankPress = useRef(false);
  const [draft, setDraft] = useState<WhiteboardDocument>();
  const doc: WhiteboardDocument = draft || board.doc || { version: 1, width: pageWidth, marks: [], offsets: {} };
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState<Ink>('blue');
  const [selected, select] = useState<string>();
  const [editing, edit] = useState<Annotation>();
  const [space, setSpace] = useState(false);
  const [manipulating, setManipulating] = useState(false);
  const [panning, setPanning] = useState(false);
  const active = space || panning ? 'hand' : tool;
  const toolbarTool: Tool = space ? 'hand' : tool;
  const mark = doc.marks.find(m => m.id === selected);
  const canMove = board.ready && active === 'select';
  const spacing = camera.zoom < .5 ? 48 * camera.zoom : 24 * camera.zoom;

  useEffect(() => {
    const release = () => setSpace(false);
    window.addEventListener('blur', release);
    return () => window.removeEventListener('blur', release);
  }, []);

  const busyEditing = Boolean(manipulating || editing || board.saving);
  useEffect(() => {
    if (!busyEditing || !answerId || !window.piApi?.teamBoardEditing) return;
    const report = (busy: boolean) => void window.piApi.teamBoardEditing(threadId, answerId, busy).catch(() => {});
    report(true);
    return () => report(false);
  }, [busyEditing, threadId, answerId]);

  function choose(next: Tool) {
    if (next === 'marker' && tool !== next) setColor('gold');
    if (next === 'pen' && tool === 'marker') setColor('blue');
    if (next === 'text' || next === 'note') setColor('ink');
    setTool(next);
    select(undefined);
    ref.current?.focus({ preventScroll: true });
  }

  function remove(id: string) {
    board.commit({ ...doc, marks: doc.marks.filter(m => m.id !== id) });
    select(undefined);
  }

  function finish(text?: string) {
    if (text !== undefined && editing) {
      if (text.trim()) board.commit(putMark(doc, { ...editing, text: text.trim() }));
      else if (doc.marks.some(m => m.id === editing.id)) remove(editing.id);
    }
    edit(undefined);
  }

  function point(clientX: number, clientY: number): Point {
    const rect = ref.current!.getBoundingClientRect();
    return worldPoint(camera, [clientX - rect.left, clientY - rect.top]);
  }

  function write(kind: Annotation['kind'], [x, y]: Point, ink: Ink, anchor?: string) {
    setTool('select');
    select(undefined);
    edit({ id: crypto.randomUUID(), x: roundCoord(x), y: roundCoord(y), kind, color: ink, text: '', anchor });
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    const target = e.target as Element;
    if (gesture.current || e.button > 1 || target.closest('textarea')) return;
    e.stopPropagation();
    if (editing) {
      if (!target.closest(interactive)) ref.current?.focus({ preventScroll: true });
      return;
    }
    blankPress.current = !target.closest('.wb-page');
    const id = target.closest<HTMLElement>('[data-wb-id]')?.dataset.wbId;
    const block = target.closest<HTMLElement>('[data-wb-move]')?.dataset.wbMove;
    const hit = doc.marks.find(m => m.id === id);
    const start = point(e.clientX, e.clientY);
    const anchor = document.elementsFromPoint(e.clientX, e.clientY)
      .find(el => e.currentTarget.contains(el) && el.hasAttribute('data-wb-block'))?.getAttribute('data-wb-block') || undefined;
    const common = { pointer: e.pointerId, start, original: doc };
    if (active === 'hand' || e.button === 1) {
      gesture.current = { ...common, type: 'pan', from: camera };
    } else if (active === 'select') {
      select(hit?.id);
      if (block && canMove) gesture.current = { ...common, type: 'block', id: block };
      else if (hit && canMove) gesture.current = { ...common, type: 'move', mark: hit };
      else if (target.closest(interactive) || (e.altKey && target.closest('.wb-page'))) return;
      else gesture.current = { ...common, type: 'pan', from: camera };
    } else if (!board.ready) return;
    else if (active === 'text' || active === 'note') {
      e.preventDefault();
      write(active, start, color, anchor);
      return;
    } else if (active === 'erase') {
      const next = hit ? { ...doc, marks: doc.marks.filter(m => m.id !== id) } : undefined;
      gesture.current = { ...common, type: 'erase', next };
      setDraft(next);
    } else {
      const stroke: Stroke = { id: crypto.randomUUID(), x: roundCoord(start[0]), y: roundCoord(start[1]),
        kind: active, color, anchor, points: [[0, 0]] };
      const next = putMark(doc, stroke);
      gesture.current = { ...common, type: 'draw', mark: stroke, next };
      setDraft(next);
    }
    e.preventDefault();
    if (gesture.current.type === 'pan') setPanning(true);
    else setManipulating(true);
    e.currentTarget.focus({ preventScroll: true });
    const capture = gesture.current.type === 'move' || gesture.current.type === 'block' ? target.closest('[data-wb-id],[data-wb-move]') : null;
    (capture || e.currentTarget).setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || e.pointerId !== drag.pointer) return;
    const { original, start } = drag;
    if (drag.type === 'pan') {
      const box = e.currentTarget.getBoundingClientRect();
      setCamera({ x: e.clientX - box.left - start[0] * drag.from.zoom,
        y: e.clientY - box.top - start[1] * drag.from.zoom, zoom: drag.from.zoom });
      return;
    }
    const [x, y] = point(e.clientX, e.clientY);
    const dx = roundCoord(x - start[0]), dy = roundCoord(y - start[1]);
    if (drag.type === 'block') drag.next = offsetBlock(original, drag.id, dx, dy);
    if (drag.type === 'move') drag.next = putMark(original, moveMark(drag.mark, dx, dy));
    if (drag.type === 'draw') {
      const { kind, points } = drag.mark;
      const free = kind === 'pen' || kind === 'marker';
      const [a, b] = points.at(-1)!;
      if (free && (Math.hypot(a - dx, b - dy) * camera.zoom < 1 || points.length >= 8192)) return;
      drag.mark = { ...drag.mark, points: free ? [...points, [dx, dy]] : [[dx, dy]] };
      drag.next = putMark(original, drag.mark);
    }
    if (drag.type === 'erase') {
      const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-wb-id]')?.dataset.wbId;
      if (!id) return;
      const current = drag.next || original;
      drag.next = { ...current, marks: current.marks.filter(m => m.id !== id) };
    }
    setDraft(drag.next);
  }

  function end(pointer: number, cancel = false) {
    const drag = gesture.current;
    if (!drag || pointer !== drag.pointer) return;
    gesture.current = undefined;
    setManipulating(false);
    setPanning(false);
    setDraft(undefined);
    if (cancel || !drag.next) return;
    if (drag.type === 'draw' && !['pen', 'marker'].includes(drag.mark.kind)
      && Math.hypot(...drag.mark.points[0]) * camera.zoom < 2) return;
    board.commit(drag.next);
  }

  function keyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (e.nativeEvent.isComposing || target.closest('input,textarea,select,[contenteditable=true],[role=menu]')) return;
    const key = e.key.toLowerCase();
    const block = target.dataset.wbMove;
    if (key === ' ' && !target.closest('button')) setSpace(true);
    else if (key === 'escape' && (tool !== 'select' || selected || gesture.current)) {
      if (gesture.current) end(gesture.current.pointer, true);
      choose('select');
    } else if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
      select(undefined);
      if (key === 'y' || e.shiftKey) board.redo();
      else board.undo();
    } else if (mark && (key === 'backspace' || key === 'delete')) remove(mark.id);
    else if ((block || mark) && ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      const step = e.shiftKey ? 10 : 1;
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
      const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
      board.commit(block ? offsetBlock(doc, block, dx, dy) : putMark(doc, moveMark(mark!, dx, dy)));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return <div className="turn-whiteboard" data-style={style} onKeyDown={keyDown}
    onKeyUp={e => { if (e.key === ' ') setSpace(false); }}>
    <div className="wb-viewport" ref={ref} data-tool={active} data-pan={panning || undefined} tabIndex={0}
      aria-label="本轮白板" role="region"
      style={{ backgroundPosition: camera.x + 'px ' + camera.y + 'px', backgroundSize: spacing + 'px ' + spacing + 'px' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={e => end(e.pointerId)}
      onPointerCancel={e => end(e.pointerId, true)} onLostPointerCapture={e => end(e.pointerId, true)}
      onFocus={e => { if (e.target !== e.currentTarget && e.target.matches(':focus-visible')) reveal(e.target); }}
      onDoubleClick={e => {
        if (!canMove || editing) return;
        const target = e.target as HTMLElement;
        const id = target.closest<HTMLElement>('[data-wb-id]')?.dataset.wbId;
        const found = doc.marks.find(m => m.id === id);
        if (found && 'text' in found) { select(undefined); edit(found); }
        else if (!id && blankPress.current && !target.closest('.wb-page')) write('text', point(e.clientX, e.clientY), 'ink');
      }}>
      <div className="wb-world" style={{ width: pageWidth, transform: 'translate(' + camera.x + 'px,' + camera.y + 'px) scale(' + camera.zoom + ')' }}>
        <div className="wb-page" onDoubleClick={e => {
          const id = (e.target as Element).closest<HTMLElement>('[data-wb-move]')?.dataset.wbMove;
          if (id && doc.offsets[id]) {
            const offsets = { ...doc.offsets };
            delete offsets[id];
            board.commit({ ...doc, offsets });
          }
        }}>
          <BlockLayout.Provider value={{
            movable: canMove,
            offsets: doc.offsets,
            pins: doc.pins,
            reveal,
            onTogglePin: board.ready ? (id: string, revision: number) => {
              const pins = { ...(doc.pins || {}) };
              if (Object.prototype.hasOwnProperty.call(pins, id)) delete pins[id];
              else pins[id] = revision;
              board.commit({ ...doc, pins });
            } : undefined,
          }}>{children}</BlockLayout.Provider>
        </div>
        <WhiteboardMarks marks={doc.marks} selected={selected} editing={editing} finish={finish} />
      </div>
    </div>
    <WhiteboardToolbar tool={toolbarTool} choose={choose} color={mark?.color ?? color}
      changeColor={next => { if (mark) board.commit(putMark(doc, { ...mark, color: next })); else setColor(next); }}
      zoom={camera.zoom} zoomBy={zoomBy} home={home} fit={fit} ready={board.ready}
      canUndo={board.canUndo} canRedo={board.canRedo}
      undo={() => { choose('select'); board.undo(); }} redo={() => { choose('select'); board.redo(); }}
      remove={mark ? () => remove(mark.id) : undefined}
      hasDiagram={hasDiagram}
      generating={generating}
      onRegenerate={onRegenerate}
      error={board.error} saving={board.saving} />
  </div>;
}
