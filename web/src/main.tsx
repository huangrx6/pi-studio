import { TitleHints } from './shared/ui/TitleHints';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppErrorBoundary } from './shared/ui/AppErrorBoundary';
import { desktopPlatform } from './shared/lib/desktop-platform';
import { getRendererLogReporter, installGlobalRendererErrorLogging } from './shared/lib/renderer-log-reporter';
import { ToastProvider } from './shared/ui/Toast';
import './styles/dsh-scrollbar.css';
import './styles/app.css';
import './shell/styles/session-view.css';

document.documentElement.dataset.platform = desktopPlatform();
installGlobalRendererErrorLogging({ sourceLabel: 'main' });

async function start() {
  try {
    const [{ App }] = await Promise.all([import('./App'), window.piApi.waitForStartup?.()]);
    ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode>
      <AppErrorBoundary surface="main">
        <ToastProvider><App /><TitleHints /></ToastProvider>
      </AppErrorBoundary>
    </React.StrictMode>);
  } catch (error) {
    getRendererLogReporter().reportError({
      level: 'error',
      event: 'renderer.startup_failed',
      msg: 'Renderer startup failed',
      error,
      meta: { surface: 'main' },
    });
    console.error('[pi-studio] renderer startup failed', error);
    document.getElementById('launch-screen')?.remove();
    const root = document.getElementById('root')!;
    root.inert = false;
    root.setAttribute('role', 'alert');
    root.textContent = '启动失败，请重新打开应用。';
  }
}

void start();
