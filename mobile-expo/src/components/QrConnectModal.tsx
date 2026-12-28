import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import type { ThemePalette } from '../theme';
import type { LanguageCode, NetworkInterfaceInfo } from '../types';
import { tr } from '../i18n';
import { buildPairUrl, parseDropBeamQr } from '../utils';
import { QrCodeView } from './QrCodeView';

export type QrModalMode = 'show' | 'scan';

interface Props {
  visible: boolean;
  initialMode: QrModalMode;
  theme: ThemePalette;
  lang: LanguageCode;
  primaryUrl: string;
  room: string;
  interfaces: NetworkInterfaceInfo[];
  onPair: (result: { serverUrl: string; room?: string }) => void;
  onClose: () => void;
}

export function QrConnectModal({
  visible,
  initialMode,
  theme,
  lang,
  primaryUrl,
  room,
  interfaces,
  onPair,
  onClose,
}: Props) {
  const [mode, setMode] = useState<QrModalMode>(initialMode);
  const [selectedUrl, setSelectedUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [scanError, setScanError] = useState('');
  const scanLockRef = useRef(false);

  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (visible) {
      setMode(initialMode);
      setScanError('');
      setManualInput('');
      scanLockRef.current = false;
    }
  }, [visible, initialMode]);

  useEffect(() => {
    if (visible && mode === 'scan' && permission && !permission.granted && permission.canAskAgain) {
      requestPermission().catch(() => {});
    }
  }, [visible, mode, permission, requestPermission]);

  const baseActiveUrl =
    selectedUrl && interfaces.some((i) => i.url === selectedUrl)
      ? selectedUrl
      : primaryUrl || interfaces[0]?.url || 'http://127.0.0.1:3456';

  const qrPayload = buildPairUrl(baseActiveUrl, room) || baseActiveUrl;

  const handleCopy = async () => {
    await Clipboard.setStringAsync(qrPayload);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleRawPairString = (raw: string) => {
    if (scanLockRef.current) return;
    const parsed = parseDropBeamQr(raw);
    if (!parsed) {
      setScanError(tr(lang, 'invalidQr'));
      scanLockRef.current = true;
      setTimeout(() => {
        scanLockRef.current = false;
        setScanError('');
      }, 1800);
      return;
    }
    scanLockRef.current = true;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onPair(parsed);
    onClose();
  };

  const handlePasteConnect = async () => {
    const clip = (await Clipboard.getStringAsync()).trim();
    if (clip) {
      setManualInput(clip);
      const parsed = parseDropBeamQr(clip);
      if (parsed) {
        handleRawPairString(clip);
      } else {
        setScanError(tr(lang, 'invalidQr'));
      }
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top', 'bottom', 'left', 'right']}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
              {tr(lang, 'qrTitle')}
            </Text>
            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: theme.surfaceMuted }]}
            >
              <Ionicons name="close" size={20} color={theme.ink} />
            </Pressable>
          </View>

          {/* Show QR | Scan QR Mode Switcher */}
          <View style={styles.switchWrap}>
            <View style={[styles.segmented, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
              <Pressable
                onPress={() => {
                  setScanError('');
                  scanLockRef.current = false;
                  setMode('show');
                }}
                style={[styles.segBtn, mode === 'show' ? { backgroundColor: theme.surface } : null]}
              >
                <Ionicons
                  name="qr-code-outline"
                  size={16}
                  color={mode === 'show' ? theme.accent : theme.inkMuted}
                />
                <Text style={[styles.segText, { color: mode === 'show' ? theme.ink : theme.inkMuted }]}>
                  {tr(lang, 'showQr')}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setScanError('');
                  scanLockRef.current = false;
                  setMode('scan');
                }}
                style={[styles.segBtn, mode === 'scan' ? { backgroundColor: theme.surface } : null]}
              >
                <Ionicons
                  name="scan-outline"
                  size={16}
                  color={mode === 'scan' ? theme.accent : theme.inkMuted}
                />
                <Text style={[styles.segText, { color: mode === 'scan' ? theme.ink : theme.inkMuted }]}>
                  {tr(lang, 'scanQr')}
                </Text>
              </Pressable>
            </View>
          </View>

          {mode === 'show' ? (
            <ScrollView contentContainerStyle={styles.body}>
              <View style={styles.qrCenter}>
                <QrCodeView value={qrPayload} size={204} />
              </View>

              <View style={[styles.urlCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.label, { color: theme.inkSubtle }]}>{tr(lang, 'joinAddress')}</Text>
                <Text selectable style={[styles.urlText, { color: theme.ink }]}>
                  {qrPayload}
                </Text>
                <Pressable
                  onPress={handleCopy}
                  style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
                >
                  <Ionicons
                    name={copied ? 'checkmark' : 'copy-outline'}
                    size={16}
                    color={theme.accentInk}
                  />
                  <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
                    {copied ? tr(lang, 'copied') : tr(lang, 'copyUrl')}
                  </Text>
                </Pressable>
              </View>

              {interfaces.length > 1 ? (
                <View style={styles.ifaceList}>
                  {interfaces.map((iface) => {
                    const isSel = iface.url === baseActiveUrl;
                    return (
                      <Pressable
                        key={`${iface.name}-${iface.address}`}
                        onPress={() => setSelectedUrl(iface.url)}
                        style={[
                          styles.ifaceChip,
                          {
                            backgroundColor: isSel ? theme.accentSoft : theme.surface,
                            borderColor: isSel ? theme.accent : theme.border,
                          },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.ifaceText,
                            { color: isSel ? theme.accent : theme.ink },
                          ]}
                        >
                          {iface.label} ({iface.name}) • {iface.address}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              <Text style={[styles.hint, { color: theme.inkMuted }]}>{tr(lang, 'qrHint')}</Text>
            </ScrollView>
          ) : (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              {permission?.granted ? (
                <View style={[styles.cameraFrame, { borderColor: theme.borderStrong }]}>
                  <CameraView
                    style={styles.camera}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={({ data }) => handleRawPairString(data)}
                  />
                  <View pointerEvents="none" style={styles.reticleOverlay}>
                    <View style={[styles.reticle, { borderColor: theme.accent }]} />
                  </View>
                </View>
              ) : (
                <View
                  style={[
                    styles.permCard,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                  ]}
                >
                  <Ionicons name="camera-outline" size={38} color={theme.accent} />
                  <Text style={[styles.permTitle, { color: theme.ink }]}>
                    {tr(lang, 'cameraPermTitle')}
                  </Text>
                  <Text style={[styles.hint, { color: theme.inkMuted }]}>
                    {tr(lang, 'cameraPermSub')}
                  </Text>
                  <Pressable
                    onPress={() => requestPermission().catch(() => {})}
                    style={[styles.primaryBtn, { backgroundColor: theme.accent, width: '100%' }]}
                  >
                    <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
                      {tr(lang, 'grantCamera')}
                    </Text>
                  </Pressable>
                </View>
              )}

              {scanError ? (
                <View style={[styles.errBanner, { backgroundColor: theme.dangerSoft }]}>
                  <Ionicons name="alert-circle-outline" size={16} color={theme.danger} />
                  <Text style={[styles.errText, { color: theme.danger }]}>{scanError}</Text>
                </View>
              ) : (
                <Text style={[styles.hint, { color: theme.inkMuted }]}>{tr(lang, 'scanHint')}</Text>
              )}

              {/* Manual URL / Paste Quick Handshake Fallback */}
              <View style={[styles.urlCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.label, { color: theme.inkSubtle }]}>
                  {tr(lang, 'joinAddress')}
                </Text>
                <TextInput
                  value={manualInput}
                  onChangeText={(v) => {
                    setManualInput(v);
                    setScanError('');
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder={tr(lang, 'pasteConnectPlaceholder')}
                  placeholderTextColor={theme.inkSubtle}
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.surfaceMuted,
                      borderColor: theme.borderStrong,
                      color: theme.ink,
                    },
                  ]}
                />
                <View style={styles.rowBtns}>
                  <Pressable
                    onPress={handlePasteConnect}
                    style={[
                      styles.secondaryBtn,
                      {
                        backgroundColor: theme.surfaceMuted,
                        borderColor: theme.borderStrong,
                      },
                    ]}
                  >
                    <Ionicons name="clipboard-outline" size={16} color={theme.ink} />
                    <Text style={[styles.secondaryBtnText, { color: theme.ink }]}>
                      {tr(lang, 'pasteBtn')}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleRawPairString(manualInput)}
                    style={[styles.primaryBtn, { flex: 1, backgroundColor: theme.accent }]}
                  >
                    <Ionicons name="link-outline" size={16} color={theme.accentInk} />
                    <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
                      {tr(lang, 'connectNow')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    gap: 12,
  },
  title: { flex: 1, fontSize: 18, fontWeight: '700' },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchWrap: {
    paddingHorizontal: 18,
    paddingTop: 14,
  },
  segmented: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 13,
    borderWidth: 1,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    borderRadius: 9,
  },
  segText: { fontSize: 14, fontWeight: '700' },
  body: { padding: 18, gap: 16, paddingBottom: 32 },
  qrCenter: { alignItems: 'center', paddingVertical: 8 },
  urlCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    gap: 10,
  },
  label: {
    fontSize: 11.5,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  urlText: { fontSize: 15.5, fontWeight: '700' },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14.5,
  },
  rowBtns: { flexDirection: 'row', gap: 10 },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '700' },
  ifaceList: { gap: 8 },
  ifaceChip: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  ifaceText: { fontSize: 13.5, fontWeight: '600' },
  hint: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  cameraFrame: {
    width: '100%',
    aspectRatio: 1,
    maxHeight: 320,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 1.5,
    backgroundColor: '#000000',
    alignSelf: 'center',
  },
  camera: { flex: 1 },
  reticleOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticle: {
    width: '62%',
    height: '62%',
    borderRadius: 20,
    borderWidth: 3,
  },
  permCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  permTitle: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  errBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  errText: { flex: 1, fontSize: 13, fontWeight: '600' },
});
