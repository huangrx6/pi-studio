import { useEffect, useRef, useState } from 'react';
import { getActivePreferences, type WelcomeBackdropStyle } from '../lib/preferences';
import { ShaderArt } from './ShaderArt';
import '../styles/welcome-backdrop.css';

type WelcomeBackdropProps = {
  variant?: 'conversation' | 'temporary';
  /** Explicit style for live settings previews; defaults to active appearance preference. */
  styleOverride?: WelcomeBackdropStyle;
  /** Preview mode keeps a self-contained compact height inside Settings. */
  preview?: boolean;
};

function readBackdropStyle(): WelcomeBackdropStyle {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.welcomeBackdrop;
    if (attr === 'shader' || attr === 'spotlight' || attr === 'aurora' || attr === 'minimal') {
      return attr;
    }
  }
  return getActivePreferences().welcomeBackdrop;
}

/** Reactive atmospheric backdrop shared by New Chat, Temporary Chat, and General Settings previews. */
export function WelcomeBackdrop({
  variant = 'conversation',
  styleOverride,
  preview = false,
}: WelcomeBackdropProps) {
  const [storedStyle, setStoredStyle] = useState<WelcomeBackdropStyle>(readBackdropStyle);
  const hostRef = useRef<HTMLDivElement>(null);
  const [pointerHost, setPointerHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (styleOverride !== undefined) return;
    setStoredStyle(readBackdropStyle());
    const observer = new MutationObserver(() => setStoredStyle(readBackdropStyle()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-welcome-backdrop'],
    });
    return () => observer.disconnect();
  }, [styleOverride]);

  const activeStyle = styleOverride ?? storedStyle;

  useEffect(() => {
    const el = hostRef.current;
    const parent = el?.parentElement ?? null;
    setPointerHost(parent);
    if (activeStyle !== 'spotlight' || !parent || !el) return;

    const onMove = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((event.clientX - rect.left) / rect.width) * 100;
      const y = ((event.clientY - rect.top) / rect.height) * 100;
      el.style.setProperty('--spot-x', `${x.toFixed(2)}%`);
      el.style.setProperty('--spot-y', `${y.toFixed(2)}%`);
      el.style.setProperty('--spot-active', '1');
    };
    const onLeave = () => {
      el.style.setProperty('--spot-active', '0');
    };
    parent.addEventListener('pointermove', onMove);
    parent.addEventListener('pointerleave', onLeave);
    return () => {
      parent.removeEventListener('pointermove', onMove);
      parent.removeEventListener('pointerleave', onLeave);
    };
  }, [activeStyle]);

  if (activeStyle === 'minimal') return null;

  const isTemp = variant === 'temporary';

  return (
    <div
      ref={hostRef}
      className={`welcome-backdrop is-${activeStyle} is-${variant}${preview ? ' is-preview' : ''}`}
      aria-hidden="true"
    >
      {activeStyle === 'shader' && (
        <>
          <ShaderArt
            className="welcome-backdrop-shader"
            pointerTarget={pointerHost}
            speed={preview ? 1.8 : isTemp ? 1.15 : 1.45}
            intensity={isTemp ? 0.36 : 0.48}
            scale={isTemp ? 1.45 : 1.25}
            interactive
            colors={
              isTemp
                ? { base: 'var(--bg)', accent: 'var(--text-2)', ink: 'var(--accent)' }
                : { base: 'var(--bg)', accent: 'var(--accent)', ink: 'var(--text)' }
            }
          />
          <span className="welcome-backdrop-vignette" />
        </>
      )}

      {activeStyle === 'spotlight' && (
        <>
          <span className="welcome-spotlight-grid" />
          <span className="welcome-spotlight-beam" />
          <span className="welcome-spotlight-ambient" />
        </>
      )}

      {activeStyle === 'aurora' && (
        <div className="welcome-aurora-stage">
          <span className="welcome-aurora-orb is-primary" />
          <span className="welcome-aurora-orb is-secondary" />
          <span className="welcome-aurora-orb is-tertiary" />
          <span className="welcome-backdrop-vignette" />
        </div>
      )}
    </div>
  );
}
