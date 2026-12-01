import { useEffect, useRef } from 'react';
import {
  Animated,
  Image,
  StyleSheet,
  Text,
  View,
  type ImageSourcePropType,
} from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Stop } from 'react-native-svg';
import type { AppTheme, ThemePackId } from './types';

export type ArtSlot = 'onboardingHero' | 'assistantAvatar' | 'emptyWorkspace';

const PACK_ASSETS: Partial<
  Record<ThemePackId, { hero: ImageSourcePropType; avatar: ImageSourcePropType; empty: ImageSourcePropType }>
> = {
  'paper-pop': {
    hero: require('../../assets/themes/paper-pop/hero.jpg'),
    avatar: require('../../assets/themes/paper-pop/avatar.jpg'),
    empty: require('../../assets/themes/paper-pop/empty.jpg'),
  },
  'aura-glass': {
    hero: require('../../assets/themes/aura-glass/hero.jpg'),
    avatar: require('../../assets/themes/aura-glass/avatar.jpg'),
    empty: require('../../assets/themes/aura-glass/empty.jpg'),
  },
  'bento-pulse': {
    hero: require('../../assets/themes/bento-pulse/hero.jpg'),
    avatar: require('../../assets/themes/bento-pulse/avatar.jpg'),
    empty: require('../../assets/themes/bento-pulse/empty.jpg'),
  },
  'emerald-night': {
    hero: require('../../assets/themes/emerald-night/hero.jpg'),
    avatar: require('../../assets/themes/emerald-night/avatar.jpg'),
    empty: require('../../assets/themes/emerald-night/empty.jpg'),
  },
};

export function getPackAvatarSource(packId: ThemePackId): ImageSourcePropType | null {
  return PACK_ASSETS[packId]?.avatar || null;
}

function StudioMinimalArt({ slot, size, theme }: { slot: ArtSlot; size: number; theme: AppTheme }) {
  if (slot === 'assistantAvatar') {
    const r = Math.round(size * 0.32);
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: r,
          backgroundColor: theme.primaryBtn,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          style={{
            color: theme.onPrimaryBtn,
            fontSize: Math.round(size * 0.54),
            fontWeight: '700',
          }}
        >
          π
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.minimalHero, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox="0 0 160 160">
        <Defs>
          <LinearGradient id="minGrad" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0%" stopColor={theme.accent} stopOpacity="0.22" />
            <Stop offset="100%" stopColor={theme.accent} stopOpacity="0.04" />
          </LinearGradient>
        </Defs>
        <Circle cx="80" cy="80" r="68" fill="url(#minGrad)" stroke={theme.borderStrong} strokeWidth="1.2" />
        <Circle cx="80" cy="80" r="46" fill={theme.chrome} stroke={theme.border} strokeWidth="1" />
      </Svg>
      <View style={styles.minimalCenter}>
        <Text style={[styles.minimalGlyph, { color: theme.text1, fontSize: Math.round(size * 0.28) }]}>π</Text>
      </View>
    </View>
  );
}

/**
 * Unified 6-slot artwork renderer across all ThemePacks.
 * Keeps dimensions and aspect ratios consistent so switching themes causes zero layout shift.
 */
export function ThemeArt({
  theme,
  slot,
  size,
  animated = false,
}: {
  theme: AppTheme;
  slot: ArtSlot;
  size?: number;
  animated?: boolean;
}) {
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!animated) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.07, duration: 900, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.96, duration: 900, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [animated, pulse]);

  const defaultSize = slot === 'onboardingHero' ? 188 : slot === 'emptyWorkspace' ? 176 : 32;
  const dim = size ?? defaultSize;
  const assets = PACK_ASSETS[theme.id];

  if (!assets) {
    return (
      <Animated.View style={{ transform: [{ scale: pulse }] }}>
        <StudioMinimalArt slot={slot} size={dim} theme={theme} />
      </Animated.View>
    );
  }

  const source =
    slot === 'assistantAvatar'
      ? assets.avatar
      : slot === 'emptyWorkspace'
        ? assets.empty
        : assets.hero;

  const isLandscape = slot === 'emptyWorkspace';
  const width = isLandscape ? Math.round(dim * 1.32) : dim;
  const height = dim;
  const radius = slot === 'assistantAvatar' ? Math.round(dim / 2) : Math.min(28, Math.round(dim * 0.2));
  const showOutline = slot === 'assistantAvatar' && theme.id === 'paper-pop';

  return (
    <Animated.View
      style={[
        styles.frame,
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: theme.artBg,
          borderWidth: showOutline ? 1.5 : 0,
          borderColor: showOutline ? theme.border : 'transparent',
          transform: [{ scale: pulse }],
        },
      ]}
    >
      <Image source={source} style={styles.img} resizeMode="cover" />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  img: {
    width: '100%',
    height: '100%',
  },
  minimalHero: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  minimalCenter: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  minimalGlyph: {
    fontWeight: '700',
  },
});
