import { createRoot } from 'react-dom/client';
import { AppErrorBoundary } from '../../shared/ui/AppErrorBoundary';
import { SettingsToastProvider } from '../../shared/settings/SettingsToast';
import { desktopPlatform } from '../../shared/lib/desktop-platform';
import { installGlobalRendererErrorLogging } from '../../shared/lib/renderer-log-reporter';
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
