import { useLayoutEffect, useRef, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, X } from 'lucide-react';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { thinkingLabels, type ThinkingLevel } from '../../types/model-types';
import './styles/model-picker-dialog.css';

export function ModelPickerTrigger({ icon, label, caption, effort, hint, open, disabled, onOpen, className = '' }: {
  icon: ReactNode;
  label: string;
  caption: string;
  effort?: ThinkingLevel;
  hint?: string;
  open: boolean;
  disabled?: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const intensity = effort && effort !== 'default' ? thinkingLabels[effort] : '';
  return <button className={`thread-model-trigger ${className}`.trim()} type="button" disabled={disabled}
    aria-label={label} aria-haspopup="dialog" aria-expanded={open}
    title={[caption, intensity, hint].filter(Boolean).join(' · ')} onClick={onOpen}>
    {icon}<span>{caption}</span>{intensity && <strong>{intensity}</strong>}
  </button>;
}

function navigateModels(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;
  const { key, target } = event;
  if (target instanceof Element && target.closest('.pi-select, .pi-select-menu')) return;
  const input = target instanceof HTMLInputElement;
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && (input || (key !== 'Home' && key !== 'End'))) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.model-list button:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(target as HTMLButtonElement);
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
    : key === 'ArrowDown' ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
  items[next].focus();
}

/** The caller owns a staged choice. Only confirmation may change the active conversation. */
export function ModelPickerDialog({ title, navigation, navScrollTop, heading, sourceFilter, children, tuning, feedback, saving,
  confirmDisabled, onManage, onClose, onConfirm }: {
  title: string;
  navigation?: ReactNode;
  navScrollTop?: MutableRefObject<number>;
  heading: string;
  sourceFilter?: ReactNode;
  children: ReactNode;
  tuning?: ReactNode;
  feedback?: ReactNode;
  saving: boolean;
  confirmDisabled?: boolean;
  onManage?: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (navRef.current && navScrollTop && navScrollTop.current > 0) {
      navRef.current.scrollTop = navScrollTop.current;
    }
  }, [navScrollTop]);
  useLayoutEffect(() => {
    dialogRef.current?.querySelector<HTMLInputElement>('.thread-picker-models input:not(:disabled)')?.focus({ preventScroll: true });
  }, [dialogRef]);
  return createPortal(<dialog className="thread-picker" aria-label={title} ref={dialogRef} onKeyDown={onKeyDown}
    onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
    onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}>
    <div>
      <header><strong>{title}</strong>
        <button type="button" disabled={saving} aria-label="关闭" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="thread-picker-body" data-locked={!navigation}>
        {navigation && (
          <nav
            ref={navRef}
            onScroll={e => {
              if (navScrollTop) navScrollTop.current = e.currentTarget.scrollTop;
            }}
          >
            {navigation}
          </nav>
        )}
        <section className="thread-picker-models" onKeyDown={navigateModels}>
          {sourceFilter ? <div className="thread-picker-heading"><h3>{heading}</h3>{sourceFilter}</div> : <h3>{heading}</h3>}
          {children}
        </section>
        {tuning}
      </div>
      <footer>
        {onManage && <button type="button" className="thread-picker-manage" disabled={saving}
          onClick={() => { onClose(); onManage(); }}><SlidersHorizontal size={15} />管理常用模型</button>}
        {feedback}
        <button type="button" className="spatial-secondary-btn" disabled={saving} onClick={onClose}>取消</button>
        <button type="button" className="spatial-primary-btn" disabled={saving || confirmDisabled} onClick={onConfirm}>确定</button>
      </footer>
    </div>
  </dialog>, document.body);
}
