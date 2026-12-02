import { useEffect, useRef } from 'react';
import {
  Animated,
  Image,
  StyleSheet,
  type ImageSourcePropType,
} from 'react-native';
import type { AppTheme, ThemePackId } from './types';

export type ArtSlot = 'onboardingHero' | 'assistantAvatar' | 'emptyWorkspace';

const PACK_ASSETS: Record<
  ThemePackId,
  { hero: ImageSourcePropType; avatar: ImageSourcePropType; empty: ImageSourcePropType }
> = {
  'studio-light': {
    hero: require('../../assets/themes/studio-light/hero.jpg'),
    avatar: require('../../assets/themes/studio-light/avatar.jpg'),
    empty: require('../../assets/themes/studio-light/hero.jpg'),
  },
  'studio-dark': {
    hero: require('../../assets/themes/studio-dark/hero.jpg'),
    avatar: require('../../assets/themes/studio-dark/avatar.jpg'),
    empty: require('../../assets/themes/studio-dark/hero.jpg'),
  },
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

/**
 * Unified artwork renderer across all ThemePacks.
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
        Animated.timing(pulse, { toValue: 1.05, duration: 950, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.97, duration: 950, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [animated, pulse]);

  const defaultSize = slot === 'onboardingHero' ? 192 : slot === 'emptyWorkspace' ? 168 : 32;
  const dim = size ?? defaultSize;
  const assets = PACK_ASSETS[theme.id] || PACK_ASSETS['studio-light'];

  const source =
    slot === 'assistantAvatar'
      ? assets.avatar
      : slot === 'emptyWorkspace'
        ? assets.empty
        : assets.hero;

  const isStudioMinimal = theme.id === 'studio-light' || theme.id === 'studio-dark';
  const isLandscape = slot === 'emptyWorkspace' && !isStudioMinimal;
  const width = isLandscape ? Math.round(dim * 1.32) : dim;
  const height = dim;
  const radius =
    slot === 'assistantAvatar'
      ? Math.round(dim * 0.34)
      : Math.min(34, Math.round(dim * 0.22));
  const showOutline =
    (slot === 'assistantAvatar' && theme.id === 'paper-pop') ||
    (slot === 'onboardingHero' && isStudioMinimal);

  return (
    <Animated.View
      style={[
        styles.frame,
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: theme.artBg,
          borderWidth: showOutline ? 1 : 0,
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
});
