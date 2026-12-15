import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { InfoHint } from '../../shared/ui/InfoHint';
import {
  THINKING_SLIDER_PALETTES,
  THINKING_SLIDER_STYLES,
  type ThinkingSliderPalette,
  type ThinkingSliderStyle,
} from '../../shared/lib/preferences';
import {
  thinkingLabels,
  type ConcreteThinkingLevel,
  type ThinkingLevel,
} from '../../types/model-types';
import {
  createEffectPhysicsState,
  createGrainPattern,
  readThinkingEffectRamp,
  renderThinkingEffectFrame,
  stepEffectPhysics,
  type AnimatedThinkingStyle,
  type ThinkingEffectVisualTier,
} from './thinking-slider-effects';
import './styles/thinking-slider.css';

export type ThinkingVisualTier = ThinkingEffectVisualTier;

const TIER_DESCRIPTIONS: Record<ConcreteThinkingLevel, string> = {
  off: '关闭深度思考，最快直出',
  minimal: '极简校验，轻量快速响应',
  low: '适度推演，兼顾速度与准确',
  medium: '均衡思考，适合日常复杂任务',
  high: '深度链式推理，处理疑难与架构',
  xhigh: '超深度推演，极限推理预算',
  max: '极致全速思考，拉满推理深度',
};

const VALID_STYLES = new Set<string>(THINKING_SLIDER_STYLES.map((item) => item.id));
const VALID_PALETTES = new Set<string>(THINKING_SLIDER_PALETTES.map((item) => item.id));

export function resolveThinkingVisualTier(level: ConcreteThinkingLevel | ThinkingLevel): ThinkingVisualTier {
  if (level === 'max' || level === 'xhigh') return 'max';
  if (level === 'high') return 'high';
  if (level === 'medium') return 'medium';
  if (level === 'low') return 'low';
  if (level === 'minimal') return 'minimal';
  return 'off';
}

function readDocumentThinkingAppearance(): {
  style: ThinkingSliderStyle;
  palette: ThinkingSliderPalette;
} {
  const ds = document.documentElement.dataset;
  const style = VALID_STYLES.has(ds.thinkingStyle || '')
    ? (ds.thinkingStyle as ThinkingSliderStyle)
    : 'bands';
  const palette = VALID_PALETTES.has(ds.thinkingPalette || '')
    ? (ds.thinkingPalette as ThinkingSliderPalette)
    : 'theme';
  return { style, palette };
}

/** 实时监听根元素上的思考滑块样式与配色属性，设置页更改后立即同步所有滑块。 */
function useThinkingAppearance(
  overrideStyle?: ThinkingSliderStyle,
  overridePalette?: ThinkingSliderPalette,
) {
  const [docState, setDocState] = useState(readDocumentThinkingAppearance);

  useEffect(() => {
    if (overrideStyle !== undefined && overridePalette !== undefined) return;
    const sync = () => setDocState(readDocumentThinkingAppearance());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-thinking-style', 'data-thinking-palette'],
    });
    return () => observer.disconnect();
  }, [overrideStyle, overridePalette]);

  return {
    style: overrideStyle ?? docState.style,
    palette: overridePalette ?? docState.palette,
  };
}

/** 计算每个离散档位在光带舞台上的归一化前缘位置（右侧留白确保 Max 也能展示完整前沿光效）。 */
function computeStopPositions(levels: ConcreteThinkingLevel[]): number[] {
  const count = levels.length;
  if (count === 0) return [];
  if (count === 1) return levels[0] === 'off' ? [0] : [0.88];

  const startsWithOff = levels[0] === 'off';
  const minActive = startsWithOff ? 0.22 : 0.20;
  const maxActive = 0.90;

  return levels.map((lvl, idx) => {
    if (lvl === 'off') return 0;
    if (startsWithOff) {
      const activeCount = count - 1;
      if (activeCount <= 1) return maxActive;
      return minActive + ((idx - 1) / (activeCount - 1)) * (maxActive - minActive);
    }
    return minActive + (idx / (count - 1)) * (maxActive - minActive);
  });
}

/** 通用 Canvas 光效渲染舞台（供主滑块与设置页缩略图复用）。 */
function ThinkingEffectCanvas({
  style,
  palette,
  targetFill,
  tier,
  dragging = false,
  hoverRatio = null,
  animate = true,
  className = 'thinking-bands-canvas',
}: {
  style: AnimatedThinkingStyle;
  palette: ThinkingSliderPalette;
  targetFill: number;
  tier: ThinkingVisualTier;
  dragging?: boolean;
  hoverRatio?: number | null;
  animate?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const styleRef = useRef(style);
  const paletteRef = useRef(palette);
  const targetFillRef = useRef(targetFill);
  const tierRef = useRef(tier);
  const draggingRef = useRef(dragging);
  const hoverRatioRef = useRef<number | null>(hoverRatio);
  const animateRef = useRef(animate);
  const physicsRef = useRef(createEffectPhysicsState(targetFill));
  const wakeRef = useRef<(() => void) | null>(null);
  const refreshRampRef = useRef<(() => void) | null>(null);

  styleRef.current = style;
  paletteRef.current = palette;
  targetFillRef.current = targetFill;
  tierRef.current = tier;
  draggingRef.current = dragging;
  hoverRatioRef.current = hoverRatio;
  animateRef.current = animate;

  useEffect(() => {
    refreshRampRef.current?.();
    wakeRef.current?.();
  }, [style, palette, targetFill, tier, dragging, hoverRatio, animate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let ramp = readThinkingEffectRamp(paletteRef.current);
    let grainPattern = createGrainPattern(ctx, ramp.dark);
    let rafId = 0;
    let stopped = false;
    let lastMs = performance.now();

    const scheduleFrame = () => {
      if (stopped || rafId !== 0) return;
      rafId = window.requestAnimationFrame(renderFrame);
    };
    wakeRef.current = scheduleFrame;
    refreshRampRef.current = () => {
      ramp = readThinkingEffectRamp(paletteRef.current);
      grainPattern = createGrainPattern(ctx, ramp.dark);
    };

    const themeObserver = new MutationObserver(() => {
      refreshRampRef.current?.();
      scheduleFrame();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'data-glow-palette', 'data-thinking-palette'],
    });

    const renderFrame = (nowMs: number) => {
      rafId = 0;
      if (stopped) return;

      const dt = Math.min(0.05, Math.max(0.004, (nowMs - lastMs) * 0.001));
      lastMs = nowMs;

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const staticMode = reducedMotion || !animateRef.current;
      const anyMoving = stepEffectPhysics(
        physicsRef.current,
        targetFillRef.current,
        dt,
        draggingRef.current,
        staticMode,
      );

      renderThinkingEffectFrame({
        ctx,
        width,
        height,
        timeSec: staticMode ? 1.85 : nowMs * 0.001,
        style: styleRef.current,
        tier: tierRef.current,
        ramp,
        state: physicsRef.current,
        grainPattern,
        hoverRatio: hoverRatioRef.current,
        dragging: draggingRef.current,
        reducedMotion: staticMode,
      });

      if (!staticMode && (tierRef.current !== 'off' || anyMoving)) {
        scheduleFrame();
      }
    };

    scheduleFrame();
    return () => {
      stopped = true;
      wakeRef.current = null;
      refreshRampRef.current = null;
      themeObserver.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

/** 供设置页样式选择器使用的单卡缩略预览：默认静态零开销，选中或悬停时平滑播放动效。 */
export function ThinkingStyleSwatch({
  style,
  palette,
  active,
}: {
  style: ThinkingSliderStyle;
  palette: ThinkingSliderPalette;
  active: boolean;
}) {
  const [hovered, setHovered] = useState(false);

  if (style === 'none') {
    return (
      <span className="thinking-style-swatch thinking-style-swatch--none" aria-hidden="true">
        <span className="thinking-style-swatch-bar">
          <span className="thinking-style-swatch-fill" />
        </span>
      </span>
    );
  }

  return (
    <span
      className="thinking-style-swatch"
      aria-hidden="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <ThinkingEffectCanvas
        style={style}
        palette={palette}
        targetFill={0.62}
        tier="high"
        animate={active || hovered}
      />
    </span>
  );
}

export function ThinkingIntensitySlider({
  title,
  levels,
  value,
  effectiveLevel,
  defaultLevel,
  implicitDefault = false,
  disabled = false,
  saving = false,
  styleOverride,
  paletteOverride,
  onSelect,
}: {
  title: string;
  levels: ThinkingLevel[];
  value: ThinkingLevel;
  effectiveLevel: ConcreteThinkingLevel;
  defaultLevel: ConcreteThinkingLevel;
  implicitDefault?: boolean;
  disabled?: boolean;
  saving?: boolean;
  styleOverride?: ThinkingSliderStyle;
  paletteOverride?: ThinkingSliderPalette;
  onSelect: (level: ThinkingLevel) => void;
}) {
  const { style: sliderStyle, palette: sliderPalette } = useThinkingAppearance(styleOverride, paletteOverride);
  const hasDefaultOption = levels.includes('default');
  const concreteLevels = useMemo(
    () => levels.filter((level): level is ConcreteThinkingLevel => level !== 'default'),
    [levels],
  );
  const stopPositions = useMemo(() => computeStopPositions(concreteLevels), [concreteLevels]);

  const propConcrete: ConcreteThinkingLevel = value === 'default'
    ? (concreteLevels.includes(effectiveLevel) ? effectiveLevel : concreteLevels[0] ?? 'off')
    : (concreteLevels.includes(value) ? value : concreteLevels[0] ?? 'off');

  const [dragLevel, setDragLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [pendingTarget, setPendingTarget] = useState<ThinkingLevel | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const activePointerId = useRef<number | null>(null);
  const latestDragLevelRef = useRef<ConcreteThinkingLevel | null>(null);

  useEffect(() => {
    if (pendingTarget !== null && value === pendingTarget) {
      setPendingTarget(null);
    }
  }, [value, pendingTarget]);

  useEffect(() => {
    if (pendingTarget === null) return;
    const timer = window.setTimeout(() => setPendingTarget(null), 1_500);
    return () => window.clearTimeout(timer);
  }, [pendingTarget]);

  const effectivePendingConcrete: ConcreteThinkingLevel | null = pendingTarget === null
    ? null
    : pendingTarget === 'default'
      ? (concreteLevels.includes(defaultLevel) ? defaultLevel : propConcrete)
      : (concreteLevels.includes(pendingTarget) ? pendingTarget : propConcrete);

  const displayedLevel = dragLevel ?? effectivePendingConcrete ?? propConcrete;
  const activeIndex = Math.max(0, concreteLevels.indexOf(displayedLevel));
  const targetFill = stopPositions[activeIndex] ?? 0;
  const plainRatio = concreteLevels.length > 1
    ? activeIndex / (concreteLevels.length - 1)
    : (displayedLevel === 'off' ? 0 : 1);
  const tier = resolveThinkingVisualTier(displayedLevel);
  const effectiveValue = pendingTarget ?? value;
  const isFollowingDefault = effectiveValue === 'default' && dragLevel === null;
  const automatic = implicitDefault && isFollowingDefault;
  const levelName = automatic ? '自动' : thinkingLabels[displayedLevel];
  const description = automatic ? '由引擎自动决定，选择档位可手动指定。' : TIER_DESCRIPTIONS[displayedLevel];
  const isPlainMode = sliderStyle === 'none';

  const resolveFromClientX = useCallback((clientX: number): { level: ConcreteThinkingLevel; ratio: number } => {
    const stage = stageRef.current;
    if (!stage || concreteLevels.length === 0) return { level: propConcrete, ratio: targetFill };
    const rect = stage.getBoundingClientRect();
    const rawRatio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));

    if (isPlainMode) {
      const idx = Math.round(rawRatio * (concreteLevels.length - 1));
      return { level: concreteLevels[Math.max(0, Math.min(concreteLevels.length - 1, idx))], ratio: rawRatio };
    }

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < stopPositions.length; i += 1) {
      const dist = Math.abs(rawRatio - stopPositions[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return { level: concreteLevels[bestIdx], ratio: rawRatio };
  }, [concreteLevels, isPlainMode, propConcrete, stopPositions, targetFill]);

  function commitSelection(next: ThinkingLevel) {
    if (disabled) return;
    if (effectiveValue === next && pendingTarget === null) return;
    setPendingTarget(next);
    onSelect(next);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    activePointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { level, ratio } = resolveFromClientX(event.clientX);
    latestDragLevelRef.current = level;
    setDragLevel(level);
    setHoverRatio(ratio);
    setDragging(true);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const { level, ratio } = resolveFromClientX(event.clientX);
    if (activePointerId.current === event.pointerId) {
      setHoverRatio(ratio);
      if (level !== latestDragLevelRef.current) {
        latestDragLevelRef.current = level;
        setDragLevel(level);
      }
    } else if (!disabled) {
      setHoverRatio(ratio);
    }
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>, shouldCommit: boolean) {
    if (activePointerId.current !== event.pointerId) return;
    activePointerId.current = null;
    const picked = latestDragLevelRef.current;
    latestDragLevelRef.current = null;
    setDragging(false);
    if (shouldCommit && picked) {
      setPendingTarget(picked);
      setDragLevel(null);
      if (value !== picked) onSelect(picked);
    } else {
      setDragLevel(null);
    }
  }

  function handleSliderKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || concreteLevels.length <= 1) return;
    let nextIndex = activeIndex;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      nextIndex = automatic ? 0 : Math.min(concreteLevels.length - 1, activeIndex + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      nextIndex = Math.max(0, activeIndex - 1);
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = concreteLevels.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const picked = concreteLevels[nextIndex];
    if (picked) commitSelection(picked);
  }

  if (concreteLevels.length === 0) return null;

  return (
    <div
      className={`thinking-effort${isPlainMode ? ' is-plain' : ''}${dragging ? ' is-dragging' : ''}${disabled ? ' is-disabled' : ''}${saving ? ' is-syncing' : ''}`}
      data-tier={tier}
      data-slider-style={sliderStyle}
    >
      <div className="thinking-effort-head">
        <div className="thinking-effort-heading">
          <span className="thinking-effort-label">{title}</span>
          <strong className="thinking-effort-value" data-tier={tier}>
            {levelName}
          </strong>
        </div>
        <div className="thinking-effort-tools">
          {hasDefaultOption && (
            <button
              type="button"
              className={`thinking-default-chip${isFollowingDefault ? ' is-active' : ''}`}
              aria-pressed={isFollowingDefault}
              disabled={disabled}
              title={implicitDefault ? '跟随引擎默认设置' : `恢复跟随默认（${thinkingLabels[defaultLevel]}）`}
              onClick={() => {
                if (!isFollowingDefault) commitSelection('default');
              }}
            >
              默认
            </button>
          )}
          <InfoHint
            align="end"
            label={implicitDefault ? '拖动或点击选择思考强度。选择默认时由引擎决定。' : hasDefaultOption
              ? `拖动或点击滑槽切换思考深度；「默认」跟随当前模型配置（${thinkingLabels[defaultLevel]}）。可在「设置 · 通用」中自定义光效样式与配色。`
              : '拖动或点击滑槽切换模型思考深度，可在「设置 · 通用」中自定义光效样式与配色。'}
          />
        </div>
      </div>

      {isPlainMode ? (
        <div
          ref={stageRef}
          className="thinking-plain-stage"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={concreteLevels.length - 1}
          aria-valuenow={activeIndex}
          aria-valuetext={`${levelName}：${description}`}
          aria-disabled={disabled}
          style={{ '--plain-pos': automatic ? 0 : plainRatio } as CSSProperties}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event, true)}
          onPointerCancel={(event) => finishDrag(event, false)}
          onKeyDown={handleSliderKeyDown}
        >
          <div className="thinking-plain-track" aria-hidden="true">
            <span className="thinking-plain-fill" />
          </div>
          {!automatic && <span className="thinking-plain-thumb" aria-hidden="true" />}
        </div>
      ) : (
        <div
          ref={stageRef}
          className="thinking-bands-stage"
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={title}
          aria-valuemin={0}
          aria-valuemax={concreteLevels.length - 1}
          aria-valuenow={activeIndex}
          aria-valuetext={`${levelName}：${description}`}
          aria-disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishDrag(event, true)}
          onPointerCancel={(event) => finishDrag(event, false)}
          onPointerLeave={() => {
            if (activePointerId.current === null) setHoverRatio(null);
          }}
          onKeyDown={handleSliderKeyDown}
        >
          <ThinkingEffectCanvas
            style={sliderStyle}
            palette={sliderPalette}
            targetFill={automatic ? 0 : targetFill}
            tier={tier}
            dragging={dragging}
            hoverRatio={hoverRatio}
          />

          <div className="thinking-bands-ticks" aria-hidden="true">
            {concreteLevels.map((lvl, idx) => {
              const pos = stopPositions[idx] ?? 0;
              const isDefaultStop = !implicitDefault && hasDefaultOption && lvl === defaultLevel;
              const isCurrent = !automatic && idx === activeIndex;
              const isPassed = !automatic && idx <= activeIndex && tier !== 'off';
              return (
                <span
                  key={lvl}
                  className={`thinking-band-tick${isDefaultStop ? ' is-default' : ''}${isPassed ? ' is-passed' : ''}${isCurrent ? ' is-current' : ''}`}
                  style={{ '--stop-pos': pos } as CSSProperties}
                />
              );
            })}
          </div>
        </div>
      )}

      <div className="thinking-level-tabs" role="group" aria-label="快捷选择思考档位">
        {concreteLevels.map((lvl, idx) => {
          const isCurrent = !automatic && idx === activeIndex;
          const isDefaultStop = !implicitDefault && hasDefaultOption && lvl === defaultLevel;
          return (
            <button
              key={lvl}
              type="button"
              className={`thinking-level-tab${isCurrent ? ' is-active' : ''}${isDefaultStop ? ' is-default' : ''}`}
              aria-pressed={isCurrent}
              disabled={disabled}
              onClick={() => commitSelection(lvl)}
            >
              <span>{thinkingLabels[lvl]}</span>
            </button>
          );
        })}
      </div>

      <div className="thinking-effort-foot">
        <span className="thinking-effort-desc">{description}</span>
        {!implicitDefault && hasDefaultOption && isFollowingDefault && (
          <span className="thinking-effort-rec">默认推荐</span>
        )}
      </div>
    </div>
  );
}
