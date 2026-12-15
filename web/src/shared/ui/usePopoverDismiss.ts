import { useEffect, type RefObject } from 'react';
import { isComposingKey } from '../lib/keyboard-navigation';

export function usePopoverDismiss(
  open: boolean,
  setOpen: (open: boolean) => void,
  trigger: RefObject<HTMLElement>,
  surface: RefObject<HTMLElement>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (trigger.current?.contains(target) || surface.current?.contains(target)) return;
      setOpen(false);
    };
    // Capture before a native parent dialog handles the same Escape.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      requestAnimationFrame(() => trigger.current?.focus());
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [open, setOpen, trigger, surface]);
}
