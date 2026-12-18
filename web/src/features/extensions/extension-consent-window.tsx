import { TitleHints } from '../../shared/ui/TitleHints';
import '../../styles/app.css';
import { createRoot } from 'react-dom/client';
import { ExtensionConsentDialog, type ExtensionConsentPayload } from './ExtensionConsentDialog';
import { applyModalAppearance, useModalWindowReady } from '../../shared/lib/modal-window';

declare global {
  interface Window {
    extensionConsentApi: {
      read(): Promise<ExtensionConsentPayload>;
      ready(): Promise<void>;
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

function ExtensionConsentWindowApp({ payload }: { payload: ExtensionConsentPayload }) {
  useModalWindowReady(api.ready);
  return <ExtensionConsentDialog payload={payload} onRespond={respond} />;
}

void api.read().then(payload => {
  applyModalAppearance(payload);
  createRoot(document.getElementById('root')!).render(<><ExtensionConsentWindowApp payload={payload} /><TitleHints /></>);
}).catch(() => respond(false));
