import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, Check, Sparkles } from 'lucide-react';
import { CatalogModelDialog } from '../models/CatalogModelDialog';
import { ModelPickerContext } from '../models/model-picker-context';
import { ModelPickerDialog, ModelPickerTrigger } from '../models/ModelPickerDialog';
import { errorText } from '../../shared/lib/error-text';
import { modelChoice, type EngineModelCatalog, type ModelCatalog, type ThinkingLevel } from '../../types/model-types';
import type { TeamSettings } from '../../types/team';
import { TeamEngineIcon } from './TeamEngineBadge';
import { TeamBotAvatar } from './TeamBotAvatar';

export type Executor = { value: string; label: string; engineId: string; avatarId?: string; preset?: string; presetReasoning?: ThinkingLevel; remote?: boolean };
export type ExecutorChoice = { actor: string; model: string; reasoning?: ThinkingLevel };
type Props = {
  cwd: string;
  label: string;
  executors: Executor[];
  value: ExecutorChoice;
  disabled?: boolean;
  deferredNotice?: string;
  locked?: boolean;
  defaultEngineId?: string;
  onDefaultEngineChange?: (engineId: string) => void;
  onChange: (next: ExecutorChoice) => void | Promise<void>;
};

function requestedLevel(choice: ExecutorChoice, actor?: Executor): ThinkingLevel {
  return choice.reasoning ?? (!choice.model ? actor?.presetReasoning : undefined) ?? 'default';
}

export function ThreadModelPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const { models, defaultSelection } = useContext(ModelPickerContext);
  const actor = props.executors.find(e => e.value === props.value.actor);
  const configuredDefault = !props.value.actor && props.defaultEngineId
    ? props.executors.find(e => e.value === props.defaultEngineId)
    : undefined;
  const builtin = actor?.engineId === 'pi-studio' && !actor.remote;
  const [directory, setDirectory] = useState<ModelCatalog>();
  // A project can open before Settings has loaded the model names.
  useEffect(() => {
    if (!builtin || !props.cwd || models.length) return;
    let live = true;
    void window.piApi.models(props.cwd).then(result => { if (live) setDirectory(result); }).catch(() => {});
    return () => { live = false; };
  }, [builtin, props.cwd, models]);
  const defaultRef = defaultSelection?.modelRef || directory?.defaultSelection?.modelRef;
  const model = props.value.model || actor?.preset || (builtin && props.locked ? defaultRef : '');
  const known = builtin ? (models.length ? models : directory?.models)?.find(m => m.id === model) : undefined;
  const caption = known?.name || model;
  const requested = requestedLevel(props.value, actor);
  const effort = known ? modelChoice(known, requested).thinkingLevel : requested;
  const label = builtin && props.locked && caption ? caption
    : configuredDefault ? `默认 · ${configuredDefault.label}`
      : (actor?.label || '默认引擎') + (caption ? ' · ' + caption : '');
  const triggerIcon = actor?.avatarId
    ? <TeamBotAvatar id={actor.avatarId} className="thread-picker-bot-avatar is-trigger" />
    : actor?.engineId
      ? <TeamEngineIcon engineId={actor.engineId} size={15} />
      : configuredDefault?.engineId
        ? <TeamEngineIcon engineId={configuredDefault.engineId} size={15} />
        : <Bot size={15} />;
  return <>
    <ModelPickerTrigger icon={triggerIcon}
      label={props.label} caption={label} effort={effort} hint={props.deferredNotice}
      open={open} disabled={props.disabled} onOpen={() => setOpen(true)} />
    {open && <PickerDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function PickerDialog({ executors, value, cwd, locked, disabled, deferredNotice, defaultEngineId, onDefaultEngineChange, onChange, close }: Props & { close: () => void }) {
  const [actorId, setActorId] = useState(value.actor);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [teamSettings, setTeamSettings] = useState<TeamSettings | null>(null);
  const [selectedDefaultEngine, setSelectedDefaultEngine] = useState(defaultEngineId ?? '');
  const navScrollTopRef = useRef(0);
  const { models, defaultSelection, onManage } = useContext(ModelPickerContext);
  const actor = executors.find(e => e.value === actorId);
  const id = actor?.engineId;
  const remote = actor?.remote;
  const draft = actorId === value.actor ? value : { actor: actorId, model: '' };

  useEffect(() => {
    if (locked) return;
    let live = true;
    void window.piApi.teamSettings?.().then(settings => {
      if (!live || !settings) return;
      setTeamSettings(settings);
      setSelectedDefaultEngine(settings.defaultEngineId || '');
    }).catch(() => {});
    return () => { live = false; };
  }, [locked]);

  const loadEngineModels = useCallback(async (refresh = false): Promise<EngineModelCatalog> => {
    // Local discovery cannot describe the models installed on another host.
    if (!id || remote) return { models: [], engineLevels: [], defaultModel: '' };
    return window.piApi.teamEngineModels(id, cwd, 'catalog', refresh);
  }, [id, remote, cwd]);

  const groups = [
    { name: '自动', items: executors.filter(e => !e.value) },
    { name: '智能体', items: executors.filter(e => e.value.startsWith('bot:')) },
    { name: '内置', items: executors.filter(e => e.value === 'pi-studio') },
    { name: '本地 CLI', items: executors.filter(e => e.value && e.value !== 'pi-studio' && !e.value.startsWith('bot:')) },
  ];
  const navigation = locked ? undefined : (_sources: ReactNode, busy: boolean) => groups.map(group =>
    group.items.length > 0 && <section key={group.name}>
      <h3>{group.name}</h3>
      {group.items.map(item => <button type="button" key={item.value} aria-pressed={actorId === item.value}
        disabled={busy} onClick={() => { setError(''); setActorId(item.value); }}>
        {item.avatarId
          ? <TeamBotAvatar id={item.avatarId} className="thread-picker-bot-avatar" />
          : item.engineId ? <TeamEngineIcon engineId={item.engineId} size={16} /> : <Bot size={16} />}
        <span>{item.label}</span>
      </button>)}
    </section>);

  if (actor && id) {
    const external = id !== 'pi-studio' || remote;
    return <CatalogModelDialog disabled={disabled} deferredNotice={deferredNotice} onClose={close}
      executor={{ key: actor.value, cwd, label: actor.label, preset: actor.preset, presetReasoning: actor.presetReasoning, navigation,
        navScrollTop: navScrollTopRef, loadModels: external ? loadEngineModels : undefined, remote }}
      selection={{ modelRef: draft.model, thinkingLevel: requestedLevel(draft, actor) }}
      onChoose={(model, reasoning) => onChange({ actor: actor.value, model, reasoning })} />;
  }

  const engineChoices = executors.filter(e => e.value && !e.value.startsWith('bot:'));
  const studioDefaultModelName = (() => {
    const ref = defaultSelection?.modelRef;
    if (!ref) return '跟随「设置 → 模型」默认模型';
    return models.find(m => m.id === ref)?.name || ref;
  })();

  const engineModelSubtitle = (engineId: string) => {
    if (engineId === 'pi-studio') return `默认模型：${studioDefaultModelName}`;
    const configured = teamSettings?.engines?.[engineId]?.defaultModel?.trim();
    return configured ? `默认模型：${configured}` : '跟随该 CLI 自身默认模型（可在「外部 CLI 引擎」配置）';
  };

  const confirmDefaultEngine = async () => {
    if (!actor || disabled || saving) return;
    setSaving(true);
    setError('');
    try {
      const savedId = teamSettings?.defaultEngineId ?? (defaultEngineId ?? '');
      if (selectedDefaultEngine !== savedId && window.piApi.teamSaveSettings) {
        await window.piApi.teamSaveSettings({ defaultEngineId: selectedDefaultEngine });
        onDefaultEngineChange?.(selectedDefaultEngine);
      }
      await onChange({ actor: actor.value, model: '', reasoning: 'default' });
      close();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return <ModelPickerDialog title="选择执行者和模型" navigation={navigation?.(null, saving)} navScrollTop={navScrollTopRef}
    heading="默认引擎设置" feedback={error && <span role="alert">{error}</span>}
    onManage={onManage}
    saving={saving} confirmDisabled={disabled || !actor} onClose={close} onConfirm={confirmDefaultEngine}>
    <p className="thread-picker-default-intro">未手动指定执行者时，将使用下方选定的默认引擎启动画板任务。</p>
    <div className="thread-picker-default-list" role="radiogroup" aria-label="默认执行引擎">
      <button
        type="button"
        role="radio"
        aria-checked={selectedDefaultEngine === ''}
        aria-pressed={selectedDefaultEngine === ''}
        disabled={saving}
        className="thread-picker-default-option"
        onClick={() => setSelectedDefaultEngine('')}
      >
        <Sparkles size={16} />
        <span className="thread-picker-default-copy">
          <strong>自动选择</strong>
          <small>优先使用已启用的本地 CLI，未启用时自动回退至 Weave 内置引擎</small>
        </span>
        {selectedDefaultEngine === '' && <Check size={15} className="thread-picker-default-check" />}
      </button>
      {engineChoices.map(item => (
        <button
          type="button"
          key={item.value}
          role="radio"
          aria-checked={selectedDefaultEngine === item.engineId}
          aria-pressed={selectedDefaultEngine === item.engineId}
          disabled={saving}
          className="thread-picker-default-option"
          onClick={() => setSelectedDefaultEngine(item.engineId)}
        >
          <TeamEngineIcon engineId={item.engineId} size={16} />
          <span className="thread-picker-default-copy">
            <strong>{item.engineId === 'pi-studio' ? `${item.label}（内置）` : item.label}</strong>
            <small>{engineModelSubtitle(item.engineId)}</small>
          </span>
          {selectedDefaultEngine === item.engineId && <Check size={15} className="thread-picker-default-check" />}
        </button>
      ))}
    </div>
  </ModelPickerDialog>;
}
