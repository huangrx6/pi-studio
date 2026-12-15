import { useLayoutEffect, useRef, type RefObject, type KeyboardEvent } from 'react';
import { isComposingKey, restoreDismissedFocus } from '../lib/keyboard-navigation';
import '../styles/modal-motion.css';

export type ModalDismiss = (finish: () => void) => Promise<void>;

/** One focus lifecycle for settings forms and resource details, including nested dialogs. */
export function useModalDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onKeyDown = useModalKeyboard(dialogRef);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previous = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      delete dialog.dataset.modalClosing;
      const active = document.activeElement;
      const restore = active === document.body || active === dialog || dialog.contains(active);
      dialog.close();
      if (restore && previous?.isConnected) restoreDismissedFocus(previous);
    };
  }, []);

  const dismiss: ModalDismiss = async (finish) => {
    const dialog = dialogRef.current;
    if (!dialog?.open || dialog.hasAttribute('data-modal-closing')) return;
    dialog.dataset.modalClosing = '';
    const exits = dialog.getAnimations({ subtree: true }).filter(animation =>
      animation instanceof CSSAnimation && animation.animationName.startsWith('modal-exit'));
    if (exits.length) await Promise.allSettled(exits.map(animation => animation.finished));
    if (dialog.isConnected && dialog.open) finish();
  };

  return { dialogRef, onKeyDown, dismiss };
}

/** Sheet contents are portalled into the dialog, so they bind this same handler at their root. */
export function useModalKeyboard(dialogRef: RefObject<HTMLDialogElement | null>) {
  const composingEscape = useRef(false);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    // Chromium can dispatch a trusted native cancel even when Escape belongs to IME.
    // Suppress that cancellation only; let the IME receive its normal key default.
    const onCancel = (event: Event) => {
      if (!composingEscape.current) return;
      composingEscape.current = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dialog.addEventListener('cancel', onCancel, true);
    return () => dialog.removeEventListener('cancel', onCancel, true);
  }, [dialogRef]);

  return function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return;
    // React portal events can bubble through an outer dialog; only the owner traps focus.
    if ((event.target as Element).closest('dialog') !== dialogRef.current) return;
    if (dialogRef.current?.hasAttribute('data-modal-closing')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    composingEscape.current = event.key === 'Escape' && isComposingKey(event.nativeEvent);
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current!;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), details > summary:first-of-type, [tabindex]',
    )].filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !focusable.includes(active as HTMLElement))) {
      event.preventDefault();
      first.focus();
    }
  };
}
