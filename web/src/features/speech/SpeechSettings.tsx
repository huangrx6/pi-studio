import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderUp,
  Mic,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedOptions } from '../appearance/appearance-controls';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { Select } from '../../shared/ui/Select';
import { PageLoading } from '../../shared/ui/PageLoading';
import type { Preferences } from '../../shared/lib/preferences';
import type { ModelOption } from '../../types/model-types';
import type {
  SpeechCloudTestResult,
  SpeechDownloadMirror,
  SpeechDownloadProgress,
  SpeechEngineMode,
  SpeechModelQuality,
  SpeechSettings as SpeechSettingsModel,
  SpeechStateSnapshot,
  SpeechTriggerMode,
} from '../../types/speech-types';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  comboFromEvent,
  formatShortcut,
  formatShortcutParts,
  normalizeShortcuts,
  shortcutConflict,
} from '../../shared/lib/shortcuts';
import { errorText } from '../../shared/lib/error-text';
import {
  listAudioInputDevices,
  startMicrophoneCapture,
  type ActiveAudioCapture,
  type AudioInputDeviceOption,
} from './audio-capture';
import { useDictation } from './DictationProvider';
import './styles/speech-settings.css';

const TRIGGER_MODES: ReadonlyArray<{ value: SpeechTriggerMode; label: string; hint: (key: string) => string }> = [
  { value: 'auto', label: '自动', hint: (key) => `轻按 ${key} 启停，或按住说话` },
  { value: 'hold', label: '保持', hint: (key) => `按住 ${key} 说话，松开插入` },
  { value: 'toggle', label: '切换', hint: (key) => `按一次 ${key} 开始，再按结束` },
];

const ENGINE_OPTIONS: ReadonlyArray<{ value: SpeechEngineMode; label: string }> = [
  { value: 'local', label: '这台电脑' },
  { value: 'cloud', label: '云端' },
];

const MIRROR_OPTIONS: Array<{ value: SpeechDownloadMirror; label: string }> = [
  { value: 'auto', label: '自动（官方优先）' },
  { value: 'official', label: '仅官方 GitHub' },
  { value: 'hf-mirror', label: '国内加速镜像' },
];

const SILENCE_OPTIONS = [
  { value: '15', label: '15 秒' },
  { value: '30', label: '30 秒' },
  { value: '60', label: '1 分钟' },
  { value: '120', label: '2 分钟' },
  { value: '0', label: '从不' },
];

const KEEP_LOADED_OPTIONS = [
  { value: '0', label: '立即卸载' },
  { value: '5', label: '5 分钟' },
  { value: '15', label: '15 分钟' },
  { value: '30', label: '30 分钟' },
  { value: '-1', label: '始终保持' },
];

const CLEANUP_STYLE_OPTIONS = [
  { value: 'minimal', label: '克制修正' },
  { value: 'structured', label: '清晰排版' },
];

const QUALITY_LABELS: Record<SpeechModelQuality, string> = {
  great: '极佳',
  good: '良好',
  fair: '一般',
  poor: '差',
  unsupported: '不支持该语言',
};

function workspaceShortName(workspacePath: string) {
  const clean = workspacePath.replace(/[\\/]+$/u, '');
  const parts = clean.split(/[\\/]/u).filter(Boolean);
  return parts[parts.length - 1] || '当前仓库';
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${Math.round(mb)} MB`;
}

function formatSpeed(bytesPerSec: number) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  const mb = bytesPerSec / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

function SpeechSwitch({
  checked,
  disabled,
  label,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`switch ${checked ? 'is-on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
    >
      <span />
    </button>
  );
}

export function SpeechSettings({
  workspace,
  models,
  preferences,
  onChangePreference,
  onOpenModels,
}: {
  workspace: string;
  models: ModelOption[];
  preferences: Preferences;
  onChangePreference: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  onOpenModels: () => void;
}) {
  const showToast = useSettingsToast();
  const dictation = useDictation();

  const [state, setState] = useState<SpeechStateSnapshot | null>(dictation?.speechState || null);
  const [loading, setLoading] = useState(!dictation?.speechState);
  const [saving, setSaving] = useState(false);

  // 本地模型实时下载进度
  const confirmation = useActionConfirmation();
  const [liveProgress, setLiveProgress] = useState<Record<string, SpeechDownloadProgress>>({});

  // 快捷键录制
  const shortcuts = useMemo(() => normalizeShortcuts(preferences.shortcuts), [preferences.shortcuts]);
  const combo = shortcuts.speechDictation || DEFAULT_SHORTCUTS.speechDictation || 'Mod+E';
  const comboParts = useMemo(() => formatShortcutParts(combo), [combo]);
  const [recordingShortcut, setRecordingShortcut] = useState(false);

  // 麦克风设备与测试
  const [devices, setDevices] = useState<AudioInputDeviceOption[]>([]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micCaptureRef = useRef<ActiveAudioCapture | null>(null);
  const micTimerRef = useRef<number | null>(null);

  // 云端测试
  const [testingCloud, setTestingCloud] = useState(false);
  const [cloudTestResult, setCloudTestResult] = useState<SpeechCloudTestResult | null>(null);

  // 词汇表表单
  const [vocabScope, setVocabScope] = useState<'global' | 'workspace'>('global');
  const [termInput, setTermInput] = useState('');
  const [misheardInput, setMisheardInput] = useState('');
  const [addingVocab, setAddingVocab] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const next = await window.piApi.speechState({ workspacePath: workspace });
      setState(next);
      const seedProgress: Record<string, SpeechDownloadProgress> = {};
      for (const m of next.localModels) {
        if (m.downloadProgress) seedProgress[m.id] = m.downloadProgress;
      }
      setLiveProgress(seedProgress);
      void dictation?.refreshState();
    } catch (error) {
      showToast(errorText(error) || '加载语音设置失败。', 'error');
    } finally {
      setLoading(false);
    }
  }, [dictation, showToast, workspace]);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await listAudioInputDevices();
      setDevices(list);
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void loadState();
    void refreshDevices();
    const mediaDevices = navigator.mediaDevices;
    const handleChange = () => { void refreshDevices(); };
    mediaDevices?.addEventListener?.('devicechange', handleChange);
    const unsubscribe = window.piApi?.onSpeechEvent?.((event) => {
      if (event.type === 'session-phase') return;
      if (event.type === 'download-progress') {
        setLiveProgress((prev) => ({
          ...prev,
          [event.modelId]: {
            stage: event.stage,
            downloadedBytes: event.downloadedBytes,
            totalBytes: event.totalBytes,
            percent: event.percent,
            speedBytesPerSec: event.speedBytesPerSec,
          },
        }));
      } else {
        setLiveProgress((prev) => {
          const next = { ...prev };
          delete next[event.modelId];
          return next;
        });
        void loadState();
      }
    });
    return () => {
      mediaDevices?.removeEventListener?.('devicechange', handleChange);
      unsubscribe?.();
    };
  }, [loadState, refreshDevices]);

  const stopMicTest = useCallback(async () => {
    if (micTimerRef.current !== null) {
      window.clearTimeout(micTimerRef.current);
      micTimerRef.current = null;
    }
    const active = micCaptureRef.current;
    micCaptureRef.current = null;
    if (active) await active.stop();
    setTestingMic(false);
    setMicLevel(0);
  }, []);

  useEffect(() => () => { void stopMicTest(); }, [stopMicTest]);

  // 快捷键录制事件处理
  useEffect(() => {
    if (!recordingShortcut) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.key === 'Escape' || event.key === 'Tab') {
        setRecordingShortcut(false);
        return;
      }
      if (event.repeat) return;
      const nextCombo = comboFromEvent(event);
      if (!nextCombo) {
        if (!['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
          showToast('请使用带修饰键的有效组合。', 'error');
        }
        return;
      }
      const owner = shortcutConflict(shortcuts, 'speechDictation', nextCombo);
      if (owner) {
        const label = SHORTCUT_ACTIONS.find((a) => a.id === owner)?.label ?? owner;
        showToast(`${formatShortcut(nextCombo)} 已被「${label}」占用。`, 'error');
        return;
      }
      setRecordingShortcut(false);
      onChangePreference('shortcuts', { ...shortcuts, speechDictation: nextCombo });
      showToast(`语音听写快捷键已设为 ${formatShortcut(nextCombo)}。`);
    };
    const onBlur = () => setRecordingShortcut(false);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [onChangePreference, recordingShortcut, shortcuts, showToast]);

  const updateSettings = useCallback(async (patch: Partial<SpeechSettingsModel>) => {
    setSaving(true);
    try {
      const next = await window.piApi.speechSaveSettings({ patch, workspacePath: workspace });
      setState(next);
      void dictation?.refreshState();
    } catch (error) {
      showToast(errorText(error) || '保存语音设置失败。', 'error');
    } finally {
      setSaving(false);
    }
  }, [dictation, showToast, workspace]);

  const handleDownloadModel = async (modelId: string, modelName: string) => {
    if (typeof window.piApi?.speechLocalDownload !== 'function' || !state?.localRuntimeAvailable) {
      showToast('本地离线语音运行时刚更新，请先重启 Weave 主进程后再点击下载。', 'error');
      return;
    }
    try {
      const next = await window.piApi.speechLocalDownload({ modelId, workspacePath: workspace });
      setState(next);
      void dictation?.refreshState();
      showToast(`「${modelName}」已下载就绪。`);
    } catch (error) {
      const msg = errorText(error);
      if (msg && !msg.includes('已取消')) {
        showToast(`下载失败：${msg}`, 'error');
      }
    }
  };

  const handleCancelDownload = async (modelId: string) => {
    await window.piApi.speechLocalCancel({ modelId });
    showToast('已取消下载（保留断点续传缓存）。');
  };

  const handleDeleteModel = async (modelId: string, modelName: string) => {
    const accepted = await confirmation.confirm({
      title: `删除本地语音模型「${modelName}」？`,
      description: '删除后将移除本机已下载的模型文件，下次离线使用需要重新下载。',
      confirmLabel: '删除模型',
      tone: 'danger',
    });
    if (!accepted) return;
    try {
      const next = await window.piApi.speechLocalDelete({ modelId, workspacePath: workspace });
      setState(next);
      void dictation?.refreshState();
      showToast(`已移除本地模型「${modelName}」。`);
    } catch (error) {
      showToast(errorText(error) || '删除模型失败。', 'error');
    }
  };

  const handleToggleMicTest = async () => {
    if (testingMic) {
      await stopMicTest();
      return;
    }
    try {
      const perm = await window.piApi.speechPermissionRequest();
      if (!perm.granted) {
        showToast('需要授予麦克风权限才能测试输入设备。', 'error');
        void loadState();
        return;
      }
      const capture = await startMicrophoneCapture({
        deviceId: state?.settings.microphoneDeviceId || 'default',
        onLevel: (rms) => setMicLevel(Math.min(1, rms * 8)),
        onDeviceEnded: () => { void stopMicTest(); },
      });
      micCaptureRef.current = capture;
      setTestingMic(true);
      void refreshDevices();
      micTimerRef.current = window.setTimeout(() => { void stopMicTest(); }, 10_000);
    } catch (error) {
      showToast(`麦克风测试失败：${errorText(error)}`, 'error');
    }
  };

  const handleTestCloud = async () => {
    if (!state?.settings.cloudProviderId) {
      showToast('请先选择一个云端服务来源。', 'error');
      return;
    }
    setTestingCloud(true);
    setCloudTestResult(null);
    try {
      const result = await window.piApi.speechCloudTest({
        providerId: state.settings.cloudProviderId,
        modelId: state.settings.cloudModelId,
      });
      setCloudTestResult(result);
      showToast(result.message, result.ok ? 'info' : 'error');
    } catch (error) {
      const message = errorText(error) || '连接测试失败。';
      setCloudTestResult({ ok: false, latencyMs: 0, message });
      showToast(message, 'error');
    } finally {
      setTestingCloud(false);
    }
  };

  const addTerm = async (term: string, misheard = '') => {
    const cleanTerm = term.trim();
    if (!cleanTerm) {
      showToast('请填写要保留或纠正的词语。', 'error');
      return;
    }
    setAddingVocab(true);
    try {
      const res = await window.piApi.speechVocabAdd({
        scopeType: vocabScope,
        workspacePath: workspace,
        term: cleanTerm,
        misheard,
      });
      setState(res.state);
      void dictation?.refreshState();
      setTermInput('');
      setMisheardInput('');
    } catch (error) {
      showToast(errorText(error) || '添加词条失败。', 'error');
    } finally {
      setAddingVocab(false);
    }
  };

  const handleAddVocab = async (event: React.FormEvent) => {
    event.preventDefault();
    await addTerm(termInput, misheardInput);
  };

  const handleDeleteVocab = async (id: string) => {
    try {
      const res = await window.piApi.speechVocabDelete({ id, workspacePath: workspace });
      setState(res.state);
      void dictation?.refreshState();
    } catch (error) {
      showToast(errorText(error) || '删除词条失败。', 'error');
    }
  };

  const handleExportVocab = async () => {
    if (!workspace) return;
    try {
      const res = await window.piApi.speechVocabExport({ workspacePath: workspace });
      const projectDir = window.piApi.projectDataDir || '.weave';
      showToast(`已导出 ${res.count} 条词表到 ${projectDir}/speech-vocabulary.json`);
    } catch (error) {
      showToast(errorText(error) || '导出词表失败。', 'error');
    }
  };

  if (!state) {
    return (
      <div className="settings-preference-page speech-settings-page">
        <SettingsPageHeader iconPosition="end" iconName="speech" title="语音" meta="在任意面板中用说话代替打字。" />
        {loading ? <PageLoading>正在加载语音设置…</PageLoading> : (
          <div className="settings-load-error">
            <p role="alert">无法读取语音设置。</p>
            <button type="button" className="settings-outline" onClick={() => { setLoading(true); void loadState(); }}>重新加载</button>
          </div>
        )}
      </div>
    );
  }

  const { settings } = state;
  const activeModeSpec = TRIGGER_MODES.find((item) => item.value === settings.triggerMode) || TRIGGER_MODES[0];
  const visibleVocab = vocabScope === 'workspace' ? state.vocabulary.workspace : state.vocabulary.global;
  const totalVocabCount = state.vocabulary.global.length + state.vocabulary.workspace.length;
  const repoLabel = workspace ? workspaceShortName(workspace) : '';
  const micPermissionDenied = state.permission.platform === 'darwin'
    && (state.permission.status === 'denied' || state.permission.status === 'restricted');

  const cloudProviderOptions = [
    { value: '', label: state.cloudProviders.length > 0 ? '选择服务来源…' : '暂无可用来源' },
    ...state.cloudProviders.map((provider) => ({
      value: provider.id,
      label: provider.ready ? provider.name : `${provider.name}（未填密钥）`,
      description: provider.baseUrl || undefined,
    })),
  ];

  const cleanupModelOptions = [
    { value: '', label: '跟随命名模型 / 默认模型' },
    ...models.map((item) => ({
      value: item.id,
      label: item.name,
      description: item.providerName || item.provider,
    })),
  ];

  const deviceOptions = [
    { value: 'default', label: '系统默认' },
    ...devices.map((item) => ({ value: item.deviceId, label: item.label })),
  ];

  const silenceLabel = SILENCE_OPTIONS.find((item) => item.value === String(settings.silenceTimeoutSec))?.label ?? '1 分钟';
  const keepLoadedLabel = KEEP_LOADED_OPTIONS.find((item) => item.value === String(settings.keepLoadedMinutes))?.label ?? '15 分钟';
  const activeDeviceLabel = deviceOptions.find((item) => item.value === settings.microphoneDeviceId)?.label ?? '系统默认';
  const activeCloudProvider = state.cloudProviders.find((item) => item.id === settings.cloudProviderId);
  const activeLocalModel = state.localModels.find((item) => item.id === settings.localModelId);

  const statusPill = !settings.enabled
    ? { label: '已关闭', tone: 'muted' }
    : state.ready
      ? {
        label: `已就绪 · ${settings.engine === 'cloud'
          ? (activeCloudProvider?.name || '云端')
          : (activeLocalModel?.name || '本地')}`,
        tone: 'ready',
      }
      : { label: settings.engine === 'cloud' ? '需配置来源' : '请下载本地模型', tone: 'pending' };

  const handleToggleEnabled = () => {
    const nextEnabled = !settings.enabled;
    const patch: Partial<SpeechSettingsModel> = { enabled: nextEnabled };
    if (nextEnabled) {
      if (settings.engine === 'cloud' && !settings.cloudProviderId) {
        const firstReady = state.cloudProviders.find((item) => item.ready);
        if (firstReady) patch.cloudProviderId = firstReady.id;
      } else if (settings.engine === 'local' && !settings.localModelId) {
        const firstInstalled = state.localModels.find((item) => item.installed);
        if (firstInstalled) patch.localModelId = firstInstalled.id;
      }
    }
    void updateSettings(patch);
  };

  return (
    <div className="settings-preference-page speech-settings-page">
      <SettingsPageHeader
        iconPosition="end"
        iconName="speech"
        title="语音"
        meta="在任意面板中用说话代替打字。"
      />

      <div className="settings-preference-groups speech-settings">
        {micPermissionDenied && (
          <div className="speech-permission-banner" role="alert">
            <ShieldAlert size={16} aria-hidden="true" />
            <div className="speech-permission-copy">
              <strong>需要麦克风权限</strong>
              <span>在 macOS「系统设置 → 隐私与安全性 → 麦克风」中允许 Weave 访问。</span>
            </div>
            <button
              type="button"
              className="settings-outline speech-inline-btn"
              onClick={() => void window.piApi.speechPermissionOpenSettings()}
            >
              <ExternalLink size={13} aria-hidden="true" />
              前往设置
            </button>
          </div>
        )}

        {/* 1. 听写总控 */}
        <PreferenceGroup
          title="听写"
          actions={
            <span className={`speech-status-pill is-${statusPill.tone}`}>
              {statusPill.label}
            </span>
          }
        >
          <PreferenceRow
            title="启用听写"
            description={settings.engine === 'local'
              ? '模型在本机运行，音频不会离开这台电脑'
              : '通过所选云端转写，原始音频不落盘'}
            control={
              <SpeechSwitch
                checked={settings.enabled}
                disabled={saving}
                label="启用语音听写"
                onToggle={handleToggleEnabled}
              />
            }
          />

          <PreferenceRow
            title="快捷键"
            control={
              <div className="speech-shortcut-control">
                <span className="speech-kbd-group" aria-label={formatShortcut(combo)}>
                  {comboParts.map((part, idx) => <kbd key={idx}>{part}</kbd>)}
                </span>
                <button
                  type="button"
                  className={`settings-outline speech-inline-btn ${recordingShortcut ? 'is-recording' : ''}`}
                  data-shortcut-recording={recordingShortcut ? 'true' : undefined}
                  onClick={() => setRecordingShortcut((prev) => !prev)}
                >
                  {recordingShortcut ? '按下组合键…' : '更改'}
                </button>
              </div>
            }
          />

          <PreferenceRow
            title="触发模式"
            description={activeModeSpec.hint(formatShortcut(combo))}
            control={
              <SegmentedOptions
                label="听写触发模式"
                value={settings.triggerMode}
                options={TRIGGER_MODES.map(({ value, label }) => ({ value, label }))}
                onChange={(value) => void updateSettings({ triggerMode: value })}
              />
            }
          />
        </PreferenceGroup>

        {/* 2. 语音模型 */}
        <PreferenceGroup
          title="语音模型"
          actions={
            <SegmentedOptions
              label="语音模型运行位置"
              value={settings.engine}
              options={ENGINE_OPTIONS}
              onChange={(value) => void updateSettings({ engine: value })}
            />
          }
        >
          {settings.engine === 'local' ? (
            <div className="speech-local-models">
              <div className="speech-local-toolbar">
                <span className="speech-local-storage">
                  已占空间：{formatBytes(state.localDiskUsageBytes)}
                </span>
                <div className="speech-inline-group">
                  <span className="speech-local-storage">下载源</span>
                  <Select
                    label="模型下载源"
                    value={settings.downloadMirror}
                    options={MIRROR_OPTIONS}
                    onChange={(value) => void updateSettings({ downloadMirror: value as SpeechDownloadMirror })}
                  />
                </div>
              </div>

              <div className="speech-model-table" role="table" aria-label="本地语音模型列表">
                <div className="speech-model-row is-header" role="row">
                  <span role="columnheader">模型</span>
                  <span role="columnheader">质量</span>
                  <span role="columnheader">大小</span>
                  <span role="columnheader" aria-label="操作" />
                </div>
                {state.localModels.map((model) => {
                  const progress = liveProgress[model.id] || model.downloadProgress;
                  const isSelected = model.installed && settings.localModelId === model.id;
                  return (
                    <div
                      key={model.id}
                      className={`speech-model-row ${!model.supported ? 'is-unsupported' : ''} ${isSelected ? 'is-selected' : ''}`}
                      role="row"
                    >
                      <div className="speech-model-name-col" role="cell">
                        <div className="speech-model-title-line">
                          <strong>{model.name}</strong>
                          {model.recommended && <span className="speech-badge is-recommended">推荐</span>}
                          {isSelected && <span className="speech-badge is-active-model">使用中</span>}
                        </div>
                        <p>{model.description}</p>
                        {progress && (
                          <div className="speech-download-progress">
                            <div className="speech-download-bar-track">
                              <div className="speech-download-bar-fill" style={{ width: `${progress.percent}%` }} />
                            </div>
                            <span>
                              {progress.stage === 'verifying'
                                ? '校验中…'
                                : progress.stage === 'extracting'
                                  ? '解压中…'
                                  : `${progress.percent}%${progress.speedBytesPerSec ? ` · ${formatSpeed(progress.speedBytesPerSec)}` : ''}`}
                            </span>
                          </div>
                        )}
                      </div>
                      <span className={`speech-model-quality is-${model.quality}`} role="cell">
                        {QUALITY_LABELS[model.quality]}
                      </span>
                      <span className="speech-model-size" role="cell">{model.sizeLabel}</span>
                      <div className="speech-model-action" role="cell">
                        {progress ? (
                          <button
                            type="button"
                            className="settings-outline speech-inline-btn"
                            onClick={() => void handleCancelDownload(model.id)}
                          >
                            <X size={12} aria-hidden="true" />
                            取消
                          </button>
                        ) : model.installed ? (
                          <div className="speech-inline-group">
                            {isSelected ? (
                              <span className="speech-selected-check" aria-label="当前使用中">
                                <Check size={14} aria-hidden="true" />
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="settings-outline speech-inline-btn"
                                onClick={() => void updateSettings({ localModelId: model.id })}
                              >
                                启用
                              </button>
                            )}
                            <button
                              type="button"
                              className="speech-icon-btn"
                              title={`删除 ${model.name} 释放磁盘空间`}
                              aria-label={`删除本地模型 ${model.name}`}
                              onClick={() => void handleDeleteModel(model.id, model.name)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className={model.recommended ? 'primary-button speech-inline-btn' : 'settings-outline speech-inline-btn'}
                            onClick={() => void handleDownloadModel(model.id, model.name)}
                          >
                            <Download size={12} aria-hidden="true" />
                            下载
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="speech-cloud-panel">
              <PreferenceRow
                title="服务来源"
                description="复用已配置的 OpenAI 兼容密钥"
                control={
                  <div className="speech-inline-group">
                    <Select
                      label="云端语音服务来源"
                      value={settings.cloudProviderId}
                      options={cloudProviderOptions}
                      onChange={(value) => {
                        setCloudTestResult(null);
                        void updateSettings({ cloudProviderId: value });
                      }}
                    />
                    <button type="button" className="settings-outline speech-inline-btn" onClick={onOpenModels}>
                      管理密钥
                    </button>
                  </div>
                }
              />

              <PreferenceRow
                title="转写模型"
                description="支持常用预设或自定义模型 ID"
                control={
                  <div className="speech-inline-group">
                    <input
                      type="text"
                      className="settings-input speech-model-input"
                      value={settings.cloudModelId}
                      placeholder="gpt-4o-mini-transcribe"
                      spellCheck={false}
                      onChange={(event) => setState((prev) => prev
                        ? { ...prev, settings: { ...prev.settings, cloudModelId: event.target.value } }
                        : prev)}
                      onBlur={(event) => void updateSettings({ cloudModelId: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          const nextModel = event.currentTarget.value;
                          void updateSettings({ cloudModelId: nextModel }).then(() => {
                            if (settings.cloudProviderId) void handleTestCloud();
                          });
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="settings-outline speech-inline-btn"
                      disabled={testingCloud || !settings.cloudProviderId}
                      onClick={() => void handleTestCloud()}
                    >
                      <RefreshCw size={13} className={testingCloud ? 'is-spinning' : ''} aria-hidden="true" />
                      {testingCloud ? '测试中…' : '测试'}
                    </button>
                  </div>
                }
              />

              <div className="speech-preset-strip">
                <div className="speech-preset-chips">
                  {state.cloudModelPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`speech-chip ${settings.cloudModelId === preset.id ? 'is-active' : ''}`}
                      title={preset.description}
                      onClick={() => void updateSettings({ cloudModelId: preset.id })}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                {cloudTestResult && (
                  <p className={`speech-test-result ${cloudTestResult.ok ? 'is-ok' : 'is-error'}`}>
                    {cloudTestResult.ok && <CheckCircle2 size={13} aria-hidden="true" />}
                    {cloudTestResult.message}
                  </p>
                )}
              </div>
            </div>
          )}

          <PreferenceRow
            title="语言"
            description="优先识别语种与推荐评分依据"
            control={
              <Select
                label="听写语言"
                value={settings.language}
                options={state.languages.map((item) => ({ value: item.id, label: item.label }))}
                onChange={(value) => void updateSettings({ language: value })}
              />
            }
          />
        </PreferenceGroup>

        {/* 3. 麦克风 */}
        <PreferenceGroup title="麦克风" summary={`${activeDeviceLabel} · 静音 ${silenceLabel}后停止`} defaultOpen>
          <PreferenceRow
            title="输入设备"
            description="默认跟随系统设置"
            control={
              <div className="speech-inline-group">
                <Select
                  label="麦克风输入设备"
                  value={settings.microphoneDeviceId}
                  options={deviceOptions}
                  onChange={(value) => void updateSettings({ microphoneDeviceId: value })}
                />
                <button
                  type="button"
                  className={`settings-outline speech-inline-btn ${testingMic ? 'is-active' : ''}`}
                  onClick={() => void handleToggleMicTest()}
                >
                  {testingMic ? <Volume2 size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                  {testingMic ? '停止' : '测试'}
                </button>
              </div>
            }
          />

          {testingMic && (
            <div className="speech-mic-meter" aria-label="麦克风实时音量">
              <span>请说话：</span>
              <div className="speech-mic-meter-track">
                <div className="speech-mic-meter-fill" style={{ width: `${Math.round(micLevel * 100)}%` }} />
              </div>
            </div>
          )}

          <PreferenceRow
            title="静音后停止"
            description="停止说话时自动结束听写"
            control={
              <Select
                label="静音后自动停止时间"
                value={String(settings.silenceTimeoutSec)}
                options={SILENCE_OPTIONS}
                onChange={(value) => void updateSettings({ silenceTimeoutSec: Number(value) })}
              />
            }
          />
        </PreferenceGroup>

        {/* 4. 词语 */}
        <PreferenceGroup
          title="词语"
          summary={`${settings.removeFillers ? '移除语气词' : '保留语气词'} · ${totalVocabCount} 个词条`}
          defaultOpen
        >
          <PreferenceRow
            title="移除语气词"
            description="去掉“嗯”“呃”“啊”等填充词"
            control={
              <SpeechSwitch
                checked={settings.removeFillers}
                disabled={saving}
                label="移除语气词"
                onToggle={() => void updateSettings({ removeFillers: !settings.removeFillers })}
              />
            }
          />

          <PreferenceRow
            title="将仓库名用作提示"
            description={state.repoHints.length > 0 ? `当前：${state.repoHints.join('、')}` : '帮助识别当前仓库名称'}
            control={
              <SpeechSwitch
                checked={settings.useRepoNameHint}
                disabled={saving}
                label="将仓库名用作提示"
                onToggle={() => void updateSettings({ useRepoNameHint: !settings.useRepoNameHint })}
              />
            }
          />

          <div className="speech-vocab-block">
            <div className="speech-vocab-head">
              <div>
                <h3>自定义词汇</h3>
                <p>纠正专有名称与代码术语的拼写</p>
              </div>
              <div className="speech-inline-group">
                <div className="settings-segments" role="tablist" aria-label="词汇作用域">
                  <button
                    type="button"
                    role="tab"
                    aria-pressed={vocabScope === 'global'}
                    aria-selected={vocabScope === 'global'}
                    onClick={() => setVocabScope('global')}
                  >
                    个人 · {state.vocabulary.global.length}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    disabled={!workspace}
                    aria-pressed={vocabScope === 'workspace'}
                    aria-selected={vocabScope === 'workspace'}
                    onClick={() => setVocabScope('workspace')}
                    title={workspace || '请先打开工作区'}
                  >
                    {repoLabel || '当前仓库'} · {state.vocabulary.workspace.length}
                  </button>
                </div>
                {vocabScope === 'workspace' && workspace && state.vocabulary.workspace.length > 0 && (
                  <button
                    type="button"
                    className="settings-outline speech-inline-btn"
                    title={`导出到 ${window.piApi.projectDataDir || '.weave'}/speech-vocabulary.json 便于团队随仓库共享`}
                    onClick={() => void handleExportVocab()}
                  >
                    <FolderUp size={13} aria-hidden="true" />
                    导出共享
                  </button>
                )}
              </div>
            </div>

            <form className="speech-vocab-form" onSubmit={(event) => void handleAddVocab(event)}>
              <input
                type="text"
                className="settings-input"
                placeholder="词语或代码术语"
                value={termInput}
                onChange={(event) => setTermInput(event.target.value)}
              />
              <input
                type="text"
                className="settings-input"
                placeholder="听成（可选，逗号分隔）"
                value={misheardInput}
                onChange={(event) => setMisheardInput(event.target.value)}
              />
              <button type="submit" className="settings-outline speech-inline-btn" disabled={addingVocab}>
                <Plus size={13} aria-hidden="true" />
                添加
              </button>
            </form>

            {vocabScope === 'workspace' && state.suggestedTerms.length > 0 && (
              <div className="speech-suggestions-row">
                <span className="speech-suggestions-label">仓库推荐：</span>
                <div className="speech-preset-chips">
                  {state.suggestedTerms.map((term) => (
                    <button
                      key={term}
                      type="button"
                      className="speech-chip"
                      title={`点击加入「${repoLabel}」词汇表`}
                      onClick={() => void addTerm(term)}
                    >
                      + {term}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {visibleVocab.length > 0 && (
              <ul className="speech-vocab-list">
                {visibleVocab.map((entry) => (
                  <li key={entry.id} className="speech-vocab-item">
                    <div className="speech-vocab-item-text">
                      <code>{entry.term}</code>
                      {entry.misheard.length > 0 && (
                        <span className="speech-vocab-misheard">← {entry.misheard.join(' / ')}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="speech-icon-btn"
                      onClick={() => void handleDeleteVocab(entry.id)}
                      aria-label={`删除词条 ${entry.term}`}
                      title="删除"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </PreferenceGroup>

        {/* 5. 整理 */}
        <PreferenceGroup
          title="整理"
          summary={settings.aiCleanupEnabled
            ? (settings.aiCleanupStyle === 'structured' ? 'AI 整理 · 清晰排版' : 'AI 整理 · 克制修正')
            : '已关闭'}
          defaultOpen
        >
          <PreferenceRow
            title="AI 整理"
            description="修正标点与口头更正；仅发送纯文本给 Pi，从不发送音频"
            control={
              <SpeechSwitch
                checked={settings.aiCleanupEnabled}
                disabled={saving}
                label="启用 AI 整理"
                onToggle={() => void updateSettings({ aiCleanupEnabled: !settings.aiCleanupEnabled })}
              />
            }
          />

          {settings.aiCleanupEnabled && (
            <>
              <PreferenceRow
                title="整理模型"
                description="超时 6 秒自动回退原文"
                control={
                  <Select
                    label="AI 整理模型"
                    value={settings.aiCleanupModelRef}
                    options={cleanupModelOptions}
                    onChange={(value) => void updateSettings({ aiCleanupModelRef: value })}
                  />
                }
              />
              <PreferenceRow
                title="整理风格"
                control={
                  <Select
                    label="AI 整理风格"
                    value={settings.aiCleanupStyle}
                    options={CLEANUP_STYLE_OPTIONS}
                    onChange={(value) => void updateSettings({ aiCleanupStyle: value as SpeechSettingsModel['aiCleanupStyle'] })}
                  />
                }
              />
            </>
          )}
        </PreferenceGroup>

        {/* 6. 高级 */}
        <PreferenceGroup
          title="高级"
          summary={`${settings.useGpu ? '使用 GPU' : '仅 CPU'} · 驻留 ${keepLoadedLabel}`}
          defaultOpen={settings.engine === 'local'}
        >
          <PreferenceRow
            title="使用 GPU"
            description="本地听写导致卡顿时可关闭（异常时自动回退 CPU）"
            control={
              <SpeechSwitch
                checked={settings.useGpu}
                disabled={saving}
                label="本地听写使用 GPU"
                onToggle={() => void updateSettings({ useGpu: !settings.useGpu })}
              />
            }
          />

          <PreferenceRow
            title="保持模型加载"
            description="驻留期间可立即开始听写"
            control={
              <Select
                label="保持模型加载时长"
                value={String(settings.keepLoadedMinutes)}
                options={KEEP_LOADED_OPTIONS}
                onChange={(value) => void updateSettings({ keepLoadedMinutes: Number(value) })}
              />
            }
          />
        </PreferenceGroup>

        {state.recentHistory.length > 0 && (
          <PreferenceGroup title="最近听写" summary={`${state.recentHistory.length} 条（仅存内存）`}>
            <ul className="speech-history-list">
              {state.recentHistory.map((item, idx) => (
                <li key={item.id || idx} className="speech-history-item">
                  <div className="speech-history-meta">
                    {item.aiCleaned && <span className="speech-badge"><Sparkles size={11} aria-hidden="true" /> AI 整理</span>}
                    <span>{Math.max(1, Math.round(item.durationMs / 1000))}s</span>
                  </div>
                  <p>{item.text}</p>
                </li>
              ))}
            </ul>
          </PreferenceGroup>
        )}
      </div>
      {confirmation.dialog}
    </div>
  );
}
