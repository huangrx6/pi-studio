import { useRef } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';
import { ConfirmShell } from '../../shared/ui/ConfirmDialog';
import './styles/extension-consent.css';

export type ExtensionConsentPayload = {
  action: 'settings' | 'install';
  grant: string;
  name: string;
  id: string;
  version: string;
  scope: 'user' | 'project';
  cwd: string;
  source: string;
  contentHash: string;
  executable: boolean;
  requiresPublisherTrust: boolean;
  publisherTrust: string;
  theme: 'light' | 'dark';
  palette?: string;
  radiusStyle?: string;
  visualStyle?: string;
};

export function ExtensionConsentDialog({
  payload,
  onRespond,
}: {
  payload: ExtensionConsentPayload;
  onRespond: (approved: boolean) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const title = `${payload.grant}「${payload.name}」？`;
  const location = payload.scope === 'project'
    ? (payload.cwd ? `项目 · ${payload.cwd}` : '项目')
    : '用户';

  return <ConfirmShell
    label={title}
    cardClassName="extension-consent-card"
    role="alertdialog"
    initialFocusRef={cancelRef}
    onCancel={() => onRespond(false)}
  >
    <>
      <header className="confirm-head">
        <span className="confirm-icon is-warning" aria-hidden="true"><ShieldAlert /></span>
        <div className="confirm-heading">
          <h2>{title}</h2>
        </div>
        <button
          type="button"
          className="confirm-close"
          aria-label="关闭确认"
          onClick={() => onRespond(false)}
        >
          <X />
        </button>
      </header>

      <div className="confirm-body extension-consent-body">
        {payload.executable && (
          <div className="extension-consent-notice" role="note">
            <AlertTriangle aria-hidden="true" />
            <p>此扩展会在 Electron 主进程运行，可访问当前用户有权限访问的本机资源。</p>
          </div>
        )}

        <dl className="extension-consent-facts">
          <div>
            <dt>扩展</dt>
            <dd><code>{payload.id} @ {payload.version}</code></dd>
          </div>
          <div>
            <dt>安装范围</dt>
            <dd>{location}</dd>
          </div>
          <div>
            <dt>来源</dt>
            <dd><code>{payload.source}</code></dd>
          </div>
          <div>
            <dt>内容摘要</dt>
            <dd><code>{payload.contentHash}</code></dd>
          </div>
          {payload.requiresPublisherTrust && payload.publisherTrust && (
            <div>
              <dt>发布者公钥</dt>
              <dd><code>{payload.publisherTrust}</code></dd>
            </div>
          )}
        </dl>
      </div>

      <footer className="confirm-actions">
        <button
          ref={cancelRef}
          type="button"
          className="confirm-cancel"
          onClick={() => onRespond(false)}
        >
          取消
        </button>
        <button
          type="button"
          className="confirm-accept"
          onClick={() => onRespond(true)}
        >
          {payload.grant}
        </button>
      </footer>
    </>
  </ConfirmShell>;
}
