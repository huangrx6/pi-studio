import { StyleSheet, View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import type { AppTheme } from './types';

/**
 * Full-screen resolution-independent SVG ambient backdrop layer.
 * Zero bitmap overhead; gives each ThemePack an unmistakable atmosphere.
 */
export function ThemeBackdrop({ theme }: { theme: AppTheme }) {
  if (theme.backdropKind === 'solid' || theme.backdropKind === 'paper-warm') {
    return null;
  }

  if (theme.backdropKind === 'aura-mesh') {
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 400 840">
          <Defs>
            <RadialGradient id="aura1" cx="22%" cy="14%" r="55%">
              <Stop offset="0%" stopColor="#99F6E4" stopOpacity="0.45" />
              <Stop offset="100%" stopColor="#99F6E4" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="aura2" cx="84%" cy="22%" r="58%">
              <Stop offset="0%" stopColor="#C4B5FD" stopOpacity="0.48" />
              <Stop offset="100%" stopColor="#C4B5FD" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="aura3" cx="50%" cy="62%" r="60%">
              <Stop offset="0%" stopColor="#FBCFE8" stopOpacity="0.32" />
              <Stop offset="100%" stopColor="#FBCFE8" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="aura4" cx="15%" cy="88%" r="50%">
              <Stop offset="0%" stopColor="#BAE6FD" stopOpacity="0.34" />
              <Stop offset="100%" stopColor="#BAE6FD" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="400" height="840" fill="url(#aura1)" />
          <Rect x="0" y="0" width="400" height="840" fill="url(#aura2)" />
          <Rect x="0" y="0" width="400" height="840" fill="url(#aura3)" />
          <Rect x="0" y="0" width="400" height="840" fill="url(#aura4)" />
        </Svg>
      </View>
    );
  }

  if (theme.backdropKind === 'bento-mist') {
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 400 840">
          <Defs>
            <RadialGradient id="bentoMint" cx="10%" cy="8%" r="48%">
              <Stop offset="0%" stopColor="#A8E6CF" stopOpacity="0.34" />
              <Stop offset="100%" stopColor="#A8E6CF" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="bentoLav" cx="92%" cy="86%" r="52%">
              <Stop offset="0%" stopColor="#D9D2F8" stopOpacity="0.42" />
              <Stop offset="100%" stopColor="#D9D2F8" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="400" height="840" fill="url(#bentoMint)" />
          <Rect x="0" y="0" width="400" height="840" fill="url(#bentoLav)" />
        </Svg>
      </View>
    );
  }

  if (theme.backdropKind === 'emerald-glow') {
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 400 840">
          <Defs>
            <RadialGradient id="emTop" cx="50%" cy="12%" r="60%">
              <Stop offset="0%" stopColor="#15803D" stopOpacity="0.42" />
              <Stop offset="60%" stopColor="#14532D" stopOpacity="0.16" />
              <Stop offset="100%" stopColor="#09130D" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="emBottom" cx="80%" cy="88%" r="55%">
              <Stop offset="0%" stopColor="#22C55E" stopOpacity="0.16" />
              <Stop offset="100%" stopColor="#09130D" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="400" height="840" fill="url(#emTop)" />
          <Rect x="0" y="0" width="400" height="840" fill="url(#emBottom)" />
        </Svg>
      </View>
    );
  }

  return null;
}
