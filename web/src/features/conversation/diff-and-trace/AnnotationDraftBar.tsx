import { useState } from 'react';
import { MessageSquareCode, Send } from 'lucide-react';
import type { ReviewAnnotation } from '../../../types/team';

export function AnnotationDraftBar({
  drafts,
  submitLabel = '发送批注精修',
  busy = false,
  onSubmit,
}: {
  drafts: ReviewAnnotation[];
  submitLabel?: string;
  busy?: boolean;
  onSubmit: (summaryNote: string) => Promise<void> | void;
}) {
  const [summaryNote, setSummaryNote] = useState('');
  if (!drafts.length) return null;

  const codeCount = drafts.filter((d) => d.targetKind === 'diff_line' || d.targetKind === 'file_line').length;
  const visualCount = drafts.length - codeCount;

  async function handleSend() {
    if (busy) return;
    await onSubmit(summaryNote.trim());
    setSummaryNote('');
  }

  return (
    <div className="diff-annot-draft-bar" role="region" aria-label="待发送审阅批注">
      <div className="diff-annot-draft-summary">
        <MessageSquareCode size={15} aria-hidden="true" />
        <strong>已收集 {drafts.length} 条待发批注</strong>
        <span>
          {codeCount > 0 ? `${codeCount} 代码` : ''}
          {codeCount > 0 && visualCount > 0 ? ' · ' : ''}
          {visualCount > 0 ? `${visualCount} 视觉` : ''}
        </span>
      </div>
      <input
        type="text"
        className="diff-annot-draft-input"
        placeholder="追加总体修订说明（可选）…"
        value={summaryNote}
        disabled={busy}
        onChange={(e) => setSummaryNote(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSend();
          }
        }}
      />
      <button
        type="button"
        className="primary-button"
        disabled={busy}
        onClick={() => void handleSend()}
      >
        <Send size={13} aria-hidden="true" />
        {busy ? '正在发送…' : `${submitLabel} (${drafts.length})`}
      </button>
    </div>
  );
}
