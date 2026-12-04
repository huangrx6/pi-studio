import { createRoot } from 'react-dom/client';
import { PluginInstallReview } from './PluginDetails';
import type { PluginInstallPreview } from '../../types/global';
import '../../styles/app.css';
import './styles/plugin-workspace.css';
import './styles/plugin-settings.css';

declare global {
  interface Window {
    pluginReviewApi: {
      read(): Promise<{
        preview: Omit<PluginInstallPreview, 'token'>;
        execution: { id: string; name: string; version: string; contentHash: string };
        theme: 'light' | 'dark';
      }>;
      respond(approved: boolean): Promise<void>;
    };
  }
}

const api = window.pluginReviewApi;
const respond = (approved: boolean) => { void api.respond(approved).catch(() => {}); };
void api.read().then(({ preview, execution, theme }) => {
  document.documentElement.dataset.theme = theme;
  createRoot(document.getElementById('root')!).render(<PluginInstallReview
    preview={preview}
    execution={execution}
    busy={false}
    error=""
    onClose={() => respond(false)}
    onSubmit={dismiss => { void dismiss(() => respond(true)); }}
  />);
}).catch(() => respond(false));
