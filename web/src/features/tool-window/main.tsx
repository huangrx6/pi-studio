import { TitleHints } from '../../shared/ui/TitleHints';
import { createRoot } from 'react-dom/client';
import { AppErrorBoundary } from '../../shared/ui/AppErrorBoundary';
import { ToastProvider } from '../../shared/ui/Toast';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { installGlobalRendererErrorLogging } from '../../shared/lib/renderer-log-reporter';
import '../../styles/dsh-scrollbar.css';
import '../../styles/app.css';
import { ToolWindow } from './ToolWindow';

document.documentElement.dataset.platform = desktopPlatform();
installGlobalRendererErrorLogging({ sourceLabel: 'tool-window' });
createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary surface="tool-window">
    <ToastProvider><ToolWindow /><TitleHints /></ToastProvider>
  </AppErrorBoundary>,
);
