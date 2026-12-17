import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.resolve('vite'));
const postcss = require('postcss');

const {
  STUDIO_TERMINAL_THEME,
  TERMINAL_THEMES,
  colorContrastRatio,
  colorTone,
  composeTerminalColors,
  isTerminalTheme,
  normalizeHexColor,
  resolveCssColorToHex,
  terminalThemeTone,
} = await import('../../web/src/features/terminal/terminal-themes.ts');

const EXPECTED_VARS = [
  '--terminal-bg',
  '--terminal-fg',
  '--terminal-cursor',
  '--terminal-cursor-accent',
  '--terminal-selection',
  '--terminal-black',
  '--terminal-red',
  '--terminal-green',
  '--terminal-yellow',
  '--terminal-blue',
  '--terminal-magenta',
  '--terminal-cyan',
  '--terminal-white',
  '--terminal-bright-black',
  '--terminal-bright-red',
  '--terminal-bright-green',
  '--terminal-bright-yellow',
  '--terminal-bright-blue',
  '--terminal-bright-magenta',
  '--terminal-bright-cyan',
  '--terminal-bright-white',
];

const DARK_BASE_THEME = {
  background: '#1c1e22',
  foreground: '#e5e7eb',
  cursor: '#38bdf8',
  cursorAccent: '#1c1e22',
  selectionBackground: '#2f3540',
  black: '#181818',
  red: '#ff989e',
  green: '#9dce8b',
  yellow: '#e7c273',
  blue: '#9ebfe2',
  magenta: '#c7afe8',
  cyan: '#8bc9cb',
  white: '#d6d6d6',
  brightBlack: '#747474',
  brightRed: '#ffb2b7',
  brightGreen: '#b9dfa9',
  brightYellow: '#f0d295',
  brightBlue: '#bbd6ee',
  brightMagenta: '#dac8f2',
  brightCyan: '#ade1e3',
  brightWhite: '#ffffff',
};

const LIGHT_BASE_THEME = {
  background: '#f6f7f9',
  foreground: '#1f2328',
  cursor: '#0284c7',
  cursorAccent: '#f6f7f9',
  selectionBackground: '#dfe3ea',
  black: '#202020',
  red: '#b12f36',
  green: '#267044',
  yellow: '#815c13',
  blue: '#365a7d',
  magenta: '#634b85',
  cyan: '#2f6f72',
  white: '#d6d6d6',
  brightBlack: '#6b6b6b',
  brightRed: '#c2414a',
  brightGreen: '#33875a',
  brightYellow: '#9b7120',
  brightBlue: '#4d7398',
  brightMagenta: '#7b61a0',
  brightCyan: '#3d8487',
  brightWhite: '#f5f5f5',
};

const TOKYO_NIGHT_THEME = {
  background: '#1a1b26',
  foreground: '#c0caf5',
  cursor: '#c0caf5',
  cursorAccent: '#1a1b26',
  selectionBackground: '#33467c',
  black: '#15161e',
  red: '#f7768e',
  green: '#9ece6a',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#a9b1d6',
  brightBlack: '#414868',
  brightRed: '#f7768e',
  brightGreen: '#9ece6a',
  brightYellow: '#e0af68',
  brightBlue: '#7aa2f7',
  brightMagenta: '#bb9af7',
  brightCyan: '#7dcfff',
  brightWhite: '#c0caf5',
};

test('every registered terminal theme declares complete palette variables in palette.css', () => {
  const palette = postcss.parse(fs.readFileSync('web/src/styles/palette.css', 'utf8'));
  const declaredByTheme = new Map();
  palette.walkRules((rule) => {
    const match = /^\[data-terminal-theme=['"]([a-z0-9-]+)['"]\]$/.exec(rule.selector.trim());
    if (!match) return;
    const vars = new Set();
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith('--terminal-')) vars.add(decl.prop);
    });
    declaredByTheme.set(match[1], vars);
  });

  assert.equal(isTerminalTheme(STUDIO_TERMINAL_THEME), false);
  assert.equal(terminalThemeTone(STUDIO_TERMINAL_THEME), null);
  for (const theme of TERMINAL_THEMES) {
    assert.equal(isTerminalTheme(theme.id), true);
    assert.equal(terminalThemeTone(theme.id), theme.tone);
    const vars = declaredByTheme.get(theme.id);
    assert.ok(vars, `missing CSS rule for terminal theme ${theme.id}`);
    for (const variable of EXPECTED_VARS) {
      assert.ok(vars.has(variable), `terminal theme ${theme.id} is missing ${variable}`);
    }
  }
});

test('hex normalization, contrast ratio, and tone detection handle valid and invalid inputs', () => {
  assert.equal(normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(normalizeHexColor('  #1A2B3C  '), '#1a2b3c');
  assert.equal(normalizeHexColor('red'), '');
  assert.equal(normalizeHexColor('#12345'), '');

  assert.equal(colorTone('#18181b'), 'dark');
  assert.equal(colorTone('#f8fafc'), 'light');
  assert.equal(colorTone('rgb(255, 255, 255)'), 'light');
  assert.equal(colorTone('color(srgb 0.110275 0.110275 0.112549)'), 'dark');
  assert.equal(colorTone('invalid'), null);

  assert.equal(resolveCssColorToHex('#EFF0F3'), '#eff0f3');
  assert.equal(resolveCssColorToHex('rgb(28, 28, 29)'), '#1c1c1d');
  assert.equal(resolveCssColorToHex('color(srgb 0.110275 0.110275 0.112549)'), '#1c1c1d');
  assert.equal(resolveCssColorToHex('var(--studio-chrome)', '#222223'), '#222223');

  const contrast = colorContrastRatio('#000000', '#ffffff');
  assert.ok(contrast !== null && contrast > 20.9);
});

test('composeTerminalColors preserves theme mode and decouples background in system/custom modes', () => {
  const fullPreset = composeTerminalColors({
    theme: TOKYO_NIGHT_THEME,
    baseTheme: DARK_BASE_THEME,
    backgroundMode: 'theme',
  });
  assert.equal(fullPreset.theme, TOKYO_NIGHT_THEME);
  assert.equal(fullPreset.foregroundAdjusted, false);

  // Dark Studio UI + Dark text theme: keeps Studio background & selection, keeps Tokyo Night text & ANSI colors.
  const darkSystem = composeTerminalColors({
    theme: TOKYO_NIGHT_THEME,
    baseTheme: DARK_BASE_THEME,
    backgroundMode: 'system',
  });
  assert.equal(darkSystem.theme.background, DARK_BASE_THEME.background);
  assert.equal(darkSystem.theme.selectionBackground, DARK_BASE_THEME.selectionBackground);
  assert.equal(darkSystem.theme.foreground, TOKYO_NIGHT_THEME.foreground);
  assert.equal(darkSystem.theme.blue, TOKYO_NIGHT_THEME.blue);
  assert.equal(darkSystem.theme.green, TOKYO_NIGHT_THEME.green);
  assert.equal(darkSystem.foregroundAdjusted, false);

  // Light Studio UI + Dark text theme: protects default text readability while keeping ANSI hues vivid.
  const lightSystemWithDarkText = composeTerminalColors({
    theme: TOKYO_NIGHT_THEME,
    baseTheme: LIGHT_BASE_THEME,
    backgroundMode: 'system',
  });
  assert.equal(lightSystemWithDarkText.theme.background, LIGHT_BASE_THEME.background);
  assert.equal(lightSystemWithDarkText.foregroundAdjusted, true);
  assert.ok(lightSystemWithDarkText.minimumContrastRatio >= 2 && lightSystemWithDarkText.minimumContrastRatio < 4.5);
  const adjustedRatio = colorContrastRatio(
    lightSystemWithDarkText.theme.foreground,
    lightSystemWithDarkText.theme.background,
  );
  assert.ok(adjustedRatio !== null && adjustedRatio >= 4.5);
  assert.equal(lightSystemWithDarkText.theme.blue, TOKYO_NIGHT_THEME.blue);

  // Studio base theme + mismatched custom background still raises minimumContrastRatio >= 4.5.
  const studioCustomDark = composeTerminalColors({
    theme: null,
    baseTheme: LIGHT_BASE_THEME,
    backgroundMode: 'custom',
    customBackground: '#101418',
  });
  assert.equal(studioCustomDark.theme.background, '#101418');
  assert.ok(studioCustomDark.minimumContrastRatio >= 4.5);

  // Custom hex background + Tokyo Night text palette.
  const customDark = composeTerminalColors({
    theme: TOKYO_NIGHT_THEME,
    baseTheme: LIGHT_BASE_THEME,
    backgroundMode: 'custom',
    customBackground: '#101418',
  });
  assert.equal(customDark.theme.background, '#101418');
  assert.equal(customDark.theme.foreground, TOKYO_NIGHT_THEME.foreground);
  assert.equal(customDark.theme.magenta, TOKYO_NIGHT_THEME.magenta);
  assert.equal(customDark.foregroundAdjusted, false);

  // Invalid custom hex gracefully falls back to Studio UI background.
  const invalidCustom = composeTerminalColors({
    theme: TOKYO_NIGHT_THEME,
    baseTheme: DARK_BASE_THEME,
    backgroundMode: 'custom',
    customBackground: 'not-a-color',
  });
  assert.equal(invalidCustom.theme.background, DARK_BASE_THEME.background);
});
