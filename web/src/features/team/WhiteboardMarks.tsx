import { memo, useLayoutEffect, useRef } from 'react';
import type { Annotation, Mark, Stroke } from './whiteboard';
import { strokePath } from './whiteboard';

const InkPath = memo(function InkPath({ stroke, active }: { stroke: Stroke; active: boolean }) {
  const d = strokePath(stroke);
  return <g transform={'translate(' + stroke.x + ' ' + stroke.y + ')'} data-wb-id={stroke.id} data-ink={stroke.color}>
    {active && <path d={d} stroke="var(--accent)" strokeWidth={stroke.kind === 'marker' ? 24 : 8} opacity=".32" />}
    <path d={d} stroke="currentColor" strokeWidth={stroke.kind === 'marker' ? 18 : 3}
      opacity={stroke.kind === 'marker' ? .36 : 1} />
    <path className="wb-hit" d={d} stroke="transparent" strokeWidth={stroke.kind === 'marker' ? 20 : 12} />
  </g>;
});

function WriteText({ annotation, finish }: { annotation: Annotation; finish: (text?: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return <textarea ref={ref} aria-label={annotation.kind === 'note' ? '编辑便签' : '编辑文字'}
    maxLength={2000} placeholder="输入文字…" rows={1} defaultValue={annotation.text}
    className="wb-writing" data-kind={annotation.kind} data-ink={annotation.color}
    style={{ left: annotation.x, top: annotation.y }}
    onBlur={e => { if (!cancelled.current) finish(e.currentTarget.value); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelled.current = true;
        finish();
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    }} />;
}

export function WhiteboardMarks({ marks, selected, editing, finish }: {
  marks: Mark[]; selected?: string; editing?: Annotation; finish: (text?: string) => void;
}) {
  return <>
    <svg className="wb-ink" width="1" height="1" fill="none" strokeLinejoin="round" strokeLinecap="round">
      {marks.map(m => 'points' in m && <InkPath key={m.id} stroke={m} active={selected === m.id} />)}
    </svg>
    {marks.map(m => 'text' in m && editing?.id !== m.id &&
      <div className="wb-writing" key={m.id} style={{ left: m.x, top: m.y }}
        data-wb-id={m.id} data-kind={m.kind} data-ink={m.color} data-selected={selected === m.id || undefined}>{m.text}</div>)}
    {editing && <WriteText key={editing.id} annotation={editing} finish={finish} />}
  </>;
}
