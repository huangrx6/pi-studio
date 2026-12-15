import { useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { ModelOption, ModelSelection, ThinkingLevel } from '../../types/model-types';
import { ProviderQuotaCompactSection, ProviderQuotaPanel, ProviderQuotaGroupBadge, type QuotaProviderItem } from './ProviderQuotaView';
import { ThinkingIntensitySlider } from './ThinkingIntensitySlider';
import './styles/model-picker.css';

export function quotaForSelection(selection: ModelSelection, providers: QuotaProviderItem[]) {
  const provider = selection.modelRef.split('/')[0];
  return providers.find(item => item.id === provider)
    ?? (selection.quotaProvider?.id === provider ? selection.quotaProvider : undefined);
}

export function ModelOptionList({ options, selectedId, onSelectModel, saving = false, providers }: {
  options: ModelOption[];
  selectedId: string;
  onSelectModel: (id: string) => void;
  saving?: boolean;
  providers: QuotaProviderItem[];
}) {
  const quotaByProvider = new Set(providers.map(item => item.id));
  const groups = new Map<string, { name: string; models: ModelOption[] }>();
  for (const model of options) {
    const group = groups.get(model.provider) ?? { name: model.providerName || model.provider, models: [] };
    group.models.push(model);
    groups.set(model.provider, group);
  }

  return <>{[...groups].map(([provider, group]) => (
    <div className="model-group" role="group" aria-label={group.name} key={provider}>
      <div className="model-group-head">
        <span className="model-group-name" title={provider}>{group.name}</span>
        {group.models.some(item => item.origin === 'reference') && <small>参考目录</small>}
        {quotaByProvider.has(provider) && (
          <ProviderQuotaGroupBadge id={provider} name={group.name} />
        )}
      </div>
      {group.models.map((item) => {
        const selected = item.id === selectedId;
        return (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            aria-disabled={saving}
            disabled={saving}
            key={item.id}
            title={item.id}
            className={`model-option ${selected ? 'is-selected' : ''}`}
            onClick={() => onSelectModel(item.id)}
          >
            <span>{item.thinkingModelIds ? item.name.replace(/\s*\((?:low|medium|high|xhigh|max)\)$/i, '') : item.name}</span>
            {selected && <Check aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  ))}</>;
}

export function ModelTuning({ selection, loading, saving = false, providers, provider, onSelectThinking, onOpenAll,
  implicitDefault, hint = '当前模型没有可调档位', children }: {
  selection: ModelSelection;
  providers: QuotaProviderItem[];
  provider?: string;
  loading?: boolean;
  saving?: boolean;
  onSelectThinking: (level: ThinkingLevel) => void;
  onOpenAll?: () => void;
  implicitDefault?: boolean;
  hint?: string;
  children?: ReactNode;
}) {
  const [allOpen, setAllOpen] = useState(false);
  const column = useRef<HTMLDivElement>(null);
  const back = () => {
    setAllOpen(false);
    requestAnimationFrame(() => column.current?.querySelector<HTMLButtonElement>('.model-picker-quota-all')?.focus());
  };
  const supportsThinking = selection.thinkingLevels.length > 1;
  const activeQuotaProvider = provider ? providers.find(item => item.id === provider) : quotaForSelection(selection, providers);
  if (allOpen && activeQuotaProvider) {
    return <div className="model-picker-right" ref={column} onKeyDown={event => {
      if (!event.defaultPrevented && !event.nativeEvent.isComposing && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        back();
      }
    }}>
      <button type="button" autoFocus className="settings-text-button" onClick={back}>
        ← 返回模型设置
      </button>
      <ProviderQuotaPanel {...activeQuotaProvider} providers={providers} />
    </div>;
  }
  return (
    <div className="model-picker-right" ref={column}>
      {supportsThinking ? (
        <ThinkingIntensitySlider
          title="思考强度"
          implicitDefault={implicitDefault}
          levels={selection.thinkingLevels}
          value={selection.thinkingLevel}
          effectiveLevel={selection.effectiveThinkingLevel}
          defaultLevel={selection.defaultThinkingLevel}
          disabled={loading || selection.unavailable || !selection.modelRef}
          saving={saving}
          onSelect={onSelectThinking}
        />
      ) : (
        <div className="model-thinking-unsupported">
          <span className="model-thinking-unsupported-title">思考强度</span>
          <span className="model-thinking-unsupported-note">{hint}</span>
        </div>
      )}

      {activeQuotaProvider && (
        <ProviderQuotaCompactSection
          id={activeQuotaProvider.id}
          name={activeQuotaProvider.name}
          hasMultipleProviders={providers.length > 1}
          onOpenAll={onOpenAll ?? (() => setAllOpen(true))}
        />
      )}

      {children}
    </div>
  );
}
