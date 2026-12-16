import { useCallback, useId, useMemo, useSyncExternalStore } from 'react';
import { Renderer, type ActionEvent } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import { openuiChatLibrary, openuiLibrary } from '@openuidev/react-ui/genui-lib';
import '@openuidev/react-ui/index.css';
import type { ReadingProps } from './OpenUIReading';
import './styles/board-openui.css';

const themeMode = () => document.documentElement.dataset.theme === 'dark';
const subscribeTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
};

const STACK_ROOT_RE = /^\s*root\s*=\s*Stack\s*\(/m;

function resolveLibrary(response: string) {
  return STACK_ROOT_RE.test(response) ? openuiLibrary : openuiChatLibrary;
}

export function BoardOpenUI({ scene, preview, streaming, onCardAction, onOpenFile }: ReadingProps) {
  const id = useId();
  const dark = useSyncExternalStore(subscribeTheme, themeMode, () => false);
  const library = useMemo(() => resolveLibrary(scene.response), [scene.response]);

  const handleAction = useCallback((event: ActionEvent) => {
    if (event.type === 'open_url') {
      const url = typeof event.params?.url === 'string' ? event.params.url.trim() : '';
      if (!url) return;
      if (/^https?:\/\//i.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else if (onOpenFile) {
        onOpenFile(url);
      }
      return;
    }
    const prompt = String(
      event.humanFriendlyMessage
      || (typeof event.params?.message === 'string' ? event.params.message : '')
      || (typeof event.params?.prompt === 'string' ? event.params.prompt : '')
      || (typeof event.params?.label === 'string' ? event.params.label : ''),
    ).trim();
    if (!prompt || !onCardAction) return;
    onCardAction({ action: 'branch', label: prompt, prompt });
  }, [onCardAction, onOpenFile]);

  return (
    <div
      className="studio-openui"
      id={id}
      data-preview={preview || undefined}
      aria-busy={Boolean(streaming)}
    >
      <ThemeProvider mode={dark ? 'dark' : 'light'}>
        <Renderer
          response={scene.response}
          library={library}
          isStreaming={Boolean(streaming)}
          onAction={handleAction}
        />
      </ThemeProvider>
    </div>
  );
}

export default BoardOpenUI;
