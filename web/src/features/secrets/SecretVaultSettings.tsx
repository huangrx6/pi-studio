import { LoadingState } from '../../shared/ui/LoadingState';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Cpu, Import, KeyRound, LockKeyhole, MessageSquare, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup } from '../../shared/settings/PreferenceGroup';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { SecretSummary } from '../../types/global';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { CredentialMigrationDialog } from './CredentialMigrationDialog';
import './styles/secret-vault.css';

function usageLabel(use: NonNullable<SecretSummary['uses']>[number]) {
  if (use.kind === 'provider') return '模型 · ' + use.id;
  return 'MCP · ' + use.id + (use.kind === 'env' ? ' · 环境变量 ' : ' · 请求头 ') + use.field;
}

export function SecretVaultSettings() {
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const [items, setItems] = useState<SecretSummary[]>([]);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<SecretSummary>();
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [copiedName, setCopiedName] = useState('');
  const copiedTimer = useRef<number>();
  const replacing = Boolean(editing);
  const duplicate = !editing && items.some(item => item.name === name);
  const validName = /^[A-Z][A-Z0-9_]{0,63}$/.test(name);
  const valid = !duplicate && validName && Boolean(value.trim());
  const needle = query.trim().toLowerCase();
  const visible = items.filter(item => !needle || [item.name, ...(item.uses ?? []).map(usageLabel)]
    .some(text => text.toLowerCase().includes(needle)));
  const copyRequest = useRef(0);

  async function load() {
    setLoading(true);
    try {
      const next = await window.piApi.listSecrets({ includeUsage: true });
      setItems(Array.isArray(next) ? next : []);
      setLoadError('');
    } catch (cause) {
      setLoadError(errorText(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);
  useEffect(() => () => {
    copyRequest.current += 1;
    window.clearTimeout(copiedTimer.current);
  }, []);

  function closeEditor() {
    setValue('');
    setName('');
    setEditing(undefined);
    setEditorOpen(false);
  }

  function openEditor(item?: SecretSummary) {
    setEditing(item);
    setName(item?.name ?? '');
    setValue('');
    setEditorError(null);
    setEditorOpen(true);
  }

  async function copyReference(secretName: string) {
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(`{{secret:${secretName}}}`);
      if (request === copyRequest.current) {
        setCopiedName(secretName);
        window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopiedName(''), 1600);
        showToast(`已复制 {{secret:${secretName}}}`, 'success');
      }
    } catch (cause) {
      if (request === copyRequest.current) showToast(errorText(cause), 'error');
    }
  }

  async function save() {
    if (busy || loading || loadError || !valid) return;
    setBusy(true);
    setEditorError(null);
    try {
      const saved = await window.piApi.setSecret({ name, value });
      setItems(current => [...current.filter(item => item.name !== saved.name), { ...saved, uses: editing?.uses }]
        .sort((left, right) => left.name.localeCompare(right.name)));
      closeEditor();
      setQuery('');
      if (saved.refreshFailed) showToast('密钥已保存，部分 MCP 连接未能刷新，请到 MCP 设置中重新连接。', 'warning');
      else showToast(`密钥 ${name} 已加密保存`, 'success');
    } catch (cause) {
      setEditorError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: SecretSummary) {
    const accepted = await confirmation.confirm({
      title: `删除密钥 ${item.name}？`,
      description: '删除后，历史对话中的引用会保留，但工具将无法再使用此密钥。',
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
      void load();
    } finally {
      setBusy(false);
    }
  }

  return <div className="settings-preference-page secret-vault-page">
    <SettingsPageHeader
      title="密钥管理"
      iconName="secrets"
      iconPosition="end"
      meta="密钥在本机加密保存，所有工作区共用。更新一次，关联配置即可使用新值。"
    />
    <div className="settings-preference-groups">
      <PreferenceGroup
        title="已保存的密钥"
        actions={<>
          {items.length > 0 && <span className="secret-vault-count">{items.length} 项</span>}
          <button type="button" className="settings-outline migration-open" disabled={busy || loading || Boolean(loadError)}
            onClick={() => setMigrationOpen(true)}><Import aria-hidden="true" />迁移已有密钥</button>
          <button type="button" className="primary-button" disabled={busy || loading || Boolean(loadError)}
            onClick={() => openEditor()}><Plus aria-hidden="true" />新增密钥</button>
        </>}
      >
        {loading ? <LoadingState variant="section">正在读取密钥…</LoadingState>
          : loadError ? <div className="secret-vault-load-error"><p role="alert">{loadError}</p>
            <button type="button" className="settings-outline" onClick={() => void load()}>重试</button></div>
          : items.length ? <>
            {(items.length > 4 || query) && <input className="secret-vault-search" type="search"
              aria-label="搜索密钥或关联配置" placeholder="搜索密钥名称、模型来源或 MCP 字段" value={query}
              onChange={event => setQuery(event.target.value)} />}
            {!visible.length && <p className="secret-vault-hint" role="status">没有匹配的密钥</p>}
            <div className="secret-vault-list">
              {visible.map(item => {
                const linked = Boolean(item.uses?.length);
                const copied = copiedName === item.name;
                const removeHint = linked ? '请先在下方列出的配置中移除引用' : '删除密钥';
                return <div key={item.name} className="secret-vault-row">
                  <div className="secret-vault-ref">
                    <div className="secret-vault-title-row">
                      <strong>{item.name}</strong>
                      <small>更新于 {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small>
                    </div>
                    <div className="secret-vault-uses">
                      {linked ? item.uses?.map(use => <span key={JSON.stringify(use)}>{usageLabel(use)}</span>)
                        : <small>未关联模型或 MCP</small>}
                    </div>
                  </div>
                  <div className="secret-vault-actions">
                    <button type="button" className={`icon-button${copied ? ' is-copied' : ''}`} aria-label={'复制密钥引用 ' + item.name}
                      title={'复制引用 {{secret:' + item.name + '}}'} onClick={() => void copyReference(item.name)}>
                      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    </button>
                    <button type="button" className="icon-button" aria-label={'更新密钥 ' + item.name}
                      title="更新密钥值" disabled={busy} onClick={() => openEditor(item)}><Pencil aria-hidden="true" /></button>
                    <span title={removeHint}><button type="button" className="icon-button resource-delete"
                      aria-label={'删除密钥 ' + item.name} aria-description={removeHint}
                      disabled={busy || linked} onClick={() => void remove(item)}><Trash2 aria-hidden="true" /></button></span>
                  </div>
                </div>;
              })}
            </div>
          </> : <div className="secret-vault-empty">
            <KeyRound aria-hidden="true" />
            <strong>还没有保存密钥</strong>
            <span>可以迁移模型和 MCP 中已有的凭据，或新增 API Key 和访问令牌。</span>
          </div>}
      </PreferenceGroup>
      <PreferenceGroup title="如何使用密钥">
        <div className="secret-vault-guide">
          <Cpu aria-hidden="true" /><div><strong>模型配置</strong><p>在来源的 API Key 旁选择密钥。</p></div>
          <code>{'{{secret:API_KEY}}'}</code>
        </div>
        <div className="secret-vault-guide">
          <Plug aria-hidden="true" /><div><strong>MCP 服务</strong><p>在环境变量或 HTTP 请求头中插入引用。</p></div>
          <code>{'Authorization=Bearer {{secret:API_KEY}}'}</code>
        </div>
        <div className="secret-vault-guide">
          <MessageSquare aria-hidden="true" /><div><strong>对话工具</strong><p>输入 <code>{'{{'}</code> 选择密钥。工具使用前需确认。</p></div>
          <code>{'使用 {{secret:API_KEY}} 调用接口'}</code>
        </div>
        <div className="secret-vault-note"><LockKeyhole aria-hidden="true" />
          <span>复制引用只会复制名称占位符。服务、工具或获授权的扩展能读取密钥原文，请核对接收方。</span>
        </div>
      </PreferenceGroup>
    </div>

    {migrationOpen && <CredentialMigrationDialog onClose={() => setMigrationOpen(false)}
      onMigrated={() => { setMigrationOpen(false); setQuery(''); void load(); }} />}

    {editorOpen && (
      <SettingsDialog
        confirmSave={replacing && { title: '替换已有密钥？', description: '引用此密钥的服务将改用新值，原值无法恢复。', confirmLabel: '替换密钥' }}
        title={replacing ? `更新密钥 ${name.trim().toUpperCase()}` : '新增密钥'}
        description="密钥值在本机加密保存，保存后无法查看原文。"
        action={replacing ? '更新密钥' : '保存密钥'}
        busyAction="正在加密保存…"
        busy={busy}
        loading={false}
        dirty={Boolean(value || (!editing && name))}
        unavailable={!valid}
        error={duplicate ? '此名称已存在，请在列表中选择「更新密钥」。' : editorError}
        onClose={closeEditor}
        onSubmit={() => { void save(); }}
      >
        <div className="secret-vault-form">
          <label>
            <span>名称</span>
            <input
              value={name}
              readOnly={replacing}
              aria-invalid={Boolean(name && (!validName || duplicate))}
              autoComplete="off"
              aria-describedby="secret-name-hint"
              maxLength={64}
              pattern="[A-Z][A-Z0-9_]{0,63}"
              title="以英文字母开头，可包含大写字母、数字和下划线"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="例如：OPENAI_API_KEY"
              onChange={(event) => setName(event.target.value.toUpperCase())}
            />
          </label>
          <label>
            <span>密钥值</span>
            <input
              type="password"
              spellCheck={false}
              value={value}
              maxLength={65_536}
              autoComplete="new-password"
              placeholder={replacing ? '输入新的密钥值（将覆盖旧值）' : '输入要加密保存的值'}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="secret-vault-submit-copy">
            <span className="secret-vault-hint" id="secret-name-hint">
              {replacing ? '名称保持不变，关联配置将使用新值' : '大写字母开头，支持数字与下划线'}
            </span>
            {validName && <code className="secret-vault-preview">{`{{secret:${name}}}`}</code>}
          </div>
          {Boolean(editing?.uses?.length) && <div className="secret-vault-uses">
            {editing?.uses?.map(use => <span key={JSON.stringify(use)}>{usageLabel(use)}</span>)}
          </div>}
        </div>
      </SettingsDialog>
    )}

    {confirmation.dialog}
  </div>;
}
