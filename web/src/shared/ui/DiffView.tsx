import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { getActivePreferences, subscribeActivePreferences } from '../lib/preferences';
import { FileKindIcon } from '../files/FileKindIcon';
import { Columns2, Rows3, FileCode2, Plus } from 'lucide-react';
import type { TurnDiffFile } from '../../types/chat-types';
import type { ReviewAnnotation, ReviewSeverity } from '../../types/team';
import { splitPatch, changedRange, type DiffLine } from '../lib/diff-rows';
import { DiffAnnotationCard, DiffAnnotationEditor } from './DiffAnnotationThread';
import '../styles/diff-annotations.css';

export type NewDiffAnnotationPayload = {
  filePath: string;
  side: 'left' | 'right';
  startLine: number;
  endLine: number;
  codeSnippet: string;
  body: string;
  severity: ReviewSeverity;
};

// Small lexical renderer. React escapes every token, including untrusted source text.
function Code({ text, range }: { text: string; range: [number, number] | null }) {
  const tokens = text.match(/(?:\/\/|#).*|(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(?:const|let|var|function|return|if|else|await|async|import|from|export|def|class|try|catch|for|while|in|raise|throw|new|None|True|False|null|true|false)\b|\b\d+(?:\.\d+)?\b|\w+|[^\w]/g) || [];
  let position = 0;
  return <>{tokens.map((token, i) => {
    const start = position; position += token.length;
    const tone = /^(\/\/|#)/.test(token) ? 'comment' : /^["'`]/.test(token) ? 'string' : /^\d/.test(token) ? 'number' : /^(const|let|var|function|return|if|else|await|async|import|from|export|def|class|try|catch|for|while|in|raise|throw|new|None|True|False|null|true|false)$/.test(token) ? 'keyword' : '';
    const a = range ? Math.max(0, range[0] - start) : token.length, b = range ? Math.min(token.length, range[1] - start) : 0;
    return <span className={tone ? `diff-syntax-${tone}` : undefined} key={i}>{a < b ? <>{token.slice(0, a)}<mark>{token.slice(a, b)}</mark>{token.slice(b)}</> : token}</span>;
  })}</>;
}

function Line({
  line,
  side,
  other,
  wordDiff = true,
  annotatable = false,
  selected = false,
  onSelectLine,
}: {
  line?: DiffLine;
  side: 'left' | 'right';
  other?: DiffLine;
  wordDiff?: boolean;
  annotatable?: boolean;
  selected?: boolean;
  onSelectLine?: (line: DiffLine, side: 'left' | 'right', event: MouseEvent) => void;
}) {
  const canAnnotate = Boolean(annotatable && line?.number);
  return <div className={`diff-line ${!line ? 'is-empty' : line.changed ? side === 'left' ? 'is-del' : 'is-add' : ''}${canAnnotate ? ' is-annotatable' : ''}${selected ? ' is-selected-range' : ''}`}>
    <span className="diff-gutter" onClick={canAnnotate && line && onSelectLine ? (e) => onSelectLine(line, side, e) : undefined}>
      {canAnnotate && line && onSelectLine && (
        <button
          type="button"
          className="diff-gutter-add"
          title="添加行级批注（按住 Shift 点击另一行可多行圈选）"
          aria-label={`在第 ${line.number} 行添加批注`}
          onClick={(e) => { e.stopPropagation(); onSelectLine(line, side, e); }}
        >
          <Plus size={11} aria-hidden="true" />
        </button>
      )}
      {line?.number}
    </span>
    <code className="diff-code">{line && <Code text={line.text || ' '} range={line.changed && wordDiff ? changedRange(line.text, other?.text) : null} />}</code>
  </div>;
}

export type DiffOptions = { layout: 'auto' | 'split' | 'unified'; wrap: boolean; wordDiff: boolean; hideImports: boolean };
/** Horizontal scrollers of one file: a single unified list or one per split pane. */
type Channel = 'unified' | 'left' | 'right';

export function DiffView({
  file,
  options,
  embedded = false,
  responsive = false,
  actions,
  annotations,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onResolveAnnotation,
}: {
  file: TurnDiffFile;
  options?: DiffOptions;
  embedded?: boolean;
  responsive?: boolean;
  actions?: ReactNode;
  annotations?: ReviewAnnotation[];
  onAddAnnotation?: (payload: NewDiffAnnotationPayload) => Promise<void> | void;
  onUpdateAnnotation?: (id: string, patch: { body: string; severity: ReviewSeverity }) => Promise<void> | void;
  onDeleteAnnotation?: (id: string) => Promise<void> | void;
  onResolveAnnotation?: (id: string, status: ReviewAnnotation['status']) => Promise<void> | void;
}) {
  const rows = useMemo(() => splitPatch(file.patch || '').filter(row => row.gap || !options?.hideImports || ![row.left, row.right].filter(Boolean).every(line => /^(?:import\s.+(?:;|['"])$|from\s+\S+\s+import\s+[^()]+$|(?:const|let|var)\s+.+require\(.+\);?$)/.test(line!.text.trim()))), [file.patch, options?.hideImports]);
  const [localSplit, setSplit] = useState<boolean>();
  const [draftRange, setDraftRange] = useState<{ side: 'left' | 'right'; startLine: number; endLine: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const scrollers = useRef<Partial<Record<Channel, HTMLDivElement | null>>>({});
  const mirrors = useRef<Partial<Record<Channel, HTMLDivElement | null>>>({});
  const [tracks, setTracks] = useState<Partial<Record<Channel, number>>>({});
  const [wide, setWide] = useState(false);

  useEffect(() => {
    setDraftRange(null);
  }, [file.path]);

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const breakpoint = responsive ? 580 : 760;
    setWide(node.clientWidth >= breakpoint);
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= breakpoint));
    observer.observe(node);
    return () => observer.disconnect();
  }, [responsive]);

  const fileAnnotations = useMemo(
    () => (annotations || []).filter((item) => item.filePath === file.path),
    [annotations, file.path],
  );
  const annotationsByAnchor = useMemo(() => {
    const map = new Map<string, ReviewAnnotation[]>();
    for (const item of fileAnnotations) {
      const anchorLine = item.endLine || item.startLine;
      if (!anchorLine) continue;
      const key = `${item.side}:${anchorLine}`;
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [fileAnnotations]);

  const preferredLayout = useSyncExternalStore(subscribeActivePreferences, () => getActivePreferences().gitDiffLayout);
  const preferredWrap = useSyncExternalStore(subscribeActivePreferences, () => getActivePreferences().gitDiffWrap);
  const layout = options?.layout ?? preferredLayout;
  const wrap = options?.wrap ?? preferredWrap;
  // In auto mode give existing annotation threads the full width of the viewer.
  const hasAnnotationInteraction = Boolean(onAddAnnotation);
  const autoSplit = wide && !(hasAnnotationInteraction && fileAnnotations.length);
  const split = localSplit ?? (layout === 'auto' ? autoSplit : layout === 'split');
  const wordDiff = options?.wordDiff !== false;
  const channels: Channel[] = split ? (wrap ? [] : ['left', 'right']) : ['unified'];

  useEffect(() => {
    if (!embedded) { setTracks({}); return; }
    const nodes = channels.map(name => scrollers.current[name]).filter((node): node is HTMLDivElement => Boolean(node));
    if (!nodes.length) { setTracks({}); return; }
    const measure = () => {
      const next: Partial<Record<Channel, number>> = {};
      for (const name of channels) {
        const node = scrollers.current[name], mirror = mirrors.current[name];
        if (!node) continue;
        if (node.scrollWidth > node.clientWidth + 1) next[name] = node.scrollWidth;
        if (mirror && mirror.scrollLeft !== node.scrollLeft) mirror.scrollLeft = node.scrollLeft;
      }
      setTracks(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [embedded, rows, split, wrap]);

  const mirror = (name: Channel) => { const node = scrollers.current[name], bar = mirrors.current[name]; if (node && bar && bar.scrollLeft !== node.scrollLeft) bar.scrollLeft = node.scrollLeft; };
  const drive = (name: Channel) => { const node = scrollers.current[name], bar = mirrors.current[name]; if (node && bar && node.scrollLeft !== bar.scrollLeft) node.scrollLeft = bar.scrollLeft; };

  function handleSelectLine(line: DiffLine, side: 'left' | 'right', event: MouseEvent) {
    if (!onAddAnnotation || !line.number) return;
    if (event.shiftKey && draftRange && draftRange.side === side) {
      const startLine = Math.min(draftRange.startLine, line.number);
      const endLine = Math.max(draftRange.startLine, line.number);
      setDraftRange({ side, startLine, endLine });
      return;
    }
    setDraftRange({ side, startLine: line.number, endLine: line.number });
  }

  function extractSnippet(side: 'left' | 'right', startLine: number, endLine: number): string {
    const collected: string[] = [];
    for (const row of rows) {
      const target = row[side];
      if (!target?.number) continue;
      if (target.number >= startLine && target.number <= endLine) {
        collected.push(`${target.number}: ${target.text}`);
      }
    }
    return collected.join('\n').slice(0, 2_000);
  }

  function isLineInDraftRange(line: DiffLine | undefined, side: 'left' | 'right'): boolean {
    if (!draftRange || !line?.number || draftRange.side !== side) return false;
    return line.number >= draftRange.startLine && line.number <= draftRange.endLine;
  }

  function renderSlot(line: DiffLine | undefined, side: 'left' | 'right') {
    if (!line?.number) return null;
    const items = annotationsByAnchor.get(`${side}:${line.number}`) || [];
    const showEditor = Boolean(draftRange && draftRange.side === side && draftRange.endLine === line.number && onAddAnnotation);
    if (!items.length && !showEditor) return null;
    return (
      <div className="diff-annot-slot">
        {items.map((item) => (
          <DiffAnnotationCard
            key={item.id}
            annotation={item}
            onUpdate={onUpdateAnnotation}
            onDelete={onDeleteAnnotation}
            onResolve={onResolveAnnotation}
          />
        ))}
        {showEditor && draftRange && onAddAnnotation && (
          <DiffAnnotationEditor
            filePath={file.path}
            side={draftRange.side}
            startLine={draftRange.startLine}
            endLine={draftRange.endLine}
            onSubmit={async ({ body, severity }) => {
              await onAddAnnotation({
                filePath: file.path,
                side: draftRange.side,
                startLine: draftRange.startLine,
                endLine: draftRange.endLine,
                codeSnippet: extractSnippet(draftRange.side, draftRange.startLine, draftRange.endLine),
                body,
                severity,
              });
              setDraftRange(null);
            }}
            onCancel={() => setDraftRange(null)}
          />
        )}
      </div>
    );
  }

  return <div ref={host} className={`diff-view ${embedded ? 'is-embedded' : ''} ${wrap ? 'is-wrapped' : ''}`}>
    {!embedded && <div className="diff-view-head"><FileKindIcon path={file.path} /><strong title={file.path}>{file.label}</strong>
      {file.completeCounts !== false && <span className="diff-view-counts"><span>+{file.added}</span><span>−{file.removed}</span></span>}
      {actions}
      <button type="button" className="icon-button" aria-label={split ? '切换为单列差异' : '切换为左右对照'} title={split ? '单列差异' : '左右对照'} onClick={() => setSplit(!split)}>{split ? <Rows3 /> : <Columns2 />}</button>
    </div>}
    {rows.length ? <div className="diff-view-body">
      {split && wrap ? <div className="diff-paired"><div className="diff-pair"><div className="diff-column-title">修改前</div><div className="diff-column-title">修改后</div></div>{rows.map((row, i) => row.gap ? <div className="diff-gap" key={i}>{row.gap}</div> : <div key={i}><div className="diff-pair"><Line wordDiff={wordDiff} line={row.left} other={row.right} side="left" annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row.left, 'left')} onSelectLine={handleSelectLine} /><Line wordDiff={wordDiff} line={row.right} other={row.left} side="right" annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row.right, 'right')} onSelectLine={handleSelectLine} /></div>{renderSlot(row.left, 'left')}{renderSlot(row.right, 'right')}</div>)}</div> : split ? <div className="diff-columns">{(['left', 'right'] as const).map(side => <div className="diff-pane" key={side} ref={node => { scrollers.current[side] = node; }} onScroll={() => mirror(side)}>
        <div className="diff-pane-inner">
          <div className="diff-column-title">{side === 'left' ? '修改前' : '修改后'}</div>
          {rows.map((row, i) => row.gap ? <div className="diff-gap" key={i}>{row.gap}</div> : <div key={i}><Line wordDiff={wordDiff} line={row[side]} other={row[side === 'left' ? 'right' : 'left']} side={side} annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row[side], side)} onSelectLine={handleSelectLine} />{renderSlot(row[side], side)}</div>)}
        </div>
      </div>)}</div> : <div className="diff-unified" ref={node => { scrollers.current.unified = node; }} onScroll={() => mirror('unified')}><div className="diff-pane-inner">{rows.map((row, i) => row.gap ? <div className="diff-gap" key={i}>{row.gap}</div> : <div key={i}>
        {row.left?.changed && <><Line wordDiff={wordDiff} line={row.left} other={row.right} side="left" annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row.left, 'left')} onSelectLine={handleSelectLine} />{renderSlot(row.left, 'left')}</>}
        {row.right ? <><Line wordDiff={wordDiff} line={row.right} other={row.left} side="right" annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row.right, 'right')} onSelectLine={handleSelectLine} />{renderSlot(row.right, 'right')}</> : !row.left?.changed && <><Line wordDiff={wordDiff} line={row.left} side="left" annotatable={hasAnnotationInteraction} selected={isLineInDraftRange(row.left, 'left')} onSelectLine={handleSelectLine} />{renderSlot(row.left, 'left')}</>}
      </div>)}</div></div>}
    </div> : file.toolOnly && file.patch && !/^@@ /m.test(file.patch)
      ? <pre className="diff-tool-output">{file.patch}</pre> : <div className="diff-empty"><FileCode2 /><strong>{file.binary ? '二进制文件' : '没有可展示的文本差异'}</strong>{!file.binary && <span>当前记录未提供补丁内容。</span>}</div>}
    {file.truncated && <p className="diff-note">补丁过大，仅显示部分内容。</p>}
    {embedded && channels.some(name => tracks[name]) && (split && !wrap
      ? <div className="diff-hscroll-row">{channels.map(name => <div className="diff-hscroll" key={name} ref={node => { mirrors.current[name] = node; }} onScroll={() => drive(name)} aria-hidden="true">{tracks[name] ? <div style={{ width: tracks[name] }} /> : null}</div>)}</div>
      : <div className="diff-hscroll" ref={node => { mirrors.current.unified = node; }} onScroll={() => drive('unified')} aria-hidden="true">{tracks.unified ? <div style={{ width: tracks.unified }} /> : null}</div>)}
  </div>;
}
