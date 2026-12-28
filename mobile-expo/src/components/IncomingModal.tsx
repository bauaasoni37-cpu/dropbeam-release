import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ThemePalette } from '../theme';
import type { IncomingOffer, LanguageCode } from '../types';
import { tr } from '../i18n';
import { formatBytes, getOsLabel } from '../utils';

interface Props {
  offer: IncomingOffer | null;
  theme: ThemePalette;
  lang: LanguageCode;
  onRespond: (accepted: boolean) => void;
}

export function IncomingModal({ offer, theme, lang, onRespond }: Props) {
  if (!offer) return null;
  const totalBytes = offer.files.reduce((s, f) => s + (f.size || 0), 0);

  return (
    <Modal visible={Boolean(offer)} transparent animationType="fade" onRequestClose={() => onRespond(false)}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.topRow}>
            <View style={[styles.iconBox, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="download-outline" size={24} color={theme.accent} />
            </View>
            <View style={styles.headerMeta}>
              <Text numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
                {tr(lang, 'incomingTitle')}
              </Text>
              <Text numberOfLines={1} style={[styles.sub, { color: theme.inkMuted }]}>
                {offer.fromName} ({getOsLabel(offer.fromOs)}) • {offer.files.length} •{' '}
                {formatBytes(totalBytes)}
              </Text>
            </View>
          </View>

          <ScrollView style={styles.fileScroll} contentContainerStyle={styles.fileList}>
            {offer.files.slice(0, 20).map((f) => (
              <View
                key={f.id}
                style={[styles.fileRow, { backgroundColor: theme.surfaceMuted }]}
              >
                <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.fileName, { color: theme.ink }]}>
                  {f.name}
                </Text>
                <Text style={[styles.fileSize, { color: theme.inkSubtle }]}>
                  {formatBytes(f.size)}
                </Text>
              </View>
            ))}
          </ScrollView>

          <View style={styles.actions}>
            <Pressable
              onPress={() => onRespond(false)}
              style={[
                styles.actionBtn,
                { backgroundColor: theme.surfaceMuted, borderColor: theme.borderStrong, borderWidth: 1 },
              ]}
            >
              <Text style={[styles.actionText, { color: theme.ink }]}>{tr(lang, 'decline')}</Text>
            </Pressable>
            <Pressable
              onPress={() => onRespond(true)}
              style={[styles.actionBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[styles.actionText, { color: theme.accentInk }]}>{tr(lang, 'accept')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(10,15,13,0.52)',
    justifyContent: 'center',
    padding: 20,
  },
  sheet: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 16,
    maxHeight: '80%',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerMeta: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, fontWeight: '700' },
  sub: { marginTop: 2, fontSize: 13 },
  fileScroll: { maxHeight: 190 },
  fileList: { gap: 8 },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  fileName: { flex: 1, fontSize: 13.5, fontWeight: '600' },
  fileSize: { fontSize: 12, fontWeight: '500' },
  actions: { flexDirection: 'row', gap: 10 },
  actionBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { fontSize: 14.5, fontWeight: '700' },
});
