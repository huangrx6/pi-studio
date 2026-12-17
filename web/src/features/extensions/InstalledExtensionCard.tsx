import { Settings2 } from 'lucide-react';
import { pluginOwnershipSourceLine } from '../../shared/lib/plugin-ownership.ts';
import type { ExtensionHostItem } from '../../types/extension-types';
import { ExtensionStatusIcon } from './ExtensionStatusIcon';
import { configurablePanels } from './extension-placement';
import { extensionScopeLabel, extensionStateLabel, extensionStateTone } from './extension-presentation';

function extensionCapabilitySummary(item: ExtensionHostItem): string {
  const contributes = item.manifest?.contributes;
  if (!contributes) return '基础扩展';
  const parts: string[] = [];
  if (contributes.tools?.length) parts.push(`${contributes.tools.length} 工具`);
  if (contributes.panels?.length) parts.push(`${contributes.panels.length} 面板`);
  if (contributes.commands?.length) parts.push(`${contributes.commands.length} 命令`);
  return parts.length ? parts.slice(0, 2).join(' · ') : '能力模块';
}

export function InstalledExtensionCard({ item, onOpenDetail }: {
  item: ExtensionHostItem;
  onOpenDetail: (item: ExtensionHostItem) => void;
}) {
  const isBuiltin = item.scope === 'builtin';
  const panels = configurablePanels(item);
  const mark = panels.find(panel => (panel.slot === 'tool.view' || panel.slot === 'status.detail')) ?? panels[0];
  const source = isBuiltin
    ? 'Weave 内置'
    : pluginOwnershipSourceLine(item) || item.installation?.publisher || item.manifest?.publisher || item.manifest?.author || '本地安装';
  const scopeLabel = extensionScopeLabel(item.scope);
  const state = extensionStateLabel(item);
  const stateTone = item.enabled ? extensionStateTone(item) : 'off';
  const capabilities = extensionCapabilitySummary(item);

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
          <span className="resource-state" data-tone={stateTone} title={item.blockedReason || state}>{state}</span>
        </span>
        <span className="resource-description" title={item.manifest?.description}>
          {item.manifest?.description || source}
        </span>
        <span className="extension-card-foot">
          <span className="resource-info" title={source}>{isBuiltin ? source : scopeLabel} · {capabilities}</span>
          <span className="extension-card-manage"><Settings2 aria-hidden="true" />设置</span>
        </span>
      </button>
    </article>
  );
}
