import { useEffect, useState } from 'react';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { ArrowRight, ChevronDown, LockKeyhole } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import type { CredentialMigrationPreview } from '../../types/global';
import './styles/credential-migration.css';

type Candidate = CredentialMigrationPreview['items'][number];

export function CredentialMigrationDialog({ onClose, onMigrated }: {
  onClose: () => void;
  onMigrated: () => void;
}) {
  const toast = useSettingsToast();
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<CredentialMigrationPreview>();
  const [selected, setSelected] = useState(new Set<number>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    window.piApi.previewCredentialMigration().then(plan => {
      if (!current) return;
      setSelected(new Set(plan.items.filter(item => item.recommended).map(item => item.index)));
      setPreview(plan);
    }).catch(cause => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [attempt]);

  const items = preview?.items ?? [];
  const recommended = items.filter(item => item.recommended);
  const custom = items.filter(item => !item.recommended);
  const chosen = items.filter(item => selected.has(item.index));
  const reused = new Set(chosen.filter(item => item.reuse).map(item => item.name)).size;
  const counts = new Map<string, number>();
  for (const item of chosen) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  const retry = Boolean(error) || !items.length;

  async function submit() {
    if (busy) return;
    if (retry) {
      setError(null);
      setPreview(undefined);
      setAttempt(value => value + 1);
      return;
    }
    if (!preview || !selected.size) return;
    setBusy(true);
    try {
      const result = await window.piApi.migrateCredentials({ revision: preview.revision, indices: [...selected] });
      const message = `已迁移 ${result.migrated} 项配置，新增 ${result.created} 个密钥，复用 ${result.reused} 个密钥。`;
      if (result.refreshFailed) toast(message + '部分 MCP 连接未刷新，请在 MCP 设置中重新连接。', 'warning');
      else toast(message, 'success');
      onMigrated();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }

  function row(item: Candidate) {
    const checked = selected.has(item.index);
    return <label className="migration-row" key={item.index}>
      <span className="migration-source">
        <input type="checkbox" checked={checked} onChange={() => setSelected(previous => {
          const next = new Set(previous);
          if (next.has(item.index)) next.delete(item.index);
          else next.add(item.index);
          return next;
        })} />
        <strong>{item.id}</strong>
        <small>{item.kind === 'provider' ? '模型 · API Key' :
          (item.kind === 'env' ? 'MCP 环境变量 · ' : 'MCP 请求头 · ') + item.field}</small>
      </span>
      <ArrowRight aria-hidden="true" />
      <span className="migration-target">
        <code>{item.name}</code>
        <small>{item.reuse ? '复用已有密钥' : '新建密钥'}
          {checked && (counts.get(item.name) ?? 0) > 1 && ` · ${counts.get(item.name)} 项共用`}</small>
      </span>
    </label>;
  }

  return <SettingsDialog className="credential-migration" title="迁移已有密钥"
    description="将勾选的模型和 MCP 配置改为密钥引用。相同的值共用一个密钥，今后会一起更新。"
    action={retry ? '重新扫描' : `迁移 ${chosen.length} 项`} busyAction="正在迁移…"
    busy={busy} loading={!preview && !error} error={error} unavailable={!retry && !chosen.length}
    confirmDiscard={false} autoFocusFirstField={false} fieldsDisabled={Boolean(error)}
    onClose={onClose} onSubmit={() => void submit()}
    footerHint={!retry && `新增 ${counts.size - reused} 个 · 复用 ${reused} 个`}>
    {preview && <div className="migration-preview">
      {recommended.length ? <section className="migration-section">
        <div className="migration-caption">
          <div className="migration-caption-title">
            <strong>识别到的凭据</strong>
            <span className="migration-badge">{recommended.length} 项</span>
          </div>
          <button type="button" className="settings-outline" onClick={() => {
            setSelected(selected.size ? new Set() : new Set(recommended.map(item => item.index)));
          }}>{selected.size ? '清空选择' : '选择推荐项'}</button>
        </div>
        <div className="migration-rows">{recommended.map(row)}</div>
      </section> : custom.length ? (
        <SettingsEmptyState variant="inline" scene="search" role="status" title="没有自动识别到密钥，可在下方选择其他 MCP 字段。" />
      ) : (
        <SettingsEmptyState variant="panel" scene="search" role="status" title="没有需要迁移的密钥" />
      )}
      {custom.length > 0 && (() => {
        const customSelectedCount = custom.filter(item => selected.has(item.index)).length;
        return <details className="migration-custom" open={recommended.length === 0}>
          <summary>
            <div className="migration-custom-copy">
              <div className="migration-caption-title">
                <strong>其他 MCP 字段</strong>
                <span className="migration-badge">{custom.length} 项</span>
                {customSelectedCount > 0 && <span className="migration-badge is-selected">已选 {customSelectedCount} 项</span>}
              </div>
              <p>这些字段可能是普通配置，仅勾选你确定存放密钥的字段。</p>
            </div>
            <ChevronDown className="migration-chevron" aria-hidden="true" />
          </summary>
          <div className="migration-rows">{custom.map(row)}</div>
        </details>;
      })()}
      <div className="migration-note">
        <LockKeyhole aria-hidden="true" />
        <span>迁移时不显示密钥原文。已有引用、环境变量占位符和 OAuth 保持不变。
          {preview.skipped > 0 && `已跳过 ${preview.skipped} 项。`}</span>
      </div>
    </div>}
  </SettingsDialog>;
}
