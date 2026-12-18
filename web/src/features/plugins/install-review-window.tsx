import { TitleHints } from '../../shared/ui/TitleHints';
import '../../styles/app.css';
import { createRoot } from 'react-dom/client';
import { PluginInstallReview } from './PluginDetails';
import { applyModalAppearance, useModalWindowReady, type ModalWindowAppearance } from '../../shared/lib/modal-window';
import type { PluginInstallPreview } from '../../types/global';
import './styles/plugin-workspace.css';
import './styles/plugin-settings.css';

type PluginReviewPayload = ModalWindowAppearance & {
  preview: Omit<PluginInstallPreview, 'token'>;
  execution: { id: string; name: string; version: string; contentHash: string };
};

declare global {
  interface Window {
    pluginReviewApi: {
      read(): Promise<PluginReviewPayload>;
      ready(): Promise<void>;
      respond(approved: boolean): Promise<void>;
    };
  }
}

const api = window.pluginReviewApi;
let settled = false;
const respond = (approved: boolean) => {
  if (settled) return;
  settled = true;
  void api.respond(approved).catch(() => {});
};

function PluginReviewWindowApp({ payload }: { payload: PluginReviewPayload }) {
  useModalWindowReady(api.ready);
  return <PluginInstallReview
    preview={payload.preview}
    execution={payload.execution}
    busy={false}
    error=""
    onClose={() => respond(false)}
    onRequestClose={() => respond(false)}
    onSubmit={() => respond(true)}
  />;
}

void api.read().then(payload => {
  applyModalAppearance(payload);
  createRoot(document.getElementById('root')!).render(<><PluginReviewWindowApp payload={payload} /><TitleHints /></>);
}).catch(() => respond(false));
