// Executed in the document head, before the launch artwork can paint.
(() => {
  let preferences;
  try {
    preferences = JSON.parse(localStorage.getItem('pi-studio:preferences'));
  } catch {
    // Blocked storage and invalid JSON use the same defaults as the main window.
  }
  const theme = preferences?.theme;
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.palette = ['ocean', 'teal', 'jade', 'gold', 'amber', 'rose', 'berry', 'slate'].includes(preferences?.palette)
    ? preferences.palette : 'ocean';
  root.dataset.visualStyle = preferences?.visualStyle === 'pop3d' ? 'pop3d' : 'sculpture';
  root.dataset.canvasStyle = preferences?.canvasStyle === 'minimal' ? 'minimal' : 'sketch';
  root.dataset.reducedMotion = preferences?.reducedMotion === true ? 'true' : 'false';
  const radiusPresets = {
    square: { tag: 0, control: 0, card: 0, panel: 0, round: 0 },
    compact: { tag: 2, control: 4, card: 6, panel: 8, round: 999 },
    standard: { tag: 3, control: 6, card: 10, panel: 12, round: 999 },
    soft: { tag: 4, control: 8, card: 12, panel: 16, round: 999 },
    rounded: { tag: 5, control: 10, card: 16, panel: 20, round: 999 },
  };
  const radii = radiusPresets[preferences?.radiusStyle] || radiusPresets.standard;
  if (root.style) {
    for (const [role, value] of Object.entries(radii)) {
      root.style.setProperty(`--radius-${role}`, `${value}px`);
    }
  }
  const typography = preferences?.typography;
  if (typography && typeof typography === 'object') {
    const specs = [
      ['body', '--text-body', 12, 18, 14],
      ['code', '--text-code', 11, 16, 12],
      ['description', '--text-description', 11, 13, 11],
    ];
    for (const [key, cssVar, min, max, fallback] of specs) {
      const value = typography[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        const clamped = Math.min(max, Math.max(min, Math.round(value)));
        if (clamped !== fallback) root.style.setProperty(cssVar, `${clamped}px`);
      }
    }
  }
  const fontSize = preferences?.fontSize;
  if (typeof fontSize === 'number' && Number.isFinite(fontSize)) {
    const clamped = Math.min(20, Math.max(10, Math.round(fontSize)));
    root.style.setProperty('--chat-font-size', `${clamped}px`);
  }
})();
