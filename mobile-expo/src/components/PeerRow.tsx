import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ThemePalette } from '../theme';
import type { PeerInfo } from '../types';
import { getOsLabel } from '../utils';

interface Props {
  theme: ThemePalette;
  peer: PeerInfo;
  selected: boolean;
  onPress: () => void;
}

export function PeerRow({ theme, peer, selected, onPress }: Props) {
  const iconName: keyof typeof Ionicons.glyphMap =
    peer.os === 'android' || peer.os === 'ios'
      ? 'phone-portrait-outline'
      : peer.os === 'linux'
      ? 'terminal-outline'
      : 'laptop-outline';

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: selected
            ? theme.accentSoft
            : pressed
            ? theme.surfaceMuted
            : theme.surface,
          borderColor: selected ? theme.accent : theme.border,
        },
      ]}
    >
      <View
        style={[
          styles.iconBox,
          {
            backgroundColor: selected ? theme.accent : theme.surfaceMuted,
          },
        ]}
      >
        <Ionicons name={iconName} size={20} color={selected ? theme.accentInk : theme.accent} />
      </View>
      <View style={styles.meta}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: theme.ink }]}>
          {peer.name}
        </Text>
        <Text numberOfLines={1} style={[styles.sub, { color: theme.inkSubtle }]}>
          {getOsLabel(peer.os)} • {peer.browser || 'DropBeam'}
        </Text>
      </View>
      {selected ? (
        <Ionicons name="checkmark-circle" size={22} color={theme.accent} />
      ) : (
        <Ionicons name="chevron-forward" size={18} color={theme.inkSubtle} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 15,
    fontWeight: '700',
  },
  sub: {
    marginTop: 2,
    fontSize: 12.5,
  },
});
