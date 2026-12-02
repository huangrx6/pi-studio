import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import type { ModelOption } from '../../types/model-types';

type TitleSettings = {
  enabled: boolean;
  modelRef: string;
  customPrompt: string;
};

type TitleTestState = {
  ok: boolean;
  title: string;
  modelName: string;
  error?: string;
};

const DEFAULT_SETTINGS: TitleSettings = {
  enabled: true,
  modelRef: '',
  customPrompt: '',
};

let cachedSettings: TitleSettings | undefined;

type Props = {
  models?: ModelOption[];
};

export function ConversationTitleSettings({ models = [] }: Props) {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const promptId = useId();
  const [saved, setSaved] = useState<TitleSettings>(cachedSettings ?? DEFAULT_SETTINGS);
  const [promptDraft, setPromptDraft] = useState<string>(cachedSettings?.customPrompt ?? '');
  const [busy, setBusy] = useState<'save' | 'test' | ''>('');
  const [testResult, setTestResult] = useState<TitleTestState | null>(null);
  const generation = useRef(0);
  const normalizedDraft = promptDraft.trim();
  const promptDirty = normalizedDraft !== saved.customPrompt;
  const promptDirtyRef = useRef(promptDirty);
  promptDirtyRef.current = promptDirty;

  useSettingsDraftGuard({ label: '会话命名提示词', dirty: promptDirty });

  useEffect(() => {
    const id = ++generation.current;
    if (typeof window.piApi?.conversationTitleSettings !== 'function') return;
    void window.piApi.conversationTitleSettings()
      .then((next) => {
        if (id !== generation.current || !next) return;
        cachedSettings = next;
        setSaved(next);
        if (!promptDirtyRef.current) setPromptDraft(next.customPrompt);
      })
      .catch(() => { /* Keep cached or default settings if unavailable. */ });
    return () => { ++generation.current; };
  }, []);

  const modelOptions = useMemo<SelectOption[]>(() => {
    const list: SelectOption[] = [
      { value: '', label: '跟随当前会话模型', description: '使用该会话当前所选模型生成名称' },
      ...models.map((item) => ({
        value: item.id,
        label: item.name,
        description: item.providerName,
      })),
    ];
    if (saved.modelRef && !models.some((item) => item.id === saved.modelRef)) {
      list.push({
        value: saved.modelRef,
        label: `${saved.modelRef}（不可用）`,
        description: '该模型已停用或移除，实际将回退到当前会话模型',
        disabled: true,
      });
    }
    return list;
  }, [models, saved.modelRef]);

  const activeModelLabel = saved.modelRef
    ? (models.find((item) => item.id === saved.modelRef)?.name || '已指定模型（不可用）')
    : '跟随当前会话模型';
  const groupSummary = saved.enabled
    ? `${activeModelLabel}${saved.customPrompt ? ' · 自定义提示词' : ''}`
    : '已关闭';

  async function savePatch(patch: Partial<TitleSettings>, notice: string) {
    if (busy === 'test' || typeof window.piApi?.saveConversationTitleSettings !== 'function') return;
    const id = ++generation.current;
    const previous = saved;
    const optimistic = { ...saved, ...patch };
    cachedSettings = optimistic;
    setSaved(optimistic);
    if (patch.customPrompt !== undefined) setPromptDraft(patch.customPrompt);
    if (patch.enabled === false) setTestResult(null);
    try {
      const next = await window.piApi.saveConversationTitleSettings(patch);
      if (id !== generation.current) return;
      cachedSettings = next;
      setSaved(next);
      if (patch.customPrompt !== undefined) setPromptDraft(next.customPrompt);
      if (patch.enabled === false) setTestResult(null);
      showToast(notice);
    } catch (error) {
      if (id !== generation.current) return;
      cachedSettings = previous;
      setSaved(previous);
      if (patch.customPrompt !== undefined) setPromptDraft(previous.customPrompt);
      showToast(`保存失败：${errorText(error)}`, 'error');
    }
  }

  async function runTest() {
    if (busy || typeof window.piApi?.testConversationTitle !== 'function') return;
    const id = ++generation.current;
    setBusy('test');
    setTestResult(null);
    try {
      const result = await window.piApi.testConversationTitle({
        modelRef: saved.modelRef,
        customPrompt: normalizedDraft,
      });
      if (id !== generation.current) return;
      setTestResult({
        ok: result.ok,
        title: result.title,
        modelName: result.modelName || activeModelLabel,
        error: result.error,
      });
      if (!result.ok && result.error) {
        showToast(result.error, 'error');
      }
    } catch (error) {
      if (id !== generation.current) return;
      const message = errorText(error);
      setTestResult({ ok: false, title: '', modelName: activeModelLabel, error: message });
      showToast(message, 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  const hasCustomPrompt = Boolean(saved.customPrompt || normalizedDraft);

  return (
    <PreferenceGroup title="会话命名" summary={groupSummary} defaultOpen>
      <PreferenceRow
        title="AI 自动命名"
        description="首条消息后自动提炼会话标题。"
        className="general-setting-row"
        copyClassName="general-setting-label"
        descriptionClassName="general-setting-description"
        controlClassName="general-setting-control"
        control={
          <button
            type="button"
            className={`switch ${saved.enabled ? 'is-on' : ''}`}
            role="switch"
            aria-checked={saved.enabled}
            aria-label="AI 自动命名"
            disabled={busy === 'save'}
            onClick={() => void savePatch({ enabled: !saved.enabled }, saved.enabled ? '已关闭 AI 自动命名' : '已开启 AI 自动命名')}
          >
            <span />
          </button>
        }
      />
      {saved.enabled && (
        <>
          <PreferenceRow
            title="命名模型"
            description="默认跟随当前对话模型。"
            className="general-setting-row"
            copyClassName="general-setting-label"
            descriptionClassName="general-setting-description"
            controlClassName="general-setting-control general-title-model-control"
            control={
              <Select
                label="会话命名模型"
                value={saved.modelRef}
                options={modelOptions}
                disabled={busy !== ''}
                onChange={(value) => void savePatch({ modelRef: value }, '命名模型已保存')}
              />
            }
          />
          <div className="general-title-prompt-block">
            <div className="general-title-prompt-head">
              <label htmlFor={promptId} className="general-title-prompt-label">自定义提示词</label>
              <p className="general-setting-description">
                留空使用内置规则；可指定语言、字数或风格。
              </p>
            </div>
            <textarea
              id={promptId}
              className="general-title-prompt-input"
              rows={3}
              maxLength={2000}
              disabled={busy === 'save'}
              value={promptDraft}
              placeholder="默认：使用与问题相同的语言，中文优先 8–16 字（最多 24 字），突出任务或主题。"
              onChange={(event) => {
                setPromptDraft(event.target.value);
                setTestResult(null);
              }}
            />
            <div className="general-title-prompt-foot">
              <div className="general-title-test-status" aria-live="polite">
                {testResult && (
                  testResult.ok ? (
                    <span className="general-title-test-ok">
                      示例结果：「{testResult.title}」
                      {testResult.modelName ? ` · ${testResult.modelName}` : ''}
                    </span>
                  ) : (
                    <span className="general-title-test-error">
                      {testResult.error || '测试生成失败'}
                    </span>
                  )
                )}
              </div>
              <div className="general-title-prompt-actions">
                <button
                  type="button"
                  className="settings-outline"
                  disabled={busy !== ''}
                  onClick={() => void runTest()}
                >
                  {busy === 'test' && <LoadingIndicator />}
                  测试生成
                </button>
                {hasCustomPrompt && (
                  <button
                    type="button"
                    className="settings-outline"
                    disabled={busy !== ''}
                    onClick={async () => {
                      const ok = await confirmation.confirm({
                        title: saved.customPrompt ? '确认恢复默认命名规则？' : '放弃未保存的命名提示词？',
                        description: saved.customPrompt
                          ? '恢复后将清空自定义命名提示词并改用默认规则。'
                          : '取消后将清空当前尚未保存的提示词内容。',
                        cancelLabel: '继续编辑',
                        confirmLabel: saved.customPrompt ? '确认恢复默认' : '放弃修改',
                        tone: 'danger',
                        kind: 'discard',
                      });
                      if (!ok) return;
                      if (!saved.customPrompt) {
                        setPromptDraft('');
                        setTestResult(null);
                        return;
                      }
                      void savePatch({ customPrompt: '' }, '已恢复默认命名规则');
                    }}
                  >
                    恢复默认
                  </button>
                )}
                {promptDirty && (
                  <>
                    <button
                      type="button"
                      className="settings-outline"
                      disabled={busy !== ''}
                      onClick={async () => {
                        const ok = await confirmation.confirm({
                          title: '放弃未保存的命名提示词修改？',
                          description: '取消后将恢复到上次保存的命名提示词。',
                          cancelLabel: '继续编辑',
                          confirmLabel: '放弃修改',
                          tone: 'danger',
                          kind: 'discard',
                        });
                        if (ok) {
                          setPromptDraft(saved.customPrompt);
                          setTestResult(null);
                        }
                      }}
                    >
                      取消修改
                    </button>
                    <button
                      type="button"
                      className="settings-primary"
                      disabled={busy !== ''}
                      onClick={async () => {
                        const ok = await confirmation.confirm({
                          title: '确认保存会话命名提示词？',
                          description: '保存后，新对话将按当前提示词自动生成标题。',
                          cancelLabel: '返回修改',
                          confirmLabel: '确认保存',
                          kind: 'save',
                        });
                        if (ok) void savePatch({ customPrompt: normalizedDraft }, '命名提示词已保存');
                      }}
                    >
                      {busy === 'save' && <LoadingIndicator />}
                      保存提示词
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      {confirmation.dialog}
    </PreferenceGroup>
  );
}
