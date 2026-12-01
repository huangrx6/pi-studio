import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import '../styles/attachment-strip.css';

export function AttachmentStrip({
  className = '',
  children,
  ...rest
}: {
  className?: string;
  children: ReactNode;
} & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const limit = strip.scrollWidth - strip.clientWidth;
      if (limit <= 1) return;
      if (event.deltaY < 0 ? strip.scrollLeft <= 0 : strip.scrollLeft >= limit - 1) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      event.preventDefault();
      strip.scrollBy({ left: event.deltaY * unit, behavior: 'instant' });
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div
      ref={ref}
      className={`attachment-strip${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {children}
    </div>
  );
}
