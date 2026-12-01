import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ListOrdered, Plus, X } from 'lucide-react';
import { Accordion } from '../../shared/ui/Accordion';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { ExtensionEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ExtensionHostError, ExtensionHostItem, ExtensionUiItem } from '../../types/extension-types';
import { moveConversationExtension } from '../conversation/actions/conversation-extension-order';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import { InstalledExtensionCard } from './InstalledExtensionCard';
import './styles/extension-lists.css';

type ExtensionDisplayOrderProps = {
  items: ExtensionUiItem[];
  order?: string[] | null;
  saving: boolean;
  onSave: (order: string[]) => Promise<void>;
  onRetry: () => void;
};

function ExtensionDisplayOrder({ items, order, saving, onSave, onRetry }: ExtensionDisplayOrderProps) {
  const [open, setOpen] = useState(false);
  const showToast = useSettingsToast();
  async function move(extensionId: string, offset: -1 | 1) {
    if (!order || saving) return;
    try {
      await onSave(moveConversationExtension(order, items.map(item => item.extensionId), extensionId, offset));
    } catch (error) {
      showToast(`扩展顺序保存失败：${errorText(error)}`, 'error');
    }
  }
  return <>
    <button type="button" className="extension-library-tool" aria-haspopup="dialog"
      onClick={() => setOpen(true)}><ListOrdered aria-hidden="true" />对话显示顺序</button>
    {open && <DetailDialog className="extension-display-order" onClose={() => setOpen(false)}>{close => <>
      <header className="detail-header">
        <div className="detail-heading"><div><h2>对话显示顺序</h2><p>扩展摘要按此顺序显示，适用于所有对话。</p></div></div>
        <button className="icon-button" type="button" aria-label="关闭对话显示顺序" onClick={close}><X /></button>
      </header>
      <div className="detail-body">
        {order === null ? <div className="extension-order-feedback" role="status">
          无法读取扩展顺序<button className="settings-outline" type="button" onClick={onRetry}>重试</button>
        </div> : !order ? <LoadingState variant="section">正在读取扩展顺序…</LoadingState> : (
          <ol className="extension-order-list" aria-label="扩展显示顺序" aria-busy={saving}>
            {items.map((item, index) => <li key={item.extensionId} className="extension-order-row">
              <ExtensionStatusIcon item={item} /><span>{item.extensionName}</span>
              <div className="extension-order-actions">
                <button type="button" className="icon-button" aria-label={`上移 ${item.extensionName}`} title="上移"
                  disabled={saving || index === 0} onClick={() => void move(item.extensionId, -1)}><ArrowUp aria-hidden="true" /></button>
                <button type="button" className="icon-button" aria-label={`下移 ${item.extensionName}`} title="下移"
                  disabled={saving || index === items.length - 1} onClick={() => void move(item.extensionId, 1)}><ArrowDown aria-hidden="true" /></button>
              </div>
            </li>)}
          </ol>
        )}
      </div>
    </>}</DetailDialog>}
  </>;
}

export function InstalledExtensionsSection({ items, errors = [], displayOrder, publisherSettings, onOpenDetail, onInstall, installDisabled = false, onBrowsePlugins }: {
  items: ExtensionHostItem[];
  errors?: ExtensionHostError[];
  displayOrder: ExtensionDisplayOrderProps;
  publisherSettings?: ReactNode;
  onOpenDetail: (item: ExtensionHostItem) => void;
  onInstall?: () => void;
  installDisabled?: boolean;
  onBrowsePlugins?: () => void;
}) {
  const installed = items.filter(item => item.scope !== 'builtin');
  const builtins = items.filter(item => item.scope === 'builtin');
  const skipped = errors.filter(error => error.code === 'extension-limit');
  const diagnostics = errors.filter(error => error.code !== 'extension-limit');
  const installedIds = new Set(installed.map(item => item.id));
  for (const error of skipped) {
    if (error.id) installedIds.add(error.id);
  }
  function collection(entries: ExtensionHostItem[]) {
    return <div className="extension-library-items">
      {entries.map(item => <InstalledExtensionCard key={`${item.scope}:${item.id}`} item={item} onOpenDetail={onOpenDetail} />)}
    </div>;
  }
  return <>
    <section className="installed-extension-section" aria-label="已安装扩展">
      <header className="extension-library-heading">
        <h2>已安装扩展 <span>{installedIds.size}</span></h2>
        <div className="extension-library-actions">
          {publisherSettings}
          {displayOrder.items.length > 1 && <ExtensionDisplayOrder {...displayOrder} />}
        </div>
      </header>
      {skipped.length > 0 && <aside className="extension-limit-notice" aria-label="扩展加载上限">
        <strong>已达到 {skipped[0].limit} 个扩展的加载上限，{skipped.length} 个未加载</strong>
        <ul>{skipped.map(error => <li key={error.path}>{error.name} <code>{error.id}</code></li>)}</ul>
      </aside>}
      {installed.length ? collection(installed) : installedIds.size === 0 && <SettingsEmptyState
        className="extension-library-empty"
        heading="h3"
        title="还没有安装扩展"
        description="从本地目录、扩展包或插件市场安装界面与能力模块。"
        visual={<ExtensionEmptyVisual />}
        actions={(onInstall || onBrowsePlugins) && <>
          {onInstall && <button type="button" className="settings-save" disabled={installDisabled} onClick={onInstall}><Plus aria-hidden="true" />安装扩展</button>}
          {onBrowsePlugins && <button type="button" className="settings-outline" onClick={onBrowsePlugins}>浏览插件</button>}
        </>}
      />}
    </section>
    {builtins.length > 0 && <Accordion
      className="extension-disclosure-card builtin-extension-section"
      summary="内置扩展"
      badge={builtins.length}
      description="Pi Studio 内置提供的能力扩展，可查看提供的工具并单独启停"
      summaryClassName="builtin-extension-summary"
      compact
      defaultOpen={builtins.some(item => !item.enabled)}
    >{collection(builtins)}</Accordion>}
    {diagnostics.length > 0 && <div className="settings-error-list" role="group" aria-label="扩展诊断">
      {diagnostics.map(error => {
        const extension = items.find(item => item.id === error.id || item.source === error.path);
        return <Accordion
          key={`${error.path}:${error.message}`}
          className="settings-error-item"
          compact
          summary={<>
            <i className="settings-error-dot" aria-hidden="true" />
            <strong>{extension?.name || error.id || '扩展'}</strong>
            <span>{error.message}</span>
          </>}
        >
          <code>{error.path}</code>
        </Accordion>;
      })}
    </div>}
  </>;
}
