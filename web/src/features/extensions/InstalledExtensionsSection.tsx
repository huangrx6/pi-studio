import { useReorderMotion } from '../../shared/ui/useReorderMotion';
import { createPortal } from 'react-dom';
import { useResourceFilter } from '../../shared/ui/ResourceFilter';
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ListOrdered } from 'lucide-react';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { Accordion } from '../../shared/ui/Accordion';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { ExtensionHostError, ExtensionHostItem, ExtensionUiItem } from '../../types/extension-types';
import { moveConversationExtension } from '../conversation/actions/conversation-extension-order';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import { InstalledExtensionCard } from './InstalledExtensionCard';
import '../../shared/styles/resource-list.css';
import './styles/extension-lists.css';

type ExtensionDisplayOrderProps = {
  items: ExtensionUiItem[];
  order?: string[] | null;
  saving: boolean;
  onSave: (order: string[]) => Promise<void>;
  onRetry: () => void;
};

function ExtensionDisplayOrder({ items, order, saving, onSave, onRetry }: ExtensionDisplayOrderProps) {
  const showToast = useSettingsToast();
  const reorder = useReorderMotion<HTMLOListElement>();
  async function move(extensionId: string, offset: -1 | 1) {
    if (!order || saving) return;
    try {
      reorder.record();
      await onSave(moveConversationExtension(order, items.map(item => item.extensionId), extensionId, offset));
    } catch (error) {
      reorder.cancel();
      showToast(`扩展顺序保存失败：${errorText(error)}`, 'error');
    }
  }
  return <section className="detail-body extension-display-order" aria-label="对话显示顺序">
      <p>用上下箭头调整扩展在对话中的显示顺序。更改自动保存，对所有对话生效。</p>
        {order === null ? <div className="extension-order-feedback" role="status">
          无法读取扩展顺序<button className="settings-outline" type="button" onClick={onRetry}>重试</button>
        </div> : !order ? <LoadingState variant="section">正在读取扩展顺序…</LoadingState> : (
          <ol ref={reorder.ref} className="extension-order-list" aria-label="扩展显示顺序" aria-busy={saving}>
            {items.map((item, index) => <li key={item.extensionId} className="extension-order-row">
              <small aria-hidden="true">{index + 1}</small>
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
  </section>;
}

export function InstalledExtensionsSection({ toolsHost, items, errors = [], displayOrder, publisherSettings, onOpenDetail, onBrowsePlugins }: {
  toolsHost?: HTMLDivElement | null;
  items: ExtensionHostItem[];
  errors?: ExtensionHostError[];
  displayOrder: ExtensionDisplayOrderProps;
  publisherSettings?: ReactNode;
  onOpenDetail: (item: ExtensionHostItem) => void;
  onBrowsePlugins?: () => void;
}) {
  const [orderOpen, setOrderOpen] = useState(false);
  const { visible, toolbar, noResults, active, group } = useResourceFilter(items, '扩展', [
    { label: '已安装', matches: item => item.scope !== 'builtin' },
    { label: '内置', matches: item => item.scope === 'builtin' },
    { label: '待信任', matches: item => item.scope !== 'builtin' && !item.trusted },
  ], item => [item.name, item.id, item.manifest?.description, item.manifest?.publisher]);
  const installed = visible.filter(item => item.scope !== 'builtin');
  const builtins = visible.filter(item => item.scope === 'builtin');
  const skipped = errors.filter(error => error.code === 'extension-limit');
  const diagnostics = errors.filter(error => error.code !== 'extension-limit');
  const installedIds = new Set(items.filter(item => item.scope !== 'builtin').map(item => item.id));
  for (const error of skipped) {
    if (error.id) installedIds.add(error.id);
  }
  function collection(entries: ExtensionHostItem[], className: string) {
    return <div className={`${className} resource-list`}>
      {entries.map(item => <InstalledExtensionCard key={`${item.scope}:${item.id}`} item={item} onOpenDetail={onOpenDetail} />)}
    </div>;
  }
  const builtinList = collection(builtins, 'builtin-extension-list');
  const tools = <>
    {publisherSettings}
    {displayOrder.items.length > 1 && <button type="button" className="extension-library-tool extension-order-trigger"
      aria-label="对话显示顺序" title="对话显示顺序" aria-expanded={orderOpen} onClick={() => setOrderOpen(value => !value)}>
      <ListOrdered aria-hidden="true" />
    </button>}
  </>;
  return <>
    <section className="installed-extension-section" aria-label="已安装扩展">
      {toolsHost === undefined ? (
        <header className="extension-library-heading">
          <h2>已安装扩展{installedIds.size > 0 && <> <span>{installedIds.size}</span></>}</h2>
          <div className="extension-library-actions">{tools}</div>
        </header>
      ) : toolsHost && createPortal(tools, toolsHost)}
      {orderOpen && displayOrder.items.length > 1 && (
        <DetailDialog side layout="list" icon={ListOrdered} label="对话显示顺序"
          itemKey="extension-display-order" onClose={() => setOrderOpen(false)}>
          <ExtensionDisplayOrder {...displayOrder} />
        </DetailDialog>
      )}
      {skipped.length > 0 && <aside className="extension-limit-notice" aria-label="扩展加载上限">
        <strong>已达到 {skipped[0].limit} 个扩展的加载上限，{skipped.length} 个未加载</strong>
        <ul>{skipped.map(error => <li key={error.path}>{error.name} <code>{error.id}</code></li>)}</ul>
      </aside>}
      {(installedIds.size > 0 || active) && toolbar}
      {noResults}
      {installed.length ? collection(installed, 'extension-library-items') : !active && installedIds.size === 0 && <SettingsEmptyState
        className="extension-library-empty"
        heading="h3"
        title="从插件目录或本地添加扩展"
        scene="extensions"
        actions={onBrowsePlugins && (
          <button type="button" className="settings-outline" onClick={onBrowsePlugins}>浏览插件</button>
        )}
      />}
      {builtins.length > 0 && (group === '内置' ? builtinList : (
        <Accordion
          className="extension-disclosure-card builtin-extension-section"
          key={active ? 'matches' : 'builtins'}
          summary="内置扩展"
          badge={builtins.length}
          summaryClassName="builtin-extension-summary"
          compact
          defaultOpen={active || builtins.some(item => !item.enabled)}
        >{builtinList}</Accordion>
      ))}
    </section>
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
