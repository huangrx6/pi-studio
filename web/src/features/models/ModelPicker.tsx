/**
 * 双栏模型与思考强度选择器（输入框右下角模型胶囊）。
 *
 * 左栏展示按来源分组的常用模型（开启额度监控的来源附带紧凑额度徽标）与底部管理入口；
 * 右栏同步展示当前模型的思考强度拖杆及所属来源的实时额度明细。
 * 选择左侧模型后保持面板打开，方便紧接着在右栏微调思考强度。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronRight, ChevronUp, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { thinkingLabels, type ModelCatalog, type ModelOption, type ModelSelection, type ThinkingLevel } from '../../types/model-types';
import { computeAnchoredPopoverPlacement } from '../../shared/ui/PopoverSurface';
import { createModelPickerRequests } from './model-picker-requests';
import {
  ProviderQuotaCompactSection,
  ProviderQuotaDialog,
  ProviderQuotaGroupBadge,
  type QuotaProviderItem,
} from './ProviderQuotaView';
import { ThinkingIntensitySlider, resolveThinkingVisualTier } from './ThinkingIntensitySlider';
import './styles/model-picker.css';

/** App 通过斜杠命令请求选择器打开并聚焦指定区域。 */
export type ModelPickerRequest = {
  /** 单调递增；相同请求不会重复打开。 */
  id: number;
  /** 期望聚焦的区块：模型列表或思考强度。 */
  view: 'models' | 'thinking';
};

export function ModelPicker({
  selection,
  scope,
  contextKey = scope,
  disabled,
  hidden,
  quotaProviders = [],
  loadCatalog,
  onSelectModel,
  onSelectThinking,
  onManage,
  request = null,
  onRequestHandled,
}: {
  selection: ModelSelection;
  /** 当前选择属于一条历史会话，还是新对话的全局默认。 */
  scope: 'session' | 'default';
  /** Stable identity of the owning session or new-chat workspace. */
  contextKey?: string;
  disabled: boolean;
  hidden: boolean;
  quotaProviders?: QuotaProviderItem[];
  loadCatalog: () => Promise<ModelCatalog>;
  onSelectModel: (id: string) => Promise<void>;
  onSelectThinking: (level: ThinkingLevel) => Promise<void>;
  onManage: () => void;
  request?: ModelPickerRequest | null;
  onRequestHandled?: () => void;
}) {
  if (!selection || !Array.isArray(selection.thinkingLevels)) {
    selection = {
      modelRef: '',
      label: '加载模型…',
      thinkingLevel: 'default',
      thinkingLevels: ['default'],
      effectiveThinkingLevel: 'off',
      defaultThinkingLevel: 'off',
      supportsImages: false,
    };
  }
  const [open, setOpen] = useState(false);
  const [focusSection, setFocusSection] = useState<'models' | 'thinking'>('models');
  const [allQuotaOpen, setAllQuotaOpen] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [placement, setPlacement] = useState({ below: false, height: 460, width: 588, right: 0, compact: false });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [requests] = useState(createModelPickerRequests);
  const requestRef = useRef(0);
  const catalogRequestRef = useRef(0);
  const contextRef = useRef(contextKey);
  const mountedRef = useRef(true);
  const handledRequestRef = useRef(0);
  const panelId = useId();

  const supportsThinking = selection.thinkingLevels.length > 1;
  const scopeTitle = scope === 'session' ? '当前会话模型' : '新对话默认模型';

  const quotaByProvider = useMemo(
    () => new Map(quotaProviders.map((item) => [item.id, item])),
    [quotaProviders],
  );
  const currentProviderId = selection.modelRef ? selection.modelRef.split('/')[0] : '';
  const activeQuotaProvider = useMemo<QuotaProviderItem | undefined>(() => {
    if (!currentProviderId) return undefined;
    const fromList = quotaByProvider.get(currentProviderId);
    if (fromList) return fromList;
    if (selection.quotaProvider?.id === currentProviderId) return selection.quotaProvider;
    return undefined;
  }, [currentProviderId, quotaByProvider, selection.quotaProvider]);

  function close(restoreFocus = true) {
    requestRef.current = requests.invalidate();
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  async function refreshCatalog(generation = requestRef.current) {
    const catalogRequest = ++catalogRequestRef.current;
    setLoading(true); setCatalogError(null);
    const current = () => mountedRef.current && requests.current(generation) && catalogRequest === catalogRequestRef.current;
    try {
      const next = await loadCatalog();
      if (current()) setCatalog(next);
    } catch (cause) {
      if (current()) setCatalogError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (current()) setLoading(false); }
  }

  async function openPanel(section: 'models' | 'thinking' = 'models') {
    requestRef.current = requests.invalidate();
    setFocusSection(section);
    setOpen(true);
    setError(null);
    setSaving(requests.isSaving(contextKey));
    await refreshCatalog(requestRef.current);
  }

  async function toggle() {
    if (open) { close(); return; }
    await openPanel('models');
  }

  async function choose(action: () => Promise<void>) {
    const ticket = requests.beginSave(contextKey);
    if (!ticket) return;
    setSaving(true); setError(null);
    try {
      await action();
    } catch (cause) {
      if (mountedRef.current && requests.canPublish(ticket, contextRef.current)) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      requests.finishSave(ticket);
      if (mountedRef.current && contextRef.current === ticket.context) setSaving(requests.isSaving(ticket.context));
    }
  }

  useLayoutEffect(() => {
    contextRef.current = contextKey;
    close(false); setCatalog(null); setCatalogError(null); setError(null); setLoading(false);
    setSaving(requests.isSaving(contextKey));
  }, [contextKey]);

  useLayoutEffect(() => { if (hidden || disabled) close(false); }, [hidden, disabled]);

  useEffect(() => {
    if (!request || handledRequestRef.current === request.id) return;
    handledRequestRef.current = request.id;
    if (disabled || hidden) {
      onRequestHandled?.();
      return;
    }
    void openPanel(request.view);
    onRequestHandled?.();
  }, [request?.id, disabled, hidden]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requests.invalidate(); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      if (!triggerRef.current) return;
      const next = computeAnchoredPopoverPlacement(triggerRef.current, {
        prefer: 'above',
        gap: 10,
        edgePadding: 12,
        maxHeight: 460,
        minPreferredHeight: 300,
      });
      // 同时约束在最近横向裁剪容器（如分屏模式下 `.main`）内，避免双栏面板左边缘被裁切。
      let leftBound = 0;
      let rightBound = window.innerWidth;
      let ancestor = triggerRef.current.parentElement;
      while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
        const style = getComputedStyle(ancestor);
        if (/(?:hidden|clip|auto|scroll)/.test(style.overflowX) || /(?:hidden|clip|auto|scroll)/.test(style.overflow)) {
          const rect = ancestor.getBoundingClientRect();
          leftBound = Math.max(leftBound, rect.left);
          rightBound = Math.min(rightBound, rect.right);
        }
        ancestor = ancestor.parentElement;
      }
      const anchorRect = (rootRef.current ?? triggerRef.current).getBoundingClientRect();
      const edge = 12;
      const availableWidth = Math.max(260, Math.floor(rightBound - leftBound - edge * 2));
      const width = Math.min(588, availableWidth);
      const compact = width < 500;
      const minRightEdge = leftBound + edge + width;
      const maxRightEdge = rightBound - edge;
      const clampedRightEdge = Math.min(maxRightEdge, Math.max(minRightEdge, anchorRect.right));
      const right = Math.round(anchorRect.right - clampedRightEdge);
      setPlacement({ below: next.below, height: next.maxHeight, width, right, compact });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const target = focusSection === 'thinking'
      ? panel?.querySelector<HTMLElement>('.model-picker-right [role="slider"], .model-picker-right button:not(:disabled)')
      : panel?.querySelector<HTMLButtonElement>('.model-option[aria-checked="true"]:not(:disabled)')
        ?? panel?.querySelector<HTMLButtonElement>('.model-option:not(:disabled)');
    (target ?? panel)?.focus({ preventScroll: true });
  }, [open, focusSection]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const active = document.activeElement as HTMLElement | null;
    if (active?.closest('.model-picker-right')) return;
    const items = [...(panelRef.current?.querySelectorAll<HTMLButtonElement>('.model-option:not(:disabled):not([aria-disabled="true"])') ?? [])];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(active as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  const enabled = catalog?.enabled ?? [];
  const options = (catalog?.models ?? []).filter(
    (item) => !enabled.length || enabled.includes(item.id) || item.id === selection.modelRef,
  );
  const groups = new Map<string, { name: string; models: ModelOption[] }>();
  for (const model of options) {
    const group = groups.get(model.provider) ?? { name: model.providerName || model.provider, models: [] };
    group.models.push(model);
    groups.set(model.provider, group);
  }

  return <div className="model-control" ref={rootRef} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) close(false);
  }}>
    <button
      ref={triggerRef}
      className={`model-label ${open ? 'is-active' : ''} ${selection.unavailable ? 'is-unavailable' : ''}`}
      disabled={disabled || hidden}
      aria-label={scopeTitle}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      title={`${scopeTitle}：${selection.label} · ${selection.modelRef}${selection.pending ? ' · 下一轮生效' : ''}`}
      onClick={() => void toggle()}
    >
      {selection.unavailable && <TriangleAlert aria-hidden="true" />}
      <span>{selection.label || '选择模型'}</span>
      {supportsThinking && (
        <span
          className="thinking-label"
          data-thinking-tier={resolveThinkingVisualTier(selection.thinkingLevel === 'default' ? selection.effectiveThinkingLevel : selection.thinkingLevel)}
        >
          {thinkingLabels[selection.thinkingLevel]}
        </span>
      )}
      <ChevronUp className={open ? 'is-open' : ''} />
    </button>

    {open && (
      <div
        ref={panelRef}
        id={panelId}
        tabIndex={-1}
        className={`model-popover model-popover--dual ${placement.below ? 'is-below' : ''} ${placement.compact ? 'is-compact' : ''}`}
        style={{ maxHeight: placement.height, width: placement.width, right: placement.right }}
        role="dialog"
        aria-label={scopeTitle}
        aria-busy={saving}
        onKeyDown={onKeyDown}
      >
        {(selection.unavailable || selection.pending) && (
          <div className={`model-picker-banner ${selection.unavailable ? 'is-unavailable' : 'is-pending'}`} role={selection.unavailable ? 'alert' : 'status'}>
            {selection.unavailable && <TriangleAlert aria-hidden="true" />}
            <span>
              {selection.unavailable
                ? (selection.unavailableReason || '原来的模型已不可用，请重新选择。')
                : '模型变更将在下一轮生效，当前回复继续使用原模型'}
            </span>
          </div>
        )}

        <div className="model-picker-split">
          <div className="model-picker-left">
            <div className="model-list" role="menu" aria-label="常用模型">
              {loading && !catalog ? (
                <LoadingState className="model-picker-note">正在读取模型…</LoadingState>
              ) : [...groups].map(([provider, group]) => (
                <div className="model-group" role="group" aria-label={group.name} key={provider}>
                  <div className="model-group-head">
                    <span className="model-group-name" title={provider}>{group.name}</span>
                    {quotaByProvider.has(provider) && (
                      <ProviderQuotaGroupBadge id={provider} name={group.name} />
                    )}
                  </div>
                  {group.models.map((item) => {
                    const selected = item.id === selection.modelRef;
                    return (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        aria-disabled={saving}
                        key={item.id}
                        title={item.id}
                        className={`model-option ${selected ? 'is-selected' : ''}`}
                        onClick={() => void choose(() => onSelectModel(item.id))}
                      >
                        <span>{item.name}</span>
                        {selected && <Check aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ))}
              {!loading && !catalogError && !options.length && (
                <div className="model-picker-note">暂无可用模型</div>
              )}
              {catalogError && (
                <div className="model-picker-load-error">
                  <div className="model-picker-error" role="alert">模型列表加载失败：{catalogError}</div>
                  <button type="button" className="model-picker-retry" onClick={() => void refreshCatalog()}>重新加载</button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="model-manage"
              onClick={() => { close(false); onManage(); }}
            >
              <span className="model-manage-label">
                <SlidersHorizontal aria-hidden="true" />
                <span>管理常用模型</span>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>

          <div className="model-picker-right">
            {supportsThinking ? (
              <ThinkingIntensitySlider
                title="思考强度"
                levels={selection.thinkingLevels}
                value={selection.thinkingLevel}
                effectiveLevel={selection.effectiveThinkingLevel}
                defaultLevel={selection.defaultThinkingLevel}
                disabled={loading || selection.unavailable || !selection.modelRef}
                saving={saving}
                onSelect={(level) => void choose(() => onSelectThinking(level))}
              />
            ) : (
              <div className="model-thinking-unsupported">
                <span className="model-thinking-unsupported-title">思考强度</span>
                <span className="model-thinking-unsupported-note">当前模型不支持调节</span>
              </div>
            )}

            {activeQuotaProvider && (
              <ProviderQuotaCompactSection
                id={activeQuotaProvider.id}
                name={activeQuotaProvider.name}
                hasMultipleProviders={quotaProviders.length > 1}
                onOpenAll={() => {
                  close(false);
                  setAllQuotaOpen(true);
                }}
              />
            )}

            {error && <div className="model-picker-error" role="alert">{error}</div>}
          </div>
        </div>
      </div>
    )}

    {allQuotaOpen && activeQuotaProvider && (
      <ProviderQuotaDialog
        id={activeQuotaProvider.id}
        name={activeQuotaProvider.name}
        providers={quotaProviders}
        onClose={() => setAllQuotaOpen(false)}
      />
    )}
  </div>;
}
