import { LoadingState } from '../../shared/ui/LoadingState';
import { useEffect, useRef, useState } from 'react';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { SecretVaultBadge } from '../../shared/settings/SettingsEmptyVisuals';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import './styles/secret-vault.css';

type SecretName = { name: string; updatedAt: number };

/**
 * The renderer only receives secret names and update timestamps. Secret values
 * stay behind the main-process safeStorage boundary and are referenced in
 * prompts through the `{{secret:NAME}}` placeholder.
 */
export function SecretVaultSettings() {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [items, setItems] = useState<SecretName[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const replacing = items.some((item) => item.name === name.trim().toUpperCase());
  const copyRequest = useRef(0);

  async function load() {
    setLoading(true);
    try {
      const next = await window.piApi.listSecrets();
      setItems(Array.isArray(next) ? next : []);
      setLoadError('');
    } catch (cause) {
      setLoadError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);
  useEffect(() => () => { copyRequest.current += 1; }, []);

  function openEditor(existingName = '') {
    setName(existingName);
    setValue('');
    setEditorError(null);
    setEditorOpen(true);
  }

  async function copyReference(secretName: string) {
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(`{{secret:${secretName}}}`);
      if (request === copyRequest.current) showToast(`已复制 {{secret:${secretName}}}`, 'success');
    } catch (cause) {
      if (request === copyRequest.current) showToast(errorText(cause), 'error');
    }
  }

  async function save() {
    const normalizedName = name.trim().toUpperCase();
    if (busy || loading || loadError || !normalizedName || !value) return;
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await window.piApi.setSecret({ name: normalizedName, value });
      setItems(current => [...current.filter(item => item.name !== saved.name), saved].sort((left, right) => {
        if (left.name === right.name) return 0;
        return left.name < right.name ? -1 : 1;
      }));
      setName('');
      setValue('');
      setEditorOpen(false);
      showToast(`密钥 ${normalizedName} 已加密保存`, 'success');
    } catch (cause) {
      setEditorError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: SecretName) {
    const accepted = await confirmation.confirm({
      title: `删除密钥 ${item.name}？`,
      description: '删除后，使用该引用占位符的工具调用将无法再自动填充此密钥；历史对话内容不会改变。',
      confirmLabel: '删除密钥',
      tone: 'danger',
    });
    if (!accepted || busy) return;
    setBusy(true);
    try {
      await window.piApi.removeSecret(item.name);
      setItems(current => current.filter(entry => entry.name !== item.name));
      showToast(`已删除密钥 ${item.name}`, 'success');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setBusy(false);
    }
  }

  return <div className="settings-preference-page secret-vault-page">
    <SettingsPageHeader
      title="密钥管理"
      iconPosition="end"
      meta="在系统钥匙串加密保存密钥，以 {{secret:名称}} 引用。"
      actions={
        <button
          type="button"
          className="settings-add-button"
          disabled={loading || Boolean(loadError)}
          onClick={() => openEditor('')}
        >
          <Plus aria-hidden="true" /> 新增密钥
        </button>
      }
      icon={<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19.5 4.5a8 8 0 0 0-7.5 11L4 23.5V28h4.5l2.5-2.5v-3h3l3.5-3.5a8 8 0 1 0 2-14.5z" />
        <circle cx="22" cy="10.5" r="1.75" />
      </svg>}
    />
    <div className="settings-preference-groups">
      <PreferenceGroup
        title="已保存的密钥"
        actions={!loading && !loadError && items.length > 0 && <span className="secret-vault-count">{items.length} 项</span>}
      >
        {loading ? <LoadingState variant="section">正在读取密钥…</LoadingState>
          : loadError ? <div className="secret-vault-load-error"><p role="alert">{loadError}</p>
            <button type="button" className="settings-outline" onClick={() => void load()}>重试</button></div>
          : items.length > 0
          ? <div className="secret-vault-list" aria-label="已保存的密钥">
            {items.map((item) => <div key={item.name} className="secret-vault-row">
              <span className="secret-vault-ref">
                <strong>{item.name}</strong>
                <code>{`{{secret:${item.name}}}`}</code>
              </span>
              <small title="最近更新">{new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small>
              <button
                type="button"
                className="icon-button"
                aria-label={`复制密钥引用 ${item.name}`}
                title="复制引用占位符"
                onClick={() => void copyReference(item.name)}
              ><Copy /></button>
              <button
                type="button"
                className="icon-button"
                aria-label={`更新密钥 ${item.name}`}
                title="更新密钥值"
                onClick={() => openEditor(item.name)}
              ><Pencil /></button>
              <button
                type="button"
                className="icon-button resource-delete"
                aria-label={`删除密钥 ${item.name}`}
                title="删除密钥"
                disabled={busy}
                onClick={() => void remove(item)}
              ><Trash2 /></button>
            </div>)}
          </div>
          : <SettingsEmptyState
              variant="inline"
              bare
              className="secret-vault-empty"
              visual={<SecretVaultBadge />}
              title="还没有保存任何密钥"
              description="把常用的 API 密钥或账号密码加密存在这里，需要时复制占位符即可安全引用。"
              aside={<code className="empty-state-pill">{'{{secret:NAME}}'}</code>}
              actions={
                <button type="button" className="settings-save" onClick={() => openEditor('')}>
                  <Plus aria-hidden="true" /> 新增密钥
                </button>
              }
            />}
      </PreferenceGroup>
    </div>

    {editorOpen && (
      <SettingsDialog
        title={replacing ? `更新密钥 ${name.trim().toUpperCase()}` : '新增密钥'}
        description="密钥值仅加密保存在系统钥匙串中，界面不会再明文回显。"
        action={replacing ? '更新密钥' : '保存密钥'}
        busyAction="正在加密保存…"
        busy={busy}
        loading={false}
        unavailable={!name.trim() || !value}
        error={editorError}
        onClose={() => setEditorOpen(false)}
        onSubmit={() => { void save(); }}
      >
        <div className="secret-vault-form">
          <label>
            <span>名称</span>
            <input
              value={name}
              aria-describedby="secret-name-hint"
              maxLength={64}
              pattern="[A-Z][A-Z0-9_]{0,63}"
              title="以英文字母开头，可包含大写字母、数字和下划线"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="例如：OPENAI_API_KEY"
              onChange={(event) => setName(event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
            />
          </label>
          <label>
            <span>密钥值</span>
            <input
              type="password"
              value={value}
              maxLength={65_536}
              autoComplete="new-password"
              placeholder={replacing ? '输入新的密钥值（将覆盖旧值）' : '输入要加密保存的值'}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="secret-vault-submit-copy">
            <span className="secret-vault-hint" id="secret-name-hint">
              {replacing ? '保存后将替换同名密钥' : '大写字母开头，支持数字与下划线'}
            </span>
            {name.trim() && <code className="secret-vault-preview">{`{{secret:${name.trim().toUpperCase()}}}`}</code>}
          </div>
        </div>
      </SettingsDialog>
    )}

    {confirmation.dialog}
  </div>;
}
