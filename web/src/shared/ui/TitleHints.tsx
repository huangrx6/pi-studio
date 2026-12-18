import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HintText } from './HintText';

type Hint = { anchor: HTMLElement; text: string };

// Measure only the hovered row, including when the pointer is on its icon.
function hintText(anchor: HTMLElement, title: string) {
  if (!anchor.hasAttribute('data-overflow-hint')) return title;
  const label = anchor.querySelector<HTMLElement>('[data-hint-text]');
  if (!label || label.scrollWidth <= label.clientWidth) return title;
  const full = label.textContent?.trim() ?? '';
  if (!title || full.includes(title)) return full;
  return title.includes(full) ? title : `${full}\n${title}`;
}

function TitleHint({ anchor, text }: Hint) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current!;
    if (!anchor.isConnected) return;
    tip.showPopover();
    function place() {
      // Resource headings use a stretched ::after hit area covering the whole card.
      const card = anchor.matches('.resource-open') && anchor.closest('.resource-item');
      const box = (card || anchor).getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const gap = 8;
      const left = box.left + (box.width - width) / 2;
      const below = box.bottom + gap;
      const above = box.top - height - gap;
      const top = below + height + gap <= innerHeight || innerHeight - box.bottom > box.top ? below : above;
      tip.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + 'px';
      tip.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px';
    }
    place();
    // A lazily loaded Markdown preview may change size after first paint.
    const observer = new ResizeObserver(place);
    observer.observe(tip);
    return () => { observer.disconnect(); tip.hidePopover(); };
  }, [anchor, text]);

  return createPortal(
    <div ref={ref} {...{ popover: 'manual' }} role="tooltip" className="title-hint hint-surface">
      <HintText text={text} literal={anchor.hasAttribute('data-overflow-hint')} />
    </div>,
    anchor.closest('dialog') ?? document.body,
  );
}

/** Empty titles suppress inherited browser tips. Watch only the current trigger
 * so React can update or remove its title without a stale value being restored. */
function maskNativeTitle(node: HTMLElement, onChange: (text: string) => void) {
  let text = node.title;
  let cleared = false;
  const aria = node.matches('button, a, [role="button"]') && !node.textContent?.trim()
    && !node.matches('[aria-label], [aria-labelledby]') ? 'aria-label' : 'aria-description';
  const describe = !node.hasAttribute(aria) && !node.hasAttribute('aria-describedby')
    && node.getAttribute('aria-label') !== text;
  const observer = new MutationObserver(() => {
    const next = node.title;
    if (next) mask(next);
    else cleared = true;
    onChange(next);
  });
  function mask(value: string) {
    text = value;
    node.title = '';
    observer.takeRecords();
    if (describe) node.setAttribute(aria, text);
  }
  observer.observe(node, { attributeFilter: ['title'] });
  mask(text);
  return () => {
    const changed = observer.takeRecords().length > 0;
    observer.disconnect();
    if (!changed && !cleared && node.getAttribute('title') === '') node.title = text;
    if (describe && node.getAttribute(aria) === text) node.removeAttribute(aria);
  };
}

/** Delegate native title hints, including dynamically mounted controls and React portals. */
export function TitleHints() {
  const [hint, setHint] = useState<Hint | null>(null);
  useEffect(() => {
    const events = new AbortController();
    const capture = { capture: true, signal: events.signal };
    let active: HTMLElement | null = null;
    let timer: number | undefined;
    let hideTimer: number | undefined;
    let restore: (() => void) | undefined;

    function dismiss() {
      window.clearTimeout(timer);
      window.clearTimeout(hideTimer);
      setHint(null);
    }

    function leave(allowTransfer = false) {
      if (!active) return;
      window.clearTimeout(timer);
      // Let the pointer cross the small gap to scroll a long preview.
      if (allowTransfer && document.querySelector('.title-hint[data-scrollable]')) {
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => setHint(null), 220);
      } else {
        dismiss();
      }
      restore?.();
      restore = undefined;
      active = null;
    }

    function inPreview(target: EventTarget | null) {
      return target instanceof Element && target.closest('.title-hint');
    }

    function trigger(target: EventTarget | null) {
      if (!(target instanceof Element)) return null;
      const node = target.closest('[title], [data-overflow-hint], .hint-trigger');
      return node instanceof HTMLElement && !node.matches('.hint-trigger, iframe, option') ? node : null;
    }

    window.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      if (inPreview(event.target)) {
        window.clearTimeout(hideTimer);
        return;
      }
      const anchor = trigger(event.target);
      if (active === anchor) return;
      leave();
      if (!anchor || anchor.closest('.monaco-editor')) return;
      let text = hintText(anchor, anchor.title);
      if (!text.trim()) return;
      active = anchor;
      const unmask = anchor.title ? maskNativeTitle(anchor, value => {
        text = hintText(anchor, value);
        if (!text) return leave();
        setHint(current => current?.anchor === anchor ? { anchor, text } : current);
      }) : undefined;
      const size = new ResizeObserver(() => {
        if (!anchor.isConnected || !anchor.getClientRects().length) leave();
      });
      size.observe(anchor);
      restore = () => {
        size.disconnect();
        unmask?.();
      };
      timer = window.setTimeout(() => {
        if (anchor.isConnected && anchor.matches(':hover') && !anchor.matches('[aria-haspopup][aria-expanded="true"]')) {
          setHint({ anchor, text });
        }
      }, 420);
    }, capture);
    window.addEventListener('pointerout', event => {
      if (inPreview(event.target)) {
        if (!inPreview(event.relatedTarget)) dismiss();
      } else if (active && trigger(event.relatedTarget) !== active) {
        leave(true);
      }
    }, capture);
    function dismissOutside(event: Event) {
      if (!inPreview(event.target)) dismiss();
    }
    window.addEventListener('pointerdown', dismissOutside, capture);
    window.addEventListener('keydown', dismiss, capture);
    window.addEventListener('scroll', dismissOutside, capture);
    window.addEventListener('resize', dismiss, capture);
    function reset() { leave(); dismiss(); }
    window.addEventListener('blur', reset, { signal: events.signal });
    return () => { events.abort(); reset(); };
  }, []);

  return hint && <TitleHint {...hint} />;
}
