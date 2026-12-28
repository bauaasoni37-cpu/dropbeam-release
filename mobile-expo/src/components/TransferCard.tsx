import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ThemePalette } from '../theme';
import type { LanguageCode, TransferItem } from '../types';
import { tr } from '../i18n';
import { formatBytes, formatSpeed } from '../utils';

interface Props {
  theme: ThemePalette;
  lang: LanguageCode;
  item: TransferItem;
  onCancel?: () => void;
}

export function TransferCard({ theme, lang, item, onCancel }: Props) {
  const pct =
    item.size > 0 ? Math.min(100, Math.round((item.transferred / item.size) * 100)) : 0;

  let statusLine = '';
  if (item.status === 'waiting') statusLine = tr(lang, 'waitingApproval');
  else if (item.status === 'declined') statusLine = tr(lang, 'declined');
  else if (item.status === 'cancelled') statusLine = tr(lang, 'cancelled');
  else if (item.status === 'failed') statusLine = item.error || tr(lang, 'failed');
  else {
    const parts = [`${formatBytes(item.transferred)} / ${formatBytes(item.size)}`, `${pct}%`];
    if (item.speed > 0) parts.push(formatSpeed(item.speed));
    statusLine = parts.join(' • ');
  }

  const canCancel = item.status === 'waiting' || item.status === 'active';

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
    >
      <View style={styles.top}>
        <View style={styles.meta}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.name, { color: theme.ink }]}>
            {item.name}
          </Text>
          <Text numberOfLines={1} style={[styles.sub, { color: theme.inkSubtle }]}>
            {item.direction === 'send' ? `↑ ${tr(lang, 'sent')}` : `↓ ${tr(lang, 'received')}`} •{' '}
            {item.peerName}
          </Text>
        </View>
        {canCancel && onCancel ? (
          <Pressable
            onPress={onCancel}
            style={[styles.cancelBtn, { backgroundColor: theme.dangerSoft }]}
          >
            <Text style={[styles.cancelText, { color: theme.danger }]}>{tr(lang, 'cancel')}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={[styles.track, { backgroundColor: theme.surfaceMuted }]}>
        <View
          style={[
            styles.fill,
            {
              width: `${item.status === 'waiting' ? 28 : pct}%`,
              backgroundColor:
                item.status === 'failed' || item.status === 'declined'
                  ? theme.danger
                  : theme.accent,
            },
          ]}
        />
      </View>

      <Text numberOfLines={1} style={[styles.statusLine, { color: theme.inkMuted }]}>
        {statusLine}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 8,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 14,
    fontWeight: '700',
  },
  sub: {
    marginTop: 2,
    fontSize: 12,
  },
  cancelBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  cancelText: {
    fontSize: 12,
    fontWeight: '700',
  },
  track: {
    height: 7,
    borderRadius: 99,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 99,
  },
  statusLine: {
    fontSize: 12,
  },
});
