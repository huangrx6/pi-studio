import { createRoot } from 'react-dom/client';
import { ExtensionConsentDialog, type ExtensionConsentPayload } from './ExtensionConsentDialog';
import '../../styles/app.css';

declare global {
  interface Window {
    extensionConsentApi: {
      read(): Promise<ExtensionConsentPayload>;
      respond(approved: boolean): Promise<void>;
    };
  }
}

const api = window.extensionConsentApi;
let settled = false;
const respond = (approved: boolean) => {
  if (settled) return;
  settled = true;
  void api.respond(approved).catch(() => {});
};

void api.read().then(payload => {
  document.documentElement.dataset.theme = payload.theme;
  if (payload.palette) {
    document.documentElement.dataset.palette = payload.palette;
  }
  createRoot(document.getElementById('root')!).render(
    <ExtensionConsentDialog payload={payload} onRespond={respond} />,
  );
}).catch(() => respond(false));
