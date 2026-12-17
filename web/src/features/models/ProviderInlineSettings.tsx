import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { apiTypeOptions } from '../../shell/layout/app-shell-config';
import { emptyProviderQuota } from '../../types/provider-quota';
import { emptyMediaModels, type MediaModelCandidate, type ModelProvider } from './model-settings-types';
import { ProviderEditorFields, type ProviderEditorDraft } from './ProviderEditorFields';
import { ProviderQuotaFields } from './ProviderQuotaFields';
import { ProviderQuotaPanel } from './ProviderQuotaView';

function buildDraftFromConfig(config: Awaited<ReturnType<typeof window.piApi.providerConfig>>): ProviderEditorDraft {
  return {
    providerId: config.providerId,
    name: config.name,
    baseUrl: config.baseUrl,
    api: config.api || 'openai-completions',
    apiKey: '',
    savedSecretName: config.savedSecretName,
    icon: config.icon || '',
    modelsUrl: config.modelsUrl || '',
    quota: config.quota ?? emptyProviderQuota(),
    mediaModels: config.mediaModels ?? emptyMediaModels(),
    billingMode: config.billingMode ?? 'auto',
    pricingMultiplier: String(config.pricingMultiplier ?? 1),
    pricingCurrency: config.pricingCurrency ?? '',
    allowInferredPricing: config.allowInferredPricing ?? true,
  };
}

function serializeConnectionPart(draft: ProviderEditorDraft): string {
  return JSON.stringify({
    name: draft.name.trim(),
    baseUrl: draft.baseUrl.trim(),
    api: draft.api,
    apiKey: draft.apiKey.trim(),
    unlinkSecret: Boolean(draft.unlinkSecret),
    icon: draft.icon.trim(),
    modelsUrl: draft.modelsUrl.trim(),
    mediaModels: draft.mediaModels,
    billingMode: draft.billingMode,
    pricingMultiplier: draft.pricingMultiplier.trim() || '1',
    pricingCurrency: draft.pricingCurrency,
    allowInferredPricing: draft.allowInferredPricing,
  });
}

function serializeQuotaPart(draft: ProviderEditorDraft): string {
  return JSON.stringify(draft.quota);
}

export function ProviderInlineSettings({
  provider,
  mode,
  mediaCandidates,
  busy,
  onSaved,
}: {
  provider: ModelProvider;
  mode: 'connection' | 'quota';
  mediaCandidates: MediaModelCandidate[];
  busy: boolean;
  onSaved: (payload: ProviderEditorDraft) => Promise<void>;
}) {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProviderEditorDraft | null>(null);
  const baselineRef = useRef<ProviderEditorDraft | null>(null);
  const requestRef = useRef(0);

  const loadConfig = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const config = await window.piApi.providerConfig(provider.id);
      if (request !== requestRef.current) return;
      const built = buildDraftFromConfig(config);
      baselineRef.current = built;
      setDraft(built);
    } catch (err) {
      if (request === requestRef.current) setError(errorText(err));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [provider.id]);

  useEffect(() => {
    void loadConfig();
    return () => {
      requestRef.current += 1;
    };
  }, [loadConfig]);

  const dirty = useMemo(() => {
    if (!draft || !baselineRef.current) return false;
    if (mode === 'quota') {
      return serializeQuotaPart(draft) !== serializeQuotaPart(baselineRef.current);
    }
    return serializeConnectionPart(draft) !== serializeConnectionPart(baselineRef.current);
  }, [draft, mode]);

  useSettingsDraftGuard({
    dirty,
    label: mode === 'quota' ? `${provider.name} 额度配置` : `${provider.name} 连接与计费`,
  });

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || saving || busy) return;
    const baseline = baselineRef.current;
    if (mode !== 'quota' && baseline && (draft.apiKey || draft.unlinkSecret || draft.baseUrl.trim() !== baseline.baseUrl
      || draft.modelsUrl.trim() !== baseline.modelsUrl || draft.api !== baseline.api)) {
      const ok = await confirmation.confirm({
        title: '更改模型连接？',
        description: '此来源的模型将使用新的连接配置，请核对服务地址和凭据。',
        cancelLabel: '返回修改',
        confirmLabel: '更新连接',
        kind: 'save',
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await onSaved(draft);
      const nextBaseline: ProviderEditorDraft = {
        ...draft, apiKey: '',
        unlinkSecret: false,
        savedSecretName: draft.unlinkSecret ? undefined : draft.apiKey.trim()
          ? /^\{\{secret:([A-Z][A-Z0-9_]{0,63})\}\}$/.exec(draft.apiKey.trim())?.[1]
          : draft.savedSecretName,
      };
      baselineRef.current = nextBaseline;
      setDraft(nextBaseline);
    } catch (err) {
      showToast(errorText(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    if (!baselineRef.current || !dirty) return;
    const sectionLabel = mode === 'quota' ? `${provider.name} 额度配置` : `${provider.name} 连接与计费`;
    const ok = await confirmation.confirm({
      title: `放弃对「${sectionLabel}」的修改？`,
      description: '还原后将丢失当前尚未保存的修改。',
      cancelLabel: '继续编辑',
      confirmLabel: '放弃修改',
      tone: 'danger',
      kind: 'discard',
    });
    if (ok && baselineRef.current) setDraft({ ...baselineRef.current });
  }

  if (loading && !draft) {
    return (
      <div className="model-stage-loading">
        <LoadingState variant="section">正在读取来源配置…</LoadingState>
      </div>
    );
  }

  if (error && !draft) {
    return (
      <div className="model-settings-catalog-error">
        <p role="alert">{error}</p>
        <button type="button" className="settings-text-button" onClick={() => void loadConfig()}>重新读取</button>
      </div>
    );
  }

  if (!draft) return null;

  return (<>
    <form className="model-inline-settings-form" onSubmit={(event) => void handleSubmit(event)}>
      {mode === 'connection' ? (
        <ProviderEditorFields
          key={provider.id}
          draft={draft}
          setDraft={(update) => setDraft((current) => current ? (typeof update === 'function' ? update(current) : update) : current)}
          editing
          inline
          includeQuota={false}
          apiTypeOptions={apiTypeOptions}
          mediaCandidates={mediaCandidates}
          settingsBusy={saving || busy}
        />
      ) : (
        <div className="model-inline-quota-stack">
          {provider.quotaEnabled && provider.enabled && (
            <section className="model-inline-quota-live" aria-label="实时额度读数">
              <h3>当前额度读数</h3>
              <ProviderQuotaPanel id={provider.id} name={provider.name} embedded />
            </section>
          )}
          <ProviderQuotaFields
            config={draft.quota}
            providerId={draft.providerId}
            apiKey={draft.apiKey}
            onChange={(quota) => setDraft((current) => current ? { ...current, quota } : current)}
          />
        </div>
      )}

      <footer className="model-inline-settings-footer">
        <span className="model-inline-dirty-note">
          {dirty ? '有未保存的更改' : '已与当前生效配置同步'}
        </span>
        <div className="model-inline-settings-actions">
          <button
            type="button"
            className="settings-outline"
            disabled={!dirty || saving || busy}
            onClick={() => void handleReset()}
          >
            取消修改
          </button>
          <button
            type="submit"
            className="settings-save"
            disabled={!dirty || saving || busy}
          >
            {saving && <LoadingIndicator />}
            {saving ? '正在保存…' : mode === 'quota' ? '保存额度配置' : '保存连接与计费'}
          </button>
        </div>
      </footer>
    </form>
    {confirmation.dialog}
  </>);
}
