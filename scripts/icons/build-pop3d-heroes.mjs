#!/usr/bin/env node
/**
 * Generate 32 true-alpha 2560x1440 (2x Retina) Neo-Graphic Pop-3D ('pop3d')
 * hero artworks (16 scenes x dark/light colorways) matching Pi Studio's
 * sculpted bold-outline kinetic launch screen and app icons.
 *
 * Output format: transparent RGBA WebP (q=95, alpha_q=100, method=6).
 * Run: node scripts/icons/build-pop3d-heroes.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CWEBP_PATH = fs.existsSync('/opt/homebrew/bin/cwebp') ? '/opt/homebrew/bin/cwebp' : 'cwebp';

const PALETTES = {
  dark: {
    ink: '#07090D',
    extrude: '#080B10',
    rimGlow: '#43587D',
    faceLight: '#F3F7FD',
    faceMid: '#D8E5F8',
    faceShade: '#A9C0E2',
    slateTop: '#364156',
    slateLeft: '#262F40',
    slateRight: '#1B2230',
    accent: '#69A4FF',
    accentDeep: '#3672E0',
    accentGlow: '#A9D0FF',
    cyan: '#74D2FF',
    glass: 'rgba(130, 184, 255, 0.24)',
    glassEdge: '#8EC1FF',
    highlight: '#FFFFFF',
    spark: '#7EB5FF',
    shadow: 'rgba(0, 0, 0, 0.42)',
  },
  light: {
    ink: '#11151E',
    extrude: '#11151E',
    rimGlow: '#B7CCE8',
    faceLight: '#FFFFFF',
    faceMid: '#EBF2FD',
    faceShade: '#C8D8F0',
    slateTop: '#DCE7F8',
    slateLeft: '#BFD0EB',
    slateRight: '#9DB6DE',
    accent: '#356EE5',
    accentDeep: '#2251B8',
    accentGlow: '#82B3FF',
    cyan: '#2E9CE6',
    glass: 'rgba(53, 110, 229, 0.14)',
    glassEdge: '#356EE5',
    highlight: '#FFFFFF',
    spark: '#356EE5',
    shadow: 'rgba(17, 21, 30, 0.14)',
  },
};

const SW = 9;

function esc(v) {
  return String(v);
}

/** Smooth solid stepped 3D hard extrusion behind any compound silhouette. */
function extrudeBlock(bodyMarkup, dx, dy, steps, fill) {
  const parts = [];
  for (let i = steps; i >= 1; i--) {
    const t = i / steps;
    const x = (dx * t).toFixed(2);
    const y = (dy * t).toFixed(2);
    parts.push(`<g transform="translate(${x}, ${y})">${bodyMarkup}</g>`);
  }
  return `<g fill="${fill}" stroke="${fill}" stroke-linejoin="round" stroke-linecap="round">${parts.join('')}</g>`;
}

/** True isometric 3D box (top/left/right faces) with bold ink outline + cel highlights. */
function isoBox(cx, cy, rx, ry, h, opts, p) {
  const topFill = opts.top ?? p.faceLight;
  const leftFill = opts.left ?? p.faceMid;
  const rightFill = opts.right ?? p.faceShade;
  const sw = opts.sw ?? SW;
  // Top diamond vertices: N, E, S, W
  const N = [cx, cy - ry];
  const E = [cx + rx, cy];
  const S = [cx, cy + ry];
  const W = [cx - rx, cy];
  // Bottom shifted by +h
  const EB = [E[0], E[1] + h];
  const SB = [S[0], S[1] + h];
  const WB = [W[0], W[1] + h];

  const pt = (a) => a.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(' ');
  const topSpec = opts.noSpec
    ? ''
    : `<polygon points="${pt([
        [cx, cy - ry + 9],
        [cx + rx * 0.56, cy - ry * 0.44 + 7],
        [cx + rx * 0.34, cy - ry * 0.22 + 12],
        [cx - rx * 0.34, cy - ry * 0.22 + 12],
      ])}" fill="${p.highlight}" stroke="none" opacity="${opts.specOpacity ?? 0.65}"/>`;

  return `
    <g stroke="${p.ink}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round">
      <polygon points="${pt([W, S, SB, WB])}" fill="${leftFill}" />
      <polygon points="${pt([S, E, EB, SB])}" fill="${rightFill}" />
      <polygon points="${pt([N, E, S, W])}" fill="${topFill}" />
      ${topSpec}
    </g>
  `;
}

/** Extruded rounded card / badge with thick ink outline & cel sheen. */
function popRect(x, y, w, h, r, fill, p, { dx = 12, dy = 14, sw = SW, shade = null, sheen = true } = {}) {
  const shape = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" stroke-width="${sw}"/>`;
  const ext = extrudeBlock(shape, dx, dy, 12, p.extrude);
  const shadeBand = shade
    ? `<rect x="${x + sw * 0.45}" y="${y + h - Math.max(14, h * 0.2)}" width="${w - sw * 0.9}" height="${Math.max(10, h * 0.16)}" rx="${Math.max(4, r * 0.45)}" fill="${shade}" opacity="0.55"/>`
    : '';
  const sheenBar = sheen
    ? `<rect x="${x + 14}" y="${y + 11}" width="${Math.max(18, w * 0.48)}" height="${Math.min(11, Math.max(6, h * 0.13))}" rx="5" fill="${p.highlight}" opacity="0.72"/>`
    : '';
  return `
    <g>
      ${ext}
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${p.ink}" stroke-width="${sw}" stroke-linejoin="round"/>
      ${shadeBand}
      ${sheenBar}
    </g>
  `;
}

/** Floating pop3d cel sphere/orb with bold outline, crescent shade & glossy specular pill. */
function popOrb(cx, cy, r, fill, shade, p, { dx = 9, dy = 11, sw = SW } = {}) {
  const sil = `<circle cx="${cx}" cy="${cy}" r="${r}" stroke-width="${sw}"/>`;
  const ext = extrudeBlock(sil, dx, dy, 10, p.extrude);
  return `
    <g>
      ${ext}
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${p.ink}" stroke-width="${sw}"/>
      <path d="M ${(cx - r * 0.65).toFixed(1)} ${(cy + r * 0.42).toFixed(1)} A ${r * 0.88} ${r * 0.88} 0 0 0 ${(cx + r * 0.68).toFixed(1)} ${(cy - r * 0.25).toFixed(1)} A ${r * 0.94} ${r * 0.94} 0 0 1 ${(cx - r * 0.65).toFixed(1)} ${(cy + r * 0.42).toFixed(1)} Z" fill="${shade}" opacity="0.58"/>
      <ellipse cx="${(cx - r * 0.3).toFixed(1)}" cy="${(cy - r * 0.32).toFixed(1)}" rx="${(r * 0.26).toFixed(1)}" ry="${(r * 0.14).toFixed(1)}" transform="rotate(-30 ${(cx - r * 0.3).toFixed(1)} ${(cy - r * 0.32).toFixed(1)})" fill="${p.highlight}" opacity="0.9"/>
    </g>
  `;
}

/** Subtle neo-graphic floating spark accents around hero sculpture. */
function sparkAccents(p, pts) {
  return pts
    .map(([x, y, s, kind]) => {
      if (kind === 'dot') {
        return `<circle cx="${x}" cy="${y}" r="${s}" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>`;
      }
      if (kind === 'plus') {
        return `
          <g transform="translate(${x},${y})" stroke="${p.ink}" stroke-width="6" stroke-linecap="round">
            <line x1="${-s}" y1="0" x2="${s}" y2="0"/>
            <line x1="0" y1="${-s}" x2="0" y2="${s}"/>
          </g>
        `;
      }
      // 4-point star diamond
      const d = `M ${x} ${y - s} Q ${x} ${y} ${x + s} ${y} Q ${x} ${y} ${x} ${y + s} Q ${x} ${y} ${x - s} ${y} Q ${x} ${y} ${x} ${y - s} Z`;
      return `<path d="${d}" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5" stroke-linejoin="round"/>`;
    })
    .join('');
}

/** Soft ground contact ellipse under floating object. */
function groundShadow(cx, cy, rx, ry, p) {
  return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${p.shadow}" filter="url(#softBlur)"/>`;
}

// ---------------------------------------------------------------------------
// 16 Bespoke Scene Renderers (1280x720 coordinate system, rendered at 2x)
// ---------------------------------------------------------------------------

const SCENES = [
  // 1. Plans — Schedule (Orbital Chronograph)
  {
    dest: 'web/src/features/plans/assets/pop-schedule-hero',
    render(p) {
      const outerRing = `<circle cx="640" cy="348" r="186" fill="none" stroke-width="46"/>`;
      const dialFace = `<circle cx="640" cy="348" r="142" stroke-width="${SW}"/>`;
      const ticks = Array.from({ length: 12 }, (_, i) => {
        const a = (i * Math.PI) / 6;
        const r1 = i % 3 === 0 ? 104 : 114;
        const r2 = 128;
        return `<line x1="${(640 + Math.cos(a) * r1).toFixed(1)}" y1="${(348 + Math.sin(a) * r1).toFixed(1)}" x2="${(640 + Math.cos(a) * r2).toFixed(1)}" y2="${(348 + Math.sin(a) * r2).toFixed(1)}" stroke="${i % 3 === 0 ? p.accent : p.ink}" stroke-width="${i % 3 === 0 ? 10 : 6}" stroke-linecap="round"/>`;
      }).join('');
      return `
        ${groundShadow(645, 598, 220, 32, p)}
        <g transform="rotate(-10 640 348)">
          ${extrudeBlock(`<ellipse cx="640" cy="348" rx="280" ry="96" fill="none" stroke-width="26"/>`, 10, 14, 10, p.extrude)}
          <ellipse cx="640" cy="348" rx="280" ry="96" fill="none" stroke="${p.ink}" stroke-width="34"/>
          <ellipse cx="640" cy="348" rx="280" ry="96" fill="none" stroke="${p.accent}" stroke-width="18"/>
          <ellipse cx="640" cy="348" rx="280" ry="96" fill="none" stroke="${p.accentGlow}" stroke-width="6" stroke-dasharray="140 600" stroke-linecap="round"/>
        </g>
        ${extrudeBlock(outerRing, 18, 22, 16, p.extrude)}
        <circle cx="640" cy="348" r="186" fill="none" stroke="${p.ink}" stroke-width="58"/>
        <circle cx="640" cy="348" r="186" fill="none" stroke="${p.faceLight}" stroke-width="40"/>
        <path d="M 498 228 A 186 186 0 0 1 780 226" fill="none" stroke="${p.highlight}" stroke-width="12" stroke-linecap="round" opacity="0.85"/>
        <circle cx="640" cy="348" r="144" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="${SW}"/>
        <circle cx="640" cy="348" r="118" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="6" opacity="0.22"/>
        ${ticks}
        <g stroke="${p.ink}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">
          <line x1="640" y1="348" x2="640" y2="256" stroke-width="22"/>
          <line x1="640" y1="348" x2="640" y2="256" stroke="${p.faceLight}" stroke-width="10"/>
          <line x1="640" y1="348" x2="722" y2="306" stroke-width="20"/>
          <line x1="640" y1="348" x2="722" y2="306" stroke="${p.accent}" stroke-width="9"/>
        </g>
        ${popOrb(640, 348, 30, p.accent, p.accentDeep, p, { dx: 6, dy: 8, sw: 8 })}
        ${popOrb(888, 294, 24, p.faceLight, p.faceShade, p, { dx: 7, dy: 9, sw: 8 })}
        ${popOrb(392, 404, 18, p.accent, p.accentDeep, p, { dx: 6, dy: 7, sw: 7 })}
        ${sparkAccents(p, [[370, 200, 16, 'star'], [918, 194, 14, 'dot'], [900, 466, 12, 'plus']])}
      `;
    },
  },

  // 2. Plans — All Plans (Modular Blueprint Stack)
  {
    dest: 'web/src/features/plans/assets/pop-plans-hero',
    render(p) {
      return `
        ${groundShadow(642, 594, 250, 36, p)}
        ${isoBox(640, 446, 215, 96, 36, { top: p.slateTop, left: p.slateLeft, right: p.slateRight }, p)}
        ${isoBox(640, 366, 215, 96, 36, { top: p.faceMid, left: p.faceShade, right: p.slateRight }, p)}
        ${isoBox(640, 282, 215, 96, 40, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        <!-- Blueprint precision lines & checklist ticks on top deck -->
        <g stroke="${p.ink}" stroke-width="7" stroke-linecap="round">
          <line x1="560" y1="274" x2="650" y2="234"/>
          <line x1="590" y1="296" x2="700" y2="246" stroke="${p.accent}" stroke-width="9"/>
          <line x1="624" y1="316" x2="724" y2="270"/>
        </g>
        <!-- Locking Cobalt Keystone Pin -->
        ${isoBox(640, 198, 68, 32, 42, { top: p.accentGlow, left: p.accent, right: p.accentDeep }, p)}
        ${popRect(772, 166, 98, 72, 18, p.accent, p, { dx: 10, dy: 12, shade: p.accentDeep })}
        <path d="M 800 202 L 816 218 L 846 186" fill="none" stroke="${p.highlight}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
        ${sparkAccents(p, [[402, 236, 16, 'star'], [896, 372, 12, 'dot'], [438, 464, 11, 'plus']])}
      `;
    },
  },

  // 3. Plans — Runs (Kinetic Telemetry Flywheel & Prism Bars)
  {
    dest: 'web/src/features/plans/assets/pop-runs-hero',
    render(p) {
      return `
        ${groundShadow(640, 588, 255, 34, p)}
        <!-- Three kinetic tilted execution prism bars -->
        <g transform="skewX(-14) translate(95, 0)">
          ${popRect(390, 320, 74, 200, 18, p.faceMid, p, { dx: 14, dy: 16, shade: p.faceShade })}
          ${popRect(496, 230, 82, 290, 18, p.faceLight, p, { dx: 16, dy: 18, shade: p.faceShade })}
          ${popRect(610, 162, 88, 358, 20, p.accent, p, { dx: 18, dy: 20, shade: p.accentDeep })}
        </g>
        <!-- Precision telemetry cube badge overlapping bottom-right -->
        ${isoBox(774, 376, 86, 44, 92, { top: p.faceLight, left: p.slateTop, right: p.slateRight }, p)}
        <!-- Kinetic play chevron inside cube -->
        <polygon points="750,362 794,380 750,398" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6" stroke-linejoin="round"/>
        ${sparkAccents(p, [[382, 214, 17, 'star'], [874, 216, 14, 'dot'], [436, 496, 12, 'plus']])}
      `;
    },
  },

  // 4. Plugins — Catalog (Interlocking Modular Cube Matrix)
  {
    dest: 'web/src/features/plugins/assets/pop-catalog-hero',
    render(p) {
      return `
        ${groundShadow(640, 594, 240, 34, p)}
        <!-- Back & base cubes -->
        ${isoBox(640, 412, 92, 46, 94, { top: p.slateTop, left: p.slateLeft, right: p.slateRight }, p)}
        ${isoBox(532, 358, 92, 46, 94, { top: p.faceMid, left: p.faceShade, right: p.slateRight }, p)}
        ${isoBox(748, 358, 92, 46, 94, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        ${isoBox(640, 304, 92, 46, 94, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        <!-- Floating snapping cobalt keystone cube -->
        ${isoBox(640, 174, 88, 44, 88, { top: p.accentGlow, left: p.accent, right: p.accentDeep }, p)}
        <!-- Alignment beam lines -->
        <g stroke="${p.accent}" stroke-width="6" stroke-dasharray="10 10" stroke-linecap="round">
          <line x1="640" y1="262" x2="640" y2="298"/>
        </g>
        ${sparkAccents(p, [[406, 224, 16, 'star'], [876, 224, 14, 'star'], [884, 462, 12, 'dot']])}
      `;
    },
  },

  // 5. Plugins — MCP (Dual Precision Coupler Bridge)
  {
    dest: 'web/src/features/plugins/assets/pop-mcp-hero',
    render(p) {
      return `
        ${groundShadow(640, 566, 280, 32, p)}
        <!-- Twin Glowing Optical Conduit Rails -->
        ${popRect(470, 298, 340, 38, 16, p.accentGlow, p, { dx: 8, dy: 12, shade: p.accent })}
        ${popRect(470, 364, 340, 38, 16, p.accent, p, { dx: 8, dy: 12, shade: p.accentDeep })}
        <!-- Left Coaxial Socket Module -->
        ${popRect(334, 248, 152, 204, 34, p.faceLight, p, { dx: 16, dy: 20, shade: p.faceShade })}
        <rect x="366" y="286" width="88" height="22" rx="10" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="6"/>
        <rect x="366" y="328" width="88" height="22" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        <rect x="366" y="370" width="88" height="22" rx="10" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="6"/>
        <!-- Right Coaxial Socket Module -->
        ${popRect(794, 248, 152, 204, 34, p.faceLight, p, { dx: 16, dy: 20, shade: p.faceShade })}
        <rect x="826" y="286" width="88" height="22" rx="10" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="6"/>
        <rect x="826" y="328" width="88" height="22" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        <rect x="826" y="370" width="88" height="22" rx="10" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="6"/>
        <!-- Center Signal Core -->
        ${popOrb(640, 350, 44, p.faceLight, p.faceShade, p, { dx: 10, dy: 12 })}
        <circle cx="640" cy="350" r="18" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        ${sparkAccents(p, [[640, 198, 16, 'star'], [546, 232, 11, 'dot'], [736, 470, 12, 'plus']])}
      `;
    },
  },

  // 6. Plugins — Skills (Layered Prompt Cards & Faceted Spark Gem)
  {
    dest: 'web/src/features/plugins/assets/pop-skills-hero',
    render(p) {
      return `
        ${groundShadow(640, 588, 240, 32, p)}
        <g transform="rotate(-11 560 360)">
          ${popRect(430, 224, 240, 300, 30, p.faceMid, p, { dx: 14, dy: 18, shade: p.faceShade })}
        </g>
        <g transform="rotate(6 680 350)">
          ${popRect(558, 200, 260, 316, 30, p.faceLight, p, { dx: 16, dy: 20, shade: p.faceShade })}
          <rect x="598" y="264" width="144" height="20" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="598" y="306" width="180" height="18" rx="9" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="598" y="344" width="150" height="18" rx="9" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="598" y="382" width="110" height="18" rx="9" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
        </g>
        <!-- Floating 3D Spark Crystal -->
        ${extrudeBlock(`<polygon points="488,180 544,244 488,308 432,244" stroke-width="${SW}"/>`, 14, 16, 12, p.extrude)}
        <polygon points="488,180 544,244 488,308 432,244" fill="${p.accent}" stroke="${p.ink}" stroke-width="${SW}" stroke-linejoin="round"/>
        <polygon points="488,180 544,244 488,244" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6" stroke-linejoin="round"/>
        <polygon points="488,244 544,244 488,308" fill="${p.accentDeep}" stroke="${p.ink}" stroke-width="6" stroke-linejoin="round"/>
        ${sparkAccents(p, [[864, 212, 16, 'star'], [392, 412, 13, 'dot'], [864, 468, 12, 'plus']])}
      `;
    },
  },

  // 7. Plugins — Extensions (Snap-In Studio Cartridge Module)
  {
    dest: 'web/src/features/plugins/assets/pop-extensions-hero',
    render(p) {
      const pins = [0, 1, 2, 3, 4].map((i) => {
        const x = 516 + i * 52;
        return `<rect x="${x}" y="468" width="32" height="54" rx="8" fill="${i === 2 ? p.accent : p.accentGlow}" stroke="${p.ink}" stroke-width="7"/>`;
      }).join('');
      return `
        ${groundShadow(640, 594, 240, 32, p)}
        <g transform="rotate(-6 640 350)">
          <!-- Contact Pins -->
          ${extrudeBlock(`<g>${pins}</g>`, 12, 14, 10, p.extrude)}
          ${pins}
          <!-- Main Studio Cartridge Body -->
          ${popRect(444, 186, 392, 294, 38, p.faceLight, p, { dx: 18, dy: 22, shade: p.faceShade })}
          <!-- Recessed Studio Screen Window -->
          <rect x="490" y="236" width="300" height="156" rx="22" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="8"/>
          <!-- Inner Widget Tiles -->
          <rect x="514" y="260" width="126" height="108" rx="14" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>
          <rect x="530" y="276" width="60" height="14" rx="7" fill="${p.highlight}" opacity="0.8"/>
          <rect x="656" y="260" width="110" height="46" rx="12" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="7"/>
          <rect x="656" y="322" width="110" height="46" rx="12" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="7"/>
          <!-- Grip Ribs -->
          <line x1="510" y1="426" x2="770" y2="426" stroke="${p.ink}" stroke-width="9" stroke-linecap="round"/>
          <line x1="540" y1="448" x2="740" y2="448" stroke="${p.faceShade}" stroke-width="8" stroke-linecap="round"/>
        </g>
        ${sparkAccents(p, [[392, 220, 15, 'star'], [896, 248, 14, 'dot'], [882, 466, 12, 'plus']])}
      `;
    },
  },

  // 8. Team — Inbox / Command Center (Aperture Radar Lens)
  {
    dest: 'web/src/features/team/assets/pop-inbox-hero',
    render(p) {
      const blades = Array.from({ length: 6 }, (_, i) => {
        const rot = i * 60;
        return `
          <g transform="rotate(${rot} 640 350)">
            <path d="M 640 206 L 734 268 L 690 318 L 606 272 Z" fill="${i % 2 === 0 ? p.faceMid : p.slateTop}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
          </g>
        `;
      }).join('');
      return `
        ${groundShadow(645, 594, 215, 32, p)}
        ${extrudeBlock(`<circle cx="640" cy="350" r="196" stroke-width="${SW}"/>`, 18, 22, 16, p.extrude)}
        <circle cx="640" cy="350" r="196" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="${SW}"/>
        <circle cx="640" cy="350" r="160" fill="${p.slateRight}" stroke="${p.ink}" stroke-width="8"/>
        <clipPath id="apertureClip"><circle cx="640" cy="350" r="156"/></clipPath>
        <g clip-path="url(#apertureClip)">${blades}</g>
        <circle cx="640" cy="350" r="158" fill="none" stroke="${p.ink}" stroke-width="9"/>
        ${popOrb(640, 350, 68, p.accent, p.accentDeep, p, { dx: 8, dy: 10, sw: 9 })}
        <circle cx="640" cy="350" r="24" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
        <!-- Outer Radar Signal Arcs -->
        <path d="M 412 246 A 256 256 0 0 0 412 454" fill="none" stroke="${p.accent}" stroke-width="12" stroke-linecap="round"/>
        <path d="M 868 246 A 256 256 0 0 1 868 454" fill="none" stroke="${p.accent}" stroke-width="12" stroke-linecap="round"/>
        ${sparkAccents(p, [[392, 198, 16, 'star'], [896, 198, 13, 'dot'], [886, 514, 12, 'plus']])}
      `;
    },
  },

  // 9. Team — Board (Isometric Kanban Workflow Towers)
  {
    dest: 'web/src/features/team/assets/pop-board-hero',
    render(p) {
      return `
        ${groundShadow(640, 590, 265, 34, p)}
        <!-- Three stepped workflow columns -->
        ${popRect(390, 244, 146, 286, 26, p.faceMid, p, { dx: 14, dy: 18, shade: p.faceShade })}
        ${popRect(567, 194, 146, 336, 26, p.faceLight, p, { dx: 16, dy: 20, shade: p.faceShade })}
        ${popRect(744, 264, 146, 266, 26, p.slateTop, p, { dx: 14, dy: 18, shade: p.slateRight })}
        <!-- Task Cards inside columns -->
        <rect x="414" y="290" width="98" height="58" rx="14" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="414" y="366" width="98" height="44" rx="12" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="591" y="242" width="98" height="66" rx="14" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="591" y="328" width="98" height="58" rx="14" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="591" y="406" width="98" height="52" rx="12" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="768" y="310" width="98" height="60" rx="14" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="7"/>
        <rect x="768" y="390" width="98" height="58" rx="14" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>
        <!-- Floating Kinetic Relay Badge -->
        ${popOrb(728, 196, 34, p.accent, p.accentDeep, p, { dx: 8, dy: 10, sw: 8 })}
        <path d="M 716 196 L 740 196 M 730 186 L 741 196 L 730 206" fill="none" stroke="${p.highlight}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
        ${sparkAccents(p, [[376, 196, 15, 'star'], [918, 224, 13, 'dot'], [916, 480, 12, 'plus']])}
      `;
    },
  },

  // 10. Team — Members (Connected Agent Constellation)
  {
    dest: 'web/src/features/team/assets/pop-members-hero',
    render(p) {
      const links = `
        <g stroke="${p.ink}" stroke-width="20" stroke-linecap="round">
          <line x1="640" y1="350" x2="480" y2="246"/>
          <line x1="640" y1="350" x2="800" y2="246"/>
          <line x1="640" y1="350" x2="640" y2="516"/>
          <line x1="480" y1="246" x2="800" y2="246"/>
          <line x1="480" y1="246" x2="640" y2="516"/>
          <line x1="800" y1="246" x2="640" y2="516"/>
        </g>
        <g stroke="${p.accentGlow}" stroke-width="8" stroke-linecap="round">
          <line x1="640" y1="350" x2="480" y2="246"/>
          <line x1="640" y1="350" x2="800" y2="246"/>
          <line x1="640" y1="350" x2="640" y2="516"/>
          <line x1="480" y1="246" x2="800" y2="246" stroke="${p.faceMid}"/>
          <line x1="480" y1="246" x2="640" y2="516" stroke="${p.faceMid}"/>
          <line x1="800" y1="246" x2="640" y2="516" stroke="${p.faceMid}"/>
        </g>
      `;
      return `
        ${groundShadow(640, 602, 225, 30, p)}
        ${links}
        ${popOrb(480, 246, 56, p.faceLight, p.faceShade, p, { dx: 12, dy: 14 })}
        ${popOrb(800, 246, 56, p.faceLight, p.faceShade, p, { dx: 12, dy: 14 })}
        ${popOrb(640, 516, 56, p.faceMid, p.faceShade, p, { dx: 12, dy: 14 })}
        ${popOrb(640, 350, 74, p.accent, p.accentDeep, p, { dx: 14, dy: 16 })}
        <!-- Inner crisp geometric core emblems -->
        <rect x="622" y="332" width="36" height="36" rx="9" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="6"/>
        <circle cx="480" cy="246" r="18" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        <circle cx="800" cy="246" r="18" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        <circle cx="640" cy="516" r="18" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
        ${sparkAccents(p, [[388, 366, 15, 'star'], [892, 366, 15, 'star'], [640, 174, 13, 'dot']])}
      `;
    },
  },

  // 11. Team — Workspace (Stacked Worktree Isolation Decks)
  {
    dest: 'web/src/features/team/assets/pop-workspace-hero',
    render(p) {
      return `
        ${groundShadow(640, 594, 250, 34, p)}
        ${isoBox(640, 464, 226, 98, 28, { top: p.slateTop, left: p.slateLeft, right: p.slateRight }, p)}
        ${isoBox(640, 362, 226, 98, 28, { top: p.accent, left: p.accentDeep, right: p.slateRight }, p)}
        ${isoBox(640, 258, 226, 98, 34, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        <!-- Vertical branch alignment pins -->
        <g stroke="${p.ink}" stroke-width="14" stroke-linecap="round">
          <line x1="538" y1="290" x2="538" y2="412"/>
          <line x1="742" y1="290" x2="742" y2="412"/>
        </g>
        <g stroke="${p.accentGlow}" stroke-width="6" stroke-linecap="round">
          <line x1="538" y1="290" x2="538" y2="412"/>
          <line x1="742" y1="290" x2="742" y2="412"/>
        </g>
        <!-- Crisp branch symbol on top deck -->
        <circle cx="604" cy="264" r="13" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
        <circle cx="678" cy="238" r="13" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
        <circle cx="678" cy="284" r="13" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="6"/>
        <path d="M 617 260 L 665 242 M 617 268 L 665 280" stroke="${p.ink}" stroke-width="7" stroke-linecap="round"/>
        ${sparkAccents(p, [[392, 230, 16, 'star'], [896, 232, 13, 'dot'], [888, 488, 12, 'plus']])}
      `;
    },
  },

  // 12. Mobile — Remote Control (Encrypted Pairing Ring & Handset Totem)
  {
    dest: 'web/src/features/mobile/assets/pop-remote-hero',
    render(p) {
      return `
        ${groundShadow(640, 594, 230, 32, p)}
        <!-- Tilted Orbital Encryption Halo -->
        <g transform="rotate(-18 640 356)">
          ${extrudeBlock(`<ellipse cx="640" cy="356" rx="258" ry="102" fill="none" stroke-width="28"/>`, 12, 16, 12, p.extrude)}
          <ellipse cx="640" cy="356" rx="258" ry="102" fill="none" stroke="${p.ink}" stroke-width="38"/>
          <ellipse cx="640" cy="356" rx="258" ry="102" fill="none" stroke="${p.accent}" stroke-width="20"/>
          <ellipse cx="640" cy="356" rx="258" ry="102" fill="none" stroke="${p.accentGlow}" stroke-width="7" stroke-dasharray="150 560" stroke-linecap="round"/>
        </g>
        <!-- Sculpted Bold Handset -->
        <g transform="rotate(-6 640 348)">
          ${popRect(536, 162, 208, 372, 42, p.faceLight, p, { dx: 18, dy: 22, shade: p.faceShade })}
          <rect x="562" y="196" width="156" height="292" rx="24" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="8"/>
          <!-- Dynamic Island Pill -->
          <rect x="610" y="210" width="60" height="14" rx="7" fill="${p.ink}"/>
          <!-- Stylized QR / Encrypted Grid Emblem on Screen -->
          <rect x="594" y="256" width="38" height="38" rx="8" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="648" y="256" width="38" height="38" rx="8" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="594" y="310" width="38" height="38" rx="8" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="648" y="310" width="38" height="38" rx="8" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
          <!-- Active Streaming Bar -->
          <rect x="588" y="378" width="104" height="24" rx="12" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="588" y="418" width="76" height="18" rx="9" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="6"/>
        </g>
        <!-- Floating Lock Badge -->
        ${popOrb(830, 260, 40, p.accent, p.accentDeep, p, { dx: 8, dy: 10, sw: 8 })}
        <rect x="814" y="258" width="32" height="24" rx="6" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="5"/>
        <path d="M 821 258 V 249 A 9 9 0 0 1 839 249 V 258" fill="none" stroke="${p.faceLight}" stroke-width="5" stroke-linecap="round"/>
        ${sparkAccents(p, [[406, 224, 16, 'star'], [414, 466, 13, 'dot'], [864, 468, 12, 'plus']])}
      `;
    },
  },

  // 13. Remote Hosts — Hosts (Monolith Server Rack Stack)
  {
    dest: 'web/src/features/remote-hosts/assets/pop-hosts-hero',
    render(p) {
      return `
        ${groundShadow(640, 594, 240, 34, p)}
        ${isoBox(640, 446, 200, 88, 66, { top: p.slateTop, left: p.slateLeft, right: p.slateRight }, p)}
        ${isoBox(640, 346, 200, 88, 66, { top: p.faceMid, left: p.faceShade, right: p.slateRight }, p)}
        ${isoBox(640, 246, 200, 88, 66, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        <!-- Glowing Cobalt Status LEDs on Left Facade -->
        <g stroke="${p.ink}" stroke-width="5">
          <circle cx="494" cy="306" r="10" fill="${p.accent}"/>
          <circle cx="526" cy="321" r="10" fill="${p.accentGlow}"/>
          <circle cx="494" cy="406" r="10" fill="${p.accent}"/>
          <circle cx="526" cy="421" r="10" fill="${p.cyan}"/>
          <circle cx="494" cy="506" r="10" fill="${p.accentGlow}"/>
        </g>
        <!-- Precision Intake Louver Lines on Right Facade -->
        <g stroke="${p.ink}" stroke-width="7" stroke-linecap="round">
          <line x1="686" y1="330" x2="796" y2="282"/>
          <line x1="686" y1="430" x2="796" y2="382"/>
          <line x1="686" y1="530" x2="796" y2="482"/>
        </g>
        ${sparkAccents(p, [[406, 212, 16, 'star'], [884, 212, 14, 'dot'], [888, 476, 12, 'plus']])}
      `;
    },
  },

  // 14. Remote Hosts — Workspaces (Remote Directory Vault)
  {
    dest: 'web/src/features/remote-hosts/assets/pop-workspaces-hero',
    render(p) {
      return `
        ${groundShadow(640, 588, 250, 34, p)}
        <g transform="rotate(-5 640 356)">
          <!-- Back Folder Tab -->
          ${popRect(424, 202, 186, 92, 26, p.accent, p, { dx: 14, dy: 16, shade: p.accentDeep })}
          <!-- Back Plate -->
          ${popRect(424, 244, 432, 286, 34, p.faceMid, p, { dx: 16, dy: 20, shade: p.faceShade })}
          <!-- Inner Sliding Code Sheet -->
          ${popRect(474, 212, 332, 178, 22, p.faceLight, p, { dx: 10, dy: 12, shade: p.faceMid })}
          <rect x="510" y="246" width="136" height="18" rx="9" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
          <rect x="510" y="280" width="210" height="16" rx="8" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="6"/>
          <!-- Front Sculpted Vault Cover -->
          ${popRect(410, 310, 460, 228, 34, p.faceLight, p, { dx: 18, dy: 22, shade: p.faceShade })}
          <!-- Vault Center Emblem -->
          <rect x="580" y="380" width="120" height="84" rx="20" fill="${p.slateTop}" stroke="${p.ink}" stroke-width="8"/>
          <path d="M 620 404 L 604 422 L 620 440 M 660 404 L 676 422 L 660 440" fill="none" stroke="${p.accentGlow}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
        ${sparkAccents(p, [[376, 228, 16, 'star'], [906, 232, 14, 'dot'], [896, 488, 12, 'plus']])}
      `;
    },
  },

  // 15. Remote Hosts — Tunnels (Encrypted SSH Portal Archway)
  {
    dest: 'web/src/features/remote-hosts/assets/pop-tunnels-hero',
    render(p) {
      return `
        ${groundShadow(640, 586, 265, 32, p)}
        <!-- Back Portal Ring -->
        <g transform="translate(88, -34)">
          ${extrudeBlock(`<ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke-width="34"/>`, 14, 16, 12, p.extrude)}
          <ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke="${p.ink}" stroke-width="46"/>
          <ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke="${p.faceMid}" stroke-width="28"/>
        </g>
        <!-- Encrypted Data Conduit Beam -->
        ${extrudeBlock(`<path d="M 412 374 C 534 374, 626 326, 868 326" fill="none" stroke-width="42"/>`, 10, 14, 10, p.extrude)}
        <path d="M 412 374 C 534 374, 626 326, 868 326" fill="none" stroke="${p.ink}" stroke-width="52" stroke-linecap="round"/>
        <path d="M 412 374 C 534 374, 626 326, 868 326" fill="none" stroke="${p.accent}" stroke-width="34" stroke-linecap="round"/>
        <path d="M 426 374 C 540 374, 628 326, 854 326" fill="none" stroke="${p.accentGlow}" stroke-width="11" stroke-dasharray="60 44" stroke-linecap="round"/>
        <!-- Front Portal Ring -->
        <g transform="translate(-88, 22)">
          ${extrudeBlock(`<ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke-width="34"/>`, 16, 18, 14, p.extrude)}
          <ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke="${p.ink}" stroke-width="46"/>
          <ellipse cx="640" cy="360" rx="136" ry="176" fill="none" stroke="${p.faceLight}" stroke-width="28"/>
          <path d="M 556 218 A 136 176 0 0 1 720 218" fill="none" stroke="${p.highlight}" stroke-width="9" stroke-linecap="round"/>
        </g>
        ${popOrb(872, 326, 26, p.accentGlow, p.accent, p, { dx: 6, dy: 8, sw: 7 })}
        ${popOrb(408, 374, 26, p.faceLight, p.faceShade, p, { dx: 6, dy: 8, sw: 7 })}
        ${sparkAccents(p, [[406, 200, 16, 'star'], [892, 198, 14, 'dot'], [884, 492, 12, 'plus']])}
      `;
    },
  },

  // 16. Remote Hosts — Placements (Cluster Deployment Grid & Anchor Pylons)
  {
    dest: 'web/src/features/remote-hosts/assets/pop-placements-hero',
    render(p) {
      return `
        ${groundShadow(640, 594, 260, 36, p)}
        <!-- Isometric Base Deployment Grid Plinth -->
        ${isoBox(640, 424, 250, 112, 36, { top: p.faceMid, left: p.faceShade, right: p.slateRight }, p)}
        <!-- Grid lines on plinth -->
        <g stroke="${p.ink}" stroke-width="6" opacity="0.45">
          <line x1="556" y1="350" x2="724" y2="498"/>
          <line x1="474" y1="388" x2="640" y2="462"/>
          <line x1="724" y1="350" x2="556" y2="498"/>
          <line x1="806" y1="388" x2="640" y2="462"/>
        </g>
        <!-- 3 Elevated Cluster Anchor Pylons -->
        ${isoBox(528, 314, 62, 30, 118, { top: p.faceLight, left: p.faceMid, right: p.faceShade }, p)}
        ${isoBox(752, 336, 62, 30, 96, { top: p.slateTop, left: p.slateLeft, right: p.slateRight }, p)}
        ${isoBox(640, 224, 72, 34, 168, { top: p.accentGlow, left: p.accent, right: p.accentDeep }, p)}
        <!-- Floating Signal Beacon over Center Pylon -->
        ${popOrb(640, 152, 24, p.faceLight, p.faceShade, p, { dx: 6, dy: 8, sw: 7 })}
        ${sparkAccents(p, [[392, 236, 16, 'star'], [890, 222, 14, 'dot'], [896, 470, 12, 'plus']])}
      `;
    },
  },
];

function wrapHtml(sceneMarkup, mode) {
  const p = PALETTES[mode];
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 720px;
    overflow: hidden;
    background: transparent;
  }
  svg {
    display: block;
    width: 1280px;
    height: 720px;
  }
</style>
</head>
<body>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
    <defs>
      <filter id="softBlur" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="14"/>
      </filter>
    </defs>
    ${sceneMarkup}
  </svg>
</body>
</html>`;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-pop3d-'));
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox'],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 2, // 2560x1440 crisp Retina output
    });
    const page = await context.newPage();

    let total = 0;
    for (const scene of SCENES) {
      for (const mode of ['dark', 'light']) {
        const p = PALETTES[mode];
        const html = wrapHtml(scene.render(p), mode);
        await page.setContent(html, { waitUntil: 'load' });
        const pngPath = path.join(tmpDir, `${path.basename(scene.dest)}-${mode}.png`);
        const webpPath = path.join(ROOT, `${scene.dest}-${mode}.webp`);
        await page.screenshot({ path: pngPath, omitBackground: true });
        execFileSync(CWEBP_PATH, ['-quiet', '-q', '95', '-alpha_q', '100', '-m', '6', pngPath, '-o', webpPath]);
        const kb = Math.round(fs.statSync(webpPath).size / 1024);
        total++;
        console.log(`[${String(total).padStart(2, '0')}/32] ${path.relative(ROOT, webpPath)} (2560x1440 RGBA, ${kb}KB)`);
      }
    }
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
