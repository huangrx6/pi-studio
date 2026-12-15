import { useId, useLayoutEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import '../styles/inline-rename.css';

export function InlineRename({ label, value, maxLength, busy, error, onChange, onSave, onCancel }: {
  label: string;
  value: string;
  maxLength: number;
  busy: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { input.current?.select(); }, []);
  useLayoutEffect(() => { if (error && !busy) input.current?.focus(); }, [busy, error]);
  const submit = () => { if (!busy && value.trim()) onSave(value.trim()); };
  return <div className="inline-rename" onClick={e => e.stopPropagation()} onKeyDown={e => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || busy) return;
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    if (e.key === 'Enter' && e.target === input.current) { e.preventDefault(); submit(); }
  }}>
    <input ref={input} type="text" aria-label={label} autoFocus maxLength={maxLength}
      readOnly={busy} value={value} onChange={e => onChange(e.target.value)}
      aria-invalid={!!error} aria-describedby={error ? id : undefined} />
    <button type="button" className="icon-button" disabled={busy || !value.trim()} onClick={submit}
      aria-label="保存名称" title="保存名称"><Check size={14} /></button>
    <button type="button" className="icon-button" disabled={busy} onClick={onCancel}
      aria-label="取消重命名" title="取消"><X size={14} /></button>
    {error && <span id={id} role="alert">{error}</span>}
  </div>;
}
