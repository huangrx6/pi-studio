import { createRoot } from 'react-dom/client';
import { AppErrorBoundary } from '../../shared/AppErrorBoundary';
import { SettingsToastProvider } from '../../shared/SettingsToast';
import { desktopPlatform } from '../../shared/desktop-platform';
import { installGlobalRendererErrorLogging } from '../../shared/renderer-log-reporter';
import '../../styles/dsh-scrollbar.css';
import '../../styles/app.css';
import { ToolWindow } from './ToolWindow';

document.documentElement.dataset.platform = desktopPlatform();
installGlobalRendererErrorLogging({ sourceLabel: 'tool-window' });
createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary surface="tool-window">
    <SettingsToastProvider><ToolWindow /></SettingsToastProvider>
  </AppErrorBoundary>,
);
