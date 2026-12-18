import { LoadingState } from '../../shared/ui/LoadingState';
import { useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import { modelChoice, thinkingLabels, type EngineModelCatalog, type ModelCatalog, type ModelOption, type ModelSelection, type ThinkingLevel } from '../../types/model-types';
import { catalogOptions } from './catalog-options';
import { ModelOptionList, ModelTuning } from './ModelChoices';
import { ModelPickerDialog } from './ModelPickerDialog';
import { ModelPickerContext } from './model-picker-context';
import { ProviderIcon } from './ProviderIcon';

type Choice = Pick<ModelSelection, 'modelRef' | 'thinkingLevel'>;
type Directory = Pick<ModelCatalog, 'models' | 'quotaProviders'> &
  Partial<Pick<ModelCatalog, 'defaultSelection' | 'current'> & EngineModelCatalog>;

type Props = {
  selection: Choice;
  disabled?: boolean;
  deferredNotice?: string;
  onChoose: (modelRef: string, level: ThinkingLevel) => void | Promise<void>;
  onClose: () => void;
  resolveChoice?: (modelRef: string) => Promise<Choice>;
  // A project can follow an executor without pinning its current model to the thread.
  executor?: {
    key?: string;
    cwd: string;
    label: string;
    preset?: string;
    presetReasoning?: ThinkingLevel;
    navigation?: (sources: ReactNode, saving: boolean) => ReactNode;
    navScrollTop?: MutableRefObject<number>;
    loadModels?: (refresh?: boolean) => Promise<EngineModelCatalog>;
    remote?: boolean;
  };
};

/** Weave's directory, source filters and staged tuning are shared by projects and scratch chats. */
export function CatalogModelDialog({ selection, disabled, deferredNotice, onChoose, onClose, resolveChoice, executor }: Props) {
  const { quotaProviders, onManage } = useContext(ModelPickerContext);
  const [catalog, setCatalog] = useState<Directory>();
  const [catalogError, setCatalogError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const catalogRequest = useRef(0);
  const [provider, setProvider] = useState('');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Choice>(selection);
  const [pendingId, setPendingId] = useState('');
  const request = useRef(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState(selection.thinkingLevel !== 'default');
  const executorKey = executor?.key ?? '';
  const prevExecutorKeyRef = useRef(executorKey);
  const cwd = executor?.cwd;
  const loadModels = executor?.loadModels;

  useEffect(() => {
    if (prevExecutorKeyRef.current === executorKey) return;
    prevExecutorKeyRef.current = executorKey;
    request.current++;
    setProvider('');
    setQuery('');
    setDraft(selection);
    setPendingId('');
    setError('');
    setManual(selection.thinkingLevel !== 'default');
  }, [executorKey, selection]);

  useEffect(() => {
    const token = ++catalogRequest.current;
    setCatalog(undefined);
    setCatalogError('');
    setRefreshing(false);
    setNotice('');
    const read = loadModels ? loadModels() : window.piApi.models(cwd);
    void read.then(result => { if (token === catalogRequest.current) setCatalog(result); })
      .catch(err => { if (token === catalogRequest.current) setCatalogError(loadModels ? '未能读取模型列表，可使用默认配置。' : errorText(err)); });
    return () => { catalogRequest.current++; };
  }, [cwd, loadModels, executorKey]);

  async function refresh() {
    const token = ++catalogRequest.current;
    setRefreshing(true);
    setNotice('');
    try {
      const next: Directory = loadModels ? await loadModels(true) : (await window.piApi.refreshModels(cwd, true)).models;
      if (token !== catalogRequest.current) return;
      if (next.unavailable && catalog?.models.some(model => model.origin === 'cli')) {
        setNotice('未能读取引擎，已保留上次列表');
        return;
      }
      setCatalog(next);
      setCatalogError('');
      setProvider(id => next.models.some(model => model.provider === id) ? id : '');
      setNotice(next.unavailable ? '引擎未返回列表，显示已有候选'
        : next.referenceStale ? '参考目录暂未更新，使用已有数据'
        : next.models.length ? `已刷新 · ${next.models.length} 个模型` : '引擎尚未提供模型列表');
    } catch {
      if (token === catalogRequest.current) setNotice('刷新失败，请稍后重试');
    } finally {
      if (token === catalogRequest.current) setRefreshing(false);
    }
  }

  const models = catalog?.models ?? [];
  const sources = useMemo(() => new Map(models.map(item => [item.provider, item.providerName || item.provider])), [models]);
  const quotas = loadModels ? [] : catalog?.quotaProviders ?? quotaProviders;
  const current = pendingId || draft.modelRef;
  const inherited = executor?.preset || catalog?.defaultModel || catalog?.defaultSelection?.modelRef || catalog?.current;
  const inheritedName = inherited && (models.find(item => item.id === inherited)?.name || inherited);
  const { matches, visible, selected, selectedId, customId, showDefault, following, canConfirm } = useMemo(() =>
    catalogOptions(models, provider, query, current, executor && { inherited, external: !!loadModels }),
  [models, provider, query, current, executor, inherited, loadModels]);
  const loading = !catalog && !catalogError;
  const canSubmit = !disabled && !loading && !refreshing && !pendingId && canConfirm;
  // CLI flags are not proof of model capability. Only offer them after explicit opt-in.
  const engineLevels = catalog?.engineLevels;
  const allowManual = !!loadModels && !loading && canConfirm && selected?.thinkingLevels === undefined &&
    selected?.reasoning !== false && !!engineLevels?.length;
  const choice = modelChoice(allowManual && manual && executor ? {
    id: selectedId || executor.label, model: selectedId || '', provider: executor.label,
    providerName: executor.label, name: selected?.name || executor.label, thinkingLevels: engineLevels,
  } : selected, pendingId ? 'default' : draft.thinkingLevel);

  function selectThinking(thinkingLevel: ThinkingLevel) {
    // Antigravity lists effort variants as individual models. Follow only
    // advertised IDs, even if the active filter hid the sibling variant.
    const variant = thinkingLevel !== 'default' && selected?.thinkingModelIds?.[thinkingLevel];
    if (variant && variant !== selected?.id) {
      if (!matches.some(item => item.id === variant)) setQuery('');
      setDraft({ modelRef: variant, thinkingLevel });
    } else {
      setDraft({ ...draft, thinkingLevel });
    }
  }

  async function selectModel(id: string) {
    const token = ++request.current;
    setError('');
    setPendingId('');
    if (id === draft.modelRef) return;
    setManual(id === selection.modelRef && selection.thinkingLevel !== 'default');
    if (id === selection.modelRef) {
      setDraft(selection);
    } else if (!resolveChoice) {
      setDraft({ modelRef: id, thinkingLevel: id ? 'default' : executor?.presetReasoning ?? 'default' });
    } else {
      // Resolve the candidate's own preference. Only the latest click owns the preview.
      setPendingId(id);
      try {
        const next = await resolveChoice(id);
        if (token === request.current) setDraft(next);
      } catch (err) {
        if (token === request.current) setError(errorText(err));
      } finally {
        if (token === request.current) setPendingId('');
      }
    }
  }

  const submit = async () => {
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      const resolved = selected && (!loadModels || selected.thinkingLevels !== undefined || selected.reasoning === false);
      const level = resolved || (allowManual && manual) ? choice.thinkingLevel : draft.thinkingLevel;
      await onChoose(draft.modelRef, level);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  const hasExecutorNav = Boolean(executor?.navigation);
  const standaloneNavigation = !hasExecutorNav && !loadModels && (
    <section>
      <h3>模型来源</h3>
      <button type="button" aria-pressed={!provider} disabled={saving} onClick={() => setProvider('')}>
        <i className="pi-mark" aria-hidden="true" /><span>全部来源</span>
      </button>
      {[...sources].map(([id, name]) => (
        <button type="button" key={id} aria-label={name} aria-pressed={provider === id}
          disabled={saving} onClick={() => setProvider(provider === id ? '' : id)}>
          <ProviderIcon provider={id} name={name} size={16} /><span>{name}</span>
        </button>
      ))}
    </section>
  );
  const navigation = executor?.navigation ? executor.navigation(null, saving) : standaloneNavigation;
  const showHeaderSourceFilter = !executor?.remote && (hasExecutorNav || Boolean(loadModels)) && sources.size > 1;
  const headingText = hasExecutorNav
    ? `${executor?.label || 'Weave'} · 模型`
    : (!loadModels && sources.get(provider))
      ? `${sources.get(provider)} · 模型`
      : executor?.label
        ? `${executor.label} · 模型`
        : '全部模型';
  const hint = loading ? '正在读取模型能力…' : !canConfirm ? '选择模型查看可用档位'
    : selected?.reasoning === false ? '此模型不支持推理'
    : loadModels && !selected?.thinkingLevels ? (executor?.remote ? '跟随远程引擎'
      : selected?.reasoning && !allowManual ? '由引擎自动控制' : '跟随引擎设置')
    : !selected ? '选择模型查看可用档位' : undefined;
  const family = selected?.thinkingModelIds && Object.values(selected.thinkingModelIds)[0];
  const tuning = <ModelTuning key={family || choice.modelRef} selection={choice} loading={loading || !!pendingId} provider={provider}
    implicitDefault={!!loadModels && !selected?.defaultThinkingLevel}
    saving={saving} providers={quotas} hint={hint} onSelectThinking={selectThinking}>
    {allowManual && <div className="thread-picker-manual">
      {manual && <span>这些档位由引擎提供，模型可能只支持其中一部分。</span>}
      <button type="button" className="settings-text-button" disabled={saving} onClick={() => {
        setManual(!manual);
        if (manual) setDraft({ ...draft, thinkingLevel: 'default' });
      }}>{manual ? '跟随 CLI 默认值' : '手动指定引擎档位'}</button>
    </div>}
    {!loading && canConfirm && loadModels && <EngineModelInfo model={selected} id={selectedId} remote={executor?.remote} />}
  </ModelTuning>;
  return <ModelPickerDialog title={hasExecutorNav ? '选择执行者和模型' : '切换模型'}
    navigation={navigation} navScrollTop={executor?.navScrollTop} heading={headingText}
    sourceFilter={!executor?.remote && (
      <div className="thread-picker-heading-actions">
        {showHeaderSourceFilter && (
          <div className="thread-picker-source-select" data-active={provider ? 'true' : undefined}>
            <Select label="筛选模型来源" value={provider} disabled={saving}
              options={[{ value: '', label: '全部来源' }, ...Array.from(sources, ([value, label]) => ({ value, label }))]}
              onChange={setProvider} />
          </div>
        )}
        <button type="button" className="thread-picker-refresh" aria-label="刷新模型目录" title={loadModels ? '重新读取引擎和模型目录' : '刷新已配置的模型和能力信息'}
          onClick={refresh} aria-busy={refreshing} disabled={loading || refreshing || saving || !!pendingId}>
          <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
        </button>
      </div>
    )}
    tuning={tuning} saving={saving} onClose={onClose} onConfirm={submit} onManage={loadModels || cwd === '' ? undefined : onManage}
    confirmDisabled={!canSubmit} feedback={error ? <span role="alert">{error}</span>
      : (refreshing || notice || deferredNotice) && (
        <small role="status">{refreshing ? '正在刷新模型目录…' : (notice || deferredNotice)}</small>
      )}>
    <input aria-label="搜索模型" placeholder="搜索模型名称或 ID" value={query} disabled={saving} maxLength={200}
      onChange={e => setQuery(e.target.value)} />
    <div className="model-list" role="menu" aria-label="可用模型">
      {showDefault && (
        <button
          type="button"
          className="thread-picker-follow-option"
          aria-pressed={!current}
          disabled={saving}
          title={inherited ? `${executor?.preset ? '跟随智能体' : '跟随引擎默认设置'}：${inherited}` : undefined}
          onClick={() => selectModel('')}
        >
          <span className="thread-picker-follow-copy">
            <span className="thread-picker-follow-title">
              {executor?.preset ? '跟随智能体' : '跟随引擎默认设置'}
            </span>
            {inherited && (
              <small className="thread-picker-follow-model" title={inherited}>
                {inheritedName}
              </small>
            )}
          </span>
          {following && <Check size={15} className="thread-picker-follow-check" aria-hidden="true" />}
        </button>
      )}
      {catalogError ? <p role="alert">{catalogError}</p> : loading ? <p><LoadingState>正在读取模型…</LoadingState></p>
        : !models.length && !customId ? <p>{executor?.remote ? '可在搜索框输入远程模型 ID。'
          : loadModels ? '引擎未返回模型列表，可在搜索框输入模型 ID。' : '请先在模型设置中启用模型。'}</p>
        : !visible.length && !customId ? <p>未找到匹配的模型</p>
        : <ModelOptionList options={visible} selectedId={current} onSelectModel={selectModel}
            providers={quotas} saving={saving} />}
      {customId && !loading && (
        <button
          type="button"
          className="thread-picker-custom-option"
          disabled={saving}
          aria-pressed={customId === current}
          title={customId}
          onClick={() => selectModel(customId)}
        >
          <span>使用模型 ID “{customId}”</span>
          {customId === current && <Check size={15} className="thread-picker-follow-check" aria-hidden="true" />}
        </button>
      )}
    </div>
  </ModelPickerDialog>;
}

function EngineModelInfo({ model, id, remote }: { model?: ModelOption; id?: string; remote?: boolean }) {
  return <section className="thread-model-info" aria-label="模型信息">
    <strong>{model?.name || id || '默认模型'}</strong>
    {model && <dl>
      <dt>来源</dt><dd>{model.providerName}</dd>
      {model.contextWindow && <><dt>上下文窗口</dt><dd>{model.contextWindow.toLocaleString()} tokens</dd></>}
      {model.maxTokens && <><dt>最大输出</dt><dd>{model.maxTokens.toLocaleString()} tokens</dd></>}
      {model.supportsImages !== undefined && <><dt>图片输入</dt><dd>{model.supportsImages ? '支持' : '不支持'}</dd></>}
      {model.referenceLevels && <><dt>API 参考档位</dt><dd>{model.referenceLevels.map(level => thinkingLabels[level]).join(' / ')}</dd></>}
      <dt>模型 ID</dt><dd>{model.id}</dd>
    </dl>}
    {model?.referenceLevels ? <p>当前引擎自动管理思考强度，上述档位仅供参考。</p>
      : model?.reasoning && model.thinkingLevels === undefined && <p>此模型支持推理，当前引擎未列出可选档位。</p>}
    {model?.origin === 'reference' && <p>来自参考目录，实际可用性取决于 CLI 版本和账号权限。</p>}
    {!model && <p>{remote ? '模型和思考强度由远程主机管理。'
      : id ? '引擎未提供该模型的能力信息。' : '执行时由引擎选择模型。选中具体模型后，可查看它支持的思考档位。'}</p>}
  </section>;
}
