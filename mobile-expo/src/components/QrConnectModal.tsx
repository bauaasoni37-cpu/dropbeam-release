import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import type { ThemePalette } from '../theme';
import type { LanguageCode, NetworkInterfaceInfo } from '../types';
import { tr } from '../i18n';
import { QrCodeView } from './QrCodeView';

interface Props {
  visible: boolean;
  theme: ThemePalette;
  lang: LanguageCode;
  primaryUrl: string;
  interfaces: NetworkInterfaceInfo[];
  onClose: () => void;
}

export function QrConnectModal({
  visible,
  theme,
  lang,
  primaryUrl,
  interfaces,
  onClose,
}: Props) {
  const [selectedUrl, setSelectedUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const activeUrl =
    selectedUrl && interfaces.some((i) => i.url === selectedUrl)
      ? selectedUrl
      : primaryUrl || interfaces[0]?.url || 'http://127.0.0.1:3456';

  const handleCopy = async () => {
    await Clipboard.setStringAsync(activeUrl);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top', 'bottom', 'left', 'right']}>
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

        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.qrCenter}>
            <QrCodeView value={activeUrl} size={200} />
          </View>

          <View style={[styles.urlCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.label, { color: theme.inkSubtle }]}>{tr(lang, 'joinAddress')}</Text>
            <Text selectable style={[styles.urlText, { color: theme.ink }]}>
              {activeUrl}
            </Text>
            <Pressable
              onPress={handleCopy}
              style={[styles.copyBtn, { backgroundColor: theme.accent }]}
            >
              <Ionicons
                name={copied ? 'checkmark' : 'copy-outline'}
                size={16}
                color={theme.accentInk}
              />
              <Text style={[styles.copyText, { color: theme.accentInk }]}>
                {copied ? tr(lang, 'copied') : tr(lang, 'copyUrl')}
              </Text>
            </Pressable>
          </View>

          {interfaces.length > 1 ? (
            <View style={styles.ifaceList}>
              {interfaces.map((iface) => {
                const isSel = iface.url === activeUrl;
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
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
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
  body: {
    padding: 20,
    gap: 18,
  },
  qrCenter: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  urlCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  urlText: {
    fontSize: 16,
    fontWeight: '700',
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
    marginTop: 4,
  },
  copyText: {
    fontSize: 14,
    fontWeight: '700',
  },
  ifaceList: { gap: 8 },
  ifaceChip: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  ifaceText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  hint: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
  },
});
