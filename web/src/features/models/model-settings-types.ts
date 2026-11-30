import type { ConcreteThinkingLevel, ModelOption, ModelSelection, ThinkingLevel } from '../../types/model-types';
import { concreteThinkingLevels } from '../../types/model-types';
import type { EffectiveModelPricing, ModelPricingConfig } from '../../types/usage-types';

export type MediaModelCandidate = { id: string; name: string };
export type ProviderMediaModels = { speech: string[]; image: string[] };
export const emptyMediaModels = (): ProviderMediaModels => ({ speech: [], image: [] });

export type ModelOrigin = 'builtin' | 'configured' | 'override';
export type ModelProvider = {
  id: string;
  name: string;
  baseUrl?: string;
  api?: string;
  mode: string;
  authConfigured?: boolean;
  quotaEnabled?: boolean;
  envName?: string;
  envAvailable?: boolean;
  icon?: string;
  models: number;
  mediaModelCount?: number;
  modelsUrl?: string;
  billingMode?: 'auto' | 'plan' | 'free';
  pricingMultiplier?: number;
  pricingCurrency?: 'USD' | 'CNY' | '';
  allowInferredPricing?: boolean;
  enabled: boolean;
  builtin: boolean;
};
export type ProviderModelInfo = { id: string; model: string; name: string; enabled: boolean; contextWindow?: number; maxTokens?: number; supportsImages?: boolean; reasoning?: boolean; thinkingLevels?: ConcreteThinkingLevel[]; pricing?: ModelPricingConfig | null; effectivePricing?: EffectiveModelPricing; origin: ModelOrigin; deletable?: boolean };
export type DiscoveredModel = { id: string; name: string; contextWindow?: number; maxTokens?: number; supportsImages: boolean; reasoning: boolean; thinkingLevels: ConcreteThinkingLevel[] };
export type ProviderDiscoveryState = { loading?: boolean; importing?: boolean; endpoint?: string; models?: DiscoveredModel[]; selected?: string[]; error?: string };
export type ProviderCatalogState = { loading: boolean; error?: string };
export type CustomModelConfig = {
  providerId: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages: boolean;
  reasoning: boolean;
  thinkingLevels?: ConcreteThinkingLevel[];
  origin?: Exclude<ModelOrigin, 'builtin'>;
};

export const DEFAULT_MODEL_THINKING_LEVELS = concreteThinkingLevels.filter(
  (level) => level !== 'xhigh' && level !== 'max',
);

export function emptyCustomModelConfig() {
  return {
    providerId: '',
    modelId: '',
    name: '',
    contextWindow: '',
    maxTokens: '',
    supportsImages: false,
    reasoning: false,
    thinkingLevels: [] as ConcreteThinkingLevel[],
    origin: 'configured' as ModelOrigin,
    pricingMode: 'inherit' as 'inherit' | 'auto' | 'plan' | 'free',
    pricingCurrency: 'USD' as 'USD' | 'CNY',
    pricingInput: '',
    pricingOutput: '',
    pricingCacheRead: '',
    pricingCacheWrite: '',
  };
}

export type ModelSettingsGlobalView = 'enabled' | 'pricing';
export type ModelSettingsFocus =
  | { view: 'enabled' }
  | { view: 'pricing'; modelRef?: string }
  | { view: 'provider'; providerId: string; tab?: 'models' | 'connection' | 'quota' };

export type ModelSettingsActions = {
  onModelViewChange: (view: 'all' | 'provider') => void;
  onModelQueryChange: (query: string) => void;
  onSelectDefaultModel: (id: string) => void;
  onSelectDefaultThinking: (level: ThinkingLevel) => void;
  onAddProvider: () => void;
  onEditProvider: (id: string) => void;
  onSaveProviderInline?: (draft: import('./ProviderEditorFields').ProviderEditorDraft) => Promise<void>;
  onSetEnabled: (ids: string[]) => void;
  onManageProvider: (id: string) => void;
  onReloadProvider: (id: string) => void;
  onDiscoverProvider: (id: string) => void;
  onOpenModelEditor: (providerId: string, item?: ProviderModelInfo) => void;
  onDeleteModel: (providerId: string, item: ProviderModelInfo) => void;
  onToggleProvider: (provider: ModelProvider, enabled: boolean) => void;
  onDeleteProvider: (provider: ModelProvider) => void;
  onDiscoverySelection: (providerId: string, selected: string[]) => void;
  onDismissDiscovery: (providerId: string) => void;
  onImportModels: (providerId: string, models: DiscoveredModel[]) => void;
  onFocusConsumed?: () => void;
};
export type ModelSettingsProps = {
  quotaAvailable: boolean;
  providers: ModelProvider[];
  models: ModelOption[];
  enabledModels: string[];
  defaultModelSelection: ModelSelection;
  defaultModelBusy: boolean;
  settingsBusy: boolean;
  recoveryPending?: boolean;
  providerModels: Record<string, ProviderModelInfo[]>;
  providerCatalogState: Record<string, ProviderCatalogState>;
  providerDiscovery: Record<string, ProviderDiscoveryState>;
  expandedProvider: string | null;
  initialFocus?: ModelSettingsFocus | null;
  modelView: 'all' | 'provider';
  modelQuery: string;
  actions: ModelSettingsActions;
};
