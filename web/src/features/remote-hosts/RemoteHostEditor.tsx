import { useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  FileKey2,
  FolderOpen,
  ImagePlus,
  KeyRound,
  Lock,
  Sparkles,
} from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsDraftGuard } from '../../shared/settings/SettingsDraftGuard';
import { Select } from '../../shared/ui/Select';
import { MediaUploadHint } from '../../shared/ui/MediaUploadHint';
import { errorText } from '../../shared/lib/error-text';
import type {
  RemoteHost,
  RemoteHostAuthMethod,
  RemoteHostInput,
  RemoteHostRiskTier,
} from '../../types/remote-hosts';
import {
  isAgentAuthSupported,
  REMOTE_HOST_RISK_OPTIONS,
  validateProbeCommandList,
} from './remote-hosts-model';
import {
  customCoverSrc,
  defaultPresetForHost,
  getHostCover,
  isManagedHostCoverUrl,
  readCustomCoverFile,
  removeManagedHostCover,
  setHostCover,
  useHostCoverPresets,
  type HostCoverChoice,
} from './host-covers';

type AuthTile = {
  value: RemoteHostAuthMethod;
  title: string;
  hint: string;
  icon: typeof KeyRound;
};

const AUTH_TILES: readonly AuthTile[] = [
  { value: 'password', title: '账号密码', hint: '最常用，输入密码登录', icon: KeyRound },
  { value: 'agent', title: '本机免密', hint: '复用系统已登录密钥', icon: Sparkles },
  { value: 'key-file', title: '密钥文件', hint: '选择本机私钥文件', icon: FileKey2 },
  { value: 'key-vault', title: '粘贴密钥', hint: '加密存入系统钥匙串', icon: Lock },
];

/** Parse `root@1.2.3.4:28060` or `ssh -p 28060 root@1.2.3.4` into structured fields. */
function parseSmartSshTarget(raw: string): { username?: string; host?: string; port?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let rest = trimmed;
  let port: string | undefined;

  if (/^ssh\s+/i.test(rest)) {
    rest = rest.replace(/^ssh\s+/i, '').trim();
    const pMatch = /(?:^|\s)-p\s+(\d{1,5})(?:\s|$)/.exec(rest);
    if (pMatch) {
      port = pMatch[1];
      rest = rest.replace(pMatch[0], ' ').trim();
    }
    const tokens = rest.split(/\s+/).filter((tok) => tok && !tok.startsWith('-'));
    rest = tokens[tokens.length - 1] || '';
  }

  const targetMatch = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(rest);
  if (!targetMatch) return null;
  const [, userPart, hostPart, inlinePort] = targetMatch;
  if (!userPart && !inlinePort && !port) return null;
  return {
    ...(userPart ? { username: userPart } : {}),
    host: hostPart,
    ...(inlinePort || port ? { port: inlinePort || port } : {}),
  };
}

export function RemoteHostEditor({
  host,
  hosts = [],
  platform,
  onClose,
  onSaved,
}: {
  host?: RemoteHost;
  hosts?: RemoteHost[];
  platform: string;
  onClose: () => void;
  onSaved: (saved: RemoteHost, probeAfterSave: boolean) => void;
}) {
  const hostCoverPresets = useHostCoverPresets();
  const agentSupported = isAgentAuthSupported(platform);
  const initialAuth: RemoteHostAuthMethod = host?.authMethod
    || (agentSupported ? 'agent' : 'password');

  const [name, setName] = useState(host?.name || '');
  const [groupName, setGroupName] = useState(host?.groupName || '');
  const [riskTier, setRiskTier] = useState<RemoteHostRiskTier>(host?.riskTier || 'dev');
  const [tagsText, setTagsText] = useState((host?.tags || []).join(', '));
  const [hostAddr, setHostAddr] = useState(host?.host || '');
  const [portText, setPortText] = useState(String(host?.port || 22));
  const [username, setUsername] = useState(host?.username || '');
  const [authMethod, setAuthMethod] = useState<RemoteHostAuthMethod>(initialAuth);
  const [jumpHostId, setJumpHostId] = useState<string>(host?.jumpHostId || '');
  const [privateKeyPath, setPrivateKeyPath] = useState(host?.privateKeyPath || '');
  const [agentSocketPath, setAgentSocketPath] = useState(host?.agentSocketPath || '');
  const [privateKeyContent, setPrivateKeyContent] = useState('');
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [defaultWorkdir, setDefaultWorkdir] = useState(host?.defaultWorkdir || '');
  const [customCmdsText, setCustomCmdsText] = useState((host?.customProbeCommands || []).join(', '));
  const [probeAfterSave, setProbeAfterSave] = useState(!host);
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(
    host && (
      host.groupName
      || host.jumpHostId
      || host.defaultWorkdir
      || host.agentSocketPath
      || (host.tags && host.tags.length > 0)
      || (host.customProbeCommands && host.customProbeCommands.length > 0)
    ),
  ));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coverChoice, setCoverChoice] = useState<HostCoverChoice>(() => {
    const existing = host?.id ? getHostCover(host.id) : null;
    if (existing) return existing;
    return { kind: 'preset', id: defaultPresetForHost(host?.id || '', hosts.length).id };
  });
  const initialCustomUrlRef = useRef<string>(
    customCoverSrc(host?.id ? getHostCover(host.id) : null),
  );
  const stagedCustomUrlsRef = useRef<string[]>([]);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const handleChooseCover = async () => {
    if (typeof window.piApi?.remoteHostChooseCover === 'function') {
      try {
        setError(null);
        const media = await window.piApi.remoteHostChooseCover();
        if (!media?.url) return;
        stagedCustomUrlsRef.current.push(media.url);
        setCoverChoice({ kind: 'custom', url: media.url });
      } catch (cause) {
        setError(errorText(cause));
      }
      return;
    }
    coverInputRef.current?.click();
  };

  const handleUploadCoverFallback = async (file: File | undefined) => {
    if (!file) return;
    try {
      setError(null);
      const dataUrl = await readCustomCoverFile(file);
      setCoverChoice({ kind: 'custom', url: dataUrl });
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const handleCancelClose = () => {
    const toDiscard = stagedCustomUrlsRef.current.splice(0);
    for (const url of toDiscard) {
      void removeManagedHostCover(url);
    }
    onClose();
  };

  const parsedCustom = useMemo(() => validateProbeCommandList(customCmdsText), [customCmdsText]);
  const isReferencedAsJump = useMemo(
    () => Boolean(host?.id && hosts.some((item) => item.jumpHostId === host.id)),
    [host?.id, hosts],
  );
  const jumpHostOptions = useMemo(() => {
    const eligible = hosts.filter((item) => item.id !== host?.id && !item.jumpHostId);
    return [
      { value: '', label: '直接连接（不经过中转服务器）' },
      ...eligible.map((item) => ({
        value: item.id,
        label: `${item.name} (${item.username}@${item.host}${item.port === 22 ? '' : `:${item.port}`})`,
      })),
    ];
  }, [host?.id, hosts]);

  const handleHostInput = (value: string) => {
    const parsed = parseSmartSshTarget(value);
    if (parsed?.host) {
      setHostAddr(parsed.host);
      if (parsed.username) setUsername(parsed.username);
      if (parsed.port) setPortText(parsed.port);
      if (!name.trim()) setName(parsed.host);
      return;
    }
    setHostAddr(value);
  };

  const pickKeyFile = async () => {
    try {
      const res = await window.piApi.remoteHostPickPrivateKey();
      if (!res.canceled && res.path) setPrivateKeyPath(res.path);
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const handleSubmit = async () => {
    if (parsedCustom.invalid.length > 0) {
      setError(`工具名称格式不正确：${parsedCustom.invalid.join(', ')}（只能包含字母、数字、点、下划线和短横线）`);
      return;
    }
    if (authMethod === 'agent' && !agentSupported) {
      setError('Windows 暂不支持自动复用本机密钥，请改用「账号密码」、「密钥文件」或「粘贴密钥」。');
      return;
    }

    const tags = tagsText
      .split(/[,，]/u)
      .map((item) => item.trim())
      .filter(Boolean);

    const payload: RemoteHostInput = {
      ...(host?.id ? { id: host.id } : {}),
      name: name.trim(),
      groupName: groupName.trim(),
      tags,
      riskTier,
      host: hostAddr.trim(),
      port: Number(portText) || 22,
      username: username.trim(),
      authMethod,
      jumpHostId: jumpHostId || null,
      privateKeyPath: privateKeyPath.trim(),
      agentSocketPath: agentSocketPath.trim(),
      defaultWorkdir: defaultWorkdir.trim(),
      customProbeCommands: parsedCustom.commands,
    };

    if (authMethod === 'password' && password.length > 0) {
      payload.password = password;
    }
    if (authMethod === 'key-vault' && privateKeyContent.trim().length > 0) {
      payload.privateKeyContent = privateKeyContent;
    }
    if ((authMethod === 'key-file' || authMethod === 'key-vault') && passphrase.length > 0) {
      payload.passphrase = passphrase;
    }

    setBusy(true);
    setError(null);
    try {
      const saved = await window.piApi.remoteHostSave(payload);
      setHostCover(saved.id, coverChoice);
      const finalUrl = customCoverSrc(coverChoice);
      const staged = stagedCustomUrlsRef.current.splice(0);
      for (const url of staged) {
        if (url !== finalUrl) {
          void removeManagedHostCover(url);
        }
      }
      if (isManagedHostCoverUrl(initialCustomUrlRef.current) && initialCustomUrlRef.current !== finalUrl) {
        void removeManagedHostCover(initialCustomUrlRef.current);
      }
      onSaved(saved, probeAfterSave);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  const initialSnapshotRef = useRef<string | null>(null);
  const currentSnapshot = useMemo(
    () => JSON.stringify({
      name,
      groupName,
      tagsText,
      riskTier,
      hostAddr,
      portText,
      username,
      authMethod,
      privateKeyPath,
      agentSocketPath,
      password,
      privateKeyContent,
      passphrase,
      jumpHostId,
      defaultWorkdir,
      customCmdsText,
      coverChoice,
    }),
    [
      name, groupName, tagsText, riskTier, hostAddr, portText, username, authMethod,
      privateKeyPath, agentSocketPath, password, privateKeyContent, passphrase,
      jumpHostId, defaultWorkdir, customCmdsText, coverChoice,
    ],
  );
  if (initialSnapshotRef.current === null) {
    initialSnapshotRef.current = currentSnapshot;
  }
  const dirty = currentSnapshot !== initialSnapshotRef.current;
  useSettingsDraftGuard({ label: host ? '编辑远程主机' : '添加远程主机', dirty, saving: busy });

  return (
    <SettingsDialog
      wide
      className="remote-host-editor-dialog"
      title={host ? '编辑远程主机' : '添加远程主机'}
      description="支持直接粘贴 root@IP:端口 或 ssh 命令自动识别。"
      action={probeAfterSave ? '保存并测试连接' : '保存'}
      confirmSave={!!host && (host.host !== hostAddr.trim() || host.username !== username.trim()
        || host.port !== Number(portText) || authMethod !== initialAuth || !!password || !!passphrase || !!privateKeyContent) && {
        title: '更新远程连接？',
        description: `后续连接将使用 ${username.trim()}@${hostAddr.trim()}:${portText.trim()} 及更新后的身份验证配置。`,
        confirmLabel: probeAfterSave ? '保存并测试连接' : '更新连接',
      }}
      busyAction="正在保存…"
      busy={busy}
      dirty={dirty}
      loading={false}
      unavailable={parsedCustom.invalid.length > 0}
      error={error}
      onClose={handleCancelClose}
      onSubmit={() => { void handleSubmit(); }}
    >
      <div className="remote-form-sections">
        <section className="remote-form-section">
          <h3>连接信息</h3>
          <div className="remote-editor-grid">
            <label className="remote-field">
              <span>主机名称</span>
              <input
                type="text"
                required
                placeholder="例如：我的云服务器"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

            <label className="remote-field">
              <span>环境类型</span>
              <Select
                value={riskTier}
                options={[...REMOTE_HOST_RISK_OPTIONS]}
                onChange={(value) => setRiskTier(value as RemoteHostRiskTier)}
                label="环境类型"
              />
            </label>
          </div>

          <div className="remote-editor-endpoint-row">
            <label className="remote-field">
              <span>服务器地址（可粘贴 user@IP:端口）</span>
              <input
                type="text"
                required
                placeholder="10.0.1.24 或 root@10.0.1.24:22"
                value={hostAddr}
                onChange={(event) => handleHostInput(event.target.value)}
              />
            </label>

            <label className="remote-field">
              <span>端口</span>
              <input
                type="number"
                min={1}
                max={65535}
                required
                value={portText}
                onChange={(event) => setPortText(event.target.value)}
              />
            </label>

            <label className="remote-field">
              <span>登录用户名</span>
              <input
                type="text"
                required
                placeholder="root"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
          </div>
        </section>

        <section className="remote-form-section">
          <h3>登录方式</h3>
          <div className="remote-auth-tiles" role="radiogroup" aria-label="登录方式">
            {AUTH_TILES.map((tile) => {
              const Icon = tile.icon;
              const disabled = tile.value === 'agent' && !agentSupported;
              const active = authMethod === tile.value;
              return (
                <button
                  key={tile.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  className={`remote-auth-tile${active ? ' is-active' : ''}`}
                  onClick={() => setAuthMethod(tile.value)}
                >
                  <Icon aria-hidden="true" />
                  <strong>{tile.title}</strong>
                  <span>{disabled ? 'Windows 暂不支持' : tile.hint}</span>
                </button>
              );
            })}
          </div>

          {authMethod === 'password' && (
            <label className="remote-field">
              <span>登录密码</span>
              <input
                type="password"
                autoComplete="off"
                placeholder={host?.hasPasswordSecret ? '已加密保存，留空表示不修改' : '输入这台服务器的登录密码'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <small>密码将加密保存在本机钥匙串中；暂不支持需要手机动态验证码的双重认证。</small>
            </label>
          )}

          {authMethod === 'agent' && (
            <p className="remote-detail-muted">
              会自动复用你电脑里已登录的免密密钥（如 macOS 钥匙串 / 1Password），无需重复输入密码；如果不确定，选「账号密码」即可。
            </p>
          )}

          {authMethod === 'key-file' && (
            <div className="remote-editor-grid">
              <label className="remote-field">
                <span>本机密钥文件</span>
                <div className="remote-file-input-row">
                  <input
                    type="text"
                    required
                    placeholder="~/.ssh/id_ed25519"
                    value={privateKeyPath}
                    onChange={(event) => setPrivateKeyPath(event.target.value)}
                  />
                  <button type="button" className="settings-outline" onClick={() => { void pickKeyFile(); }}>
                    <FolderOpen aria-hidden="true" /> 选择
                  </button>
                </div>
              </label>
              <label className="remote-field">
                <span>密钥解锁密码（可选）</span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={host?.hasPassphraseSecret ? '已加密保存，留空表示不修改' : '若没设密码，留空即可'}
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                />
              </label>
            </div>
          )}

          {authMethod === 'key-vault' && (
            <div className="remote-editor-stack">
              <label className="remote-field">
                <span>密钥文本内容（加密保存到本机钥匙串）</span>
                <textarea
                  rows={4}
                  placeholder={host?.hasPrivateKeySecret ? '已加密保存，留空表示不修改；粘贴新内容将覆盖' : '粘贴完整的密钥文本（通常以 -----BEGIN 开头）'}
                  value={privateKeyContent}
                  onChange={(event) => setPrivateKeyContent(event.target.value)}
                />
              </label>
              <label className="remote-field">
                <span>密钥解锁密码（可选）</span>
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={host?.hasPassphraseSecret ? '已加密保存，留空表示不修改' : '若没设密码，留空即可'}
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                />
              </label>
            </div>
          )}
        </section>

        <section className="remote-form-section">
          <details className="remote-advanced-disclosure">
            <summary>
              <ChevronDown aria-hidden="true" />
              <span>外观 · 卡片封面</span>
              <small>
                {coverChoice.kind === 'custom'
                  ? '自定义封面'
                  : (hostCoverPresets.find((preset) => preset.id === coverChoice.id)?.label || '算力棱柱')}
              </small>
            </summary>
            <div className="remote-advanced-body">
              <div className="rh-cover-picker" role="radiogroup" aria-label="选择主机卡片封面">
                {hostCoverPresets.map((preset) => {
                  const selected = coverChoice.kind === 'preset' && coverChoice.id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`rh-cover-tile${selected ? ' is-selected' : ''}`}
                      onClick={() => setCoverChoice({ kind: 'preset', id: preset.id })}
                    >
                      <span className="rh-cover-thumb">
                        <img src={preset.dark} alt="" className="rh-cover-thumb-img is-dark-art" />
                        <img src={preset.light} alt="" className="rh-cover-thumb-img is-light-art" />
                        {selected && (
                          <span className="rh-cover-check" aria-hidden="true">
                            <Check />
                          </span>
                        )}
                      </span>
                      <span className="rh-cover-label">{preset.label}</span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  className={`rh-cover-tile is-upload${coverChoice.kind === 'custom' ? ' is-selected' : ''}`}
                  onClick={() => { void handleChooseCover(); }}
                >
                  <span className="rh-cover-thumb">
                    {coverChoice.kind === 'custom' && customCoverSrc(coverChoice) ? (
                      <>
                        <img src={customCoverSrc(coverChoice)} alt="" className="rh-cover-thumb-img is-custom-art" />
                        <span className="rh-cover-check" aria-hidden="true">
                          <Check />
                        </span>
                      </>
                    ) : (
                      <span className="rh-cover-upload-icon" aria-hidden="true">
                        <ImagePlus />
                      </span>
                    )}
                  </span>
                  <span className="rh-cover-label">
                    {coverChoice.kind === 'custom' ? '更换自定义图' : '自定义上传'}
                  </span>
                </button>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/*"
                  className="rh-visually-hidden"
                  onChange={(event) => {
                    const picked = event.target.files?.[0];
                    event.target.value = '';
                    void handleUploadCoverFallback(picked);
                  }}
                />
              </div>
              <MediaUploadHint variant="cover" compact />
            </div>
          </details>
        </section>

        <section className="remote-form-section">
          <details
            className="remote-advanced-disclosure"
            open={advancedOpen}
            onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          >
            <summary>
              <ChevronDown aria-hidden="true" />
              <span>更多设置</span>
              <small>分组、中转服务器、默认目录、标签与自定义检测项</small>
            </summary>

            <div className="remote-advanced-body">
              <div className="remote-editor-grid">
                <label className="remote-field">
                  <span>分组（可选）</span>
                  <input
                    type="text"
                    placeholder="例如：个人项目 / 公司测试"
                    value={groupName}
                    onChange={(event) => setGroupName(event.target.value)}
                  />
                </label>

                <label className="remote-field">
                  <span>默认打开的文件夹</span>
                  <input
                    type="text"
                    placeholder="例如：/data/workspace"
                    value={defaultWorkdir}
                    onChange={(event) => setDefaultWorkdir(event.target.value)}
                  />
                </label>
              </div>

              {jumpHostOptions.length > 1 && (
                <label className="remote-field">
                  <span>中转服务器 / 跳板机（可选）</span>
                  <Select
                    value={jumpHostId}
                    options={jumpHostOptions}
                    disabled={isReferencedAsJump}
                    onChange={setJumpHostId}
                    label="中转服务器"
                  />
                  <small>
                    {isReferencedAsJump
                      ? '这台主机已被其他服务器设为中转，不能再嵌套中转。'
                      : '如果目标服务器在内网无法直接访问，可先通过另一台已添加的服务器中转连接。'}
                  </small>
                </label>
              )}

              {authMethod === 'agent' && (
                <label className="remote-field">
                  <span>自定义密钥服务路径（一般留空即可）</span>
                  <input
                    type="text"
                    placeholder="默认自动识别系统密钥服务；使用 1Password 等工具时可手动指定"
                    value={agentSocketPath}
                    onChange={(event) => setAgentSocketPath(event.target.value)}
                  />
                </label>
              )}

              <div className="remote-editor-grid">
                <label className="remote-field">
                  <span>标签（逗号分隔）</span>
                  <input
                    type="text"
                    placeholder="例如：显卡, 北京, 常用"
                    value={tagsText}
                    onChange={(event) => setTagsText(event.target.value)}
                  />
                </label>

                <label className="remote-field">
                  <span>额外检查的命令行工具（可选）</span>
                  <input
                    type="text"
                    placeholder="例如：ollama, uv, cargo"
                    value={customCmdsText}
                    onChange={(event) => setCustomCmdsText(event.target.value)}
                  />
                </label>
              </div>
              {parsedCustom.invalid.length > 0 && (
                <span className="remote-field-error">
                  格式不正确：{parsedCustom.invalid.join(', ')}（请输入纯命令名称，不含空格或特殊符号）
                </span>
              )}
              <small className="remote-detail-muted">
                默认已自动检测国内外主流 AI 工具（Claude、Codex、Gemini、ZCode、CodeBuddy、MiniMax Code、Qwen、Qoder、iFlow、Kimi、Trae 等）与常见开发/系统环境。
              </small>
            </div>
          </details>

          <label className="remote-fp-checkbox">
            <input
              type="checkbox"
              checked={probeAfterSave}
              onChange={(event) => setProbeAfterSave(event.target.checked)}
            />
            <span>保存后立即测试连接并检查服务器环境</span>
          </label>
        </section>
      </div>
    </SettingsDialog>
  );
}
