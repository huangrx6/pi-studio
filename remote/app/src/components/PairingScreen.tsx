import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  KeyRound,
  Lock,
  Palette,
  Pencil,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { detectDefaultDeviceName, pairWithHost } from '../noise-client';
import type { NativeRemoteStorage } from '../storage';
import {
  cardShadowStyle,
  ThemeArt,
  ThemeBackdrop,
  type AppTheme,
} from '../theme';
import type { PairedHostRecord, PairingProgress } from '../types';
import { QrScannerModal } from './QrScannerModal';

interface PairingScreenProps {
  theme: AppTheme;
  storage: NativeRemoteStorage;
  initialRelayOrigin?: string;
  initialManualCode?: string;
  hasExistingHosts: boolean;
  onPaired: (host: PairedHostRecord) => void;
  onOpenThemeGallery: () => void;
  onCancel?: () => void;
}

const CAPABILITIES = [
  { icon: Lock, label: 'Noise 零明文' },
  { icon: KeyRound, label: 'Keychain 托管' },
  { icon: Sparkles, label: '实时流式协作' },
] as const;

export function PairingScreen({
  theme,
  storage,
  initialRelayOrigin = '',
  initialManualCode = '',
  hasExistingHosts,
  onPaired,
  onOpenThemeGallery,
  onCancel,
}: PairingScreenProps) {
  const insets = useSafeAreaInsets();
  const detectedName = useMemo(() => detectDefaultDeviceName(), []);
  const [relayOrigin, setRelayOrigin] = useState(initialRelayOrigin);
  const [manualCode, setManualCode] = useState(initialManualCode);
  const [deviceName, setDeviceName] = useState(detectedName);
  const [editingName, setEditingName] = useState(false);
  const [manualOpen, setManualOpen] = useState(Boolean(initialManualCode));
  const [scannerOpen, setScannerOpen] = useState(false);
  const [progress, setProgress] = useState<PairingProgress | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const nameInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  const busy = progress !== null && progress.phase !== 'failed' && progress.phase !== 'accepted';
  const shadow = useMemo(() => cardShadowStyle(theme), [theme]);
  const effectiveDeviceName = deviceName.trim() || detectedName;

  useEffect(() => {
    if (initialRelayOrigin) setRelayOrigin(initialRelayOrigin);
    if (initialManualCode) {
      setManualCode(initialManualCode);
      setManualOpen(true);
    }
  }, [initialRelayOrigin, initialManualCode]);

  async function startPairing(targetRelay: string, targetCode: string) {
    setError('');
    const origin = targetRelay.trim();
    const code = targetCode.trim();
    if (!origin) {
      setError('请填写中继服务器地址（例如 http://IP:8787 或 https://relay.example.cn）');
      return;
    }
    if (!code) {
      setError('请输入桌面端显示的 27 位配对码或直接扫码');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const record = await pairWithHost({
        relayOrigin: origin,
        manualCode: code,
        deviceName: effectiveDeviceName,
        storage,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setManualCode('');
      onPaired(record);
    } catch (err) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(err instanceof Error ? err.message : '配对失败');
    } finally {
      abortRef.current = null;
    }
  }

  function handleAbort() {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress(null);
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.canvas }]}>
      <ThemeBackdrop theme={theme} />

      <View style={[styles.topbar, { paddingTop: insets.top + 8 }]}>
        {hasExistingHosts && onCancel && !busy ? (
          <Pressable
            style={[
              styles.iconBtn,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.border,
                borderWidth: theme.borderWidth,
              },
            ]}
            onPress={onCancel}
            hitSlop={8}
          >
            <ChevronLeft size={20} color={theme.text1} />
          </Pressable>
        ) : (
          <View
            style={[
              styles.e2eePill,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.border,
                borderWidth: theme.borderWidth,
              },
            ]}
          >
            <ShieldCheck size={13} color={theme.accent} />
            <Text style={[styles.e2eeText, { color: theme.text1 }]}>Noise E2EE</Text>
          </View>
        )}

        <Pressable
          style={[
            styles.themeBtn,
            {
              backgroundColor: theme.chrome,
              borderColor: theme.border,
              borderWidth: theme.borderWidth,
            },
          ]}
          onPress={() => {
            void Haptics.selectionAsync();
            onOpenThemeGallery();
          }}
        >
          <Palette size={14} color={theme.accent} />
          <Text style={[styles.themeBtnText, { color: theme.text1 }]}>{theme.name}</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 36 }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Sculpted 3D Hero Stage */}
          <View style={styles.heroCenter}>
            <View
              style={[
                styles.heroStageRing,
                shadow,
                {
                  backgroundColor: theme.chrome,
                  borderColor: theme.border,
                  borderWidth: theme.borderWidth,
                },
              ]}
            >
              <ThemeArt
                theme={theme}
                slot="onboardingHero"
                size={180}
                animated={progress?.phase === 'awaiting_confirm'}
              />
            </View>

            <Text
              style={[
                styles.title,
                {
                  color: theme.text1,
                  fontWeight: theme.heroTitleWeight,
                  fontStyle: theme.heroTitleItalic ? 'italic' : 'normal',
                },
              ]}
            >
              {progress?.phase === 'awaiting_confirm' ? '在桌面端确认配对' : '连接你的 Pi Studio'}
            </Text>
            <Text style={[styles.subtitle, { color: theme.text2 }]}>
              {progress?.phase === 'awaiting_confirm'
                ? '核对下方 6 组安全指纹一致后，在电脑弹窗点击「允许配对」'
                : '在电脑端打开「能力中心 → 扫码配对」，点击「生成配对码」后扫码连接'}
            </Text>

            {progress?.phase !== 'awaiting_confirm' && (
              <View style={styles.capRow}>
                {CAPABILITIES.map(({ icon: Icon, label }) => (
                  <View
                    key={label}
                    style={[
                      styles.capChip,
                      {
                        backgroundColor: theme.chrome,
                        borderColor: theme.border,
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Icon size={12} color={theme.accent} />
                    <Text style={[styles.capChipText, { color: theme.text2 }]}>{label}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>

          {progress?.phase === 'awaiting_confirm' ? (
            <View
              style={[
                styles.card,
                shadow,
                {
                  backgroundColor: theme.chrome,
                  borderColor: theme.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.cardRadius,
                },
              ]}
            >
              <View style={[styles.fpBox, { backgroundColor: theme.canvas, borderColor: theme.border }]}>
                <View style={styles.fpRow}>
                  <Text style={[styles.fpLabel, { color: theme.text3 }]}>桌面主机指纹</Text>
                  <Text selectable style={[styles.fpCode, { color: theme.text1, fontFamily: theme.monoFont }]}>
                    {progress.hostFingerprint}
                  </Text>
                </View>
                <View style={[styles.fpDivider, { backgroundColor: theme.divider }]} />
                <View style={styles.fpRow}>
                  <Text style={[styles.fpLabel, { color: theme.text3 }]}>当前设备指纹</Text>
                  <Text selectable style={[styles.fpCode, { color: theme.text1, fontFamily: theme.monoFont }]}>
                    {progress.deviceFingerprint}
                  </Text>
                </View>
              </View>

              <View style={styles.waitingHint}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.waitingText, { color: theme.text2 }]}>等待桌面端点击允许…</Text>
              </View>

              <Pressable
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.subtle,
                    borderColor: theme.border,
                    borderRadius: theme.buttonRadius,
                  },
                ]}
                onPress={handleAbort}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.text1 }]}>取消本次配对</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.bottomStack}>
              {/* Device identity preview & quick inline rename */}
              <Pressable
                style={[
                  styles.deviceIdentityCard,
                  {
                    backgroundColor: theme.chrome,
                    borderColor: editingName ? theme.accentBorder : theme.border,
                    borderWidth: theme.borderWidth,
                    borderRadius: Math.min(18, theme.cardRadius),
                  },
                ]}
                onPress={() => {
                  if (busy) return;
                  setEditingName(true);
                  requestAnimationFrame(() => nameInputRef.current?.focus());
                }}
              >
                <View style={[styles.deviceIconBadge, { backgroundColor: theme.accentSoft }]}>
                  <Smartphone size={15} color={theme.accent} />
                </View>
                <View style={styles.deviceIdentityCopy}>
                  <Text style={[styles.deviceIdentityLabel, { color: theme.text3 }]}>
                    桌面端显示的本机名称
                  </Text>
                  {editingName ? (
                    <TextInput
                      ref={nameInputRef}
                      style={[styles.deviceNameInput, { color: theme.text1 }]}
                      value={deviceName}
                      onChangeText={setDeviceName}
                      onBlur={() => setEditingName(false)}
                      onSubmitEditing={() => setEditingName(false)}
                      placeholder={detectedName}
                      placeholderTextColor={theme.text3}
                      maxLength={32}
                      returnKeyType="done"
                      editable={!busy}
                    />
                  ) : (
                    <Text numberOfLines={1} style={[styles.deviceIdentityValue, { color: theme.text1 }]}>
                      {effectiveDeviceName}
                    </Text>
                  )}
                </View>
                <View style={styles.editHint}>
                  <Pencil size={13} color={theme.text3} />
                  <Text style={[styles.editHintText, { color: theme.text3 }]}>
                    {editingName ? '完成' : '修改'}
                  </Text>
                </View>
              </Pressable>

              {error ? (
                <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
                  <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
                </View>
              ) : null}

              <Pressable
                style={({ pressed }) => [
                  styles.scanBtn,
                  shadow,
                  {
                    backgroundColor: theme.primaryBtn,
                    borderColor: theme.border,
                    borderWidth: theme.id === 'paper-pop' ? theme.borderWidth : 0,
                    borderRadius: theme.buttonRadius,
                    opacity: busy || pressed ? 0.86 : 1,
                  },
                ]}
                disabled={busy}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setEditingName(false);
                  setScannerOpen(true);
                }}
              >
                {busy ? (
                  <>
                    <ActivityIndicator size="small" color={theme.onPrimaryBtn} />
                    <Text style={[styles.scanBtnText, { color: theme.onPrimaryBtn }]}>正在建立加密通道…</Text>
                  </>
                ) : (
                  <>
                    <QrCode size={18} color={theme.onPrimaryBtn} />
                    <Text style={[styles.scanBtnText, { color: theme.onPrimaryBtn }]}>扫描桌面端二维码</Text>
                  </>
                )}
              </Pressable>

              <Pressable
                style={styles.manualToggle}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setManualOpen((v) => !v);
                }}
              >
                <Text style={[styles.manualToggleText, { color: theme.text3 }]}>或手动输入 27 位配对码</Text>
                {manualOpen ? <ChevronUp size={15} color={theme.text3} /> : <ChevronDown size={15} color={theme.text3} />}
              </Pressable>

              {manualOpen && (
                <View
                  style={[
                    styles.card,
                    shadow,
                    {
                      backgroundColor: theme.chrome,
                      borderColor: theme.border,
                      borderWidth: theme.borderWidth,
                      borderRadius: theme.cardRadius,
                    },
                  ]}
                >
                  <View style={styles.field}>
                    <Text style={[styles.label, { color: theme.text2 }]}>中继服务器地址</Text>
                    <TextInput
                      style={[
                        styles.input,
                        { backgroundColor: theme.canvas, borderColor: theme.borderStrong, color: theme.text1 },
                      ]}
                      placeholder="http://公网IP:8787 或 https://relay.example.cn"
                      placeholderTextColor={theme.text3}
                      value={relayOrigin}
                      onChangeText={setRelayOrigin}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      editable={!busy}
                    />
                  </View>

                  <View style={styles.field}>
                    <Text style={[styles.label, { color: theme.text2 }]}>27 位一次性配对码</Text>
                    <TextInput
                      style={[
                        styles.input,
                        {
                          backgroundColor: theme.canvas,
                          borderColor: theme.borderStrong,
                          color: theme.text1,
                          fontFamily: theme.monoFont,
                        },
                      ]}
                      placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XX"
                      placeholderTextColor={theme.text3}
                      value={manualCode}
                      onChangeText={setManualCode}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      editable={!busy}
                    />
                  </View>

                  {busy ? (
                    <Pressable
                      style={[
                        styles.secondaryBtn,
                        { backgroundColor: theme.subtle, borderColor: theme.border, borderRadius: theme.buttonRadius },
                      ]}
                      onPress={handleAbort}
                    >
                      <ActivityIndicator size="small" color={theme.text2} />
                      <Text style={[styles.secondaryBtnText, { color: theme.text1 }]}>正在加密握手… 点击取消</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      style={[
                        styles.secondaryBtn,
                        {
                          backgroundColor: theme.accentSoft,
                          borderColor: theme.accentBorder,
                          borderRadius: theme.buttonRadius,
                        },
                      ]}
                      onPress={() => void startPairing(relayOrigin, manualCode)}
                    >
                      <Text style={[styles.secondaryBtnText, { color: theme.accent }]}>使用配对码连接</Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <QrScannerModal
        visible={scannerOpen}
        theme={theme}
        onClose={() => setScannerOpen(false)}
        onScanned={({ relayOrigin: scannedRelay, manualCode: scannedCode }) => {
          setScannerOpen(false);
          setRelayOrigin(scannedRelay);
          setManualCode(scannedCode);
          void startPairing(scannedRelay, scannedCode);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  iconBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  e2eePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  e2eeText: { fontSize: 12, fontWeight: '600' },
  themeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 999,
  },
  themeBtnText: { fontSize: 12.5, fontWeight: '600' },
  scroll: { paddingHorizontal: 20, paddingTop: 18 },
  heroCenter: { alignItems: 'center', marginBottom: 24 },
  heroStageRing: {
    padding: 10,
    borderRadius: 44,
    marginBottom: 22,
  },
  title: { fontSize: 26, letterSpacing: -0.6, textAlign: 'center', marginBottom: 8 },
  subtitle: { fontSize: 14, lineHeight: 21, textAlign: 'center', maxWidth: 300 },
  capRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 18,
  },
  capChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  capChipText: { fontSize: 12, fontWeight: '500' },
  bottomStack: { gap: 13 },
  deviceIdentityCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  deviceIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deviceIdentityCopy: { flex: 1, minWidth: 0, gap: 1 },
  deviceIdentityLabel: { fontSize: 11.5, fontWeight: '500' },
  deviceIdentityValue: { fontSize: 14.5, fontWeight: '600' },
  deviceNameInput: {
    fontSize: 14.5,
    fontWeight: '600',
    paddingVertical: 0,
    margin: 0,
  },
  editHint: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  editHintText: { fontSize: 12, fontWeight: '500' },
  scanBtn: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  scanBtnText: { fontSize: 16, fontWeight: '700' },
  manualToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  manualToggleText: { fontSize: 13, fontWeight: '500' },
  card: { padding: 18, gap: 14 },
  field: { gap: 6 },
  label: { fontSize: 12.5, fontWeight: '600' },
  input: { height: 44, borderRadius: 11, borderWidth: 1, paddingHorizontal: 12, fontSize: 14.5 },
  errorBox: { borderRadius: 12, paddingHorizontal: 13, paddingVertical: 10 },
  errorText: { fontSize: 13, lineHeight: 19 },
  fpBox: { borderRadius: 14, borderWidth: 1, padding: 14 },
  fpRow: { alignItems: 'center', gap: 4 },
  fpLabel: { fontSize: 12 },
  fpCode: { fontSize: 14.5, fontWeight: '600', letterSpacing: 0.6 },
  fpDivider: { height: 1, marginVertical: 12 },
  waitingHint: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  waitingText: { fontSize: 13.5 },
  secondaryBtn: {
    height: 46,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryBtnText: { fontSize: 14.5, fontWeight: '600' },
});
