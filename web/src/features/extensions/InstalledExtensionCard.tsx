import { ChevronRight, Settings2 } from 'lucide-react';
import { pluginOwnershipSourceLine } from '../../shared/lib/plugin-ownership.ts';
import type { ExtensionHostItem } from '../../types/extension-types';
import { ExtensionIdentityIcon } from './ExtensionIdentityIcon';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import { configurablePanels } from './extension-placement';
import { extensionScopeLabel, extensionStateLabel, extensionStateTone } from './extension-presentation';

function extensionCapabilitySummary(item: ExtensionHostItem): string {
  const contributes = item.manifest?.contributes;
  if (!contributes) return '';
  const parts: string[] = [];
  if (contributes.tools?.length) parts.push(`${contributes.tools.length} 工具`);
  if (contributes.panels?.length) parts.push(`${contributes.panels.length} 面板`);
  if (contributes.commands?.length) parts.push(`${contributes.commands.length} 命令`);
  return parts.slice(0, 2).join(' · ');
}

export function InstalledExtensionCard({ item, onOpenDetail }: {
  item: ExtensionHostItem;
  onOpenDetail: (item: ExtensionHostItem) => void;
}) {
  const state = extensionStateLabel(item);
  const stateTone = item.enabled ? extensionStateTone(item) : 'off';
  const capabilities = extensionCapabilitySummary(item);
  const status = <span className="resource-state" data-tone={stateTone} title={item.blockedReason || state}>{state}</span>;
  if (item.scope === 'builtin') {
    const description = item.manifest?.description;
    return (
      <article className="builtin-extension-row resource-item" aria-label={item.name}>
        <button type="button" className="resource-row resource-open" aria-label={`打开 ${item.name} 设置`}
          aria-haspopup="dialog" onClick={() => onOpenDetail(item)}>
          <span className="resource-mark" aria-hidden="true"><ExtensionIdentityIcon item={item} /></span>
          <span className="builtin-extension-copy">
            <span className="resource-heading">
              <strong className="resource-name" title={item.name}>{item.name}</strong>
              {capabilities && <small>{capabilities}</small>}
            </span>
            {description && <span className="resource-description" title={description}>{description}</span>}
          </span>
          {status}
          <ChevronRight className="builtin-extension-arrow" aria-hidden="true" />
        </button>
      </article>
    );
  }

  const panels = configurablePanels(item);
  const mark = panels.find(panel => (panel.slot === 'tool.view' || panel.slot === 'status.detail')) ?? panels[0];
  const source = pluginOwnershipSourceLine(item) || item.installation?.publisher || item.manifest?.publisher || item.manifest?.author || '本地安装';
  const scopeLabel = extensionScopeLabel(item.scope);
  return (
    <article
      className="installed-extension-card resource-item"
      data-scope={item.scope}
      data-tone={stateTone}
      aria-label={item.name}
    >
      <button
        type="button"
        className="extension-card-open resource-row resource-open"
        aria-label={`打开 ${item.name} 设置`}
        aria-haspopup="dialog"
        onClick={() => onOpenDetail(item)}
      >
        <span className="resource-heading">
          <span className="resource-mark" aria-hidden="true">
            <ExtensionStatusIcon item={{
              ...(mark ?? { id: item.id, icon: 'layers', color: 'neutral' }),
              iconDataUrl: item.iconDataUrl,
            }} />
          </span>
          <strong className="resource-name" title={item.name}>{item.name}</strong>
          <small>v{item.version}</small>
          {status}
        </span>
        <span className="resource-description" title={item.manifest?.description}>
          {item.manifest?.description || source}
        </span>
        <span className="extension-card-foot">
          <span className="resource-info" title={source}>{scopeLabel} · {capabilities || (item.manifest?.contributes ? '能力模块' : '基础扩展')}</span>
          <span className="extension-card-manage"><Settings2 aria-hidden="true" />设置</span>
        </span>
      </button>
    </article>
  );
}
