import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ThemePalette } from '../theme';
import type { OSKind, PeerInfo } from '../types';

interface Props {
  theme: ThemePalette;
  selfName: string;
  selfOs: OSKind;
  peers: PeerInfo[];
  selectedPeerId: string | null;
  onSelectPeer: (id: string) => void;
  onPressSelf: () => void;
  emptyText: string;
}

function iconForOs(os: OSKind): keyof typeof Ionicons.glyphMap {
  if (os === 'android' || os === 'ios') return 'phone-portrait-outline';
  if (os === 'linux') return 'terminal-outline';
  return 'laptop-outline';
}

export function RadarView({
  theme,
  selfName,
  selfOs,
  peers,
  selectedPeerId,
  onSelectPeer,
  onPressSelf,
  emptyText,
}: Props) {
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 3200,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      })
    );
    anim.start();
    return () => anim.stop();
  }, [pulse]);

  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.65, 2.35] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 0.75, 1], outputRange: [0.55, 0.12, 0] });

  return (
    <View
      style={[
        styles.stage,
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
        },
      ]}
    >
      {/* Concentric rings */}
      <View style={[styles.ring, { width: 224, height: 224, borderColor: theme.border }]} />
      <View style={[styles.ring, { width: 152, height: 152, borderColor: theme.borderStrong }]} />

      {/* Animated pulse */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pulseRing,
          {
            borderColor: theme.accent,
            opacity: pulseOpacity,
            transform: [{ scale: pulseScale }],
          },
        ]}
      />

      {/* Self center node */}
      <Pressable
        onPress={onPressSelf}
        style={({ pressed }) => [
          styles.selfAvatar,
          {
            backgroundColor: pressed ? theme.accentSoft : theme.surface,
            borderColor: theme.accent,
          },
        ]}
      >
        <Ionicons name={iconForOs(selfOs)} size={28} color={theme.accent} />
      </Pressable>
      <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.selfName, { color: theme.ink }]}>
        {selfName}
      </Text>

      {/* Compact peer quick-chips positioned safely inside the card */}
      {peers.length > 0 ? (
        <View style={styles.chipRow}>
          {peers.slice(0, 4).map((peer) => {
            const active = peer.id === selectedPeerId;
            return (
              <Pressable
                key={peer.id}
                onPress={() => onSelectPeer(peer.id)}
                style={[
                  styles.peerChip,
                  {
                    backgroundColor: active ? theme.accent : theme.surfaceMuted,
                    borderColor: active ? theme.accent : theme.borderStrong,
                  },
                ]}
              >
                <Ionicons
                  name={iconForOs(peer.os)}
                  size={14}
                  color={active ? theme.accentInk : theme.ink}
                />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[
                    styles.peerChipText,
                    { color: active ? theme.accentInk : theme.ink },
                  ]}
                >
                  {peer.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <Text style={[styles.emptyText, { color: theme.inkSubtle }]}>{emptyText}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 26,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    minHeight: 248,
  },
  ring: {
    position: 'absolute',
    borderRadius: 999,
    borderWidth: 1,
  },
  pulseRing: {
    position: 'absolute',
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 1.8,
  },
  selfAvatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  selfName: {
    marginTop: 10,
    fontSize: 14,
    fontWeight: '700',
    maxWidth: '80%',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 18,
    maxWidth: '100%',
  },
  peerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 160,
  },
  peerChipText: {
    fontSize: 12.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  emptyText: {
    marginTop: 18,
    fontSize: 12.5,
    textAlign: 'center',
    lineHeight: 18,
    paddingHorizontal: 10,
  },
});
