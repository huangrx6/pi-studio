import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Camera, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { extractQrPairingPayload } from '../noise-client';
import type { AppTheme } from '../theme';

interface QrScannerModalProps {
  visible: boolean;
  theme: AppTheme;
  onScanned: (payload: { relayOrigin: string; manualCode: string }) => void;
  onClose: () => void;
}

export function QrScannerModal({ visible, theme, onScanned, onClose }: QrScannerModalProps) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanError, setScanError] = useState('');
  const [locked, setLocked] = useState(false);

  function handleBarcode({ data }: { data: string }) {
    if (locked || !data) return;
    const payload = extractQrPairingPayload(data);
    if (!payload) {
      setScanError('未识别到 Pi Studio 配对二维码，请对准桌面端配对码');
      return;
    }
    setLocked(true);
    setScanError('');
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onScanned(payload);
    setTimeout(() => setLocked(false), 1200);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.container, { backgroundColor: '#0A0A0C' }]}>
        {permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={locked ? undefined : handleBarcode}
          />
        ) : (
          <View style={styles.permissionCenter}>
            <View style={[styles.permIcon, { backgroundColor: theme.accentSoft }]}>
              <Camera size={28} color={theme.accent} />
            </View>
            <Text style={styles.permTitle}>需要相机权限</Text>
            <Text style={styles.permDesc}>
              用于扫描桌面端 Pi Studio 显示的配对二维码，仅在本地解析配对密钥。
            </Text>
            <Pressable
              style={[styles.permBtn, { backgroundColor: theme.accent }]}
              onPress={() => void requestPermission()}
            >
              <Text style={styles.permBtnText}>允许使用相机</Text>
            </Pressable>
          </View>
        )}

        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <Pressable style={styles.closeBtn} onPress={onClose} hitSlop={10}>
            <X size={20} color="#FFFFFF" />
          </Pressable>
          <Text style={styles.headerTitle}>扫描桌面配对二维码</Text>
          <View style={styles.spacer} />
        </View>

        {permission?.granted && (
          <View style={styles.reticleOverlay} pointerEvents="none">
            <View style={styles.reticle}>
              <View style={[styles.corner, styles.tl]} />
              <View style={[styles.corner, styles.tr]} />
              <View style={[styles.corner, styles.bl]} />
              <View style={[styles.corner, styles.br]} />
            </View>
            <Text style={styles.hint}>
              {scanError || '将电脑端「能力中心 → 扫码配对」生成的二维码置于框内'}
            </Text>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  spacer: { width: 36 },
  reticleOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  reticle: {
    width: 244,
    height: 244,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.03)',
  },
  corner: {
    position: 'absolute',
    width: 28,
    height: 28,
    borderColor: '#FFFFFF',
  },
  tl: { top: 0, left: 0, borderTopWidth: 3.5, borderLeftWidth: 3.5, borderTopLeftRadius: 16 },
  tr: { top: 0, right: 0, borderTopWidth: 3.5, borderRightWidth: 3.5, borderTopRightRadius: 16 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 3.5, borderLeftWidth: 3.5, borderBottomLeftRadius: 16 },
  br: { bottom: 0, right: 0, borderBottomWidth: 3.5, borderRightWidth: 3.5, borderBottomRightRadius: 16 },
  hint: {
    marginTop: 22,
    color: 'rgba(255,255,255,0.9)',
    fontSize: 13.5,
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  permissionCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  permIcon: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  permTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '600' },
  permDesc: { color: 'rgba(255,255,255,0.72)', fontSize: 14, textAlign: 'center', lineHeight: 21 },
  permBtn: {
    marginTop: 8,
    paddingHorizontal: 24,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  permBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
});
