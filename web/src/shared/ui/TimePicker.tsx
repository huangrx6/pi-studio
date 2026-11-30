/**
 * Shared 24-hour time picker matching Pi Studio's design language instead of
 * Chromium's native `<input type="time">` popup.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Clock3 } from 'lucide-react';
import { normalizePickerTime } from './date-picker.ts';
import { PopoverSurface, popoverPortalTarget } from './PopoverSurface';
import { isComposingKey } from '../lib/keyboard-navigation';
import '../styles/time-picker.css';

type TimePickerProps = {
  /** 24 小时制 HH:mm 字符串。 */
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
};

type Placement = {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight?: number;
};

const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'));
const POPOVER_WIDTH = 224;
const POPOVER_HEIGHT = 286;

function currentLocalTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function TimePicker({
  value,
  onChange,
  label,
  placeholder = '选择时间',
  disabled = false,
  className = '',
}: TimePickerProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [draft, setDraft] = useState(value);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hourColumnRef = useRef<HTMLDivElement>(null);
  const minuteColumnRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  const normalized = normalizePickerTime(value);
  const [selectedHour = '09', selectedMinute = '00'] = (normalized || '09:00').split(':');

  function closePicker(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }

  function openPicker() {
    if (disabled) return;
    setDraft(normalized || value || '09:00');
    setOpen(true);
  }

  function commit(nextHour: string, nextMinute: string) {
    const next = `${nextHour}:${nextMinute}`;
    setDraft(next);
    onChange(next);
  }

  function commitDraft(closeAfter = false) {
    const valid = normalizePickerTime(draft);
    if (valid) {
      setDraft(valid);
      onChange(valid);
      if (closeAfter) closePicker(true);
    } else if (closeAfter) {
      setDraft(normalized || '09:00');
      closePicker(true);
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(Math.max(POPOVER_WIDTH, rect.width), window.innerWidth - 16);
      const roomBelow = window.innerHeight - rect.bottom - 10;
      const roomAbove = rect.top - 10;
      const showAbove = roomBelow < POPOVER_HEIGHT && roomAbove > roomBelow;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      if (showAbove) {
        setPlacement({
          left,
          bottom: window.innerHeight - rect.top + 6,
          width,
          maxHeight: Math.max(180, Math.min(POPOVER_HEIGHT, roomAbove)),
        });
      } else {
        setPlacement({
          left,
          top: rect.bottom + 6,
          width,
          maxHeight: Math.max(180, Math.min(POPOVER_HEIGHT, roomBelow)),
        });
      }
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !placement) return;
    const scrollSelectedIntoView = (column: HTMLDivElement | null) => {
      const active = column?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      if (!column || !active) return;
      column.scrollTop = Math.max(0, active.offsetTop - column.clientHeight / 2 + active.offsetHeight / 2);
    };
    scrollSelectedIntoView(hourColumnRef.current);
    scrollSelectedIntoView(minuteColumnRef.current);
  }, [open, Boolean(placement)]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closePicker(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closePicker(true);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const portalTarget = open ? popoverPortalTarget(triggerRef.current) : null;
  const draftValid = normalizePickerTime(draft);

  return (
    <div className={`pi-time-picker ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={`pi-time-trigger ${open ? 'is-open' : ''}`.trim()}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => (open ? closePicker(true) : openPicker())}
      >
        <Clock3 className="pi-time-leading" aria-hidden="true" />
        <span className={normalized ? 'pi-time-value' : 'pi-time-placeholder'}>
          {normalized || placeholder}
        </span>
        <ChevronDown className="pi-time-chevron" aria-hidden="true" />
      </button>

      {open && placement && portalTarget && createPortal(
        <PopoverSurface
          ref={popoverRef}
          topLayer={portalTarget.matches('dialog, .settings-overlay')}
          id={popoverId}
          className="pi-time-popover"
          role="dialog"
          aria-label={label}
          style={{
            left: placement.left,
            top: placement.top,
            bottom: placement.bottom,
            width: placement.width,
            maxHeight: placement.maxHeight,
          }}
        >
          <div className="pi-time-input-row">
            <Clock3 aria-hidden="true" />
            <input
              aria-label="输入 24 小时制时间"
              title="输入 24 小时制时间，例如 09:30"
              inputMode="numeric"
              placeholder="HH:mm"
              maxLength={5}
              value={draft}
              onChange={event => {
                const raw = event.target.value;
                setDraft(raw);
                const parsed = normalizePickerTime(raw);
                if (parsed) onChange(parsed);
              }}
              onKeyDown={event => {
                if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
                event.preventDefault();
                commitDraft(true);
              }}
            />
          </div>

          <div className="pi-time-columns">
            <div className="pi-time-column-wrap">
              <span className="pi-time-column-head" aria-hidden="true">时</span>
              <div className="pi-time-column" ref={hourColumnRef} role="listbox" aria-label="小时">
                {HOURS.map(hour => {
                  const selected = hour === selectedHour;
                  return (
                    <button
                      key={hour}
                      type="button"
                      role="option"
                      className={`pi-time-option${selected ? ' is-selected' : ''}`}
                      aria-selected={selected}
                      onClick={() => commit(hour, selectedMinute)}
                    >
                      {hour}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="pi-time-column-wrap">
              <span className="pi-time-column-head" aria-hidden="true">分</span>
              <div className="pi-time-column" ref={minuteColumnRef} role="listbox" aria-label="分钟">
                {MINUTES.map(minute => {
                  const selected = minute === selectedMinute;
                  return (
                    <button
                      key={minute}
                      type="button"
                      role="option"
                      className={`pi-time-option${selected ? ' is-selected' : ''}`}
                      aria-selected={selected}
                      onClick={() => commit(selectedHour, minute)}
                    >
                      {minute}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <footer className="pi-time-footer">
            <button
              type="button"
              className="pi-time-footer-action"
              onClick={() => {
                const now = currentLocalTime();
                setDraft(now);
                onChange(now);
              }}
            >
              此刻
            </button>
            <button
              type="button"
              className="pi-time-footer-action is-primary"
              disabled={!draftValid}
              onClick={() => commitDraft(true)}
            >
              确定
            </button>
          </footer>
        </PopoverSurface>,
        portalTarget,
      )}
    </div>
  );
}
