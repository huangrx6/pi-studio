import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, PanelRightOpen } from 'lucide-react';
import { Markdown } from '../../../shared/markdown/Markdown';
import { DiffView } from '../../../shared/ui/DiffView';
import { JsonViewer, tryParseJsonStructured } from '../../../shared/ui/JsonViewer';
import type { ChatMessage, TurnDiffFile } from '../../../types/chat-types';
import { textBlocks } from '../transcript/message-content';
import type { ActivityEntry } from '../transcript/turn-content';
import { isNearBottom, nestedScrollableConsumesWheel, resolveLiveFollow } from '../transcript/chat-scroll';
import {
  ACTIVITY_OUTPUT_EXPAND_STEP,
  ACTIVITY_OUTPUT_SOFT_LIMIT,
  clampActivityText,
} from './activity-window';
import { isEditOrWriteToolName, resolveToolDiffFile } from './tool-edit-diff';

function ThinkingBody({ entry }: { entry: Extract<ActivityEntry, { kind: 'thinking' }> }) {
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastScrollTop = useRef(0);
  useLayoutEffect(() => {
    const viewport = body.current;
    const inner = content.current;
    if (!entry.live || !viewport || !inner) return;
    const pinToBottom = () => {
      if (!following.current) return;
      const target = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs(viewport.scrollTop - target) > 0.5) viewport.scrollTop = target;
      lastScrollTop.current = viewport.scrollTop;
    };
    // Streamed Markdown may commit later, even after the viewport hits max-height.
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(inner);
    observer.observe(viewport);
    pinToBottom();
    return () => observer.disconnect();
  }, [entry.live]);
  return <div ref={body} className="activity-thinking-body activity-disclosure-body"
    onWheel={event => {
      const viewport = event.currentTarget;
      if (nestedScrollableConsumesWheel(event.target, viewport, event.deltaY)) return;
      if (event.deltaY < 0 && viewport.scrollTop > 0.5) following.current = false;
      else if (event.deltaY > 0 && isNearBottom(viewport)) following.current = true;
    }}
    onTouchMove={() => { following.current = false; }}
    onScroll={event => {
      const viewport = event.currentTarget;
      following.current = resolveLiveFollow(following.current, lastScrollTop.current, viewport);
      lastScrollTop.current = viewport.scrollTop;
    }}>
    <div ref={content}>
      {entry.block.redacted
        ? <p>模型未提供思考正文。</p>
        : <Markdown streaming={entry.live}>{entry.block.thinking}</Markdown>}
    </div>
  </div>;
}

function ExpandableCodeComponent({ title, text, jsonValue, error = false }: { title: string; text: string; jsonValue?: unknown; error?: boolean }) {
  const [limit, setLimit] = useState(ACTIVITY_OUTPUT_SOFT_LIMIT);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const structuredJson = useMemo(
    () => (jsonValue !== undefined ? jsonValue : tryParseJsonStructured(text)),
    [jsonValue, text],
  );
  const clamped = clampActivityText(text, limit);
  const fullyShown = !clamped.truncated;
  const remaining = clamped.omitted;
  const nextChunk = Math.min(ACTIVITY_OUTPUT_EXPAND_STEP, remaining);
  return <div className={'activity-code-block' + (error ? ' is-error' : '')}>
    <div className="activity-code-head">
      <span className="activity-tool-label">{title}</span>
      <button type="button" className={'activity-code-copy' + (copied ? ' is-copied' : '')}
        aria-label={copied ? '已复制' : `复制${title}`}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => {});
        }}>
        {copied ? <><Check aria-hidden="true" /><span>已复制</span></> : <><Copy aria-hidden="true" /><span>复制</span></>}
      </button>
    </div>
    {structuredJson !== null && structuredJson !== undefined ? (
      <JsonViewer value={structuredJson} embedded maxHeight={340} />
    ) : (
      <>
        <pre className={'activity-tool-code' + (error ? ' is-error' : '') + (text.length > ACTIVITY_OUTPUT_SOFT_LIMIT ? ' is-long' : '')}>{clamped.text}</pre>
        {(!fullyShown || text.length > ACTIVITY_OUTPUT_SOFT_LIMIT) && (
          <div className="activity-output-actions">
            {!fullyShown && (
              <button
                type="button"
                className="activity-earlier"
                onClick={() => setLimit((current) => Math.min(text.length, current + ACTIVITY_OUTPUT_EXPAND_STEP))}
              >再显示约 {Math.max(1, Math.ceil(nextChunk / 1000))}k 字符</button>
            )}
            {!fullyShown && remaining > ACTIVITY_OUTPUT_EXPAND_STEP && (
              <button
                type="button"
                className="activity-earlier"
                onClick={() => setLimit(text.length)}
              >全部展开（约 {Math.ceil(remaining / 1000)}k）</button>
            )}
            {fullyShown && text.length > ACTIVITY_OUTPUT_SOFT_LIMIT && (
              <button type="button" className="activity-earlier" onClick={() => setLimit(ACTIVITY_OUTPUT_SOFT_LIMIT)}>
                收起输出
              </button>
            )}
          </div>
        )}
      </>
    )}
  </div>;
}

const ExpandableCode = memo(ExpandableCodeComponent);

const DIFF_OMITTED_ARG_KEYS = new Set([
  'path',
  'file_path',
  'filePath',
  'edits',
  'editsCount',
  'oldText',
  'newText',
  'old_string',
  'new_string',
  'content',
  'file_text',
  'text',
]);

function ToolDiffPreview({ file }: { file: TurnDiffFile }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="activity-code-block activity-diff-block">
      <div className="activity-code-head">
        <span className="activity-diff-head-meta">
          <span className="activity-tool-label">改动内容</span>
          {(file.added > 0 || file.removed > 0) && (
            <span className="diff-view-counts activity-diff-counts">
              {file.added > 0 && <span>+{file.added}</span>}
              {file.removed > 0 && <span>−{file.removed}</span>}
            </span>
          )}
        </span>
        {file.patch && (
          <button
            type="button"
            className={'activity-code-copy' + (copied ? ' is-copied' : '')}
            aria-label={copied ? '已复制' : '复制差异'}
            onClick={() => {
              void navigator.clipboard?.writeText(file.patch || '').then(() => setCopied(true)).catch(() => {});
            }}
          >
            {copied ? <><Check aria-hidden="true" /><span>已复制</span></> : <><Copy aria-hidden="true" /><span>复制</span></>}
          </button>
        )}
      </div>
      <div className="activity-diff-scroll">
        <DiffView
          file={file}
          embedded
          options={{ layout: 'unified', wrap: true, wordDiff: true, hideImports: false }}
        />
      </div>
    </div>
  );
}

function ToolDetails({ entry, result, onOpenFile }: {
  entry: Extract<ActivityEntry, { kind: 'tool' }>;
  result?: ChatMessage;
  onOpenFile?: (path: string) => void;
}) {
  const { call } = entry;
  const args = call.arguments || {};
  const command = ['bash', 'powershell'].includes(call.name) && typeof args.command === 'string' ? args.command : undefined;
  const diffFile = useMemo(
    () => resolveToolDiffFile(call.name, args, result),
    [call.name, args, result],
  );
  const { parameterObject, parameterText } = useMemo(() => {
    const source = command !== undefined
      ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'command'))
      : diffFile
        ? Object.fromEntries(Object.entries(args).filter(([key]) => !DIFF_OMITTED_ARG_KEYS.has(key)))
        : args;
    const hasKeys = Object.keys(source).length > 0;
    return {
      parameterObject: hasKeys ? source : undefined,
      parameterText: hasKeys ? JSON.stringify(source, null, 2) : '',
    };
  }, [args, command, diffFile]);
  const output = result && (textBlocks(result.content) || (result.isError ? result.errorMessage : ''));
  const hideBoilerplateEditOutput = Boolean(
    diffFile
    && !result?.isError
    && isEditOrWriteToolName(call.name)
    && output
    && /^(?:Successfully (?:replaced|wrote)|Updated |Edited )/i.test(output.trim()),
  );
  const file = ['read', 'write', 'edit'].includes(call.name) ? args.path ?? args.file_path : null;
  const resultView = output && !hideBoilerplateEditOutput && (
    <ExpandableCode title={result?.isError ? '错误信息' : '结果'} text={output} error={Boolean(result?.isError)} />
  );
  return <div className="activity-tool-body activity-disclosure-body">
    {result?.isError && resultView}
    {typeof file === 'string' && onOpenFile && <button type="button" className="activity-open-file" onClick={() => onOpenFile(file)}>
      <PanelRightOpen />打开文件</button>}
    {command !== undefined && <ExpandableCode title="命令" text={command} />}
    {diffFile && <ToolDiffPreview file={diffFile} />}
    {parameterText && <ExpandableCode title="参数" text={parameterText} jsonValue={parameterObject} />}
    {!result?.isError && resultView}
    {!command && !diffFile && !parameterText && !output && <span className="activity-tool-label">{result ? '工具未返回文本。' : entry.live ? '等待工具返回结果…' : '没有收到工具结果。'}</span>}
  </div>;
}

/** Called only for an open row. In particular, never stringify a closed tool's payload. */
export function ActivityDetails({ entry, result, onOpenFile }: {
  entry: ActivityEntry; result?: ChatMessage; onOpenFile?: (path: string) => void;
}) {
  if (entry.kind === 'thinking') return <ThinkingBody entry={entry} />;
  return <ToolDetails entry={entry} result={result} onOpenFile={onOpenFile} />;
}
