export type ThemePackId =
  | 'studio-light'
  | 'studio-dark'
  | 'paper-pop'
  | 'aura-glass'
  | 'bento-pulse'
  | 'emerald-night';

export type ShadowKind = 'none' | 'soft' | 'brutal' | 'glow';

export type BackdropKind =
  | 'solid'
  | 'paper-warm'
  | 'aura-mesh'
  | 'bento-mist'
  | 'emerald-glow';

export interface AppTheme {
  // Identity
  id: ThemePackId;
  name: string;
  tagline: string;
  swatches: [string, string, string];

  // Base Palette
  isDark: boolean;
  canvas: string;
  chrome: string;
  elevated: string;
  subtle: string;
  border: string;
  borderStrong: string;
  divider: string;
  text1: string;
  text2: string;
  text3: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  onAccent: string;
  primaryBtn: string;
  onPrimaryBtn: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  add: string;
  del: string;
  codeBg: string;
  codeHeader: string;
  userBubble: string;
  userBubbleText: string;
  scrim: string;
  monoFont: string;

  // Hero / Approval / TabBar Accent Surfaces
  heroCardBg: string;
  heroCardText: string;
  heroCardSub: string;
  heroCardBorder: string;
  heroCardAccent: string;
  heroCardAccentText: string;
  approvalCardBg: string;
  approvalCardText: string;
  approvalCardBorder: string;
  tabBarBg: string;
  tabBarBorder: string;
  tabBarActiveBg: string;
  tabBarActiveText: string;
  tabBarInactiveText: string;

  // Surface & Geometry
  borderWidth: number;
  cardRadius: number;
  buttonRadius: number;
  shadowKind: ShadowKind;
  shadowColor: string;

  // Typography & Mood
  heroTitleWeight: '600' | '700' | '800';
  heroTitleItalic: boolean;

  // Artwork & Backdrop
  backdropKind: BackdropKind;
  artBg: string;
}
