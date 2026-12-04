import type { ComposerAtmosphereStyle } from '../../../shared/lib/preferences';
import iceUrl from './assets/ice-edge.webp';
import petalUrl from './assets/cherry-petal.webp';
import veilUrl from './assets/aurora-veil.webp';

type Mode = Exclude<ComposerAtmosphereStyle, 'off'>;
type Frame = (delta: number, time: number) => void;
type SceneOptions = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dark: boolean;
  preview: boolean;
  image?: HTMLImageElement;
};

export const atmosphereTextures: Partial<Record<Mode, string>> = {
  snow: iceUrl, sakura: petalUrl, aurora: veilUrl,
};

const TAU = Math.PI * 2;
const random = (low: number, high: number) => low + Math.random() * (high - low);
const unit = (n: number) => Math.max(0, Math.min(1, n));
// Matches the stage overlap in composer-atmosphere.css. Reflections fall below this edge.
const rimInset = 12;

function lightSpot(rgb: string, core: number) {
  const spot = document.createElement('canvas');
  spot.width = spot.height = 64;
  const ctx = spot.getContext('2d');
  if (!ctx) return spot;
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, `rgba(${rgb},1)`);
  gradient.addColorStop(core, `rgba(${rgb},.68)`);
  gradient.addColorStop(0.51, `rgba(${rgb},.16)`);
  gradient.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return spot;
}

function snow({ ctx, width, height, dark, preview, image }: SceneOptions): Frame {
  const rim = height - rimInset;
  const powder = lightSpot(dark ? '228,244,255' : '113,149,174', 0.24);
  const count = Math.max(8, Math.round(Math.min(width, 900) / (preview ? 36 : 29)));
  const flakes = Array.from({ length: count }, (_, i) => ({
    x: (i + Math.random()) / count * width, y: random(-3, rim),
    size: i % 10 === 0 ? random(2.8, 4.2) : random(1.1, 2.5),
    speed: random(6, 16), phase: random(0, TAU),
  }));
  return (delta, time) => {
    if (image?.naturalWidth) {
      const bank = Math.min(width * 0.44, 290);
      const thickness = bank * image.naturalHeight / image.naturalWidth * 0.56;
      ctx.globalAlpha = dark ? 0.58 : 0.72;
      ctx.drawImage(image, width * 0.95 - bank, rim - thickness * 0.72, bank, thickness);
    }
    for (const flake of flakes) {
      flake.x += delta * (2.2 + Math.sin(time * 0.55 + flake.phase) * 3.8);
      flake.y += delta * flake.speed;
      if (flake.y >= rim || flake.x > width + 5) {
        flake.x = random(0, width);
        flake.y = -3;
      }
      const focus = flake.size > 3 ? 0.26 : 0.58;
      ctx.globalAlpha = focus * unit(flake.y / 18) * unit((rim - flake.y) / 6);
      ctx.drawImage(powder, flake.x, flake.y, flake.size, flake.size * 1.08);
    }
  };
}

function sakura({ ctx, width, height, dark, preview, image }: SceneOptions): Frame {
  const rim = height - rimInset;
  const reflection = lightSpot(dark ? '255,179,192' : '211,110,147', 0.09);
  const count = Math.max(4, Math.round(Math.min(width, 920) / (preview ? 96 : 82)));
  const petals = Array.from({ length: count }, (_, i) => ({
    x: (i + Math.random()) * width / count, y: random(-3, rim),
    size: i % 5 === 0 ? random(10, 13.5) : random(5, 9),
    phase: random(0, TAU), flutter: random(0.55, 1.05), speed: random(4.5, 9),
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
        ctx.globalAlpha = 0.18 * proximity * Math.abs(face);
        ctx.drawImage(reflection, petal.x - spread / 2, rim - 2, spread, 6);
      }
      ctx.save();
      ctx.translate(petal.x, petal.y);
      ctx.rotate(Math.sin(angle * 0.69) * 1.05 + petal.phase);
      ctx.scale(1, (face < 0 ? -1 : 1) * (0.22 + 0.78 * Math.abs(face)));
      ctx.globalAlpha = (dark ? 0.72 : 0.84) * unit((petal.y + 2) / 16) * unit((rim + 2 - petal.y) / 8);
      ctx.drawImage(image, -size / 2, -size / 2, size, size * 0.93);
      ctx.restore();
    }
  };
}

function fireflies({ ctx, width, height, dark, preview }: SceneOptions): Frame {
  const rim = height - rimInset;
  const color = dark ? '220,229,154' : '133,149,64';
  const amber = dark ? '255,200,122' : '192,136,58';
  const lights = [lightSpot(color, 0.1), lightSpot(amber, 0.08)];
  const count = Math.max(4, Math.round(Math.min(width, 900) / (preview ? 86 : 74)));
  const swarm = Array.from({ length: count }, (_, i) => ({
    home: (i + random(0.15, 0.85)) / count,
    altitude: random(0.28, 0.78) * rim, span: Math.min(width * 0.055, random(16, 32)),
    phase: random(0, TAU), speed: random(0.42, 0.78), tint: i % 2, defocused: i % 4 === 0,
  }));
  return (_delta, time) => {
    for (const fly of swarm) {
      const phase = time * fly.speed + fly.phase;
      const x = (t: number) => width * fly.home + fly.span * (Math.sin(t) + 0.2 * Math.cos(t * 1.9));
      const y = (t: number) => fly.altitude + rim * 0.14 * Math.sin(t * 1.6 + fly.phase);
      const headX = x(phase), headY = y(phase);
      const pulse = 0.14 + 0.86 * (0.5 + 0.5 * Math.cos(phase * 1.5 + fly.home * 4)) ** 2;
      const rgb = fly.tint ? amber : color;
      if (!fly.defocused) {
        const tail = phase - 0.34;
        const trail = ctx.createLinearGradient(x(tail), y(tail), headX, headY);
        trail.addColorStop(0, `rgba(${rgb},0)`);
        trail.addColorStop(0.72, `rgba(${rgb},.24)`);
        trail.addColorStop(1, `rgba(${rgb},.58)`);
        ctx.globalAlpha = pulse * 0.75;
        ctx.strokeStyle = trail;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(x(tail), y(tail));
        for (let sample = 1; sample <= 5; sample++) {
          const t = tail + 0.34 * sample / 5;
          ctx.lineTo(x(t), y(t));
        }
        ctx.stroke();
      }
      const diameter = fly.defocused ? 11 + pulse * 5 : 3.8 + pulse * 4.4;
      ctx.globalAlpha = pulse * (fly.defocused ? 0.28 : 0.78);
      ctx.drawImage(lights[fly.tint], headX - diameter / 2, headY - diameter / 2, diameter, diameter);
      ctx.globalAlpha = pulse * 0.22 * unit(headY / rim);
      ctx.drawImage(lights[fly.tint], headX - 18, rim - 1.5, 36, 5);
    }
  };
}

function rain({ ctx, width, height, dark, preview }: SceneOptions): Frame {
  const rim = height - rimInset;
  const count = Math.max(6, Math.round(Math.min(width, 900) / (preview ? 60 : 48)));
  const rgb = dark ? '171,209,226' : '88,135,155';
  const drops = Array.from({ length: count }, (_, i) => {
    const flight = random(0.48, 0.8);
    const cycle = flight + random(1.15, 1.9);
    return {
      x: width * (i + Math.random()) / count, y: rim + random(-0.8, 2.6),
      width: random(9, 18), flight, cycle, age: Math.random() * cycle,
    };
  });
  return (delta) => {
    ctx.lineCap = 'round';
    for (const drop of drops) {
      drop.age += delta;
      if (drop.age >= drop.cycle) {
        drop.age %= drop.cycle;
        drop.x = random(0, width);
      }
      ctx.lineWidth = 0.72;
      if (drop.age < drop.flight) {
        const progress = drop.age / drop.flight;
        const y = drop.y * progress ** 1.35;
        const x = drop.x + (drop.y - y) * 0.2;
        const length = 3.5 + 8 * progress;
        const streak = ctx.createLinearGradient(x, y - length, x, y);
        streak.addColorStop(0, `rgba(${rgb},0)`);
        streak.addColorStop(1, `rgba(${rgb},.56)`);
        ctx.strokeStyle = streak;
        ctx.globalAlpha = unit(y / 18);
        ctx.beginPath();
        ctx.moveTo(x + length * 0.2, y - length);
        ctx.lineTo(x, y);
        ctx.stroke();
      } else {
        const age = unit((drop.age - drop.flight) / 0.85);
        if (age >= 1) continue;
        const radius = 1 + drop.width * (1 - (1 - age) ** 2);
        ctx.globalAlpha = 0.56 * (1 - age) ** 1.4;
        const sheen = ctx.createLinearGradient(drop.x - radius, drop.y, drop.x + radius, drop.y);
        sheen.addColorStop(0, `rgba(${rgb},0)`);
        sheen.addColorStop(0.28, `rgba(${rgb},.65)`);
        sheen.addColorStop(0.51, `rgba(${rgb},.12)`);
        sheen.addColorStop(0.78, `rgba(${rgb},.7)`);
        sheen.addColorStop(1, `rgba(${rgb},0)`);
        ctx.strokeStyle = sheen;
        ctx.beginPath();
        ctx.ellipse(drop.x, drop.y, radius, radius * 0.12, -0.02, 0, TAU);
        ctx.stroke();
      }
    }
  };
}

function aurora({ ctx, width, height, dark, image }: SceneOptions): Frame {
  const rim = height - rimInset;
  return (_delta, time) => {
    if (!image?.naturalWidth) return;
    const breath = Math.sin(time * 0.32);
    const length = width * (0.8 + 0.02 * Math.cos(time * 0.26));
    const depth = Math.min(height * 0.72, length * 0.09) * (0.9 + 0.1 * breath);
    const center = width * (0.52 + 0.02 * Math.sin(time * 0.22));
    ctx.translate(center, rim + 1);
    ctx.transform(1, Math.sin(time * 0.28) * depth / length * 0.12, 0.12 * breath, 1, 0, 0);
    ctx.globalAlpha = dark ? 0.42 : 0.58;
    ctx.drawImage(image, -length / 2, -depth, length, depth);
  };
}

const scenes = { snow, sakura, fireflies, rain, aurora };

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
