import { useRef } from 'react';
import { ClipboardPaste, X } from 'lucide-react';
import { ConfirmShell } from '../../shared/ui/ConfirmDialog';

export function TerminalPasteDialog({ text, onConfirm, onCancel }: {
  text: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const lines = text.split(/\r\n?|\n/u);
  const trailingNewline = lines.at(-1) === '';
  const lineCount = lines.length - (trailingNewline ? 1 : 0);

  return <ConfirmShell label="粘贴预览" cardClassName="terminal-paste-card" initialFocusRef={cancelRef} onCancel={onCancel}>
    {dismiss => <>
      <header className="confirm-head">
        <span className="confirm-icon is-command"><ClipboardPaste aria-hidden="true" /></span>
        <div className="confirm-heading">
          <h2>粘贴预览</h2>
          <p className="terminal-paste-meta">{lineCount} 行{trailingNewline && ' · 末尾有换行'}</p>
        </div>
        <button type="button" className="confirm-close" aria-label="关闭粘贴预览" onClick={() => void dismiss(onCancel)}><X aria-hidden="true" /></button>
      </header>
      <pre className="confirm-command terminal-paste-preview" role="region" aria-label="将粘贴的内容" tabIndex={0}>{text}</pre>
      <footer className="confirm-actions">
        <button type="button" ref={cancelRef} className="confirm-cancel" onClick={() => void dismiss(onCancel)}>取消</button>
        <button type="button" className="confirm-accept" onClick={() => void dismiss(onConfirm)}>粘贴到终端</button>
      </footer>
    </>}
  </ConfirmShell>;
}
