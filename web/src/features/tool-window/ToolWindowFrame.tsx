import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { WindowBrand } from '../../shared/ui/WindowBrand';

type ToolWindowFrameProps = {
  detached: boolean;
  visible: boolean;
  closing?: string;
  bare?: boolean;
  titlebar?: boolean;
  titlebarActions?: ReactNode;
  children: ReactNode;
};

export function ToolWindowFrame({ detached, visible, closing, bare, titlebar, titlebarActions, children }: ToolWindowFrameProps) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!closing || detached) return;
    // Wait for the actual transition, including shortened reversals. Reduced
    // motion produces no transition, so the native view can leave immediately.
    const fade = frame.current?.getAnimations().find(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === 'opacity');
    let cancelled = false;
    const finish = () => {
      if (!cancelled) void window.toolWindowApi.finishHide(closing).catch(() => {});
    };
    if (fade) void fade.finished.then(finish, finish);
    else finish();
    return () => { cancelled = true; };
  }, [closing, detached]);

  return <div ref={frame} className="tool-window-frame" data-detached={detached || undefined} data-bare={bare || undefined}
    data-open={visible && !closing || undefined}>
    {titlebar && <header className="spatial-header">
      <div className="spatial-header-left"><WindowBrand /></div>
      {titlebarActions && <div className="spatial-header-right">{titlebarActions}</div>}
    </header>}
    <main className="tool-window" aria-label="工具面板">{children}</main>
  </div>;
}
