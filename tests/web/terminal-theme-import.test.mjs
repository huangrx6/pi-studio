import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseImportedTerminalTheme } from '../../web/src/features/terminal/terminal-theme-import.ts';
import {
  composeTerminalColors,
  customThemeCssVariables,
  resolveEffectiveTerminalThemeId,
} from '../../web/src/features/terminal/terminal-themes.ts';
import { DEFAULT_PREFERENCES, normalizePreferences } from '../../web/src/shared/lib/preferences.ts';

test('parseImportedTerminalTheme parses Warp YAML theme files', () => {
  const yaml = `
name: Ghostty Default Dark
accent: '#7aa2f7'
background: '#1a1b26'
foreground: '#c0caf5'
details: darker
terminal_colors:
  normal:
    black: '#15161e'
    red: '#f7768e'
    green: '#9ece6a'
    yellow: '#e0af68'
    blue: '#7aa2f7'
    magenta: '#bb9af7'
    cyan: '#7dcfff'
    white: '#a9b1d6'
  bright:
    black: '#414868'
    red: '#f7768e'
    green: '#9ece6a'
    yellow: '#e0af68'
    blue: '#7aa2f7'
    magenta: '#bb9af7'
    cyan: '#7dcfff'
    white: '#c0caf5'
`;
  const theme = parseImportedTerminalTheme(yaml, 'ghostty-dark.yaml');
  assert.equal(theme.id, 'custom:ghostty-default-dark');
  assert.equal(theme.label, 'Ghostty Default Dark');
  assert.equal(theme.tone, 'dark');
  assert.equal(theme.colors.background, '#1a1b26');
  assert.equal(theme.colors.foreground, '#c0caf5');
  assert.equal(theme.colors.cursor, '#7aa2f7');
  assert.equal(theme.colors.green, '#9ece6a');
  assert.equal(theme.colors.brightWhite, '#c0caf5');
});

test('parseImportedTerminalTheme parses Ghostty config files and infers light tone', () => {
  const ghostty = `
# Ghostty theme
background = #fafafa
foreground = #24292f
cursor-color = #0969da
selection-background = #d0e8ff
palette = 0=#24292f
palette = 2=#1a7f37
palette = 15=#ffffff
`;
  const theme = parseImportedTerminalTheme(ghostty, 'Porcelain_Light.conf');
  assert.equal(theme.label, 'Porcelain Light');
  assert.equal(theme.tone, 'light');
  assert.equal(theme.colors.background, '#fafafa');
  assert.equal(theme.colors.green, '#1a7f37');
  assert.equal(theme.colors.brightWhite, '#ffffff');
  assert.equal(theme.colors.selectionBackground, '#d0e8ff');

  const vars = customThemeCssVariables(theme);
  assert.equal(vars['--terminal-bg'], '#fafafa');
  assert.equal(vars['--terminal-selection'], '#d0e8ff');
});

test('parseImportedTerminalTheme parses JSON themes and rejects invalid payloads', () => {
  const theme = parseImportedTerminalTheme(JSON.stringify({
    name: 'Midnight Ink',
    background: '#111218',
    foreground: '#e4e7f5',
    cursor: '#38bdf8',
    red: '#f87171',
  }));
  assert.equal(theme.id, 'custom:midnight-ink');
  assert.equal(theme.tone, 'dark');
  assert.equal(theme.colors.red, '#f87171');

  assert.throws(() => parseImportedTerminalTheme('not a theme'), /未能识别主题格式/);
  assert.throws(() => parseImportedTerminalTheme(''), /为空/);
});

test('resolveEffectiveTerminalThemeId switches between dark/light themes cleanly', () => {
  assert.equal(
    resolveEffectiveTerminalThemeId({
      themeMode: 'follow',
      darkTheme: 'tokyo-night',
      lightTheme: 'github-light',
      appTone: 'dark',
    }),
    'tokyo-night',
  );
  assert.equal(
    resolveEffectiveTerminalThemeId({
      themeMode: 'follow',
      darkTheme: 'tokyo-night',
      lightTheme: 'github-light',
      appTone: 'light',
    }),
    'github-light',
  );
  assert.equal(
    resolveEffectiveTerminalThemeId({
      themeMode: 'dark',
      darkTheme: 'dracula',
      lightTheme: 'github-light',
      appTone: 'light',
    }),
    'dracula',
  );
});

test('composeTerminalColors respects off/custom/auto contrast modes', () => {
  const base = { background: '#141414', foreground: '#eeeeee' };
  const off = composeTerminalColors({ theme: null, baseTheme: base, contrastMode: 'off', baseMinimumContrast: 4.5 });
  assert.equal(off.minimumContrastRatio, 1);
  const custom = composeTerminalColors({ theme: null, baseTheme: base, contrastMode: 'custom', contrastRatio: 7 });
  assert.equal(custom.minimumContrastRatio, 7);
});

test('normalizePreferences clamps and validates extended terminal settings', () => {
  const normalized = normalizePreferences({
    terminalThemeMode: 'dark',
    terminalDarkTheme: 'tokyo-night',
    terminalLightTheme: 'github-light',
    terminalGpuAcceleration: 'off',
    terminalContrastMode: 'custom',
    terminalContrastRatio: 7.5,
    terminalFontLigatures: false,
    terminalScrollSensitivity: 2.5,
    terminalFastScrollSensitivity: 8,
    terminalSmoothScrollDuration: 120,
    terminalScrollOnUserInput: false,
    terminalFocusFollowsMouse: true,
    terminalAllowOsc52Clipboard: false,
    terminalRightClickBehavior: 'paste',
    terminalMacOptionMode: 'left',
    terminalScrollback: 75_000,
    terminalWordSeparator: ' /:',
    terminalMaxSessions: 32,
  });
  assert.equal(normalized.terminalThemeMode, 'dark');
  assert.equal(normalized.terminalGpuAcceleration, 'off');
  assert.equal(normalized.terminalContrastMode, 'custom');
  assert.equal(normalized.terminalContrastRatio, 7.5);
  assert.equal(normalized.terminalFontLigatures, false);
  assert.equal(normalized.terminalScrollSensitivity, 2.5);
  assert.equal(normalized.terminalFastScrollSensitivity, 8);
  assert.equal(normalized.terminalSmoothScrollDuration, 120);
  assert.equal(normalized.terminalScrollOnUserInput, false);
  assert.equal(normalized.terminalFocusFollowsMouse, true);
  assert.equal(normalized.terminalAllowOsc52Clipboard, false);
  assert.equal(normalized.terminalRightClickBehavior, 'paste');
  assert.equal(normalized.terminalMacOptionMode, 'left');
  assert.equal(normalized.terminalScrollback, 75_000);
  assert.equal(normalized.terminalWordSeparator, ' /:');
  assert.equal(normalized.terminalMaxSessions, 32);

  // Out-of-range values clamp safely
  const clamped = normalizePreferences({
    terminalScrollSensitivity: 99,
    terminalFastScrollSensitivity: 0,
    terminalSmoothScrollDuration: 999,
    terminalMaxSessions: 500,
    terminalContrastRatio: 99,
  });
  assert.equal(clamped.terminalScrollSensitivity, 5);
  assert.equal(clamped.terminalFastScrollSensitivity, 1);
  assert.equal(clamped.terminalSmoothScrollDuration, 250);
  assert.equal(clamped.terminalMaxSessions, 64);
  assert.equal(clamped.terminalContrastRatio, 21);
  assert.equal(DEFAULT_PREFERENCES.terminalMaxSessions, 16);
});
