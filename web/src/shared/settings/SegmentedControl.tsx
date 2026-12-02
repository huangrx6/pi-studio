import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../styles/settings-segments.css';

export type SegmentedOption<T extends string> = {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
  readonly title?: string;
};

type ThumbRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 分段切换控件：基于实际按钮几何位置驱动平滑滑动指示器，支持不等宽选项，
 * 在无布局环境（如 jsdom）下自动回退到纯 CSS 选中背景。
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className = '',
}: {
  label: string;
  value: T | null;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<ThumbRect | null>(null);
  const [animated, setAnimated] = useState(false);

  const selectedIndex = value === null ? -1 : options.findIndex((item) => item.value === value);

  const measure = useCallback(() => {
    const group = groupRef.current;
    const active = selectedIndex >= 0 ? buttonRefs.current[selectedIndex] : null;
    if (!group || !active) {
      setThumb(null);
      return;
    }
    const width = active.offsetWidth;
    const height = active.offsetHeight;
    if (width <= 0 || height <= 0) {
      setThumb(null);
      return;
    }
    const next: ThumbRect = {
      x: active.offsetLeft,
      y: active.offsetTop,
      width,
      height,
    };
    setThumb((prev) => (
      prev && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height
        ? prev
        : next
    ));
  }, [selectedIndex]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options]);

  useEffect(() => {
    if (!thumb) {
      setAnimated(false);
      return;
    }
    if (animated) return;
    const frame = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(frame);
  }, [thumb, animated]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(group);
    return () => observer.disconnect();
  }, [measure]);

  const classes = [
    'settings-segments',
    thumb ? 'is-sliding' : '',
    animated ? 'is-animated' : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <div ref={groupRef} className={classes} role="group" aria-label={label}>
      {thumb && (
        <span
          className="settings-segments-thumb"
          aria-hidden="true"
          style={{
            transform: `translate3d(${thumb.x}px, ${thumb.y}px, 0)`,
            width: `${thumb.width}px`,
            height: `${thumb.height}px`,
          }}
        />
      )}
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(el) => { buttonRefs.current[index] = el; }}
          type="button"
          disabled={disabled || option.disabled}
          title={option.title}
          aria-pressed={value === option.value}
          onClick={() => {
            if (value !== option.value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
