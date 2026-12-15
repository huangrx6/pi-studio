import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft, ChevronRight, Copy, Eye, EyeOff, Globe, KeyRound, Mail, MapPin, Phone,
  Plus, Search, Trash2, Upload, UserRound,
} from 'lucide-react';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import { errorText } from '../../shared/lib/error-text';
import { BrowserToggle as Toggle } from './BrowserToggle';
import type { BrowserSectionProps, PasswordRow, ContactRow } from './browser-settings-model';

const VAULT_PAGE_SIZE = 5;
const emptyPasswordDraft = () => ({ origin: '', username: '', password: '', note: '' });
const emptyContactDraft = () => ({ name: '', phone: '', email: '', address: '' });

function displayOriginHost(origin: string) {
  try {
    const parsed = new URL(origin);
    return parsed.host || origin;
  } catch {
    return origin;
  }
}

type Props = BrowserSectionProps & {
  passwords: PasswordRow[];
  setPasswords: (rows: PasswordRow[]) => void;
  passwordAvailable: boolean;
  passwordLocked: boolean;
  contacts: ContactRow[];
  setContacts: (rows: ContactRow[]) => void;
};

export function BrowserAutofillSettings({
  prefs, busy, setBusy, generation, confirmation, patch,
  passwords, setPasswords, passwordAvailable, passwordLocked, contacts, setContacts,
}: Props) {
  const disabled = Boolean(busy);
  const showToast = useSettingsToast();
  const [passwordDraft, setPasswordDraft] = useState(emptyPasswordDraft);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [passwordQuery, setPasswordQuery] = useState('');
  const [passwordPage, setPasswordPage] = useState(1);
  const revealRequest = useRef(0);
  const [revealedPasswordId, setRevealedPasswordId] = useState('');
  const [revealedPasswordValue, setRevealedPasswordValue] = useState('');
  const [contactDraft, setContactDraft] = useState(emptyContactDraft);
  const [contactDialogOpen, setContactDialogOpen] = useState(false);
  const [contactQuery, setContactQuery] = useState('');
  const [contactPage, setContactPage] = useState(1);

  const filteredPasswords = useMemo(() => {
    const q = passwordQuery.trim().toLowerCase();
    if (!q) return passwords;
    return passwords.filter((row) => (
      row.origin.toLowerCase().includes(q)
      || row.username.toLowerCase().includes(q)
      || String(row.note || '').toLowerCase().includes(q)
    ));
  }, [passwords, passwordQuery]);

  const passwordTotalPages = Math.max(1, Math.ceil(filteredPasswords.length / VAULT_PAGE_SIZE));
  const safePasswordPage = Math.min(passwordPage, passwordTotalPages);
  const visiblePasswords = useMemo(
    () => filteredPasswords.slice((safePasswordPage - 1) * VAULT_PAGE_SIZE, safePasswordPage * VAULT_PAGE_SIZE),
    [filteredPasswords, safePasswordPage],
  );

  const filteredContacts = useMemo(() => {
    const q = contactQuery.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter((row) => (
      row.name.toLowerCase().includes(q)
      || String(row.phone || '').toLowerCase().includes(q)
      || String(row.email || '').toLowerCase().includes(q)
      || String(row.address || '').toLowerCase().includes(q)
    ));
  }, [contacts, contactQuery]);

  const contactTotalPages = Math.max(1, Math.ceil(filteredContacts.length / VAULT_PAGE_SIZE));
  const safeContactPage = Math.min(contactPage, contactTotalPages);
  const visibleContacts = useMemo(
    () => filteredContacts.slice((safeContactPage - 1) * VAULT_PAGE_SIZE, safeContactPage * VAULT_PAGE_SIZE),
    [filteredContacts, safeContactPage],
  );

  useEffect(() => {
    if (passwordPage > passwordTotalPages) setPasswordPage(passwordTotalPages);
  }, [passwordPage, passwordTotalPages]);

  useEffect(() => {
    if (contactPage > contactTotalPages) setContactPage(contactTotalPages);
  }, [contactPage, contactTotalPages]);

  function passwordDraftDirty() {
    return Boolean(
      passwordDraft.origin.trim()
      || passwordDraft.username.trim()
      || passwordDraft.password
      || passwordDraft.note.trim(),
    );
  }

  function contactDraftDirty() {
    return Boolean(
      contactDraft.name.trim()
      || contactDraft.phone.trim()
      || contactDraft.email.trim()
      || contactDraft.address.trim(),
    );
  }

  async function openPasswordDialog() {
    setPasswordDraft(emptyPasswordDraft());
    setPasswordDialogOpen(true);
  }

  async function closePasswordDialog(dismiss?: ModalDismiss) {
    if (busy === 'password') return;
    if (passwordDraftDirty()) {
      const accepted = await confirmation.confirm({
        title: '丢弃未保存的密码？',
        description: '关闭后将清空当前填写的内容，不会写入本机。',
        confirmLabel: '丢弃并关闭',
        tone: 'danger',
      });
      if (!accepted) return;
    }
    const close = () => {
      setPasswordDialogOpen(false);
      setPasswordDraft(emptyPasswordDraft());
    };
    if (dismiss) await dismiss(close); else close();
  }

  async function openContactDialog() {
    setContactDraft(emptyContactDraft());
    setContactDialogOpen(true);
  }

  async function closeContactDialog(dismiss?: ModalDismiss) {
    if (busy === 'contact') return;
    if (contactDraftDirty()) {
      const accepted = await confirmation.confirm({
        title: '丢弃未保存的联系人？',
        description: '关闭后将清空当前填写的内容，不会写入本机。',
        confirmLabel: '丢弃并关闭',
        tone: 'danger',
      });
      if (!accepted) return;
    }
    const close = () => {
      setContactDialogOpen(false);
      setContactDraft(emptyContactDraft());
    };
    if (dismiss) await dismiss(close); else close();
  }

  async function savePassword(dismiss: ModalDismiss) {
    const origin = passwordDraft.origin.trim();
    const username = passwordDraft.username.trim();
    if (!origin || !username || !passwordDraft.password) {
      showToast('请填写网站、用户名和密码', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('password');
    try {
      const result = await window.piApi.browserPasswordUpsert({
        origin,
        username,
        password: passwordDraft.password,
        note: passwordDraft.note,
      });
      if (id !== generation.current) return;
      setPasswords(Array.isArray(result.passwords) ? result.passwords as PasswordRow[] : []);
      setPasswordDraft(emptyPasswordDraft());
      setPasswordPage(1);
      setRevealedPasswordId('');
      setRevealedPasswordValue('');
      await dismiss(() => {
        setPasswordDialogOpen(false);
        showToast('已保存密码');
      });
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function importPasswordsCsv() {
    const id = ++generation.current;
    setBusy('password');
    try {
      const res = await window.piApi.browserPasswordsImportCsv?.({});
      if (id !== generation.current || res?.cancelled) return;
      if (Array.isArray(res?.passwords)) setPasswords(res.passwords as PasswordRow[]);
      showToast(`已导入 ${res?.imported ?? 0} 条密码${res?.updated ? `，更新 ${res.updated} 条` : ''}`);
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function clearAllPasswords() {
    const accepted = await confirmation.confirm({
      title: '删除所有已保存的密码？',
      description: `将永久删除本机安全存储中的全部 ${passwords.length} 条密码，此操作不可恢复。`,
      confirmLabel: '全部删除',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('password');
    try {
      await window.piApi.browserPasswordsClearAll?.();
      if (id !== generation.current) return;
      setPasswords([]);
      setRevealedPasswordId('');
      setRevealedPasswordValue('');
      showToast('已删除全部保存的密码');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removePassword(row: PasswordRow) {
    const accepted = await confirmation.confirm({
      title: '删除保存的密码？',
      description: `将删除 ${row.origin} 上账号 ${row.username} 的本机保存密码，此操作不可恢复。`,
      confirmLabel: '删除密码',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('password');
    try {
      const result = await window.piApi.browserPasswordRemove({ id: row.id });
      if (id !== generation.current) return;
      setPasswords(Array.isArray(result.passwords) ? result.passwords as PasswordRow[] : []);
      if (revealedPasswordId === row.id) {
        setRevealedPasswordId('');
        setRevealedPasswordValue('');
      }
      showToast('已删除密码');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  function hideRevealedPassword() {
    revealRequest.current++;
    setRevealedPasswordId('');
    setRevealedPasswordValue('');
  }

  async function toggleRevealPassword(row: PasswordRow) {
    if (revealedPasswordId === row.id) {
      hideRevealedPassword();
      return;
    }
    const id = ++generation.current;
    setBusy('password');
    try {
      const request = ++revealRequest.current;
      const result = await window.piApi.browserPasswordReveal({ id: row.id });
      if (id !== generation.current || request !== revealRequest.current) return;
      setRevealedPasswordId(row.id);
      setRevealedPasswordValue(result.password?.password || '');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function copyRevealedPassword() {
    if (!revealedPasswordValue) return;
    try {
      await navigator.clipboard.writeText(revealedPasswordValue);
      showToast('密码已复制到剪贴板');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function saveContact(dismiss: ModalDismiss) {
    const name = contactDraft.name.trim();
    if (!name) {
      showToast('请填写联系人姓名', 'error');
      return;
    }
    const id = ++generation.current;
    setBusy('contact');
    try {
      const result = await window.piApi.browserContactUpsert({ ...contactDraft, name });
      if (id !== generation.current) return;
      setContacts(Array.isArray(result.contacts) ? result.contacts as ContactRow[] : []);
      setContactPage(1);
      await dismiss(() => {
        setContactDraft(emptyContactDraft());
        setContactDialogOpen(false);
        showToast('已保存联系信息');
      });
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  async function removeContact(row: ContactRow) {
    const accepted = await confirmation.confirm({
      title: '删除联系人？',
      description: `将删除联系人「${row.name}」，此操作不可恢复。`,
      confirmLabel: '删除联系人',
      tone: 'danger',
    });
    if (!accepted) return;
    const id = ++generation.current;
    setBusy('contact');
    try {
      const result = await window.piApi.browserContactRemove({ id: row.id });
      if (id !== generation.current) return;
      setContacts(Array.isArray(result.contacts) ? result.contacts as ContactRow[] : []);
      showToast('已删除联系人');
    } catch (cause) {
      if (id === generation.current) showToast(errorText(cause), 'error');
    } finally {
      if (id === generation.current) setBusy('');
    }
  }

  return (
    <>
      <PreferenceGroup
        title="密码与自动填充"
        description={passwordLocked
          ? '系统钥匙串已拒绝访问，已保存密码暂不可见。'
          : passwordAvailable
            ? '使用系统钥匙串（safeStorage）加密存储，支持 Chrome / Edge / 1Password CSV 导入。'
            : '当前环境不支持系统级安全存储。'}
        actions={(
          <div className="browser-group-header-actions">
            <button
              type="button"
              className="settings-outline"
              disabled={disabled || !passwordAvailable || passwordLocked}
              onClick={() => void importPasswordsCsv()}
            >
              <Upload aria-hidden="true" />导入 CSV
            </button>
            <button
              type="button"
              className="settings-outline"
              disabled={disabled || !passwordAvailable || passwordLocked}
              onClick={() => void openPasswordDialog()}
            >
              <Plus aria-hidden="true" />添加
            </button>
          </div>
        )}
      >
        {prefs.biometricSupported && (
          <PreferenceRow
            title={`查看密码前要求 ${prefs.biometricLabel || 'Touch ID'} 验证`}
            description="查看明文密码前需先通过本机生物识别认证"
            control={(
              <Toggle
                checked={Boolean(prefs.requireBiometricForPasswords)}
                disabled={disabled}
                label="查看密码前要求生物识别验证"
                onChange={(checked) => void patch({ requireBiometricForPasswords: checked })}
              />
            )}
          />
        )}
        <div className="browser-vault-section">
          {passwords.length > 0 && (
            <div className="browser-vault-toolbar">
              <div className="browser-vault-search">
                <Search aria-hidden="true" />
                <input
                  value={passwordQuery}
                  disabled={disabled}
                  placeholder="搜索网站、用户名或备注"
                  aria-label="搜索保存的密码"
                  onChange={(event) => {
                    setPasswordQuery(event.target.value);
                    setPasswordPage(1);
                  }}
                />
              </div>
              <span className="browser-vault-count">
                {passwordQuery.trim() ? `${filteredPasswords.length} / ${passwords.length} 条` : `共 ${passwords.length} 条`}
              </span>
            </div>
          )}
          {passwords.length === 0 ? (
            <div className="browser-vault-empty">
              <KeyRound aria-hidden="true" />
              <strong>{passwordLocked ? '密码库已被系统钥匙串锁定' : '保存的密码会显示在这里'}</strong>
              <p>{passwordLocked ? '请在系统钥匙串中允许 Weave 访问后重新打开设置' : '可手动添加账号密码，或直接导入浏览器导出的 .csv 文件'}</p>
            </div>
          ) : filteredPasswords.length === 0 ? (
            <p className="browser-settings-empty">没有匹配「{passwordQuery.trim()}」的密码</p>
          ) : (
            <>
              <ul className="browser-vault-list">
                {visiblePasswords.map((row) => {
                  const revealed = revealedPasswordId === row.id && Boolean(revealedPasswordValue);
                  return (
                    <li key={row.id} className="browser-vault-item">
                      <span className="browser-vault-avatar" aria-hidden="true">
                        <Globe />
                      </span>
                      <div className="browser-vault-copy">
                        <div className="browser-vault-title-row">
                          <strong title={row.origin}>{displayOriginHost(row.origin)}</strong>
                          {row.note && <span className="browser-vault-note-tag">{row.note}</span>}
                        </div>
                        <div className="browser-vault-meta-row">
                          <span className="browser-vault-user">{row.username}</span>
                          <span className="browser-vault-dot" aria-hidden="true">·</span>
                          <code className={`browser-vault-secret-chip${revealed ? ' is-revealed' : ''}`}>
                            {revealed ? revealedPasswordValue : '••••••••'}
                          </code>
                        </div>
                      </div>
                      <div className="browser-vault-actions">
                        <button
                          type="button"
                          className="icon-button browser-vault-icon-btn"
                          title={revealed ? '隐藏密码' : '显示密码'}
                          aria-label={revealed ? `隐藏 ${row.origin} 密码` : `显示 ${row.origin} 密码`}
                          disabled={disabled}
                          onClick={() => void toggleRevealPassword(row)}
                        >
                          {revealed ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          className="icon-button browser-vault-icon-btn"
                          title="复制密码"
                          aria-label={`复制 ${row.origin} 密码`}
                          disabled={disabled}
                          onClick={() => {
                            if (revealed) {
                              void copyRevealedPassword();
                            } else {
                              void (async () => {
                                setBusy('password');
                                try {
                                  const res = await window.piApi.browserPasswordReveal({ id: row.id });
                                  if (res.password?.password) {
                                    await navigator.clipboard.writeText(res.password.password);
                                    showToast('密码已复制到剪贴板');
                                  }
                                } catch (cause) {
                                  showToast(errorText(cause), 'error');
                                } finally {
                                  setBusy('');
                                }
                              })();
                            }
                          }}
                        >
                          <Copy aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-button browser-icon-danger"
                          title="删除密码"
                          aria-label={`删除 ${row.origin} 密码`}
                          disabled={disabled}
                          onClick={() => void removePassword(row)}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {passwordTotalPages > 1 && (
                <div className="browser-pagination" role="navigation" aria-label="密码分页">
                  <span className="browser-pagination-summary" role="status">
                    第 {(safePasswordPage - 1) * VAULT_PAGE_SIZE + 1}–{Math.min(safePasswordPage * VAULT_PAGE_SIZE, filteredPasswords.length)} 条，共 {filteredPasswords.length} 条
                  </span>
                  <div className="browser-pagination-controls">
                    <button
                      type="button"
                      className="browser-page-btn"
                      aria-label="上一页"
                      disabled={disabled || safePasswordPage <= 1}
                      onClick={() => setPasswordPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft aria-hidden="true" />
                    </button>
                    <span className="browser-page-indicator">{safePasswordPage} / {passwordTotalPages}</span>
                    <button
                      type="button"
                      className="browser-page-btn"
                      aria-label="下一页"
                      disabled={disabled || safePasswordPage >= passwordTotalPages}
                      onClick={() => setPasswordPage((p) => Math.min(passwordTotalPages, p + 1))}
                    >
                      <ChevronRight aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        {passwords.length > 0 && (
          <PreferenceRow
            title="删除所有保存的密码"
            description="永久清空本机安全存储中的全部网站账号密码"
            control={(
              <button
                type="button"
                className="browser-danger-pill"
                disabled={disabled || passwordLocked}
                onClick={() => void clearAllPasswords()}
              >
                删除全部
              </button>
            )}
          />
        )}
      </PreferenceGroup>

      <PreferenceGroup
        title="联系信息"
        description="本机保存的姓名、电话、邮箱与地址，便于自动填写常见表单。"
        actions={(
          <button type="button" className="settings-outline" disabled={disabled} onClick={() => void openContactDialog()}>
            <Plus aria-hidden="true" />添加
          </button>
        )}
      >
        <div className="browser-vault-section">
          {contacts.length > 0 && (
            <div className="browser-vault-toolbar">
              <div className="browser-vault-search">
                <Search aria-hidden="true" />
                <input
                  value={contactQuery}
                  disabled={disabled}
                  placeholder="搜索姓名、电话、邮箱或地址"
                  aria-label="搜索联系人"
                  onChange={(event) => {
                    setContactQuery(event.target.value);
                    setContactPage(1);
                  }}
                />
              </div>
              <span className="browser-vault-count">
                {contactQuery.trim() ? `${filteredContacts.length} / ${contacts.length} 条` : `共 ${contacts.length} 条`}
              </span>
            </div>
          )}
          {contacts.length === 0 ? (
            <div className="browser-vault-empty">
              <UserRound aria-hidden="true" />
              <strong>添加联系人后即可自动填充</strong>
              <p>添加常用收件或个人联系资料，填写网页表单时可快速复用</p>
            </div>
          ) : filteredContacts.length === 0 ? (
            <p className="browser-settings-empty">没有匹配「{contactQuery.trim()}」的联系人</p>
          ) : (
            <>
              <ul className="browser-vault-list">
                {visibleContacts.map((row) => {
                  const hasMeta = Boolean(row.phone || row.email || row.address);
                  return (
                    <li key={row.id} className="browser-vault-item">
                      <span className="browser-vault-avatar" aria-hidden="true">
                        <UserRound />
                      </span>
                      <div className="browser-vault-copy">
                        <div className="browser-vault-title-row">
                          <strong>{row.name}</strong>
                        </div>
                        <div className="browser-vault-meta-row">
                          {row.phone && (
                            <span className="browser-vault-meta-chip">
                              <Phone aria-hidden="true" />{row.phone}
                            </span>
                          )}
                          {row.email && (
                            <span className="browser-vault-meta-chip">
                              <Mail aria-hidden="true" />{row.email}
                            </span>
                          )}
                          {row.address && (
                            <span className="browser-vault-meta-chip">
                              <MapPin aria-hidden="true" />{row.address}
                            </span>
                          )}
                          {!hasMeta && <span className="browser-vault-user">无附加信息</span>}
                        </div>
                      </div>
                      <div className="browser-vault-actions">
                        <button
                          type="button"
                          className="icon-button browser-icon-danger"
                          title="删除联系人"
                          aria-label={`删除联系人 ${row.name}`}
                          disabled={disabled}
                          onClick={() => void removeContact(row)}
                        >
                          <Trash2 aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {contactTotalPages > 1 && (
                <div className="browser-pagination" role="navigation" aria-label="联系人分页">
                  <span className="browser-pagination-summary" role="status">
                    第 {(safeContactPage - 1) * VAULT_PAGE_SIZE + 1}–{Math.min(safeContactPage * VAULT_PAGE_SIZE, filteredContacts.length)} 条，共 {filteredContacts.length} 条
                  </span>
                  <div className="browser-pagination-controls">
                    <button
                      type="button"
                      className="browser-page-btn"
                      aria-label="上一页"
                      disabled={disabled || safeContactPage <= 1}
                      onClick={() => setContactPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft aria-hidden="true" />
                    </button>
                    <span className="browser-page-indicator">{safeContactPage} / {contactTotalPages}</span>
                    <button
                      type="button"
                      className="browser-page-btn"
                      aria-label="下一页"
                      disabled={disabled || safeContactPage >= contactTotalPages}
                      onClick={() => setContactPage((p) => Math.min(contactTotalPages, p + 1))}
                    >
                      <ChevronRight aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </PreferenceGroup>

      {passwordDialogOpen && (
        <SettingsDialog
          title="添加保存的密码"
          action="保存密码"
          busyAction="正在保存…"
          busy={busy === 'password'}
          loading={false}
          error={null}
          onClose={() => void closePasswordDialog()}
          onRequestClose={dismiss => void closePasswordDialog(dismiss)}
          onSubmit={dismiss => void savePassword(dismiss)}
        >
          <div className="settings-form-grid browser-settings-dialog-form">
            <label>
              <span>网站</span>
              <input
                required
                value={passwordDraft.origin}
                placeholder="例如 example.com"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPasswordDraft((current) => ({ ...current, origin: event.target.value }))}
              />
            </label>
            <label>
              <span>用户名</span>
              <input
                required
                value={passwordDraft.username}
                placeholder="登录名或邮箱"
                autoComplete="username"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, username: event.target.value }))}
              />
            </label>
            <label>
              <span>密码</span>
              <input
                type="password"
                required
                value={passwordDraft.password}
                placeholder="密码"
                autoComplete="new-password"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, password: event.target.value }))}
              />
            </label>
            <label>
              <span>备注（可选）</span>
              <input
                value={passwordDraft.note}
                placeholder="例如工作账号"
                onChange={(event) => setPasswordDraft((current) => ({ ...current, note: event.target.value }))}
              />
            </label>
          </div>
        </SettingsDialog>
      )}

      {contactDialogOpen && (
        <SettingsDialog
          title="添加联系人"
          action="保存联系人"
          busyAction="正在保存…"
          busy={busy === 'contact'}
          loading={false}
          error={null}
          onClose={() => void closeContactDialog()}
          onRequestClose={dismiss => void closeContactDialog(dismiss)}
          onSubmit={dismiss => void saveContact(dismiss)}
        >
          <div className="settings-form-grid browser-settings-dialog-form">
            <label>
              <span>姓名</span>
              <input
                required
                value={contactDraft.name}
                placeholder="姓名"
                autoComplete="name"
                onChange={(event) => setContactDraft((current) => ({ ...current, name: event.target.value }))}
              />
            </label>
            <label>
              <span>电话</span>
              <input
                type="tel"
                value={contactDraft.phone}
                placeholder="电话"
                autoComplete="tel"
                onChange={(event) => setContactDraft((current) => ({ ...current, phone: event.target.value }))}
              />
            </label>
            <label>
              <span>邮箱</span>
              <input
                value={contactDraft.email}
                placeholder="邮箱"
                autoComplete="email"
                onChange={(event) => setContactDraft((current) => ({ ...current, email: event.target.value }))}
              />
            </label>
            <label>
              <span>地址</span>
              <input
                value={contactDraft.address}
                placeholder="地址"
                autoComplete="street-address"
                onChange={(event) => setContactDraft((current) => ({ ...current, address: event.target.value }))}
              />
            </label>
          </div>
        </SettingsDialog>
      )}
    </>
  );
}
