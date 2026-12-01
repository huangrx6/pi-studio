import { useEffect } from 'react';
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Check, Palette, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getPackAvatarSource,
  THEME_PACK_CATALOG,
  type AppTheme,
  type ThemePackId,
} from '../theme';

interface ThemeGallerySheetProps {
  visible: boolean;
  theme: AppTheme;
  activePackId: ThemePackId;
  onSelectPack: (packId: ThemePackId) => void;
  onClose: () => void;
}

export function ThemeGallerySheet({
  visible,
  theme,
  activePackId,
  onSelectPack,
  onClose,
}: ThemeGallerySheetProps) {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  if (!visible) return null;

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim }]}
        onPress={onClose}
      />
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.canvas,
            borderTopColor: theme.border,
            paddingBottom: Math.max(insets.bottom, 16) + 6,
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />

        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Palette size={18} color={theme.accent} />
            <Text style={[styles.title, { color: theme.text1 }]}>主题风格</Text>
          </View>
          <Pressable style={styles.closeBtn} onPress={onClose} hitSlop={10}>
            <View pointerEvents="none">
              <X size={20} color={theme.text2} />
            </View>
          </Pressable>
        </View>

        <Text style={[styles.subtitle, { color: theme.text3 }]}>
          同一套布局骨架，一键切换配色、材质与插画风格
        </Text>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          bounces
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.grid}>
            {THEME_PACK_CATALOG.map((pack) => {
              const selected = pack.id === activePackId;
              const avatarSrc = getPackAvatarSource(pack.id);
              return (
                <Pressable
                  key={pack.id}
                  style={({ pressed }) => [
                    styles.card,
                    {
                      backgroundColor: pack.previewBg,
                      borderColor: selected ? theme.accent : pack.previewBorder,
                      borderWidth: selected ? 2.2 : pack.id === 'paper-pop' ? 1.5 : 1,
                      opacity: pressed ? 0.88 : 1,
                    },
                  ]}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    onSelectPack(pack.id);
                  }}
                >
                  <View style={styles.previewTop} pointerEvents="none">
                    {avatarSrc ? (
                      <Image
                        source={avatarSrc}
                        style={[
                          styles.miniAvatar,
                          { borderColor: pack.previewBorder },
                        ]}
                      />
                    ) : (
                      <View
                        style={[
                          styles.miniAvatarFallback,
                          { backgroundColor: pack.previewText },
                        ]}
                      >
                        <Text style={[styles.miniGlyph, { color: pack.previewBg }]}>π</Text>
                      </View>
                    )}

                    {selected ? (
                      <View style={[styles.checkBadge, { backgroundColor: theme.accent }]}>
                        <Check size={12} color="#FFFFFF" strokeWidth={2.8} />
                      </View>
                    ) : null}
                  </View>

                  <View
                    pointerEvents="none"
                    style={[
                      styles.miniStrip,
                      {
                        backgroundColor: pack.previewCard,
                        borderColor: pack.previewBorder,
                      },
                    ]}
                  >
                    <View style={[styles.miniDot, { backgroundColor: pack.previewAccent }]} />
                    <View style={[styles.miniLine, { backgroundColor: pack.previewText, opacity: 0.24 }]} />
                  </View>

                  <Text numberOfLines={1} style={[styles.packName, { color: pack.previewText }]}>
                    {pack.name}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[styles.packTag, { color: pack.previewText, opacity: 0.65 }]}
                  >
                    {pack.tagline}
                  </Text>

                  <View style={styles.swatchRow} pointerEvents="none">
                    {pack.swatches.map((color, idx) => (
                      <View
                        key={`${pack.id}-${idx}`}
                        style={[
                          styles.swatch,
                          { backgroundColor: color, borderColor: pack.previewBorder },
                        ]}
                      />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1000,
    elevation: 40,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
    maxHeight: '86%',
  },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 10 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 17.5, fontWeight: '700' },
  closeBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  subtitle: { fontSize: 12.5, marginTop: 4, marginBottom: 14 },
  scroll: { maxHeight: 520 },
  scrollContent: { paddingBottom: 12 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingBottom: 12,
  },
  card: {
    width: '48.2%',
    borderRadius: 18,
    padding: 12,
    gap: 8,
  },
  previewTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  miniAvatar: { width: 38, height: 38, borderRadius: 19, borderWidth: 1 },
  miniAvatarFallback: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniGlyph: { fontSize: 19, fontWeight: '700' },
  checkBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniStrip: {
    height: 24,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 6,
  },
  miniDot: { width: 8, height: 8, borderRadius: 4 },
  miniLine: { height: 5, borderRadius: 3, flex: 1 },
  packName: { fontSize: 15, fontWeight: '700', marginTop: 2 },
  packTag: { fontSize: 11.5 },
  swatchRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  swatch: { width: 14, height: 14, borderRadius: 7, borderWidth: 1 },
});
