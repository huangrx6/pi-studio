import { useEffect, useRef, useState } from 'react';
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
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Lock,
  Palette,
  QrCode,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { pairWithHost } from '../noise-client';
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

const FEATURES = [
  'Noise 端到端加密，中继服务器零明文',
  '密钥保存在系统 Keychain / Keystore',
  '实时查看思考过程、代码 Diff 与低风险审批',
];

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
  const [relayOrigin, setRelayOrigin] = useState(initialRelayOrigin);
  const [manualCode, setManualCode] = useState(initialManualCode);
  const [deviceName, setDeviceName] = useState('');
  const [manualOpen, setManualOpen] = useState(Boolean(initialManualCode));
  const [scannerOpen, setScannerOpen] = useState(false);
  const [progress, setProgress] = useState<PairingProgress | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const busy = progress !== null && progress.phase !== 'failed' && progress.phase !== 'accepted';
  const shadow = cardShadowStyle(theme);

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
      setError('请填写中继服务器地址（例如 https://relay.example.cn）');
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
        deviceName,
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
          <View style={[styles.e2eePill, { backgroundColor: theme.chrome, borderColor: theme.border, borderWidth: theme.borderWidth }]}>
            <Lock size={12} color={theme.accent} />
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
        >
          <View style={styles.heroCenter}>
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
                : '打开电脑端「手机配对」，扫一下二维码即刻掌控本机智能体'}
            </Text>

            <View style={styles.artWrap}>
              <ThemeArt
                theme={theme}
                slot="onboardingHero"
                size={186}
                animated={progress?.phase === 'awaiting_confirm'}
              />
            </View>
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
              <View style={styles.featureList}>
                {FEATURES.map((item) => (
                  <View key={item} style={styles.featureRow}>
                    <View style={[styles.checkCircle, { backgroundColor: theme.okSoft }]}>
                      <Check size={12} color={theme.ok} strokeWidth={2.8} />
                    </View>
                    <Text style={[styles.featureText, { color: theme.text2 }]}>{item}</Text>
                  </View>
                ))}
              </View>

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
                    opacity: busy || pressed ? 0.85 : 1,
                  },
                ]}
                disabled={busy}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setScannerOpen(true);
                }}
              >
                <QrCode size={18} color={theme.onPrimaryBtn} />
                <Text style={[styles.scanBtnText, { color: theme.onPrimaryBtn }]}>扫描桌面端二维码</Text>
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
                      placeholder="https://relay.example.cn"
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

                  <View style={styles.field}>
                    <Text style={[styles.label, { color: theme.text2 }]}>设备备注名称（可选）</Text>
                    <TextInput
                      style={[
                        styles.input,
                        { backgroundColor: theme.canvas, borderColor: theme.borderStrong, color: theme.text1 },
                      ]}
                      placeholder={Platform.OS === 'ios' ? '例如：我的 iPhone' : '例如：我的 Android'}
                      placeholderTextColor={theme.text3}
                      value={deviceName}
                      onChangeText={setDeviceName}
                      maxLength={32}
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
    paddingHorizontal: 16,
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
  scroll: { paddingHorizontal: 20, paddingTop: 14 },
  heroCenter: { alignItems: 'center' },
  title: { fontSize: 25, letterSpacing: -0.5, textAlign: 'center', marginBottom: 8 },
  subtitle: { fontSize: 14, lineHeight: 21, textAlign: 'center', maxWidth: 300 },
  artWrap: { marginVertical: 22 },
  bottomStack: { gap: 14 },
  featureList: { gap: 10, paddingHorizontal: 8, marginBottom: 6 },
  featureRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkCircle: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  featureText: { fontSize: 13.5, flex: 1 },
  scanBtn: {
    height: 52,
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
