import { useState } from 'react';
import { Check, Edit3, MessageSquarePlus, Send, Trash2 } from 'lucide-react';
import { isComposingKey } from '../lib/keyboard-navigation';
import type { ReviewAnnotation, ReviewSeverity } from '../../types/team';

export const SEVERITY_OPTIONS: { value: ReviewSeverity; label: string }[] = [
  { value: 'must_fix', label: '必改' },
  { value: 'suggestion', label: '建议' },
  { value: 'question', label: '疑问' },
];

export const SEVERITY_LABEL: Record<ReviewSeverity, string> = {
  must_fix: '必改',
  suggestion: '建议',
  question: '疑问',
};

export const ANNOTATION_STATUS_LABEL: Record<ReviewAnnotation['status'], string> = {
  draft: '草稿',
  submitted: '已发送',
  resolved: '已处理',
  outdated: '已过期',
};

export function formatLineRange(startLine?: number, endLine?: number): string {
  if (!startLine) return '';
  return endLine && endLine !== startLine ? `L${startLine}–L${endLine}` : `L${startLine}`;
}

export function DiffAnnotationEditor({
  filePath,
  side,
  startLine,
  endLine,
  initialBody = '',
  initialSeverity = 'must_fix',
  submitLabel = '保存批注',
  onSubmit,
  onCancel,
}: {
  filePath: string;
  side: 'left' | 'right';
  startLine?: number;
  endLine?: number;
  initialBody?: string;
  initialSeverity?: ReviewSeverity;
  submitLabel?: string;
  onSubmit: (payload: { body: string; severity: ReviewSeverity }) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [body, setBody] = useState(initialBody);
  const [severity, setSeverity] = useState<ReviewSeverity>(initialSeverity);
  const [busy, setBusy] = useState(false);

  async function handleSave() {
    const trimmed = body.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit({ body: trimmed, severity });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="diff-annot-editor" onClick={(e) => e.stopPropagation()}>
      <div className="diff-annot-editor-head">
        <span className="diff-annot-loc">
          <MessageSquarePlus size={13} aria-hidden="true" />
          <strong>{filePath.split('/').pop()}</strong>
          {startLine && <span>{formatLineRange(startLine, endLine)}</span>}
          {side === 'left' && <span className="diff-annot-side-tag">修改前</span>}
        </span>
        <div className="diff-annot-severity-group" role="radiogroup" aria-label="批注级别">
          {SEVERITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={severity === option.value}
              className={`diff-annot-severity-btn is-${option.value}${severity === option.value ? ' is-active' : ''}`}
              onClick={() => setSeverity(option.value)}
            >
              <i aria-hidden="true" />
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <textarea
        autoFocus
        rows={3}
        maxLength={4_000}
        value={body}
        placeholder="写下你的修改意见或疑问…"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (!isComposingKey(e.nativeEvent) && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSave();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div className="diff-annot-editor-foot">
        <span className="diff-annot-shortcut">⌘/Ctrl + Enter 保存 · Esc 取消</span>
        <div className="diff-annot-editor-actions">
          <button type="button" className="diff-annot-cancel-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="diff-annot-submit-btn"
            disabled={!body.trim() || busy}
            onClick={() => void handleSave()}
          >
            <Send size={12} aria-hidden="true" />
            {busy ? '保存中…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DiffAnnotationCard({
  annotation,
  onUpdate,
  onDelete,
  onResolve,
}: {
  annotation: ReviewAnnotation;
  onUpdate?: (id: string, patch: { body: string; severity: ReviewSeverity }) => Promise<void> | void;
  onDelete?: (id: string) => Promise<void> | void;
  onResolve?: (id: string, status: ReviewAnnotation['status']) => Promise<void> | void;
}) {
  const [editing, setEditing] = useState(false);

  if (editing && onUpdate) {
    return (
      <DiffAnnotationEditor
        filePath={annotation.filePath}
        side={annotation.side}
        startLine={annotation.startLine}
        endLine={annotation.endLine}
        initialBody={annotation.body}
        initialSeverity={annotation.severity}
        submitLabel="更新批注"
        onSubmit={async (patch) => {
          await onUpdate(annotation.id, patch);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <article className={`diff-annot-card is-${annotation.severity} is-status-${annotation.status}`}>
      <header className="diff-annot-card-head">
        <span className={`diff-annot-badge is-${annotation.severity}`}>
          {SEVERITY_LABEL[annotation.severity]}
        </span>
        <span className="diff-annot-author">
          {annotation.authorType === 'reviewer_bot' ? '审阅官' : '你'}
        </span>
        {annotation.startLine && (
          <span className="diff-annot-range">
            {formatLineRange(annotation.startLine, annotation.endLine)}
          </span>
        )}
        <span className="diff-annot-status">{ANNOTATION_STATUS_LABEL[annotation.status]}</span>
        <div className="diff-annot-card-actions">
          {annotation.status === 'draft' && onUpdate && (
            <button
              type="button"
              className="icon-button"
              title="编辑批注"
              aria-label="编辑批注"
              onClick={() => setEditing(true)}
            >
              <Edit3 size={12} />
            </button>
          )}
          {annotation.status !== 'resolved' && onResolve && (
            <button
              type="button"
              className="icon-button"
              title="标记为已处理"
              aria-label="标记为已处理"
              onClick={() => void onResolve(annotation.id, 'resolved')}
            >
              <Check size={12} />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="icon-button"
              title="删除批注"
              aria-label="删除批注"
              onClick={() => void onDelete(annotation.id)}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </header>
      <p className="diff-annot-body">{annotation.body}</p>
    </article>
  );
}
