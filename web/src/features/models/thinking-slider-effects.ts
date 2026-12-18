import type { ThinkingSliderPalette, ThinkingSliderStyle } from '../../shared/lib/preferences';

export type ThinkingEffectVisualTier = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max';
export type AnimatedThinkingStyle = Exclude<ThinkingSliderStyle, 'none'>;

export type Rgb = [number, number, number];

export type ThinkingEffectRamp = {
  dark: boolean;
  multiTone: boolean;
  trackBg: Rgb;
  c1: Rgb;
  c2: Rgb;
  c3: Rgb;
  c4: Rgb;
  c5: Rgb;
  bloom: Rgb;
  vignette: Rgb;
  specular: Rgb;
  guide: Rgb;
  /** 多色渐变色板的三段核心色；单色主题时三段一致。 */
  tones: [Rgb, Rgb, Rgb];
};

type TierFxConfig = {
  staggerPx: number;
  speed: number;
  churnPx: number;
  pulseAmp: number;
  trails: number;
  echoPx: number;
  bloomAlpha: number;
  bloomOutPx: number;
  trailSpan: number;
  edgeBoost: number;
  rippleAlpha: number;
  density: number;
};

export const TIER_FX: Record<ThinkingEffectVisualTier, TierFxConfig> = {
  off: {
    staggerPx: 0,
    speed: 0,
    churnPx: 0,
    pulseAmp: 0,
    trails: 0,
    echoPx: 0,
    bloomAlpha: 0,
    bloomOutPx: 0,
    trailSpan: 0.25,
    edgeBoost: 0,
    rippleAlpha: 0,
    density: 0,
  },
  minimal: {
    staggerPx: 5.5,
    speed: 0.55,
    churnPx: 1.4,
    pulseAmp: 0.08,
    trails: 1,
    echoPx: 7,
    bloomAlpha: 0.22,
    bloomOutPx: 14,
    trailSpan: 0.36,
    edgeBoost: 0.72,
    rippleAlpha: 0,
    density: 0.52,
  },
  low: {
    staggerPx: 8.5,
    speed: 0.78,
    churnPx: 2.2,
    pulseAmp: 0.12,
    trails: 1,
    echoPx: 9,
    bloomAlpha: 0.32,
    bloomOutPx: 18,
    trailSpan: 0.42,
    edgeBoost: 0.80,
    rippleAlpha: 0,
    density: 0.64,
  },
  medium: {
    staggerPx: 12.5,
    speed: 1.15,
    churnPx: 3.4,
    pulseAmp: 0.18,
    trails: 2,
    echoPx: 12,
    bloomAlpha: 0.46,
    bloomOutPx: 24,
    trailSpan: 0.50,
    edgeBoost: 0.90,
    rippleAlpha: 0.11,
    density: 0.78,
  },
  high: {
    staggerPx: 16.5,
    speed: 1.65,
    churnPx: 5.0,
    pulseAmp: 0.25,
    trails: 3,
    echoPx: 15,
    bloomAlpha: 0.62,
    bloomOutPx: 30,
    trailSpan: 0.58,
    edgeBoost: 0.98,
    rippleAlpha: 0.22,
    density: 0.90,
  },
  max: {
    staggerPx: 20.5,
    speed: 2.25,
    churnPx: 6.6,
    pulseAmp: 0.32,
    trails: 3,
    echoPx: 18,
    bloomAlpha: 0.78,
    bloomOutPx: 36,
    trailSpan: 0.66,
    edgeBoost: 1.0,
    rippleAlpha: 0.34,
    density: 1.0,
  },
};

export const BAND_PROFILES = [
  { stagger: 0.62, lag: 0.17, phase: 0.4, luma: 0.05 },
  { stagger: 0.24, lag: 0.22, phase: 1.5, luma: -0.02 },
  { stagger: -0.06, lag: 0.15, phase: 2.7, luma: 0.03 },
  { stagger: -0.44, lag: 0.25, phase: 3.8, luma: -0.04 },
  { stagger: 0.18, lag: 0.19, phase: 4.9, luma: 0.06 },
  { stagger: -0.14, lag: 0.14, phase: 5.7, luma: -0.01 },
  { stagger: -0.52, lag: 0.23, phase: 0.9, luma: -0.05 },
  { stagger: 0.54, lag: 0.16, phase: 2.1, luma: 0.04 },
  { stagger: 0.12, lag: 0.20, phase: 3.3, luma: 0.01 },
] as const;

export const THREAD_COUNT = 26;

function parseCssColorToRgb(raw: string, fallback: Rgb): Rgb {
  const value = raw.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex6) {
    const num = parseInt(hex6[1], 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  const hex3 = /^#([0-9a-f]{3})$/i.exec(value);
  if (hex3) {
    return [
      parseInt(hex3[1][0] + hex3[1][0], 16),
      parseInt(hex3[1][1] + hex3[1][1], 16),
      parseInt(hex3[1][2] + hex3[1][2], 16),
    ];
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return fallback;
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function cssRgba(rgb: Rgb, alpha: number): string {
  return `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]} / ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function hash2d(a: number, b: number): number {
  let n = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) ^ 0x5bf03635;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function sampleTriTone(tones: [Rgb, Rgb, Rgb], u: number): Rgb {
  const k = Math.max(0, Math.min(1, u));
  if (k < 0.5) return mixRgb(tones[0], tones[1], k * 2);
  return mixRgb(tones[1], tones[2], (k - 0.5) * 2);
}

/** 从根元素实时读取计算样式，并根据所选配色派生亮/暗双模式色阶。 */
export function readThinkingEffectRamp(paletteChoice: ThinkingSliderPalette): ThinkingEffectRamp {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const dark = root.dataset.theme === 'dark';

  const read = (token: string, fallback: Rgb) => parseCssColorToRgb(style.getPropertyValue(token), fallback);

  const accent = read('--accent', [59, 110, 211]);
  const bg = read('--bg', dark ? [20, 20, 22] : [255, 255, 255]);
  const surfaceHover = read('--surface-hover', dark ? [34, 35, 39] : [242, 242, 244]);
  const text = read('--text', dark ? [242, 242, 245] : [32, 32, 34]);
  const bright = read('--paper-white', [255, 255, 255]);

  const readTriad = (
    name: string,
    f1: Rgb,
    f2: Rgb,
    f3: Rgb,
  ): [Rgb, Rgb, Rgb] => [
    read(`--glow-${name}-1`, f1),
    read(`--glow-${name}-2`, f2),
    read(`--glow-${name}-3`, f3),
  ];

  const effectiveChoice: ThinkingSliderPalette = paletteChoice === 'glow'
    ? ((root.dataset.glowPalette === 'accent' ? 'theme' : root.dataset.glowPalette) as ThinkingSliderPalette || 'theme')
    : paletteChoice;

  let tones: [Rgb, Rgb, Rgb] = [accent, accent, accent];
  let multiTone = false;

  switch (effectiveChoice) {
    case 'aurora':
      tones = readTriad('aurora', [56, 189, 248], [45, 212, 191], [167, 139, 250]);
      multiTone = true;
      break;
    case 'glacier':
      tones = readTriad('glacier', [96, 165, 250], [186, 230, 253], [240, 249, 255]);
      multiTone = true;
      break;
    case 'emerald':
      tones = readTriad('emerald', [16, 185, 129], [52, 211, 153], [190, 242, 100]);
      multiTone = true;
      break;
    case 'warm':
      tones = readTriad('warm', [245, 158, 11], [251, 146, 60], [253, 230, 138]);
      multiTone = true;
      break;
    case 'sakura':
      tones = readTriad('sakura', [251, 113, 133], [249, 168, 212], [254, 215, 170]);
      multiTone = true;
      break;
    case 'dusk':
      tones = readTriad('dusk', [99, 102, 241], [168, 85, 247], [232, 121, 249]);
      multiTone = true;
      break;
    case 'prism':
      tones = readTriad('prism', [56, 189, 248], [192, 132, 252], [251, 113, 133]);
      multiTone = true;
      break;
    case 'mono':
      tones = readTriad('mono', [148, 163, 184], [203, 213, 225], [241, 245, 249]);
      multiTone = false;
      break;
    case 'theme':
    default:
      tones = [accent, accent, accent];
      multiTone = false;
      break;
  }

  const coreA = tones[0];
  const coreB = tones[1];
  const coreC = tones[2];

  if (dark) {
    const trackBg = mixRgb(bg, surfaceHover, 0.34);
    return {
      dark: true,
      multiTone,
      trackBg,
      c1: mixRgb(trackBg, coreA, 0.09),
      c2: mixRgb(trackBg, coreA, 0.36),
      c3: mixRgb(coreB, bright, 0.10),
      c4: mixRgb(coreC, bright, 0.56),
      c5: mixRgb(coreC, bright, 0.92),
      bloom: mixRgb(coreC, bright, 0.40),
      vignette: bg,
      specular: bright,
      guide: bright,
      tones,
    };
  }

  const trackBg = mixRgb(bg, surfaceHover, 0.88);
  return {
    dark: false,
    multiTone,
    trackBg,
    c1: mixRgb(trackBg, coreA, 0.07),
    c2: mixRgb(trackBg, coreA, 0.26),
    c3: mixRgb(coreB, bg, 0.10),
    c4: mixRgb(coreC, text, 0.14),
    c5: mixRgb(coreC, bright, 0.88),
    bloom: coreC,
    vignette: mixRgb(surfaceHover, text, 0.10),
    specular: bright,
    guide: coreB,
    tones,
  };
}

/** 预生成 64×64 极细胶片颗粒纹理，零逐帧开销。 */
export function createGrainPattern(ctx: CanvasRenderingContext2D, dark: boolean): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = 64;
  tile.height = 64;
  const gctx = tile.getContext('2d');
  if (!gctx) return null;
  const img = gctx.createImageData(64, 64);
  const data = img.data;
  let seed = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const v = (seed >>> 24) & 255;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = dark ? 11 : 8;
  }
  gctx.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

export type EffectPhysicsState = {
  /** 9 条主光带独立位置/速度。 */
  bandPos: number[];
  bandVel: number[];
  /** 主前沿平滑位置/速度（供 hex / slosh / spring / smoke / drops / grain / diamond 使用）。 */
  leadPos: number;
  leadVel: number;
};

export function createEffectPhysicsState(initialFill: number): EffectPhysicsState {
  return {
    bandPos: BAND_PROFILES.map(() => initialFill),
    bandVel: BAND_PROFILES.map(() => 0),
    leadPos: initialFill,
    leadVel: 0,
  };
}

export function stepEffectPhysics(
  state: EffectPhysicsState,
  targetFill: number,
  dt: number,
  dragging: boolean,
  reducedMotion: boolean,
): boolean {
  const frameScale = dt * 60;
  let anyMoving = false;

  for (let i = 0; i < BAND_PROFILES.length; i += 1) {
    const profile = BAND_PROFILES[i];
    const prev = state.bandPos[i];
    if (reducedMotion) {
      state.bandPos[i] = targetFill;
      state.bandVel[i] = 0;
    } else {
      const resp = dragging ? Math.min(0.56, profile.lag * 2.15) : profile.lag;
      const step = 1 - Math.pow(1 - resp, frameScale);
      const next = prev + (targetFill - prev) * step;
      const vel = (next - prev) / Math.max(0.008, dt);
      if (Math.abs(targetFill - next) < 0.0008 && Math.abs(vel) < 0.01) {
        state.bandPos[i] = targetFill;
        state.bandVel[i] = 0;
      } else {
        state.bandPos[i] = next;
        state.bandVel[i] = vel;
        anyMoving = true;
      }
    }
  }

  if (reducedMotion) {
    state.leadPos = targetFill;
    state.leadVel = 0;
  } else {
    // 欠阻尼轻量弹性追随，让 slosh / spring / smoke 切换档位时自带柔和惯性
    const stiffness = dragging ? 260 : 120;
    const damping = dragging ? 26 : 16;
    const acc = (targetFill - state.leadPos) * stiffness - state.leadVel * damping;
    state.leadVel += acc * dt;
    state.leadPos += state.leadVel * dt;
    if (Math.abs(targetFill - state.leadPos) < 0.0008 && Math.abs(state.leadVel) < 0.008) {
      state.leadPos = targetFill;
      state.leadVel = 0;
    } else {
      state.leadPos = Math.max(0, Math.min(1.04, state.leadPos));
      anyMoving = true;
    }
  }

  return anyMoving;
}

function drawVignetteAndGrain(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  ramp: ThinkingEffectRamp,
  grainPattern: CanvasPattern | null,
  hoverRatio: number | null,
  dragging: boolean,
) {
  const vigH = Math.max(5, Math.round(height * 0.24));
  const topVig = ctx.createLinearGradient(0, 0, 0, vigH);
  topVig.addColorStop(0, cssRgba(ramp.vignette, ramp.dark ? 0.34 : 0.14));
  topVig.addColorStop(1, cssRgba(ramp.vignette, 0));
  ctx.fillStyle = topVig;
  ctx.fillRect(0, 0, width, vigH);

  const botVig = ctx.createLinearGradient(0, height - vigH, 0, height);
  botVig.addColorStop(0, cssRgba(ramp.vignette, 0));
  botVig.addColorStop(1, cssRgba(ramp.vignette, ramp.dark ? 0.40 : 0.16));
  ctx.fillStyle = botVig;
  ctx.fillRect(0, height - vigH, width, vigH);

  if (grainPattern) {
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0, 0, width, height);
  }

  if (hoverRatio !== null) {
    const hx = Math.max(2, Math.min(width - 2, hoverRatio * width));
    const guideGrad = ctx.createLinearGradient(0, 4, 0, height - 4);
    guideGrad.addColorStop(0, cssRgba(ramp.guide, 0));
    guideGrad.addColorStop(0.5, cssRgba(ramp.guide, dragging ? 0.58 : 0.30));
    guideGrad.addColorStop(1, cssRgba(ramp.guide, 0));
    ctx.fillStyle = guideGrad;
    ctx.fillRect(hx - 0.75, 3, 1.5, height - 6);
  }
}

/** 1. Bands：9 条错落堆叠水平金属光带 + 分层残影 + 前缘高光。 */
function drawBands(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const bandCount = BAND_PROFILES.length;
  const bandEdges: number[] = new Array(bandCount);

  for (let i = 0; i < bandCount; i += 1) {
    const profile = BAND_PROFILES[i];
    const basePos = state.bandPos[i];
    if (basePos <= 0.002 && tier === 'off') {
      bandEdges[i] = 0;
      continue;
    }
    const scaleIn = Math.min(1, basePos / 0.16);
    const effStagger = tier === 'off' ? 7 * scaleIn : fx.staggerPx * scaleIn;
    const churn = reducedMotion
      ? 0
      : (
        Math.sin(t * fx.speed * 1.45 + profile.phase) * 0.62
        + Math.sin(t * fx.speed * 2.7 - profile.phase * 1.7) * 0.38
      ) * fx.churnPx * scaleIn;
    bandEdges[i] = Math.max(0, Math.min(width - 1, basePos * width + profile.stagger * effStagger + churn));
  }

  if (fx.bloomAlpha > 0) {
    for (let i = 0; i < bandCount; i += 1) {
      const edgeX = bandEdges[i];
      if (edgeX <= 2) continue;
      const y0 = Math.round((i * height) / bandCount);
      const y1 = Math.round(((i + 1) * height) / bandCount);
      const bh = Math.max(1, y1 - y0);
      const profile = BAND_PROFILES[i];
      const pulse = reducedMotion ? 0 : Math.sin(t * fx.speed * 2.4 + profile.phase * 1.3) * fx.pulseAmp;
      const outSpan = fx.bloomOutPx * (0.88 + 0.22 * pulse);
      const glowStart = Math.max(0, edgeX - 6);
      const glowEnd = Math.min(width, edgeX + outSpan);
      if (glowEnd <= glowStart) continue;

      const bloomAlpha = fx.bloomAlpha * (ramp.dark ? 0.52 : 0.28) * (1 + pulse * 0.35);
      const bloomGrad = ctx.createLinearGradient(glowStart, 0, glowEnd, 0);
      bloomGrad.addColorStop(0, cssRgba(ramp.bloom, bloomAlpha));
      bloomGrad.addColorStop(0.4, cssRgba(ramp.c3, bloomAlpha * 0.38));
      bloomGrad.addColorStop(1, cssRgba(ramp.c3, 0));
      ctx.fillStyle = bloomGrad;
      ctx.fillRect(glowStart, y0, glowEnd - glowStart, bh);
    }
  }

  for (let i = 0; i < bandCount; i += 1) {
    const edgeX = bandEdges[i];
    if (edgeX <= 1.5) continue;
    const y0 = Math.round((i * height) / bandCount);
    const y1 = Math.round(((i + 1) * height) / bandCount);
    const bh = Math.max(1, y1 - y0);
    const profile = BAND_PROFILES[i];
    const velBoost = Math.min(1, Math.abs(state.bandVel[i]) * 0.45);
    const pulse = reducedMotion ? 0 : Math.sin(t * fx.speed * 2.6 + profile.phase * 1.4) * fx.pulseAmp;
    const lumaFactor = Math.max(0.75, Math.min(1.18, 1 + profile.luma + pulse * 0.32));

    const bandTone = ramp.multiTone ? sampleTriTone(ramp.tones, i / Math.max(1, bandCount - 1)) : ramp.c3;
    const bandC3 = ramp.dark ? mixRgb(bandTone, ramp.specular, 0.10) : mixRgb(bandTone, ramp.trackBg, 0.08);
    const bandC4 = ramp.dark ? mixRgb(bandTone, ramp.specular, 0.56) : mixRgb(bandTone, ramp.c4, 0.38);

    const span = Math.max(26, edgeX * fx.trailSpan);
    const tailStart = Math.max(0, edgeX - span);

    if (tailStart > 0) {
      ctx.fillStyle = cssRgba(ramp.c1, ramp.dark ? 0.85 : 0.65);
      ctx.fillRect(0, y0, tailStart + 1, bh);
    }

    const bodyGrad = ctx.createLinearGradient(tailStart, 0, edgeX, 0);
    if (ramp.dark) {
      bodyGrad.addColorStop(0, cssRgba(ramp.c1, 0.88));
      bodyGrad.addColorStop(0.36, cssRgba(ramp.c2, 0.94));
      bodyGrad.addColorStop(0.72, cssRgba(bandC3, 0.96 * Math.min(1, lumaFactor)));
      bodyGrad.addColorStop(0.91, cssRgba(bandC4, Math.min(1, 0.92 * lumaFactor)));
      bodyGrad.addColorStop(1, cssRgba(ramp.c5, Math.min(1, fx.edgeBoost * lumaFactor)));
    } else {
      bodyGrad.addColorStop(0, cssRgba(ramp.c1, 0.72));
      bodyGrad.addColorStop(0.38, cssRgba(ramp.c2, 0.82));
      bodyGrad.addColorStop(0.74, cssRgba(bandC3, 0.88 * Math.min(1, lumaFactor)));
      bodyGrad.addColorStop(0.93, cssRgba(bandC4, Math.min(1, 0.94 * lumaFactor)));
      bodyGrad.addColorStop(1, cssRgba(ramp.c5, Math.min(1, fx.edgeBoost * 0.96)));
    }
    ctx.fillStyle = bodyGrad;
    ctx.fillRect(tailStart, y0, edgeX - tailStart, bh);

    if (fx.trails > 0) {
      const dynamicEcho = fx.echoPx * (1 + velBoost * 1.45);
      for (let echo = 1; echo <= fx.trails; echo += 1) {
        const echoX = edgeX - echo * dynamicEcho;
        if (echoX <= 3) break;
        const echoWidth = Math.max(4, 10 - echo * 1.8);
        const decay = Math.pow(0.56, echo);
        const echoAlpha = (ramp.dark ? 0.34 : 0.24) * decay * (1 + velBoost * 0.65);
        const echoGrad = ctx.createLinearGradient(echoX - echoWidth, 0, echoX, 0);
        echoGrad.addColorStop(0, cssRgba(bandC4, 0));
        echoGrad.addColorStop(0.72, cssRgba(bandC4, echoAlpha * 0.65));
        echoGrad.addColorStop(1, cssRgba(ramp.c5, echoAlpha));
        ctx.fillStyle = echoGrad;
        ctx.fillRect(Math.max(0, echoX - echoWidth), y0, echoWidth, bh);
      }
    }

    if (fx.rippleAlpha > 0 && !reducedMotion && edgeX > 36) {
      const waveCycle = (t * fx.speed * 0.42 + i * 0.11) % 1;
      const waveX = waveCycle * edgeX;
      const w0 = Math.max(0, waveX - 22);
      const w1 = Math.min(edgeX, waveX + 22);
      if (w1 > w0) {
        const fadeAtEnds = Math.sin(waveCycle * Math.PI);
        const waveAlpha = fx.rippleAlpha * fadeAtEnds * (ramp.dark ? 0.42 : 0.26);
        const waveGrad = ctx.createLinearGradient(w0, 0, w1, 0);
        waveGrad.addColorStop(0, cssRgba(ramp.c5, 0));
        waveGrad.addColorStop(0.5, cssRgba(ramp.c5, waveAlpha));
        waveGrad.addColorStop(1, cssRgba(ramp.c5, 0));
        ctx.fillStyle = waveGrad;
        ctx.fillRect(w0, y0, w1 - w0, bh);
      }
    }

    const rimW = 1.75;
    const edgeStrength = tier === 'off'
      ? Math.min(0.6, (edgeX / Math.max(1, width * 0.25)) * 0.6)
      : fx.edgeBoost;
    const rimAlpha = Math.min(1, edgeStrength * (ramp.dark ? 0.96 : 0.84) * (0.9 + pulse * 0.25));
    ctx.fillStyle = cssRgba(ramp.c5, rimAlpha);
    ctx.fillRect(Math.max(0, edgeX - rimW), y0, rimW, bh);

    ctx.fillStyle = cssRgba(ramp.specular, ramp.dark ? 0.045 : 0.09);
    ctx.fillRect(0, y0, edgeX, 0.75);
  }
}

/** 2. Threads：26 条高密度水平光纤丝束，针状错落锐利锋面。 */
function drawThreads(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const baseFill = state.leadPos;
  if (baseFill <= 0.002 && tier === 'off') return;

  const scaleIn = Math.min(1, baseFill / 0.16);
  const count = Math.max(16, Math.min(THREAD_COUNT, Math.round(height / 1.65)));
  const pitch = height / count;
  const fiberH = Math.max(0.85, pitch * 0.62);
  const spreadPx = (tier === 'off' ? 10 : fx.staggerPx * 1.45) * scaleIn;
  const velStretch = Math.min(26, Math.abs(state.leadVel) * 28);

  for (let i = 0; i < count; i += 1) {
    const h1 = hash2d(i, 17);
    const h2 = hash2d(i, 53);
    const y = i * pitch + (pitch - fiberH) * 0.5;
    const phase = h1 * Math.PI * 2;
    const osc = reducedMotion
      ? 0
      : Math.sin(t * fx.speed * (1.8 + h2 * 1.6) + phase) * fx.churnPx * 1.15 * scaleIn;
    const stagger = (h1 * 2 - 1) * (spreadPx + velStretch * (0.3 + h2 * 0.7));
    const edgeX = Math.max(0, Math.min(width - 1, baseFill * width + stagger + osc));
    if (edgeX <= 2) continue;

    const tone = ramp.multiTone ? sampleTriTone(ramp.tones, i / Math.max(1, count - 1)) : ramp.c3;
    const tipColor = mixRgb(tone, ramp.specular, ramp.dark ? 0.86 : 0.72);
    const midColor = ramp.dark ? mixRgb(tone, ramp.specular, 0.18) : tone;
    const span = Math.max(18, edgeX * 0.72);
    const startX = Math.max(0, edgeX - span);

    if (startX > 0) {
      ctx.fillStyle = cssRgba(ramp.c2, ramp.dark ? 0.34 : 0.22);
      ctx.fillRect(0, y, startX + 1, fiberH);
    }

    const grad = ctx.createLinearGradient(startX, 0, edgeX, 0);
    grad.addColorStop(0, cssRgba(ramp.c2, ramp.dark ? 0.38 : 0.26));
    grad.addColorStop(0.62, cssRgba(midColor, ramp.dark ? 0.85 : 0.78));
    grad.addColorStop(0.92, cssRgba(tipColor, 0.94));
    grad.addColorStop(1, cssRgba(ramp.c5, Math.min(1, fx.edgeBoost + 0.08)));
    ctx.fillStyle = grad;
    ctx.fillRect(startX, y, edgeX - startX, fiberH);

    // 针尖亮点
    const tipLen = 3 + h2 * 5;
    ctx.fillStyle = cssRgba(ramp.c5, ramp.dark ? 0.95 : 0.85);
    ctx.fillRect(Math.max(0, edgeX - tipLen), y, tipLen, fiberH);

    // 细微前向光尾
    if (fx.bloomAlpha > 0) {
      const tailEnd = Math.min(width, edgeX + 10 + h2 * fx.bloomOutPx * 0.45);
      const tGrad = ctx.createLinearGradient(edgeX, 0, tailEnd, 0);
      tGrad.addColorStop(0, cssRgba(tipColor, fx.bloomAlpha * (ramp.dark ? 0.42 : 0.24)));
      tGrad.addColorStop(1, cssRgba(tipColor, 0));
      ctx.fillStyle = tGrad;
      ctx.fillRect(edgeX, y, tailEnd - edgeX, fiberH);
    }
  }
}

function fillHexagon(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath();
  for (let k = 0; k < 6; k += 1) {
    const angle = (Math.PI / 3) * k + Math.PI / 6;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

/** 3. Hex：六边形蜂巢光学矩阵，前缘亮白六边形高能脉动，未填充区呈暗蜂巢底纹。 */
function drawHex(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  const r = Math.max(2.9, Math.min(4.2, height * 0.088));
  const dx = r * Math.sqrt(3) + 1.1;
  const dy = r * 1.5 + 0.9;
  const cols = Math.ceil(width / dx) + 2;
  const rows = Math.ceil(height / dy) + 2;
  const frontBand = Math.max(20, 26 + fx.bloomOutPx * 0.8);

  for (let row = -1; row < rows; row += 1) {
    const cy = row * dy + r;
    if (cy + r < 0 || cy - r > height) continue;
    const offsetX = (row & 1) ? dx * 0.5 : 0;

    for (let col = -1; col < cols; col += 1) {
      const cx = col * dx + offsetX;
      if (cx + r < 0 || cx - r > width) continue;

      const h = hash2d(col + 19, row + 7);
      const jitter = (h - 0.5) * (8 + fx.staggerPx * 0.55);
      const dist = cx - (frontX + jitter);

      if (dist > frontBand * 0.55 || (tier === 'off' && state.leadPos <= 0.002)) {
        // 未激活区：极克制的暗蜂巢纹理（复刻 MetalForge Hex 底纹）
        ctx.fillStyle = cssRgba(ramp.c2, ramp.dark ? 0.24 : 0.14);
        fillHexagon(ctx, cx, cy, r * 0.86);
        continue;
      }

      const pulse = reducedMotion
        ? 0.5
        : 0.5 + 0.5 * Math.sin(t * fx.speed * 2.8 + h * 6.28 - col * 0.28);
      const tone = ramp.multiTone ? sampleTriTone(ramp.tones, Math.max(0, Math.min(1, cx / Math.max(1, width)))) : ramp.c3;

      if (dist > 0) {
        // 前缘外侧渐隐光晕六边形
        const fade = Math.max(0, 1 - dist / (frontBand * 0.55));
        const alpha = fade * fade * (0.35 + 0.55 * pulse) * (ramp.dark ? 0.92 : 0.72);
        ctx.fillStyle = cssRgba(mixRgb(tone, ramp.c5, fade * 0.65), alpha);
        fillHexagon(ctx, cx, cy, r * (0.72 + 0.22 * fade));
      } else {
        // 已填充区：紧靠前缘高亮白热，向左柔和过渡为深邃主色
        const behind = Math.abs(dist);
        const frontHot = Math.exp(-behind / (22 + fx.bloomOutPx * 0.45));
        const bodyFade = Math.max(0.28, 1 - behind / Math.max(60, width * 0.95));
        const hotMix = Math.min(1, frontHot * 0.9 + pulse * 0.22 * fx.density);
        const colRgb = mixRgb(
          mixRgb(ramp.c2, tone, 0.65),
          ramp.c5,
          ramp.dark ? hotMix * 0.88 : hotMix * 0.72,
        );
        const alpha = (0.36 + 0.64 * Math.max(bodyFade * 0.75, frontHot)) * (0.82 + 0.18 * pulse);
        ctx.fillStyle = cssRgba(colRgb, Math.min(1, alpha));
        fillHexagon(ctx, cx, cy, r * (0.84 + 0.14 * frontHot));
      }
    }
  }
}

/** 4. Diamond：交错棋盘光砖阵列，逐块独立明暗呼吸，前缘阶梯消隐。 */
function drawDiamond(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const cell = Math.max(4.5, Math.min(6.2, height / 7.2));
  const cols = Math.ceil(width / cell) + 1;
  const rows = Math.ceil(height / cell) + 1;
  const fadeBand = 16 + fx.staggerPx * 1.1;

  for (let row = 0; row < rows; row += 1) {
    const y = row * cell;
    for (let col = 0; col < cols; col += 1) {
      if (((row + col) & 1) !== 0) continue; // 交错棋盘格（MetalForge Diamond 招牌排布）
      const x = col * cell;
      const cx = x + cell * 0.5;
      const h1 = hash2d(col + 11, row + 23);
      const h2 = hash2d(col + 71, row + 3);
      const dist = cx - (frontX + (h1 - 0.5) * 8);
      if (dist > fadeBand) continue;

      const pulse = reducedMotion
        ? 0.5
        : 0.5 + 0.5 * Math.sin(t * fx.speed * 2.4 + h1 * 6.28 + col * 0.25);
      const edgeProx = Math.max(0, 1 - Math.abs(dist) / (fadeBand * 1.35));
      const baseTone = ramp.multiTone
        ? sampleTriTone(ramp.tones, Math.max(0, Math.min(1, cx / Math.max(1, width))))
        : ramp.c3;

      let alpha = 0;
      if (dist > 0) {
        const f = Math.max(0, 1 - dist / fadeBand);
        alpha = f * f * (0.28 + 0.58 * pulse) * (h2 > 0.35 ? 1 : 0.45);
      } else {
        const checkerBright = 0.32 + 0.56 * h2 + 0.24 * pulse * fx.density + edgeProx * 0.35;
        alpha = Math.min(1, checkerBright * (ramp.dark ? 0.94 : 0.84));
      }
      if (alpha <= 0.03) continue;

      const tileRgb = mixRgb(
        mixRgb(ramp.c2, baseTone, 0.5 + h2 * 0.5),
        ramp.c5,
        Math.min(1, edgeProx * 0.65 + (h2 > 0.72 ? 0.3 : 0) + pulse * 0.14),
      );
      ctx.fillStyle = cssRgba(tileRgb, alpha);
      ctx.fillRect(x + 0.45, y + 0.45, cell - 0.9, cell - 0.9);
    }
  }
}

/** 5. Drops：致密像素雨滴点阵，前缘呈自然散射状稀疏飞散。 */
function drawDrops(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const step = 3.2;
  const dot = 2.0;
  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const scatterSpan = 26 + fx.staggerPx * 1.6;

  // 轻微底层柔雾让致密区更饱满
  if (frontX > 4) {
    const washGrad = ctx.createLinearGradient(0, 0, Math.min(width, frontX + scatterSpan * 0.7), 0);
    washGrad.addColorStop(0, cssRgba(ramp.c2, ramp.dark ? 0.42 : 0.20));
    washGrad.addColorStop(0.75, cssRgba(ramp.c2, ramp.dark ? 0.22 : 0.10));
    washGrad.addColorStop(1, cssRgba(ramp.c2, 0));
    ctx.fillStyle = washGrad;
    ctx.fillRect(0, 0, Math.min(width, frontX + scatterSpan * 0.7), height);
  }

  for (let col = 0; col < cols; col += 1) {
    const x = col * step + 0.6;
    const dist = x - frontX;
    if (dist > scatterSpan) break;

    const u = Math.max(0, Math.min(1, x / Math.max(1, width)));
    const tone = ramp.multiTone ? sampleTriTone(ramp.tones, u) : ramp.c3;

    for (let row = 0; row < rows; row += 1) {
      const h1 = hash2d(col * 3 + 5, row * 7 + 11);
      const h2 = hash2d(col + 97, row + 41);

      let prob = 0;
      if (dist <= 0) {
        const behindRatio = Math.min(1, Math.abs(dist) / Math.max(24, frontX));
        prob = 0.48 + 0.44 * fx.density * (0.4 + 0.6 * (1 - behindRatio * 0.35));
      } else {
        const fade = 1 - dist / scatterSpan;
        prob = fade * fade * (0.78 * fx.density + 0.15);
      }

      if (h1 > prob) continue;

      const twinkle = reducedMotion
        ? 0.65
        : 0.45 + 0.55 * Math.sin(t * fx.speed * (2.6 + h2 * 3.0) + h1 * 12.56);
      const nearFront = Math.exp(-Math.abs(dist) / 18);
      const rgb = mixRgb(tone, ramp.c5, Math.min(1, nearFront * 0.55 + (h2 > 0.76 ? 0.45 : 0) + twinkle * 0.16));
      const alpha = (dist > 0 ? (1 - dist / scatterSpan) : 1) * (0.35 + 0.65 * twinkle);
      ctx.fillStyle = cssRgba(rgb, Math.min(1, alpha * (ramp.dark ? 0.96 : 0.85)));
      ctx.fillRect(x, row * step + 0.6, dot, dot);
    }
  }
}

/** 6. Grain：极细腻雾化星尘颗粒云，高光粉尘渐变溶入深邃暗槽。 */
function drawGrain(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const scatter = 24 + fx.bloomOutPx * 1.1;
  const maxX = Math.min(width, frontX + scatter);

  // 柔和发光云底衬
  const cloudGrad = ctx.createLinearGradient(0, 0, maxX, 0);
  cloudGrad.addColorStop(0, cssRgba(ramp.c3, ramp.dark ? 0.62 : 0.44));
  cloudGrad.addColorStop(Math.max(0.05, Math.min(0.88, frontX / Math.max(1, maxX))), cssRgba(ramp.c4, ramp.dark ? 0.48 : 0.34));
  cloudGrad.addColorStop(1, cssRgba(ramp.c2, 0));
  ctx.fillStyle = cloudGrad;
  ctx.fillRect(0, 0, maxX, height);

  // 高密度细腻星尘微粒（按面积自适应粒子数，保持 60fps 流畅）
  const particleCount = Math.round(Math.min(560, Math.max(140, width * height * 0.042 * (0.45 + 0.55 * fx.density))));
  for (let i = 0; i < particleCount; i += 1) {
    const h1 = hash2d(i, 13);
    const h2 = hash2d(i, 29);
    const h3 = hash2d(i, 61);
    const drift = reducedMotion ? 0 : Math.sin(t * fx.speed * 1.5 + h3 * 6.28) * (3 + fx.churnPx * 0.5);
    // 让颗粒分布偏重已填充区域与羽化前缘
    const rawFrac = Math.pow(h1, 0.72);
    const px = rawFrac * (frontX + scatter * h3) + drift;
    if (px < 0 || px > width) continue;
    const py = h2 * height;

    const dist = px - frontX;
    if (dist > scatter) continue;
    const fade = dist > 0 ? Math.pow(1 - dist / scatter, 1.5) : 1;
    const sparkle = reducedMotion ? 0.7 : 0.4 + 0.6 * Math.sin(t * fx.speed * 3.8 + i * 0.73);
    const tone = ramp.multiTone ? sampleTriTone(ramp.tones, Math.max(0, Math.min(1, px / Math.max(1, width)))) : ramp.c4;
    const col = mixRgb(tone, ramp.c5, h3 * 0.65 + (1 - Math.min(1, Math.abs(dist) / 20)) * 0.35);
    const size = h3 > 0.82 ? 1.8 : 1.15;
    ctx.fillStyle = cssRgba(col, fade * sparkle * (ramp.dark ? 0.9 : 0.75));
    ctx.fillRect(px, py, size, size);
  }
}

/** 7. Slosh：饱满弧面液态光幕，前缘带曲面折射高光与流体晃动惯性。 */
function drawSlosh(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const scaleIn = Math.min(1, state.leadPos / 0.16);
  const bulge = (10 + fx.staggerPx * 0.55) * scaleIn;
  const tilt = (
    (reducedMotion ? 0 : Math.sin(t * fx.speed * 1.65) * (4 + fx.churnPx * 0.75))
    + Math.max(-14, Math.min(14, state.leadVel * 16))
  ) * scaleIn;

  const topX = Math.max(0, Math.min(width - 2, frontX - bulge * 0.42 + tilt));
  const botX = Math.max(0, Math.min(width - 2, frontX - bulge * 0.42 - tilt));
  const ctrlX = Math.max(0, Math.min(width, frontX + bulge * 1.05));
  const ctrlY = height * (0.5 + (reducedMotion ? 0 : Math.cos(t * fx.speed * 1.3) * 0.12));

  // 前缘外侧柔光漫射
  if (fx.bloomAlpha > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.min(width, topX + fx.bloomOutPx), 0);
    ctx.quadraticCurveTo(Math.min(width, ctrlX + fx.bloomOutPx), ctrlY, Math.min(width, botX + fx.bloomOutPx), height);
    ctx.lineTo(0, height);
    ctx.closePath();
    const glowGrad = ctx.createLinearGradient(Math.max(0, frontX - 24), 0, Math.min(width, ctrlX + fx.bloomOutPx), 0);
    glowGrad.addColorStop(0, cssRgba(ramp.c3, 0));
    glowGrad.addColorStop(0.45, cssRgba(ramp.bloom, fx.bloomAlpha * (ramp.dark ? 0.48 : 0.24)));
    glowGrad.addColorStop(1, cssRgba(ramp.c3, 0));
    ctx.fillStyle = glowGrad;
    ctx.fill();
    ctx.restore();
  }

  // 液态主体填充
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(topX, 0);
  ctx.quadraticCurveTo(ctrlX, ctrlY, botX, height);
  ctx.lineTo(0, height);
  ctx.closePath();

  const bodyGrad = ctx.createLinearGradient(0, 0, Math.max(8, ctrlX), 0);
  bodyGrad.addColorStop(0, cssRgba(ramp.c1, ramp.dark ? 0.92 : 0.72));
  bodyGrad.addColorStop(0.42, cssRgba(ramp.c2, ramp.dark ? 0.94 : 0.80));
  bodyGrad.addColorStop(0.78, cssRgba(ramp.c3, 0.95));
  bodyGrad.addColorStop(0.94, cssRgba(ramp.c4, 0.96));
  bodyGrad.addColorStop(1, cssRgba(ramp.c5, fx.edgeBoost));
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // 液面内部纵深高光带
  const sheenGrad = ctx.createRadialGradient(
    Math.max(8, frontX - 6), height * 0.42, 2,
    Math.max(8, frontX - 6), height * 0.42, Math.max(24, height * 1.1),
  );
  sheenGrad.addColorStop(0, cssRgba(ramp.c5, ramp.dark ? 0.36 : 0.24));
  sheenGrad.addColorStop(0.55, cssRgba(ramp.c4, ramp.dark ? 0.14 : 0.09));
  sheenGrad.addColorStop(1, cssRgba(ramp.c4, 0));
  ctx.fillStyle = sheenGrad;
  ctx.fill();
  ctx.restore();

  // 锐利弯曲镜面水锋
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(topX, 0);
  ctx.quadraticCurveTo(ctrlX, ctrlY, botX, height);
  ctx.strokeStyle = cssRgba(ramp.c5, Math.min(1, fx.edgeBoost * (ramp.dark ? 0.92 : 0.82)));
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();
}

/** 8. Spring：顺滑多峰有机 S 曲线光墙，切换档位时自带柔和弹性波纹。 */
function drawSpring(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const scaleIn = Math.min(1, state.leadPos / 0.16);
  const steps = 28;
  const amp = (4.5 + fx.staggerPx * 0.34 + Math.min(10, Math.abs(state.leadVel) * 14)) * scaleIn;
  const pts: Array<[number, number]> = [];

  for (let s = 0; s <= steps; s += 1) {
    const frac = s / steps;
    const y = frac * height;
    const w1 = Math.sin(frac * Math.PI * 3.1 - (reducedMotion ? 0 : t * fx.speed * 2.1));
    const w2 = Math.cos(frac * Math.PI * 5.2 + (reducedMotion ? 0 : t * fx.speed * 1.45)) * 0.42;
    const x = Math.max(0, Math.min(width - 1, frontX + (w1 * 0.72 + w2 * 0.45) * amp));
    pts.push([x, y]);
  }

  // 外溢柔和弹性光晕
  if (fx.bloomAlpha > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (const [x, y] of pts) ctx.lineTo(Math.min(width, x + fx.bloomOutPx * 0.75), y);
    ctx.lineTo(0, height);
    ctx.closePath();
    const glowGrad = ctx.createLinearGradient(Math.max(0, frontX - 18), 0, Math.min(width, frontX + fx.bloomOutPx), 0);
    glowGrad.addColorStop(0, cssRgba(ramp.c3, 0));
    glowGrad.addColorStop(0.4, cssRgba(ramp.bloom, fx.bloomAlpha * (ramp.dark ? 0.50 : 0.25)));
    glowGrad.addColorStop(1, cssRgba(ramp.c3, 0));
    ctx.fillStyle = glowGrad;
    ctx.fill();
    ctx.restore();
  }

  // 有机波面主体
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (const [x, y] of pts) ctx.lineTo(x, y);
  ctx.lineTo(0, height);
  ctx.closePath();
  const maxX = Math.max(12, frontX + amp);
  const grad = ctx.createLinearGradient(Math.max(0, frontX - Math.max(36, frontX * fx.trailSpan)), 0, maxX, 0);
  grad.addColorStop(0, cssRgba(ramp.c1, ramp.dark ? 0.90 : 0.70));
  grad.addColorStop(0.45, cssRgba(ramp.c2, ramp.dark ? 0.94 : 0.80));
  grad.addColorStop(0.78, cssRgba(ramp.c3, 0.95));
  grad.addColorStop(0.93, cssRgba(ramp.c4, 0.97));
  grad.addColorStop(1, cssRgba(ramp.c5, fx.edgeBoost));
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // 明亮波纹光边
  ctx.save();
  ctx.beginPath();
  pts.forEach(([x, y], idx) => {
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = cssRgba(ramp.c5, Math.min(1, fx.edgeBoost * (ramp.dark ? 0.95 : 0.85)));
  ctx.lineWidth = 2.0;
  ctx.stroke();
  ctx.restore();
}

/** 9. Smoke：柔和丝绒光雾与飘散烟缕，边缘云雾状轻盈扩散。 */
function drawSmoke(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: number,
  tier: ThinkingEffectVisualTier,
  fx: TierFxConfig,
  ramp: ThinkingEffectRamp,
  state: EffectPhysicsState,
  reducedMotion: boolean,
) {
  const frontX = state.leadPos * width;
  if (frontX <= 1 && tier === 'off') return;

  const scaleIn = Math.min(1, state.leadPos / 0.16);
  const plumeSpread = 22 + fx.bloomOutPx * 1.1;

  // 底层柔雾漫射
  const baseGrad = ctx.createLinearGradient(0, 0, Math.min(width, frontX + plumeSpread), 0);
  baseGrad.addColorStop(0, cssRgba(ramp.c2, ramp.dark ? 0.68 : 0.42));
  baseGrad.addColorStop(0.62, cssRgba(ramp.c3, ramp.dark ? 0.48 : 0.30));
  baseGrad.addColorStop(1, cssRgba(ramp.c3, 0));
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, Math.min(width, frontX + plumeSpread), height);

  // 多层缓慢翻卷的云雾光团
  const wispCount = 11;
  for (let i = 0; i < wispCount; i += 1) {
    const h1 = hash2d(i, 31);
    const h2 = hash2d(i, 79);
    const speed = fx.speed * (0.7 + h1 * 0.9);
    const driftX = reducedMotion ? 0 : Math.sin(t * speed + h2 * 6.28) * (7 + fx.churnPx * 1.4) * scaleIn;
    const driftY = reducedMotion ? 0 : Math.cos(t * speed * 0.85 + h1 * 6.28) * height * 0.22;

    const anchorFrac = 0.25 + h1 * 0.78;
    const cx = frontX * anchorFrac + driftX;
    const cy = (0.14 + h2 * 0.72) * height + driftY;
    const rad = Math.max(14, height * (0.42 + h2 * 0.46));

    const tone = ramp.multiTone ? sampleTriTone(ramp.tones, h1) : ramp.c3;
    const nearFront = Math.max(0, 1 - Math.abs(cx - frontX) / Math.max(24, plumeSpread * 1.2));
    const coreColor = mixRgb(tone, ramp.c5, nearFront * (ramp.dark ? 0.78 : 0.56));
    const alpha = (0.16 + 0.34 * nearFront + 0.16 * fx.density) * (ramp.dark ? 0.9 : 0.62);

    const radGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, rad);
    radGrad.addColorStop(0, cssRgba(coreColor, alpha));
    radGrad.addColorStop(0.48, cssRgba(tone, alpha * 0.42));
    radGrad.addColorStop(1, cssRgba(tone, 0));
    ctx.fillStyle = radGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 前缘轻盈丝雾高光核心
  const coreX = Math.max(4, frontX - 2);
  const mistGrad = ctx.createRadialGradient(
    coreX,
    height * (0.5 + (reducedMotion ? 0 : Math.sin(t * fx.speed * 1.1) * 0.15)),
    1,
    coreX,
    height * 0.5,
    Math.max(18, height * 0.72),
  );
  mistGrad.addColorStop(0, cssRgba(ramp.c5, Math.min(0.85, fx.edgeBoost * (ramp.dark ? 0.76 : 0.52))));
  mistGrad.addColorStop(0.5, cssRgba(ramp.c4, fx.bloomAlpha * (ramp.dark ? 0.38 : 0.22)));
  mistGrad.addColorStop(1, cssRgba(ramp.c4, 0));
  ctx.fillStyle = mistGrad;
  ctx.fillRect(Math.max(0, coreX - height), 0, height * 2, height);
}

/** 统一分发绘制入口：支持全部 9 种 MetalForge 风格。 */
export function renderThinkingEffectFrame(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  timeSec: number;
  style: AnimatedThinkingStyle;
  tier: ThinkingEffectVisualTier;
  ramp: ThinkingEffectRamp;
  state: EffectPhysicsState;
  grainPattern: CanvasPattern | null;
  hoverRatio: number | null;
  dragging: boolean;
  reducedMotion: boolean;
}) {
  const {
    ctx, width, height, timeSec, style, tier, ramp, state, grainPattern, hoverRatio, dragging, reducedMotion,
  } = params;
  const fx = TIER_FX[tier];

  ctx.fillStyle = cssRgba(ramp.trackBg, 1);
  ctx.fillRect(0, 0, width, height);

  switch (style) {
    case 'threads':
      drawThreads(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'hex':
      drawHex(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'diamond':
      drawDiamond(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'drops':
      drawDrops(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'grain':
      drawGrain(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'slosh':
      drawSlosh(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'spring':
      drawSpring(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'smoke':
      drawSmoke(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
    case 'bands':
    default:
      drawBands(ctx, width, height, timeSec, tier, fx, ramp, state, reducedMotion);
      break;
  }

  drawVignetteAndGrain(ctx, width, height, ramp, grainPattern, hoverRatio, dragging);
}
