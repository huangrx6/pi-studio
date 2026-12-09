import type { ComposerAtmosphereStyle, VisualStyle } from '../../../shared/lib/preferences';
import petalUrl from './assets/cherry-petal.webp';

type Mode = Exclude<ComposerAtmosphereStyle, 'off'>;
type Frame = (delta: number, time: number) => void;
type SceneOptions = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dark: boolean;
  preview: boolean;
  visualStyle?: VisualStyle;
  image?: HTMLImageElement;
};

export const atmosphereTextures: Partial<Record<Mode, string>> = {
  sakura: petalUrl,
};

const TAU = Math.PI * 2;
const random = (low: number, high: number) => low + Math.random() * (high - low);
const unit = (n: number) => Math.max(0, Math.min(1, n));
// Matches the stage overlap in composer-atmosphere.css. Reflections fall below this edge.
const rimInset = 12;

function softOrb(rgb: string, coreStop: number, midStop = 0.52, midAlpha = 0.22) {
  const spot = document.createElement('canvas');
  spot.width = spot.height = 64;
  const ctx = spot.getContext('2d');
  if (!ctx) return spot;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, `rgba(${rgb},1)`);
  gradient.addColorStop(coreStop, `rgba(${rgb},0.84)`);
  gradient.addColorStop(midStop, `rgba(${rgb},${midAlpha})`);
  gradient.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return spot;
}

/**
 * Natural, uneven fallen snow mounds resting along the composer's top edge:
 * irregular rolling peaks and shallow dips with a crisp snowy white crest.
 */
function buildSnowDriftProfile(width: number, preview: boolean) {
  const insetX = 14;
  const startX = insetX;
  const endX = Math.max(startX + 1, width - insetX);
  const span = endX - startX;
  const steps = Math.max(48, Math.round(span / 8));
  const maxPeak = preview ? 4.8 : 6.4;

  // Deterministic organic multi-octave bumpiness so mounds feel genuinely uneven.
  const mounds = [
    { pos: 0.09, w: 0.065, h: 0.52 },
    { pos: 0.19, w: 0.055, h: 0.84 },
    { pos: 0.31, w: 0.08, h: 0.46 },
    { pos: 0.42, w: 0.06, h: 0.94 },
    { pos: 0.53, w: 0.075, h: 0.62 },
    { pos: 0.66, w: 0.065, h: 0.98 },
    { pos: 0.77, w: 0.055, h: 0.58 },
    { pos: 0.88, w: 0.07, h: 0.82 },
  ];

  const points: { x: number; h: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const edge = Math.min(1, t / 0.045) ** 1.3 * Math.min(1, (1 - t) / 0.045) ** 1.3;
    let accum = 0.22;
    for (const m of mounds) {
      const d = (t - m.pos) / m.w;
      accum += m.h * Math.exp(-d * d * 1.45);
    }
    const micro = 0.09 * Math.sin(t * TAU * 9.5 + 0.7) + 0.06 * Math.cos(t * TAU * 15.2 - 1.1);
    const height = Math.max(0, (accum + micro) * 0.68) * maxPeak * edge;
    points.push({ x: startX + span * t, h: height });
  }
  return { startX, endX, maxPeak, points };
}

function drawSnowDrift(
  ctx: CanvasRenderingContext2D,
  profile: ReturnType<typeof buildSnowDriftProfile>,
  rim: number,
  dark: boolean,
) {
  const { startX, endX, maxPeak, points } = profile;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(startX, rim + 1);
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i === 0) {
      ctx.lineTo(pt.x, rim - pt.h);
    } else {
      const prev = points[i - 1];
      const mx = (prev.x + pt.x) / 2;
      const my = rim - (prev.h + pt.h) / 2;
      ctx.quadraticCurveTo(prev.x, rim - prev.h, mx, my);
    }
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, rim - last.h);
  ctx.lineTo(endX, rim + 1);
  ctx.closePath();

  const snowGrad = ctx.createLinearGradient(0, rim - maxPeak - 1, 0, rim + 1.5);
  if (dark) {
    snowGrad.addColorStop(0, 'rgba(248,251,255,0.92)');
    snowGrad.addColorStop(0.58, 'rgba(226,238,249,0.78)');
    snowGrad.addColorStop(1, 'rgba(186,208,228,0.18)');
  } else {
    snowGrad.addColorStop(0, 'rgba(244,249,255,0.96)');
    snowGrad.addColorStop(0.6, 'rgba(206,222,238,0.82)');
    snowGrad.addColorStop(1, 'rgba(162,186,208,0.22)');
  }
  ctx.fillStyle = snowGrad;
  ctx.fill();
  ctx.restore();
}

function snow({ ctx, width, height, dark, preview }: SceneOptions): Frame {
  const rim = height - rimInset;
  const rgb = dark ? '238,246,255' : '116,152,182';
  const crispOrb = softOrb(rgb, 0.36, 0.62, 0.24);
  const hazyOrb = softOrb(rgb, 0.18, 0.54, 0.2);
  const driftProfile = buildSnowDriftProfile(width, preview);

  const count = Math.max(14, Math.round(Math.min(width, 920) / (preview ? 26 : 20)));
  const flakes = Array.from({ length: count }, (_, i) => {
    const tier = i % 7 === 0 ? 'near' : i % 3 === 0 ? 'far' : 'mid';
    const size = tier === 'near'
      ? random(4.6, 6.8)
      : tier === 'mid'
        ? random(2.8, 4.4)
        : random(1.6, 2.6);
    const speed = tier === 'near'
      ? random(12, 20)
      : tier === 'mid'
        ? random(8.5, 14.5)
        : random(5.5, 9.5);
    return {
      x: ((i + Math.random()) / count) * width,
      y: random(-4, rim),
      size,
      speed,
      tier,
      phase: random(0, TAU),
      sway: random(2.4, 5.0),
    };
  });

  return (delta, time) => {
    drawSnowDrift(ctx, driftProfile, rim, dark);

    const scale = preview ? 0.85 : 1;
    for (const flake of flakes) {
      flake.x += delta * (2.2 + Math.sin(time * 0.65 + flake.phase) * flake.sway);
      flake.y += delta * flake.speed;
      if (flake.y >= rim + 1 || flake.x > width + 8) {
        flake.x = random(-4, width);
        flake.y = random(-8, -3);
      }
      const d = flake.size * scale;
      const fade = unit((flake.y + 4) / 16) * unit((rim + 2 - flake.y) / 7);
      const baseAlpha = flake.tier === 'near'
        ? (dark ? 0.9 : 0.82)
        : flake.tier === 'mid'
          ? (dark ? 0.72 : 0.66)
          : (dark ? 0.42 : 0.44);
      ctx.globalAlpha = baseAlpha * fade;
      const sprite = flake.tier === 'far' ? hazyOrb : crispOrb;
      ctx.drawImage(sprite, flake.x - d / 2, flake.y - d / 2, d, d);
    }
  };
}

function sakura({ ctx, width, height, dark, preview, image }: SceneOptions): Frame {
  const rim = height - rimInset;
  const reflection = softOrb(dark ? '255,179,192' : '211,110,147', 0.12, 0.5, 0.18);
  const count = Math.max(5, Math.round(Math.min(width, 920) / (preview ? 88 : 76)));
  const petals = Array.from({ length: count }, (_, i) => ({
    x: ((i + Math.random()) * width) / count,
    y: random(-3, rim),
    size: i % 5 === 0 ? random(10.5, 14) : random(5.8, 9.4),
    phase: random(0, TAU),
    flutter: random(0.55, 1.05),
    speed: random(4.8, 9.5),
  }));
  return (delta, time) => {
    if (!image?.naturalWidth) return;
    for (const petal of petals) {
      const angle = time * petal.flutter + petal.phase;
      const face = Math.cos(angle);
      petal.x += delta * (10 + 5 * Math.sin(angle));
      petal.y += delta * (petal.speed + 3 * Math.cos(angle));
      if (petal.y >= rim + 1 || petal.x > width + petal.size) {
        petal.y = random(-10, -3);
        petal.x = random(-10, width);
      }
      const size = petal.size * (preview ? 0.85 : 1);
      const proximity = unit(1 - Math.abs(rim - petal.y) / 24);
      if (proximity > 0) {
        const spread = size * (3.2 - 0.8 * proximity);
        ctx.globalAlpha = 0.2 * proximity * Math.abs(face);
        ctx.drawImage(reflection, petal.x - spread / 2, rim - 2, spread, 6);
      }
      ctx.save();
      ctx.translate(petal.x, petal.y);
      ctx.rotate(Math.sin(angle * 0.69) * 1.05 + petal.phase);
      ctx.scale(1, (face < 0 ? -1 : 1) * (0.24 + 0.76 * Math.abs(face)));
      ctx.globalAlpha = (dark ? 0.76 : 0.86) * unit((petal.y + 2) / 16) * unit((rim + 2 - petal.y) / 8);
      ctx.drawImage(image, -size / 2, -size / 2, size, size * 0.93);
      ctx.restore();
    }
  };
}

function rain({ ctx, width, height, dark, preview }: SceneOptions): Frame {
  const rim = height - rimInset;
  const count = Math.max(8, Math.round(Math.min(width, 920) / (preview ? 48 : 38)));
  const rgb = dark ? '184,220,238' : '82,130,158';
  const tipRgb = dark ? '228,244,255' : '64,116,144';
  const drops = Array.from({ length: count }, (_, i) => {
    const flight = random(0.46, 0.76);
    const cycle = flight + random(1.0, 1.65);
    return {
      x: (width * (i + Math.random())) / count,
      y: rim + random(-0.6, 2.0),
      width: random(9, 17),
      thickness: random(0.65, 0.92),
      flight,
      cycle,
      age: Math.random() * cycle,
    };
  });

  return (delta) => {
    ctx.lineCap = 'round';
    for (const drop of drops) {
      drop.age += delta;
      if (drop.age >= drop.cycle) {
        drop.age %= drop.cycle;
        drop.x = random(6, width - 6);
      }
      if (drop.age < drop.flight) {
        const progress = drop.age / drop.flight;
        const y = drop.y * progress ** 1.32;
        const slant = 0.21;
        const x = drop.x + (drop.y - y) * slant;
        const length = (preview ? 6 : 8) + (preview ? 6 : 9) * progress;
        const x0 = x + length * slant;
        const y0 = y - length;
        const streak = ctx.createLinearGradient(x0, y0, x, y);
        streak.addColorStop(0, `rgba(${rgb},0)`);
        streak.addColorStop(0.62, `rgba(${rgb},${dark ? 0.42 : 0.38})`);
        streak.addColorStop(1, `rgba(${tipRgb},${dark ? 0.74 : 0.68})`);
        ctx.strokeStyle = streak;
        ctx.lineWidth = drop.thickness;
        ctx.globalAlpha = unit((y + 2) / 14);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x, y);
        ctx.stroke();
      } else {
        const age = unit((drop.age - drop.flight) / 0.82);
        if (age >= 1) continue;
        const radius = 1.2 + drop.width * (1 - (1 - age) ** 2);
        ctx.globalAlpha = (dark ? 0.58 : 0.52) * (1 - age) ** 1.4;
        ctx.lineWidth = 0.72;
        const sheen = ctx.createLinearGradient(drop.x - radius, drop.y, drop.x + radius, drop.y);
        sheen.addColorStop(0, `rgba(${rgb},0)`);
        sheen.addColorStop(0.28, `rgba(${tipRgb},0.68)`);
        sheen.addColorStop(0.5, `rgba(${rgb},0.16)`);
        sheen.addColorStop(0.76, `rgba(${tipRgb},0.72)`);
        sheen.addColorStop(1, `rgba(${rgb},0)`);
        ctx.strokeStyle = sheen;
        ctx.beginPath();
        ctx.ellipse(drop.x, drop.y, radius, radius * 0.13, -0.01, 0, TAU);
        ctx.stroke();
      }
    }
  };
}

const scenes = { snow, sakura, rain };

export function createAtmosphereScene(mode: Mode, options: SceneOptions): Frame {
  const draw = scenes[mode](options);
  const { ctx, width, height } = options;
  return (delta, time) => {
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    draw(delta, time);
    ctx.restore();
  };
}
