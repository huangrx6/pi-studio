import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEventHandler, HTMLAttributes, KeyboardEvent } from 'react';
import { ReferenceChip } from './ReferenceChip';
import { useSubagentProfiles } from '../../subagents/useSubagentProfiles';
import { getPathExistence, subscribePathExistence } from '../../../shared/files/path-existence.ts';
import { splitComposerText, type ComposerSegment } from './references';
import { editorSelection, readEditorText, setEditorSelection } from './composer-editor-dom';
import { registerDictationTarget, smartJoinInsertion } from '../../../shared/lib/dictation/target-router';

export type ComposerEditorHandle = {
  focus: (options?: FocusOptions) => void;
  setSelectionRange: (start: number, end: number) => void;
  replaceSelection: (text: string) => void;
  replaceText: (text: string, caret: number) => void;
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly element: HTMLDivElement | null;
};

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> & {
  value: string;
  scope: string;
  cwd?: string;
  disableAtReferences?: boolean;
  commandNames: ReadonlySet<string>;
  placeholder: string;
  readOnly?: boolean;
  onChange: (value: string, cursor: number) => void;
  onPaste?: ClipboardEventHandler<HTMLDivElement>;
};
type Snapshot = { value: string; selection: [number, number] };

function mergeTextSegments(items: ComposerSegment[]): ComposerSegment[] {
  const merged: ComposerSegment[] = [];
  for (const item of items) {
    const prev = merged[merged.length - 1];
    if (item.kind === 'text' && prev?.kind === 'text') {
      merged[merged.length - 1] = { kind: 'text', text: prev.text + item.text };
    } else {
      merged.push(item);
    }
  }
  return merged;
}

/** Native editable text with atomic reference chips, serialized as plain prompt text. */
export const ComposerEditor = forwardRef<ComposerEditorHandle, Props>(function ComposerEditor({
  value, scope, cwd, disableAtReferences = false, commandNames, placeholder, onChange, onKeyDown, onPaste,
  onCompositionStart, onCompositionEnd, onBlur, readOnly = false, className = '', ...props
}, forwardedRef) {
  const root = useRef<HTMLDivElement>(null);
  const template = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const current = useRef(value);
  const previousScope = useRef(scope);
  const pendingSelection = useRef<[number, number] | null>(null);
  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[] }>({ undo: [], redo: [] });
  const beforeInput = useRef<Snapshot | null>(null);
  const [existenceVersion, setExistenceVersion] = useState(0);
  const rawSegments = useMemo(
    () => splitComposerText(value, commandNames, { cwd, disableAtReferences }),
    [value, commandNames, cwd, disableAtReferences],
  );
  const canInspectWorkspace = Boolean(
    cwd && typeof window !== 'undefined' && typeof window.piApi?.pathInspect === 'function',
  );
  const candidateFileLocations = useMemo(() => {
    if (!canInspectWorkspace) return [];
    const seen = new Set<string>();
    for (const segment of rawSegments) {
      if (segment.kind === 'token' && segment.tokenKind === 'file' && segment.reference?.location) {
        seen.add(segment.reference.location);
      }
    }
    return [...seen];
  }, [canInspectWorkspace, rawSegments]);

  useEffect(() => {
    if (!canInspectWorkspace || !cwd || candidateFileLocations.length === 0) return;
    const unsubs = candidateFileLocations.map((location) =>
      subscribePathExistence(cwd, location, () => setExistenceVersion((n) => n + 1)),
    );
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [canInspectWorkspace, cwd, candidateFileLocations]);

  const segments = useMemo(() => {
    void existenceVersion;
    if (!canInspectWorkspace || !cwd || candidateFileLocations.length === 0) return rawSegments;
    let downgraded = false;
    const next: ComposerSegment[] = rawSegments.map((segment) => {
      if (segment.kind === 'token' && segment.tokenKind === 'file' && segment.reference?.location) {
        const existence = getPathExistence(cwd, segment.reference.location);
        if (existence.state !== 'exists') {
          downgraded = true;
          return { kind: 'text', text: segment.text };
        }
      }
      return segment;
    });
    return downgraded ? mergeTextSegments(next) : rawSegments;
  }, [canInspectWorkspace, cwd, candidateFileLocations, rawSegments, existenceVersion]);

  const hasRole = segments.some(segment => segment.kind === 'token' && segment.tokenKind === 'agent');
  const { rows: profiles } = useSubagentProfiles(hasRole);
  const paintedProfiles = useRef(profiles);

  function remember(snapshot: Snapshot) {
    history.current.undo.push(snapshot);
    if (history.current.undo.length > 100) history.current.undo.shift();
    history.current.redo = [];
  }

  function paint(selection?: [number, number]) {
    if (!root.current || !template.current) return;
    // Input events already mutate the editable DOM. Rebuilding the whole
    // subtree for every keystroke forces Chromium to synchronously recalculate
    // the editor and its flex siblings, which is visible as a transcript jump
    // while a response is streaming. Only replace children when tokenisation
    // or a controlled external update actually changed the rendered shape.
    const expectedTokens = segments
      .filter(segment => segment.kind === 'token')
      .map(segment => segment.text);
    const hasExpectedTail = !value || value.endsWith('\n');
    const hasActualTail = Boolean(root.current.querySelector('[data-editor-tail="true"]'));
    let shapeMatches = readEditorText(root.current) === value && hasExpectedTail === hasActualTail;
    if (shapeMatches) {
      if (expectedTokens.length === 0) {
        shapeMatches = !root.current.querySelector('[data-reference-token]');
      } else {
        const actualTokens = Array.from(root.current.querySelectorAll<HTMLElement>('[data-reference-token]'))
          .map(node => node.dataset.referenceToken || '');
        shapeMatches = expectedTokens.length === actualTokens.length
          && expectedTokens.every((token, index) => token === actualTokens[index]);
      }
    }
    let rebuilt = false;
    if (!shapeMatches || (hasRole && paintedProfiles.current !== profiles)) {
      const scrollTop = root.current.scrollTop;
      root.current.replaceChildren(...Array.from(template.current.childNodes, node => node.cloneNode(true)));
      root.current.scrollTop = scrollTop;
      rebuilt = true;
    }
    paintedProfiles.current = profiles;
    if (selection) {
      if (rebuilt) {
        setEditorSelection(root.current, ...selection);
        keepCaretVisible(selection);
      } else {
        // Normal user typing keeps DOM shape and native caret/scroll intact;
        // avoid forcing two synchronous getBoundingClientRect reflows per keystroke.
        const currentSelection = editorSelection(root.current);
        if (currentSelection[0] !== selection[0] || currentSelection[1] !== selection[1]) {
          setEditorSelection(root.current, ...selection);
          keepCaretVisible(selection);
        }
      }
    }
  }

  function keepCaretVisible(selection: [number, number]) {
    if (selection[0] !== selection[1]) return;
    const apply = () => {
      const node = root.current;
      const activeSelection = window.getSelection();
      if (!node || !activeSelection?.rangeCount || !node.contains(activeSelection.anchorNode)) return;
      const currentSelection = editorSelection(node);
      if (currentSelection[0] !== selection[0] || currentSelection[1] !== selection[1]) return;
      const range = activeSelection.getRangeAt(0).cloneRange();
      range.collapse(true);
      const caret = range.getBoundingClientRect();
      const fallbackCaret = Array.from(range.getClientRects()).at(-1);
      const bounds = node.getBoundingClientRect();
      const rect = caret.height || caret.width ? caret : fallbackCaret;
      if (rect?.height) {
        if (rect.bottom > bounds.bottom - 8) node.scrollTop += rect.bottom - bounds.bottom + 8;
        else if (rect.top < bounds.top) node.scrollTop -= bounds.top - rect.top;
      } else if (selection[1] >= readEditorText(node).length) {
        // A collapsed range after a trailing newline can have no client rect.
        // In that case the caret is at the end, so the only reliable anchor is
        // the editor's scroll height.
        node.scrollTop = node.scrollHeight;
      }
    };
    apply();
    requestAnimationFrame(apply);
  }

  useLayoutEffect(() => {
    if (previousScope.current !== scope) {
      history.current = { undo: [], redo: [] };
      previousScope.current = scope;
      pendingSelection.current = null;
      composing.current = false;
    } else if (value !== current.current) {
      remember({ value: current.current, selection: root.current ? editorSelection(root.current) : [0, 0] });
    }
    current.current = value;
    if (composing.current) return;
    const focused = document.activeElement === root.current;
    const selection = pendingSelection.current || (focused && root.current ? editorSelection(root.current) : undefined);
    paint(focused ? selection || undefined : undefined);
    pendingSelection.current = null;
  }, [value, scope, commandNames, profiles, segments]);

  function commit(next: string, selection: [number, number], snapshot?: Snapshot) {
    if (next !== current.current) {
      if (snapshot) remember(snapshot);
      current.current = next;
      pendingSelection.current = selection;
      onChange(next, selection[1]);
    } else if (!composing.current) {
      pendingSelection.current = null;
      paint(selection);
    }
  }

  function replaceSelection(text: string) {
    if (readOnly) return;
    const node = root.current;
    if (!node) return;
    const [start, end] = editorSelection(node);
    const raw = current.current;
    const caret = start + text.length;
    commit(raw.slice(0, start) + text + raw.slice(end), [caret, caret], { value: raw, selection: [start, end] });
  }

  function undo(redo = false) {
    if (!root.current) return;
    const source = redo ? history.current.redo : history.current.undo;
    const target = redo ? history.current.undo : history.current.redo;
    const snapshot = source.pop();
    if (!snapshot) return;
    target.push({ value: current.current, selection: editorSelection(root.current) });
    commit(snapshot.value, snapshot.selection);
  }

  useImperativeHandle(forwardedRef, () => ({
    focus: options => root.current?.focus(options),
    setSelectionRange: (start, end) => { if (root.current) setEditorSelection(root.current, start, end); },
    replaceSelection,
    replaceText(text, caret) {
      const node = root.current;
      if (!node || readOnly) return;
      commit(text, [caret, caret], { value: current.current, selection: editorSelection(node) });
    },
    get value() { return current.current; },
    get selectionStart() { return root.current ? editorSelection(root.current)[0] : 0; },
    get selectionEnd() { return root.current ? editorSelection(root.current)[1] : 0; },
    get element() { return root.current; },
  }));

  useEffect(() => {
    const node = root.current;
    if (!node || readOnly) return undefined;
    return registerDictationTarget(node, {
      kind: 'composer',
      insert(text) {
        if (!root.current || readOnly) return { inserted: false };
        const [start, end] = editorSelection(root.current);
        const before = current.current.slice(0, start);
        const after = current.current.slice(end);
        const joined = smartJoinInsertion(before.slice(-1), text, after.slice(0, 1));
        const previousValue = current.current;
        const caret = start + joined.length;
        commit(`${before}${joined}${after}`, [caret, caret], { value: previousValue, selection: [start, end] });
        root.current.focus();
        return {
          inserted: true,
          replaceLast(rawText) {
            if (!root.current || readOnly) return false;
            const rawJoined = smartJoinInsertion(before.slice(-1), rawText, after.slice(0, 1));
            commit(`${before}${rawJoined}${after}`, [start + rawJoined.length, start + rawJoined.length]);
            root.current.focus();
            return true;
          },
          undo() {
            if (!root.current || readOnly) return false;
            commit(previousValue, [end, end]);
            root.current.focus();
            return true;
          },
        };
      },
    });
  }, [readOnly]);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (readOnly) return;
    onKeyDown?.(event);
    if (event.defaultPrevented || composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      undo(event.shiftKey || event.key.toLowerCase() === 'y');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      replaceSelection('\n');
    } else if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey && root.current) {
      const [start, end] = editorSelection(root.current);
      if (start !== end) return;
      let offset = 0;
      for (const segment of segments) {
        const next = offset + segment.text.length;
        if (segment.kind === 'token' && (event.key === 'Backspace' ? start === next : start === offset)) {
          event.preventDefault();
          setEditorSelection(root.current, offset, next);
          replaceSelection('');
          break;
        }
        offset = next;
      }
    }
  }

  return <>
    {/* React owns this inert template; the browser owns the editable DOM, including IME. */}
    <div ref={template} hidden aria-hidden="true">
      {segments.map((segment, index) => {
        if (segment.kind === 'text') return segment.text;
        const ref = segment.reference;
        const role = ref?.kind === 'agent' ? profiles.find(profile => profile.id === ref.profileId) : undefined;
        const reference = ref || { kind: 'skill' as const, token: segment.text, label: segment.text.slice(1) };
        return <ReferenceChip key={index} command={segment.tokenKind === 'command'}
          reference={role ? { ...reference, label: role.name, avatarId: role.avatarId } : reference} />;
      })}
      {(!value || value.endsWith('\n')) && <br data-editor-tail="true" />}
    </div>
    <div {...props} ref={root} role="textbox" aria-multiline="true" aria-readonly={readOnly || undefined} contentEditable={!readOnly} suppressContentEditableWarning
      aria-placeholder={placeholder}
      className={`composer-editor ${className}`} data-placeholder={placeholder} data-empty={!value}
      onKeyDown={handleKey}
      onBeforeInput={event => {
        if (!composing.current) beforeInput.current = { value: current.current, selection: editorSelection(event.currentTarget) };
        const type = (event.nativeEvent as InputEvent).inputType;
        if (type === 'historyUndo' || type === 'historyRedo') { event.preventDefault(); undo(type === 'historyRedo'); }
      }}
      onInput={event => {
        const node = event.currentTarget;
        const next = readEditorText(node);
        const selection = editorSelection(node);
        commit(next, selection, composing.current ? undefined : beforeInput.current || { value: current.current, selection });
        if (!composing.current) beforeInput.current = null;
      }}
      onCompositionStart={event => {
        composing.current = true;
        beforeInput.current = { value: current.current, selection: editorSelection(event.currentTarget) };
        onCompositionStart?.(event);
      }}
      onCompositionEnd={event => {
        composing.current = false;
        if (beforeInput.current && beforeInput.current.value !== current.current) remember(beforeInput.current);
        beforeInput.current = null;
        const node = event.currentTarget;
        commit(readEditorText(node), editorSelection(node));
        onCompositionEnd?.(event);
      }}
      onBlur={event => { composing.current = false; onBlur?.(event); }}
      onCopy={event => {
        const [start, end] = editorSelection(event.currentTarget);
        if (start === end) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', current.current.slice(start, end));
      }}
      onCut={event => {
        const [start, end] = editorSelection(event.currentTarget);
        if (start === end) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', current.current.slice(start, end));
        replaceSelection('');
      }}
      onPaste={event => {
        onPaste?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        replaceSelection(event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'));
      }}
      onDrop={event => {
        // Files bubble to the attachment drop handler. Never import arbitrary HTML.
        if (!event.dataTransfer.files.length) { event.preventDefault(); replaceSelection(event.dataTransfer.getData('text/plain')); }
      }}
      onDragStart={event => event.preventDefault()}
    />
  </>;
});
