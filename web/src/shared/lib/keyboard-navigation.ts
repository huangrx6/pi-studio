/** IME-owned keys must not activate application shortcuts or menu navigation. */
export function isComposingKey(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
}

let focusSource: 'pointer' | 'keyboard' | 'restore' = 'pointer';

function setFocusModality(mode: 'pointer' | 'keyboard') {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.focusModality = mode;
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; matches?: (s: string) => boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.matches?.(':read-write'));
}

const KEYBOARD_NAV_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

/** Only genuine keyboard-navigation keys should reveal global focus rings. */
export function isKeyboardFocusNavKey(
  event: { key?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number },
  targetIsEditable = false,
): boolean {
  if (isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (!event.key || !KEYBOARD_NAV_KEYS.has(event.key)) return false;
  if (event.key === 'Tab') return true;
  return !targetIsEditable;
}

function hideAssociatedHintPopover(target: HTMLElement | null) {
  const hintId = target?.getAttribute('interestfor');
  if (!hintId) return;
  const popover = document.getElementById(hintId);
  if (!popover) return;
  try {
    if (popover.matches(':popover-open')) popover.hidePopover();
  } catch {
    /* ignore browsers or detached nodes without popover support */
  }
}

function suppressHint(target: HTMLElement | null) {
  if (!target) return;
  if (target.hasAttribute('interestfor') || target.classList.contains('info-hint')) {
    target.setAttribute('data-suppress-hint', '');
    hideAssociatedHintPopover(target);
  }
}

/** A sandboxed view, dialog, drawer or menu can restore focus without flashing focus rings or tooltips. */
export function restoreDismissedFocus(target: HTMLElement | null) {
  if (!target || !target.isConnected) return;
  focusSource = 'restore';
  setFocusModality('pointer');
  suppressHint(target);
  target.focus({ preventScroll: true });
  queueMicrotask(() => {
    if (target.isConnected && !target.matches(':hover')) {
      hideAssociatedHintPopover(target);
    }
  });
}

/** Track pointer vs keyboard focus so closing modals/panels never flashes stray focus rings or tooltips. */
export function trackDismissFocus() {
  const pointerTargets = new WeakSet<HTMLElement>();
  let marked: HTMLElement | null = null;
  const forcedColors = window.matchMedia('(forced-colors: active)');
  setFocusModality('pointer');

  function update(target: EventTarget | null) {
    marked?.removeAttribute('data-pointer-dismiss');
    marked = null;
    if (!(target instanceof HTMLElement)) return;
    if (focusSource === 'pointer') {
      pointerTargets.add(target);
      suppressHint(target);
    } else if (focusSource === 'keyboard') {
      pointerTargets.delete(target);
      target.removeAttribute('data-suppress-hint');
    } else {
      suppressHint(target);
      if (!target.matches(':read-write') && !forcedColors.matches) {
        marked = target;
        target.setAttribute('data-pointer-dismiss', '');
      }
    }
  }

  function findHintTrigger(popoverEl: Element): HTMLElement | null {
    if (!popoverEl.id) return null;
    const selector = `[interestfor="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(popoverEl.id) : popoverEl.id}"]`;
    return document.querySelector<HTMLElement>(selector);
  }

  function blockSuppressedHintToggle(event: Event) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('.button-hint[popover]')) return;
    const toggleEvent = event as ToggleEvent;
    if (toggleEvent.newState !== 'open') return;
    const trigger = findHintTrigger(target);
    if (!trigger) return;
    const suppressed = trigger.hasAttribute('data-suppress-hint') || trigger.hasAttribute('data-pointer-dismiss');
    if (suppressed && !trigger.matches(':hover')) {
      if (event.cancelable) event.preventDefault();
      try {
        if (target.matches(':popover-open')) target.hidePopover();
      } catch {
        /* ignore */
      }
    }
  }

  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  window.addEventListener('pointerdown', event => {
    focusSource = 'pointer';
    setFocusModality('pointer');
    // Even if a click synchronously moves focus into a menu or dialog before the
    // trigger receives focusin, remember that this trigger was activated by pointer.
    const clickedControl = event.target instanceof Element
      ? event.target.closest<HTMLElement>('button, summary, a, [role="button"], [tabindex]')
      : null;
    if (clickedControl && !clickedControl.matches(':read-write')) {
      pointerTargets.add(clickedControl);
      suppressHint(clickedControl);
    }
    // Clicking the already-focused button does not dispatch another focusin.
    if (event.target instanceof Node && document.activeElement?.contains(event.target)) update(document.activeElement);
  }, capture);
  window.addEventListener('keydown', event => {
    if (isComposingKey(event) || ['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return;
    if (event.key === 'Escape') {
      focusSource = 'restore';
      setFocusModality('pointer');
      update(document.activeElement);
      return;
    }
    if (isKeyboardFocusNavKey(event, isEditableElement(event.target))) {
      focusSource = 'keyboard';
      setFocusModality('keyboard');
      update(document.activeElement);
    } else if (event.metaKey || event.ctrlKey || event.altKey) {
      focusSource = 'restore';
      setFocusModality('pointer');
      update(document.activeElement);
    }
  }, capture);
  // Native dialogs and animated popovers can restore focus well after keydown.
  window.addEventListener('focusin', event => update(event.target), capture);
  // Returning from native OS dialogs (e.g. Finder) or another app window refocuses activeElement.
  window.addEventListener('focus', () => {
    setFocusModality('pointer');
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.matches(':hover')) {
      suppressHint(active);
    }
  }, { signal: events.signal });
  // Intercept Chromium interest-invoker popover hints triggered by restored/pointer focus.
  document.addEventListener('beforetoggle', blockSuppressedHintToggle, capture);
  document.addEventListener('toggle', blockSuppressedHintToggle, capture);
  forcedColors.addEventListener('change', () => update(document.activeElement), { signal: events.signal });
  return () => { events.abort(); update(null); };
}

/** Index among enabled controls. Empty menus deliberately have no focus target. */
export function menuFocusIndex(key: string, current: number, size: number, wrap = false): number | null {
  if (!size) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return size - 1;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  if (current < 0) return key === 'ArrowUp' ? size - 1 : 0;
  const next = current + (key === 'ArrowDown' ? 1 : -1);
  return wrap ? (next + size) % size : Math.min(size - 1, Math.max(0, next));
}
