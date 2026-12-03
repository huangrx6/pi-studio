#!/usr/bin/env node
/**
 * Generate all configurable Pop-3D ('pop3d') cover & icon packs (74 RGBA WebPs):
 *   - 8 Remote Host covers (2560x1440 RGBA): pop-{aurora,ember,glacier,emerald}-{dark,light}.webp
 *   - 12 Plan preset icons (512x512 RGBA): pop-{briefing,code-audit,backup,monitor,analytics,notify}-{dark,light}.webp
 *   - 12 Mobile device icons (512x512 RGBA): pop-{iphone,ipad,android-phone,android-tablet,web-browser,generic-mobile}-{dark,light}.webp
 *   - 42 Settings header icons (512x512 RGBA): pop-<21-names>-{dark,light}.webp
 *
 * Run: node scripts/icons/build-pop3d-covers-and-icons.mjs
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

const BASE_PALETTES = {
  dark: {
    ink: '#07090D',
    extrude: '#080B10',
    tileBg: '#1E2330',
    tileRim: '#3C4760',
    faceLight: '#F3F7FD',
    faceMid: '#D7E5F9',
    faceShade: '#A4BBE0',
    slate: '#323D52',
    accent: '#6AA5FF',
    accentDeep: '#346FE0',
    accentGlow: '#AFD3FF',
    highlight: '#FFFFFF',
    shadow: 'rgba(0,0,0,0.42)',
  },
  light: {
    ink: '#11151E',
    extrude: '#11151E',
    tileBg: '#F2F6FD',
    tileRim: '#CAD8EE',
    faceLight: '#FFFFFF',
    faceMid: '#EAF1FD',
    faceShade: '#C6D7F0',
    slate: '#D2DFF4',
    accent: '#346DE3',
    accentDeep: '#204FB3',
    accentGlow: '#82B3FF',
    highlight: '#FFFFFF',
    shadow: 'rgba(17,21,30,0.16)',
  },
};

function extrude(markup, dx, dy, steps, fill) {
  const out = [];
  for (let i = steps; i >= 1; i--) {
    const t = i / steps;
    out.push(`<g transform="translate(${(dx * t).toFixed(2)},${(dy * t).toFixed(2)})">${markup}</g>`);
  }
  return `<g fill="${fill}" stroke="${fill}" stroke-linejoin="round" stroke-linecap="round">${out.join('')}</g>`;
}

// ===========================================================================
// 1. Remote Host Covers (1280x720 viewBox -> 2560x1440 RGBA)
// ===========================================================================

const COVER_THEMES = {
  aurora: {
    dark: { c1: '#5EF0D6', c2: '#639DFF', c3: '#9E7BFF', bg1: '#111C28', bg2: '#1C1A33' },
    light: { c1: '#18B99B', c2: '#3574EA', c3: '#7C54EB', bg1: '#E6FBF7', bg2: '#EEE9FF' },
    render(p, t) {
      const w1 = `<path d="M 110 470 C 310 250, 560 540, 810 310 C 960 175, 1110 260, 1210 210 L 1210 325 C 1090 385, 960 310, 810 445 C 560 665, 310 385, 110 585 Z" stroke-width="10"/>`;
      const w2 = `<path d="M 160 290 C 380 140, 620 380, 900 185 C 1020 105, 1120 135, 1190 110 L 1190 205 C 1090 235, 990 220, 880 300 C 620 480, 380 255, 160 390 Z" stroke-width="10"/>`;
      return `
        <defs>
          <linearGradient id="bgG" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${t.bg1}"/><stop offset="100%" stop-color="${t.bg2}"/></linearGradient>
          <linearGradient id="rib1" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${t.c1}"/><stop offset="55%" stop-color="${t.c2}"/><stop offset="100%" stop-color="${t.c3}"/></linearGradient>
          <linearGradient id="rib2" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${t.c2}"/><stop offset="100%" stop-color="${t.c1}"/></linearGradient>
        </defs>
        <rect x="0" y="0" width="1280" height="720" fill="url(#bgG)"/>
        ${extrude(w2, 16, 20, 12, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${w2.replace('stroke-width="10"', 'fill="url(#rib2)" stroke-width="10"')}</g>
        ${extrude(w1, 18, 22, 14, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${w1.replace('stroke-width="10"', 'fill="url(#rib1)" stroke-width="10"')}</g>
        ${extrude(`<polygon points="640,210 725,310 640,410 555,310" stroke-width="10"/>`, 14, 18, 12, p.extrude)}
        <polygon points="640,210 725,310 640,410 555,310" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="10" stroke-linejoin="round"/>
        <polygon points="640,210 725,310 640,310" fill="${t.c1}" stroke="${p.ink}" stroke-width="7" stroke-linejoin="round"/>
        <polygon points="640,310 725,310 640,410" fill="${t.c3}" stroke="${p.ink}" stroke-width="7" stroke-linejoin="round"/>
        <circle cx="310" cy="210" r="22" fill="${t.c1}" stroke="${p.ink}" stroke-width="7"/>
        <circle cx="965" cy="495" r="26" fill="${t.c3}" stroke="${p.ink}" stroke-width="7"/>
      `;
    },
  },
  ember: {
    dark: { c1: '#FFB85C', c2: '#FF784E', c3: '#D94B43', bg1: '#231614', bg2: '#1B1418' },
    light: { c1: '#F59E0B', c2: '#EA580C', c3: '#DC2626', bg1: '#FFF5E8', bg2: '#FFEBE3' },
    render(p, t) {
      const sun = `<circle cx="640" cy="310" r="142" stroke-width="10"/>`;
      const ridge1 = `<path d="M 60 540 L 340 350 L 570 475 L 860 320 L 1220 540 L 1220 720 L 60 720 Z" stroke-width="10"/>`;
      const ridge2 = `<path d="M 0 610 L 290 445 L 540 565 L 890 420 L 1280 590 L 1280 720 L 0 720 Z" stroke-width="10"/>`;
      return `
        <defs>
          <linearGradient id="bgG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${t.bg1}"/><stop offset="100%" stop-color="${t.bg2}"/></linearGradient>
          <linearGradient id="sunG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${t.c1}"/><stop offset="100%" stop-color="${t.c2}"/></linearGradient>
        </defs>
        <rect x="0" y="0" width="1280" height="720" fill="url(#bgG)"/>
        ${extrude(sun, 16, 20, 14, p.extrude)}
        <circle cx="640" cy="310" r="142" fill="url(#sunG)" stroke="${p.ink}" stroke-width="10"/>
        <path d="M 556 232 A 110 110 0 0 1 710 222" fill="none" stroke="${p.highlight}" stroke-width="14" stroke-linecap="round" opacity="0.8"/>
        <ellipse cx="640" cy="310" rx="260" ry="62" transform="rotate(-12 640 310)" fill="none" stroke="${p.ink}" stroke-width="26"/>
        <ellipse cx="640" cy="310" rx="260" ry="62" transform="rotate(-12 640 310)" fill="none" stroke="${t.c1}" stroke-width="12"/>
        ${extrude(ridge1, 14, 16, 10, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${ridge1.replace('stroke-width="10"', `fill="${t.c2}" stroke-width="10"`)}</g>
        ${extrude(ridge2, 12, 14, 10, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${ridge2.replace('stroke-width="10"', `fill="${p.faceLight}" stroke-width="10"`)}</g>
        <circle cx="290" cy="210" r="20" fill="${t.c1}" stroke="${p.ink}" stroke-width="7"/>
        <circle cx="990" cy="220" r="24" fill="${t.c2}" stroke="${p.ink}" stroke-width="7"/>
      `;
    },
  },
  glacier: {
    dark: { c1: '#E6F2FF', c2: '#94C5FF', c3: '#4F88D9', bg1: '#141B26', bg2: '#182436' },
    light: { c1: '#FFFFFF', c2: '#BAE0FF', c3: '#4E8AE6', bg1: '#EEF6FF', bg2: '#E0EEFF' },
    render(p, t) {
      const hex = (cx, cy, r) => {
        const pts = Array.from({ length: 6 }, (_, i) => {
          const a = (i * Math.PI) / 3 - Math.PI / 6;
          return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
        }).join(' ');
        return `<polygon points="${pts}" stroke-width="10"/>`;
      };
      const hMain = hex(640, 350, 170);
      const hLeft = hex(390, 415, 106);
      const hRight = hex(890, 295, 114);
      return `
        <defs><linearGradient id="bgG" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${t.bg1}"/><stop offset="100%" stop-color="${t.bg2}"/></linearGradient></defs>
        <rect x="0" y="0" width="1280" height="720" fill="url(#bgG)"/>
        ${extrude(hLeft, 16, 20, 12, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${hLeft.replace('stroke-width="10"', `fill="${t.c2}" stroke-width="10"`)}</g>
        ${extrude(hRight, 16, 20, 12, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${hRight.replace('stroke-width="10"', `fill="${t.c3}" stroke-width="10"`)}</g>
        ${extrude(hMain, 20, 24, 16, p.extrude)}
        <g stroke="${p.ink}" stroke-linejoin="round">${hMain.replace('stroke-width="10"', `fill="${t.c1}" stroke-width="10"`)}</g>
        <!-- Facet lines inside center crystal -->
        <g stroke="${p.ink}" stroke-width="8" stroke-linejoin="round">
          <polygon points="640,180 787,265 640,350" fill="${t.c2}"/>
          <polygon points="640,350 787,265 787,435 640,520" fill="${t.c3}"/>
          <polygon points="640,180 493,265 640,350" fill="${t.c1}"/>
        </g>
        <line x1="538" y1="265" x2="626" y2="214" stroke="${p.highlight}" stroke-width="12" stroke-linecap="round"/>
      `;
    },
  },
  emerald: {
    dark: { c1: '#6BF0B4', c2: '#28C784', c3: '#158A5E', bg1: '#11211B', bg2: '#152A24' },
    light: { c1: '#6EE7B7', c2: '#10B981', c3: '#059669', bg1: '#EAFAF3', bg2: '#DCF5EA' },
    render(p, t) {
      const pill = (x, y, w, h, fill) => {
        const sh = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" stroke-width="10"/>`;
        return `${extrude(sh, 16, 20, 12, p.extrude)}<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}" stroke="${p.ink}" stroke-width="10"/><rect x="${x + 28}" y="${y + 16}" width="${w * 0.44}" height="14" rx="7" fill="${p.highlight}" opacity="0.72"/>`;
      };
      return `
        <defs><linearGradient id="bgG" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${t.bg1}"/><stop offset="100%" stop-color="${t.bg2}"/></linearGradient></defs>
        <rect x="0" y="0" width="1280" height="720" fill="url(#bgG)"/>
        <g transform="rotate(-14 640 360)">
          ${pill(240, 176, 620, 96, t.c1)}
          ${pill(350, 308, 660, 102, t.c2)}
          ${pill(280, 446, 580, 94, p.faceLight)}
        </g>
        ${extrude(`<circle cx="884" cy="256" r="56" stroke-width="10"/>`, 12, 16, 10, p.extrude)}
        <circle cx="884" cy="256" r="56" fill="${t.c1}" stroke="${p.ink}" stroke-width="10"/>
        <circle cx="884" cy="256" r="22" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="7"/>
      `;
    },
  },
};

// ===========================================================================
// 2. Square Tile Helper (256x256 viewBox -> 512x512 RGBA) for Plan / Device / Settings Icons
// ===========================================================================

function renderPopTile(mode, glyphMarkup, accentOverride = null) {
  const p = { ...BASE_PALETTES[mode] };
  if (accentOverride) {
    p.accent = accentOverride[mode].accent;
    p.accentDeep = accentOverride[mode].deep;
    p.accentGlow = accentOverride[mode].glow;
  }
  const body = typeof glyphMarkup === 'function' ? glyphMarkup(p) : glyphMarkup;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: 256px; height: 256px; overflow: hidden; background: transparent; }
svg { display: block; width: 256px; height: 256px; }
</style></head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <!-- Bold Pop3D Rounded Square Tile -->
  <rect x="8" y="8" width="240" height="240" rx="54" fill="${p.tileBg}" stroke="${p.ink}" stroke-width="11"/>
  <rect x="18" y="18" width="220" height="220" rx="44" fill="none" stroke="${p.tileRim}" stroke-width="3.5"/>
  <!-- Inner 3D Extruded Kinetic Glyph -->
  <g transform="translate(128,128) skewX(-4) translate(-128,-128)">
    ${body}
  </g>
</svg>
</body></html>`;
}

function glyphPop(silhouetteSvg, frontSvg, p, dx = 7, dy = 9) {
  return `${extrude(silhouetteSvg, dx, dy, 8, p.extrude)}${frontSvg}`;
}

const ACCENTS = {
  ocean: { dark: { accent: '#6AA5FF', deep: '#356EE0', glow: '#B2D5FF' }, light: { accent: '#356FE5', deep: '#214FB2', glow: '#84B5FF' } },
  teal: { dark: { accent: '#4EE2D0', deep: '#1D9E90', glow: '#A7F6EC' }, light: { accent: '#12A898', deep: '#0B7469', glow: '#6CE3D5' } },
  emerald: { dark: { accent: '#5EE59F', deep: '#21A464', glow: '#B4F6D2' }, light: { accent: '#16A35E', deep: '#0E7442', glow: '#6EE7AC' } },
  amber: { dark: { accent: '#FFC454', deep: '#D9851A', glow: '#FFE3A8' }, light: { accent: '#E68A12', deep: '#B36207', glow: '#FFD07A' } },
  rose: { dark: { accent: '#FF7D97', deep: '#D43F63', glow: '#FFC2CE' }, light: { accent: '#E03F68', deep: '#AD2448', glow: '#FF9AB2' } },
  violet: { dark: { accent: '#A68BFF', deep: '#6A4CE0', glow: '#D5C7FF' }, light: { accent: '#7252E8', deep: '#5034B8', glow: '#B5A1FF' } },
};

// --- 6 Plan Preset Icons ---
const PLAN_ICONS = [
  {
    name: 'briefing',
    tone: ACCENTS.ocean,
    glyph(p) {
      const sil = `<rect x="58" y="54" width="140" height="148" rx="22" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="58" y="54" width="140" height="148" rx="22" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="76" y="74" width="104" height="36" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
         <rect x="76" y="126" width="104" height="14" rx="7" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="76" y="150" width="76" height="14" rx="7" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="76" y="174" width="54" height="10" rx="5" fill="${p.faceShade}"/>`,
        p,
      );
    },
  },
  {
    name: 'code-audit',
    tone: ACCENTS.teal,
    glyph(p) {
      const sil = `<rect x="50" y="64" width="156" height="128" rx="24" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="50" y="64" width="156" height="128" rx="24" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="66" y="80" width="124" height="96" rx="14" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <path d="M 104 110 L 84 128 L 104 146 M 152 110 L 172 128 L 152 146 M 134 104 L 122 152" fill="none" stroke="${p.accentGlow}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`,
        p,
      );
    },
  },
  {
    name: 'backup',
    tone: ACCENTS.emerald,
    glyph(p) {
      const sil = `<rect x="58" y="62" width="140" height="132" rx="28" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="58" y="142" width="140" height="52" rx="18" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="58" y="102" width="140" height="52" rx="18" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="58" y="62" width="140" height="52" rx="18" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <circle cx="88" cy="88" r="9" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>
         <circle cx="88" cy="128" r="9" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="5"/>
         <circle cx="88" cy="168" r="9" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'monitor',
    tone: ACCENTS.amber,
    glyph(p) {
      const sil = `<rect x="48" y="60" width="160" height="136" rx="26" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="48" y="60" width="160" height="136" rx="26" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="64" y="76" width="128" height="104" rx="16" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <path d="M 76 132 H 100 L 114 98 L 134 156 L 148 122 L 158 132 H 180" fill="none" stroke="${p.accent}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`,
        p,
      );
    },
  },
  {
    name: 'analytics',
    tone: ACCENTS.violet,
    glyph(p) {
      const sil = `<g stroke-width="8"><rect x="56" y="130" width="38" height="68" rx="10"/><rect x="109" y="96" width="38" height="102" rx="10"/><rect x="162" y="60" width="38" height="138" rx="10"/></g>`;
      return glyphPop(
        sil,
        `<rect x="56" y="130" width="38" height="68" rx="10" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="109" y="96" width="38" height="102" rx="10" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="162" y="60" width="38" height="138" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="171" y="70" width="18" height="10" rx="5" fill="${p.highlight}" opacity="0.8"/>`,
        p,
      );
    },
  },
  {
    name: 'notify',
    tone: ACCENTS.rose,
    glyph(p) {
      const sil = `<path d="M 128 54 C 92 54 74 82 74 118 V 146 L 56 168 H 200 L 182 146 V 118 C 182 82 164 54 128 54 Z" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<circle cx="128" cy="184" r="20" fill="${p.accentDeep}" stroke="${p.ink}" stroke-width="8"/>
         <path d="M 128 54 C 92 54 74 82 74 118 V 146 L 56 168 H 200 L 182 146 V 118 C 182 82 164 54 128 54 Z" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
         <circle cx="176" cy="76" r="22" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>`,
        p,
      );
    },
  },
];

// --- 6 Mobile Device Icons ---
const DEVICE_ICONS = [
  {
    name: 'iphone',
    tone: ACCENTS.ocean,
    glyph(p) {
      const sil = `<rect x="78" y="44" width="100" height="168" rx="24" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="78" y="44" width="100" height="168" rx="24" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="90" y="58" width="76" height="136" rx="14" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <rect x="112" y="66" width="32" height="9" rx="4.5" fill="${p.ink}"/>
         <rect x="102" y="96" width="52" height="36" rx="10" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="102" y="144" width="38" height="14" rx="7" fill="${p.faceMid}" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'ipad',
    tone: ACCENTS.violet,
    glyph(p) {
      const sil = `<rect x="46" y="62" width="164" height="132" rx="22" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="46" y="62" width="164" height="132" rx="22" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="60" y="76" width="136" height="104" rx="12" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <rect x="72" y="88" width="46" height="80" rx="8" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="128" y="88" width="56" height="36" rx="8" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="128" y="132" width="56" height="36" rx="8" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'android-phone',
    tone: ACCENTS.emerald,
    glyph(p) {
      const sil = `<rect x="78" y="46" width="100" height="164" rx="20" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="78" y="46" width="100" height="164" rx="20" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="90" y="60" width="76" height="134" rx="12" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <circle cx="128" cy="72" r="5" fill="${p.ink}"/>
         <circle cx="128" cy="116" r="24" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
         <rect x="104" y="152" width="48" height="14" rx="7" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'android-tablet',
    tone: ACCENTS.teal,
    glyph(p) {
      const sil = `<rect x="44" y="66" width="168" height="124" rx="18" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="44" y="66" width="168" height="124" rx="18" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="58" y="80" width="140" height="96" rx="10" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
         <rect x="70" y="92" width="116" height="30" rx="8" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="70" y="132" width="54" height="32" rx="8" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="5"/>
         <rect x="132" y="132" width="54" height="32" rx="8" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'web-browser',
    tone: ACCENTS.ocean,
    glyph(p) {
      const sil = `<rect x="46" y="62" width="164" height="132" rx="22" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="46" y="62" width="164" height="132" rx="22" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <path d="M 46 98 H 210" stroke="${p.ink}" stroke-width="8"/>
         <circle cx="72" cy="80" r="6" fill="${p.accent}" stroke="${p.ink}" stroke-width="4"/>
         <circle cx="92" cy="80" r="6" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="4"/>
         <circle cx="128" cy="146" r="32" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>
         <ellipse cx="128" cy="146" rx="15" ry="32" fill="none" stroke="${p.ink}" stroke-width="5"/>
         <line x1="96" y1="146" x2="160" y2="146" stroke="${p.ink}" stroke-width="5"/>`,
        p,
      );
    },
  },
  {
    name: 'generic-mobile',
    tone: ACCENTS.amber,
    glyph(p) {
      const sil = `<rect x="76" y="50" width="104" height="156" rx="24" stroke-width="8"/>`;
      return glyphPop(
        sil,
        `<rect x="76" y="50" width="104" height="156" rx="24" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
         <rect x="90" y="66" width="76" height="110" rx="14" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
         <circle cx="128" cy="188" r="7" fill="${p.ink}"/>
         <path d="M 108 118 A 24 24 0 0 1 148 118 M 116 132 A 14 14 0 0 1 140 132" fill="none" stroke="${p.faceLight}" stroke-width="8" stroke-linecap="round"/>`,
        p,
      );
    },
  },
];

// --- 21 Settings Page Header Icons ---
const SETTINGS_ICONS = [
  {
    name: 'general',
    tone: ACCENTS.ocean,
    glyph: (p) => glyphPop(
      `<circle cx="128" cy="128" r="66" stroke-width="8"/>`,
      `<g stroke="${p.ink}" stroke-width="8" stroke-linejoin="round">
        <rect x="64" y="84" width="128" height="26" rx="13" fill="${p.faceLight}"/>
        <circle cx="158" cy="97" r="19" fill="${p.accent}"/>
        <rect x="64" y="146" width="128" height="26" rx="13" fill="${p.faceMid}"/>
        <circle cx="98" cy="159" r="19" fill="${p.accentGlow}"/>
      </g>`,
      p,
    ),
  },
  {
    name: 'appearance',
    tone: ACCENTS.violet,
    glyph: (p) => glyphPop(
      `<circle cx="128" cy="128" r="72" stroke-width="8"/>`,
      `<circle cx="128" cy="128" r="72" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="102" cy="100" r="15" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/>
       <circle cx="152" cy="98" r="15" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="6"/>
       <circle cx="94" cy="144" r="14" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="6"/>
       <circle cx="152" cy="148" r="18" fill="${p.accentDeep}" stroke="${p.ink}" stroke-width="6"/>`,
      p,
    ),
  },
  {
    name: 'shortcuts',
    tone: ACCENTS.ocean,
    glyph: (p) => glyphPop(
      `<rect x="56" y="56" width="144" height="144" rx="28" stroke-width="8"/>`,
      `<rect x="56" y="56" width="144" height="144" rx="28" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <rect x="72" y="72" width="112" height="112" rx="18" fill="${p.accent}" stroke="${p.ink}" stroke-width="7"/>
       <rect x="108" y="108" width="40" height="40" rx="6" fill="none" stroke="${p.faceLight}" stroke-width="9"/>
       <circle cx="100" cy="100" r="10" fill="none" stroke="${p.faceLight}" stroke-width="8"/>
       <circle cx="156" cy="100" r="10" fill="none" stroke="${p.faceLight}" stroke-width="8"/>
       <circle cx="100" cy="156" r="10" fill="none" stroke="${p.faceLight}" stroke-width="8"/>
       <circle cx="156" cy="156" r="10" fill="none" stroke="${p.faceLight}" stroke-width="8"/>`,
      p,
    ),
  },
  {
    name: 'speech',
    tone: ACCENTS.rose,
    glyph: (p) => glyphPop(
      `<rect x="96" y="54" width="64" height="104" rx="32" stroke-width="8"/>`,
      `<rect x="96" y="54" width="64" height="104" rx="32" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <path d="M 74 128 A 54 54 0 0 0 182 128 M 128 182 V 204 M 102 204 H 154" fill="none" stroke="${p.ink}" stroke-width="11" stroke-linecap="round"/>
       <path d="M 74 128 A 54 54 0 0 0 182 128" fill="none" stroke="${p.faceLight}" stroke-width="4.5" stroke-linecap="round"/>`,
      p,
    ),
  },
  {
    name: 'models',
    tone: ACCENTS.ocean,
    glyph: (p) => glyphPop(
      `<polygon points="128,48 198,88 198,168 128,208 58,168 58,88" stroke-width="8"/>`,
      `<polygon points="128,48 198,88 128,128 58,88" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
       <polygon points="58,88 128,128 128,208 58,168" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
       <polygon points="128,128 198,88 198,168 128,208" fill="${p.accent}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'usage',
    tone: ACCENTS.teal,
    glyph: (p) => PLAN_ICONS[4].glyph(p),
  },
  {
    name: 'request-events',
    tone: ACCENTS.amber,
    glyph: (p) => glyphPop(
      `<polygon points="142,46 66,140 124,140 112,210 190,114 132,114" stroke-width="8"/>`,
      `<polygon points="142,46 66,140 124,140 112,210 190,114 132,114" fill="${p.accent}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'agents',
    tone: ACCENTS.ocean,
    glyph: (p) => glyphPop(
      `<rect x="54" y="68" width="148" height="120" rx="34" stroke-width="8"/>`,
      `<rect x="54" y="68" width="148" height="120" rx="34" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <rect x="74" y="94" width="108" height="60" rx="22" fill="${p.slate}" stroke="${p.ink}" stroke-width="7"/>
       <circle cx="106" cy="124" r="12" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="5"/>
       <circle cx="150" cy="124" r="12" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>`,
      p,
    ),
  },
  {
    name: 'subagents',
    tone: ACCENTS.violet,
    glyph: (p) => glyphPop(
      `<g stroke-width="8"><circle cx="128" cy="76" r="28"/><circle cx="80" cy="166" r="28"/><circle cx="176" cy="166" r="28"/></g>`,
      `<g stroke="${p.ink}" stroke-width="10" stroke-linecap="round"><line x1="128" y1="76" x2="80" y2="166"/><line x1="128" y1="76" x2="176" y2="166"/><line x1="80" y1="166" x2="176" y2="166"/></g>
       <circle cx="128" cy="76" r="28" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="80" cy="166" r="28" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="176" cy="166" r="28" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="8"/>`,
      p,
    ),
  },
  {
    name: 'tools',
    tone: ACCENTS.amber,
    glyph: (p) => glyphPop(
      `<rect x="58" y="58" width="140" height="140" rx="30" stroke-width="8"/>`,
      `<rect x="58" y="58" width="140" height="140" rx="30" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <path d="M 152 84 A 28 28 0 0 0 116 122 L 84 154 A 12 12 0 0 0 102 172 L 134 140 A 28 28 0 0 0 172 104 L 154 116 L 140 102 Z" fill="${p.accent}" stroke="${p.ink}" stroke-width="7" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'permissions',
    tone: ACCENTS.emerald,
    glyph: (p) => glyphPop(
      `<path d="M 128 48 L 194 74 V 130 C 194 170 164 198 128 210 C 92 198 62 170 62 130 V 74 Z" stroke-width="8"/>`,
      `<path d="M 128 48 L 194 74 V 130 C 194 170 164 198 128 210 C 92 198 62 170 62 130 V 74 Z" fill="${p.accent}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
       <path d="M 98 128 L 119 149 L 160 104" fill="none" stroke="${p.faceLight}" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'harness',
    tone: ACCENTS.ocean,
    glyph: (p) => glyphPop(
      `<polygon points="128,54 202,94 128,134 54,94" stroke-width="8"/>`,
      `<polygon points="128,122 202,162 128,202 54,162" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
       <polygon points="128,88 202,128 128,168 54,128" fill="${p.accent}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>
       <polygon points="128,54 202,94 128,134 54,94" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'secrets',
    tone: ACCENTS.rose,
    glyph: (p) => glyphPop(
      `<rect x="64" y="108" width="128" height="92" rx="22" stroke-width="8"/>`,
      `<path d="M 92 108 V 86 A 36 36 0 0 1 164 86 V 108" fill="none" stroke="${p.ink}" stroke-width="18" stroke-linecap="round"/>
       <path d="M 92 108 V 86 A 36 36 0 0 1 164 86 V 108" fill="none" stroke="${p.faceLight}" stroke-width="7" stroke-linecap="round"/>
       <rect x="64" y="108" width="128" height="92" rx="22" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="128" cy="148" r="14" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="6"/>`,
      p,
    ),
  },
  {
    name: 'terminal',
    tone: ACCENTS.teal,
    glyph: (p) => glyphPop(
      `<rect x="48" y="60" width="160" height="136" rx="24" stroke-width="8"/>`,
      `<rect x="48" y="60" width="160" height="136" rx="24" fill="${p.slate}" stroke="${p.ink}" stroke-width="8"/>
       <path d="M 80 104 L 112 128 L 80 152" fill="none" stroke="${p.accentGlow}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
       <line x1="126" y1="152" x2="174" y2="152" stroke="${p.accent}" stroke-width="12" stroke-linecap="round"/>`,
      p,
    ),
  },
  {
    name: 'browser',
    tone: ACCENTS.ocean,
    glyph: (p) => DEVICE_ICONS[4].glyph(p),
  },
  {
    name: 'desktop-control',
    tone: ACCENTS.violet,
    glyph: (p) => glyphPop(
      `<rect x="48" y="56" width="160" height="114" rx="20" stroke-width="8"/>`,
      `<rect x="96" y="170" width="64" height="22" rx="8" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="7"/>
       <rect x="48" y="56" width="160" height="114" rx="20" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <rect x="64" y="72" width="128" height="82" rx="10" fill="${p.slate}" stroke="${p.ink}" stroke-width="6"/>
       <polygon points="116,96 156,120 136,126 130,146" fill="${p.accent}" stroke="${p.ink}" stroke-width="6" stroke-linejoin="round"/>`,
      p,
    ),
  },
  {
    name: 'git',
    tone: ACCENTS.amber,
    glyph: (p) => glyphPop(
      `<g stroke-width="8"><circle cx="88" cy="76" r="22"/><circle cx="88" cy="180" r="22"/><circle cx="168" cy="112" r="22"/></g>`,
      `<path d="M 88 76 V 180 M 88 156 C 88 122, 168 138, 168 112" fill="none" stroke="${p.ink}" stroke-width="14" stroke-linecap="round"/>
       <path d="M 88 76 V 180 M 88 156 C 88 122, 168 138, 168 112" fill="none" stroke="${p.faceLight}" stroke-width="6" stroke-linecap="round"/>
       <circle cx="88" cy="76" r="22" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="88" cy="180" r="22" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <circle cx="168" cy="112" r="22" fill="${p.accentGlow}" stroke="${p.ink}" stroke-width="8"/>`,
      p,
    ),
  },
  {
    name: 'network',
    tone: ACCENTS.teal,
    glyph: (p) => glyphPop(
      `<circle cx="128" cy="128" r="68" stroke-width="8"/>`,
      `<circle cx="128" cy="128" r="68" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <ellipse cx="128" cy="128" rx="34" ry="68" fill="none" stroke="${p.ink}" stroke-width="7"/>
       <line x1="60" y1="128" x2="196" y2="128" stroke="${p.ink}" stroke-width="7"/>
       <path d="M 74 96 H 182 M 74 160 H 182" stroke="${p.faceLight}" stroke-width="5" opacity="0.8"/>`,
      p,
    ),
  },
  {
    name: 'archives',
    tone: ACCENTS.amber,
    glyph: (p) => glyphPop(
      `<rect x="52" y="64" width="152" height="132" rx="22" stroke-width="8"/>`,
      `<rect x="60" y="96" width="136" height="100" rx="18" fill="${p.faceLight}" stroke="${p.ink}" stroke-width="8"/>
       <rect x="48" y="60" width="160" height="44" rx="14" fill="${p.accent}" stroke="${p.ink}" stroke-width="8"/>
       <rect x="102" y="130" width="52" height="20" rx="10" fill="${p.faceShade}" stroke="${p.ink}" stroke-width="6"/>`,
      p,
    ),
  },
  {
    name: 'storage',
    tone: ACCENTS.emerald,
    glyph: (p) => PLAN_ICONS[2].glyph(p),
  },
  {
    name: 'mobile',
    tone: ACCENTS.ocean,
    glyph: (p) => DEVICE_ICONS[0].glyph(p),
  },
];

function wrapCoverHtml(markup) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: 1280px; height: 720px; overflow: hidden; background: transparent; }
svg { display: block; width: 1280px; height: 720px; }
</style></head>
<body><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">${markup}</svg></body></html>`;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-pop3d-packs-'));
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu-sandbox'],
  });
  try {
    // Part A: 8 Remote Host Covers (2560x1440)
    const coverCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const coverPage = await coverCtx.newPage();
    let count = 0;
    for (const [id, spec] of Object.entries(COVER_THEMES)) {
      for (const mode of ['dark', 'light']) {
        const html = wrapCoverHtml(spec.render(BASE_PALETTES[mode], spec[mode]));
        await coverPage.setContent(html, { waitUntil: 'load' });
        const png = path.join(tmpDir, `cover-${id}-${mode}.png`);
        const webp = path.join(ROOT, `web/src/features/remote-hosts/assets/covers/pop-${id}-${mode}.webp`);
        await coverPage.screenshot({ path: png, omitBackground: true });
        execFileSync(CWEBP_PATH, ['-quiet', '-q', '95', '-alpha_q', '100', '-m', '6', png, '-o', webp]);
        count++;
        console.log(`[${String(count).padStart(2, '0')}/74] ${path.relative(ROOT, webp)} (${Math.round(fs.statSync(webp).size / 1024)}KB)`);
      }
    }
    await coverCtx.close();

    // Part B: 66 Square Icons (512x512 RGBA)
    const iconCtx = await browser.newContext({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 2 });
    const iconPage = await iconCtx.newPage();

    const groups = [
      { dir: 'web/src/features/plans/assets/icons', items: PLAN_ICONS },
      { dir: 'web/src/features/mobile/assets/devices', items: DEVICE_ICONS },
      { dir: 'web/src/shared/settings/assets/icons', items: SETTINGS_ICONS },
    ];

    for (const group of groups) {
      for (const item of group.items) {
        for (const mode of ['dark', 'light']) {
          const html = renderPopTile(mode, item.glyph, item.tone);
          await iconPage.setContent(html, { waitUntil: 'load' });
          const png = path.join(tmpDir, `${item.name}-${mode}.png`);
          const webp = path.join(ROOT, `${group.dir}/pop-${item.name}-${mode}.webp`);
          await iconPage.screenshot({ path: png, omitBackground: true });
          execFileSync(CWEBP_PATH, ['-quiet', '-q', '95', '-alpha_q', '100', '-m', '6', png, '-o', webp]);
          count++;
          console.log(`[${String(count).padStart(2, '0')}/74] ${path.relative(ROOT, webp)} (${Math.round(fs.statSync(webp).size / 1024)}KB)`);
        }
      }
    }
    await iconCtx.close();
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
