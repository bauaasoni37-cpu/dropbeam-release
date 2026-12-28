import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import * as Haptics from 'expo-haptics';

import { DARK_THEME, LIGHT_THEME } from './src/theme';
import { tr } from './src/i18n';
import type {
  AppSettings,
  HistoryItem,
  IncomingOffer,
  NetworkInterfaceInfo,
  PeerInfo,
  TransferItem,
} from './src/types';
import { detectNativeOs, formatBytes, getOsLabel, safeId } from './src/utils';
import {
  getEmbeddedPrimaryUrl,
  hasEmbeddedServer,
  startEmbeddedServer,
} from './src/nativeServer';
import { DropBeamClient } from './src/services/dropbeamClient';
import { RadarView } from './src/components/RadarView';
import { PeerRow } from './src/components/PeerRow';
import { TransferCard } from './src/components/TransferCard';
import { QrConnectModal, type QrModalMode } from './src/components/QrConnectModal';
import { IncomingModal } from './src/components/IncomingModal';
import { SettingsModal } from './src/components/SettingsModal';

type TabKey = 'nearby' | 'send' | 'history';

function DropBeamRoot() {
  const systemScheme = useColorScheme();
  const initialDevice = useMemo(() => detectNativeOs(), []);

  const [settings, setSettings] = useState<AppSettings>({
    deviceName: initialDevice.defaultName,
    serverUrl: '',
    room: 'local',
    theme: 'system',
    lang: 'en',
    autoAccept: false,
  });

  const theme = useMemo(() => {
    if (settings.theme === 'dark') return DARK_THEME;
    if (settings.theme === 'light') return LIGHT_THEME;
    return systemScheme === 'dark' ? DARK_THEME : LIGHT_THEME;
  }, [settings.theme, systemScheme]);

  const lang = settings.lang;
  const [activeTab, setActiveTab] = useState<TabKey>('nearby');
  const [status, setStatus] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [selectedPeerId, setSelectedPeerId] = useState<string | null>(null);
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [primaryJoinUrl, setPrimaryJoinUrl] = useState<string>('http://127.0.0.1:3456');
  const [copiedBanner, setCopiedBanner] = useState(false);

  const [textDraft, setTextDraft] = useState('');
  const [clipSyncEnabled, setClipSyncEnabled] = useState(true);
  const [syncNotice, setSyncNotice] = useState<string>('');
  const lastClipRef = useRef<string>('');
  const clipSyncRef = useRef(true);
  clipSyncRef.current = clipSyncEnabled;

  const [transfers, setTransfers] = useState<Record<string, TransferItem>>({});
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const [qrOpen, setQrOpen] = useState(false);
  const [qrMode, setQrMode] = useState<QrModalMode>('show');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [incomingOffer, setIncomingOffer] = useState<IncomingOffer | null>(null);
  const incomingResolverRef = useRef<((accepted: boolean) => void) | null>(null);
  const autoAcceptRef = useRef(settings.autoAccept);
  autoAcceptRef.current = settings.autoAccept;

  const clientRef = useRef<DropBeamClient | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setSyncNotice(msg);
    setTimeout(() => setSyncNotice((prev) => (prev === msg ? '' : prev)), 2800);
  }, []);

  const refreshNetworkInfo = useCallback(async () => {
    const info = await clientRef.current?.fetchNetworkInfo();
    if (info) {
      setInterfaces(info.interfaces);
      setPrimaryJoinUrl(info.primaryUrl);
      return;
    }
    const localUrl = await getEmbeddedPrimaryUrl();
    if (localUrl) setPrimaryJoinUrl(localUrl);
  }, []);

  useEffect(() => {
    let active = true;
    const client = new DropBeamClient({
      onStatusChange: (s) => {
        if (!active) return;
        setStatus(s);
        if (s === 'online') refreshNetworkInfo();
      },
      onPeersChange: (list) => {
        if (!active) return;
        setPeers(list);
        setSelectedPeerId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev;
          return list.length === 1 ? list[0].id : prev;
        });
      },
      onTextReceived: (peerName, text, ts) => {
        if (!active) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setHistory((prev) => [
          {
            id: safeId(),
            kind: 'text',
            direction: 'receive',
            peerName,
            title: text,
            text,
            timestamp: ts,
          },
          ...prev,
        ]);
        flashNotice(`Text received from ${peerName}`);
      },
      onClipboardReceived: async (peerName, text, ts) => {
        if (!active || !text) return;
        lastClipRef.current = text.trim();
        try {
          await Clipboard.setStringAsync(text);
        } catch {}
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setHistory((prev) => [
          {
            id: safeId(),
            kind: 'text',
            direction: 'receive',
            peerName: `${peerName} • Clipboard`,
            title: text,
            text,
            timestamp: ts,
          },
          ...prev,
        ]);
        flashNotice(`Clipboard synced from ${peerName} — ready to paste!`);
      },
      onIncomingOffer: (offer) => {
        if (autoAcceptRef.current) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          incomingResolverRef.current = resolve;
          setIncomingOffer(offer);
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        });
      },
      onTransferUpdate: (upd) => {
        if (!active) return;
        if (upd.status === 'done') {
          setTransfers((prev) => {
            const next = { ...prev };
            delete next[upd.id];
            return next;
          });
          setHistory((prev) => [
            {
              id: upd.id,
              kind: 'file',
              direction: upd.direction,
              peerName: upd.peerName,
              title: upd.name,
              size: upd.size,
              mime: upd.mime,
              localUri: upd.localUri,
              timestamp: Date.now(),
            },
            ...prev,
          ]);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          return;
        }
        setTransfers((prev) => ({
          ...prev,
          [upd.id]: {
            id: upd.id,
            batchId: upd.batchId,
            peerId: upd.peerId,
            peerName: upd.peerName,
            direction: upd.direction,
            name: upd.name,
            size: upd.size,
            transferred: upd.transferred,
            speed: upd.speed,
            status: upd.status,
            error: upd.error,
          },
        }));
        if (upd.status === 'declined' || upd.status === 'cancelled' || upd.status === 'failed') {
          setTimeout(() => {
            setTransfers((prev) => {
              const next = { ...prev };
              delete next[upd.id];
              return next;
            });
          }, 2600);
        }
      },
    });
    clientRef.current = client;

    (async () => {
      let targetUrl = settings.serverUrl.trim();
      if (!targetUrl && hasEmbeddedServer) {
        const started = await startEmbeddedServer(3456);
        if (started && active) {
          setPrimaryJoinUrl(started);
        }
        targetUrl = 'http://127.0.0.1:3456';
      }
      if (active && targetUrl) {
        client.connect(targetUrl, settings.room, {
          name: settings.deviceName,
          os: initialDevice.os,
          deviceType: initialDevice.deviceType,
        });
      } else if (active) {
        setStatus('offline');
      }
    })();

    return () => {
      active = false;
      client.dispose();
    };
  }, [settings.serverUrl, settings.room, initialDevice.os, initialDevice.deviceType, refreshNetworkInfo]);

  useEffect(() => {
    clientRef.current?.updateProfile({
      name: settings.deviceName,
      os: initialDevice.os,
      deviceType: initialDevice.deviceType,
    });
  }, [settings.deviceName, initialDevice.os, initialDevice.deviceType]);

  const pushClipboardNow = useCallback(
    async (manual = false) => {
      try {
        const txt = (await Clipboard.getStringAsync()).trim();
        if (!txt) {
          if (manual) Alert.alert(tr(lang, 'appName'), 'Clipboard is empty.');
          return;
        }
        if (!manual && txt === lastClipRef.current) return;
        lastClipRef.current = txt;
        clientRef.current?.sendClipboardToAll(txt);
        if (manual) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          flashNotice('Clipboard sent to laptop & nearby devices!');
        }
      } catch {}
    },
    [lang, flashNotice]
  );

  // Auto-push copied mobile text to laptop when app becomes active
  useEffect(() => {
    if (status !== 'online') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && clipSyncRef.current) {
        pushClipboardNow(false);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active' && clipSyncRef.current) {
        pushClipboardNow(false);
      }
    }, 1800);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [status, pushClipboardNow]);

  const selectedPeer = peers.find((p) => p.id === selectedPeerId) || null;
  const activeTransfersList = Object.values(transfers);

  const handleCopyUrl = async () => {
    await Clipboard.setStringAsync(primaryJoinUrl);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setCopiedBanner(true);
    setTimeout(() => setCopiedBanner(false), 1800);
  };

  const handlePickFiles = async () => {
    const target = selectedPeer || (peers.length === 1 ? peers[0] : null);
    if (!target) {
      Alert.alert(tr(lang, 'appName'), tr(lang, 'pickPeerAlert'));
      setActiveTab('nearby');
      return;
    }
    try {
      const res = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      setSelectedPeerId(target.id);
      await clientRef.current?.sendFiles(
        target.id,
        res.assets.map((a) => ({
          uri: a.uri,
          name: a.name,
          size: a.size || 0,
          mimeType: a.mimeType,
        }))
      );
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Could not pick files.');
    }
  };

  const handleSendText = () => {
    const target = selectedPeer || (peers.length === 1 ? peers[0] : null);
    if (!target) {
      Alert.alert(tr(lang, 'appName'), tr(lang, 'pickPeerAlert'));
      setActiveTab('nearby');
      return;
    }
    const clean = textDraft.trim();
    if (!clean) return;
    clientRef.current?.sendText(target.id, clean);
    setHistory((prev) => [
      {
        id: safeId(),
        kind: 'text',
        direction: 'send',
        peerName: target.name,
        title: clean,
        text: clean,
        timestamp: Date.now(),
      },
      ...prev,
    ]);
    setTextDraft('');
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };

  const handlePasteText = async () => {
    const content = await Clipboard.getStringAsync();
    if (content) setTextDraft(content);
  };

  const handleOpenOrShare = async (item: HistoryItem) => {
    if (item.kind === 'text' && item.text) {
      await Clipboard.setStringAsync(item.text);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      Alert.alert(tr(lang, 'copied'), item.text.slice(0, 120));
      return;
    }
    if (item.localUri && (await Sharing.isAvailableAsync())) {
      await Sharing.shareAsync(item.localUri);
    }
  };

  const handleRespondIncoming = (accepted: boolean) => {
    const resolver = incomingResolverRef.current;
    incomingResolverRef.current = null;
    setIncomingOffer(null);
    resolver?.(accepted);
  };

  const statusColor =
    status === 'online' ? theme.ok : status === 'connecting' ? theme.warn : theme.danger;
  const statusText =
    status === 'online'
      ? peers.length > 0
        ? `${peers.length} ${tr(lang, 'devicesOnline')}`
        : tr(lang, 'online')
      : status === 'connecting'
      ? tr(lang, 'connecting')
      : tr(lang, 'offline');

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.bg }]} edges={['top', 'left', 'right']}>
      <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />

      {/* Crisp Edge-Safe Native Top Header */}
      <View style={[styles.topBar, { borderBottomColor: theme.border }]}>
        <View style={styles.brandRow}>
          <View style={[styles.brandBadge, { backgroundColor: theme.accent }]}>
            <Ionicons name="wifi" size={18} color={theme.accentInk} />
          </View>
          <View style={styles.brandTextWrap}>
            <Text numberOfLines={1} style={[styles.brandTitle, { color: theme.ink }]}>
              {tr(lang, 'appName')}
            </Text>
            <View style={styles.statusInline}>
              <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
              <Text numberOfLines={1} style={[styles.statusLabel, { color: theme.inkMuted }]}>
                {statusText}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.topActions}>
          <Pressable
            onPress={() => {
              setQrMode('scan');
              setQrOpen(true);
            }}
            style={[styles.iconAction, { backgroundColor: theme.accent }]}
            accessibilityLabel={tr(lang, 'scanQr')}
          >
            <Ionicons name="scan-outline" size={19} color={theme.accentInk} />
          </Pressable>
          <Pressable
            onPress={() => {
              setQrMode('show');
              setQrOpen(true);
            }}
            style={[styles.iconAction, { backgroundColor: theme.accentSoft }]}
            accessibilityLabel={tr(lang, 'showQr')}
          >
            <Ionicons name="qr-code-outline" size={19} color={theme.accent} />
          </Pressable>
          <Pressable
            onPress={() => setSettingsOpen(true)}
            style={[styles.iconAction, { backgroundColor: theme.surfaceMuted }]}
            accessibilityLabel={tr(lang, 'settingsTitle')}
          >
            <Ionicons name="settings-outline" size={19} color={theme.ink} />
          </Pressable>
        </View>
      </View>

      {syncNotice ? (
        <View style={[styles.noticeBanner, { backgroundColor: theme.accentSoft, borderBottomColor: theme.border }]}>
          <Ionicons name="checkmark-circle" size={16} color={theme.accent} />
          <Text numberOfLines={2} style={[styles.noticeText, { color: theme.accent }]}>
            {syncNotice}
          </Text>
        </View>
      ) : null}

      {/* Main Content Area */}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {activeTab === 'nearby' && (
          <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
            <View style={styles.sectionHead}>
              <Text style={[styles.pageTitle, { color: theme.ink }]}>
                {tr(lang, 'nearbyTitle')}
              </Text>
              <View style={[styles.roomPill, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
                <Text numberOfLines={1} style={[styles.roomText, { color: theme.inkMuted }]}>
                  #{settings.room}
                </Text>
              </View>
            </View>

            <RadarView
              theme={theme}
              selfName={settings.deviceName}
              selfOs={initialDevice.os}
              peers={peers}
              selectedPeerId={selectedPeerId}
              onSelectPeer={(id) => {
                setSelectedPeerId(id);
                Haptics.selectionAsync().catch(() => {});
                setActiveTab('send');
              }}
              onPressSelf={() => setSettingsOpen(true)}
              emptyText={tr(lang, 'nearbyEmpty')}
            />

            {peers.length > 0 && (
              <View style={styles.blockGap}>
                {peers.map((peer) => (
                  <PeerRow
                    key={peer.id}
                    theme={theme}
                    peer={peer}
                    selected={peer.id === selectedPeerId}
                    onPress={() => {
                      setSelectedPeerId(peer.id);
                      Haptics.selectionAsync().catch(() => {});
                      setActiveTab('send');
                    }}
                  />
                ))}
              </View>
            )}

            {/* Hotspot / Server Info Card */}
            <View
              style={[
                styles.card,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <View style={styles.cardHeader}>
                <View style={[styles.modePill, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.modePillText, { color: theme.accent }]}>
                    {settings.serverUrl ? tr(lang, 'remoteServer') : tr(lang, 'hotspotHost')}
                  </Text>
                </View>
                <Pressable onPress={() => setSettingsOpen(true)}>
                  <Text style={[styles.linkText, { color: theme.accent }]}>
                    {tr(lang, 'connectServer')}
                  </Text>
                </Pressable>
              </View>

              <Text
                selectable
                numberOfLines={1}
                ellipsizeMode="middle"
                style={[styles.urlValue, { color: theme.ink }]}
              >
                {primaryJoinUrl}
              </Text>

              <View style={styles.cardBtnRow}>
                <Pressable
                  onPress={() => {
                    setQrMode('scan');
                    setQrOpen(true);
                  }}
                  style={[styles.cardBtn, { backgroundColor: theme.accent }]}
                >
                  <Ionicons name="scan-outline" size={16} color={theme.accentInk} />
                  <Text style={[styles.cardBtnText, { color: theme.accentInk }]}>
                    {tr(lang, 'scanQr')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    setQrMode('show');
                    setQrOpen(true);
                  }}
                  style={[
                    styles.cardBtn,
                    { backgroundColor: theme.accentSoft, borderColor: theme.accent, borderWidth: 1 },
                  ]}
                >
                  <Ionicons name="qr-code-outline" size={16} color={theme.accent} />
                  <Text style={[styles.cardBtnText, { color: theme.accent }]}>
                    {tr(lang, 'showQr')}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={handleCopyUrl}
                  style={[
                    styles.cardBtnIconOnly,
                    { backgroundColor: theme.surfaceMuted, borderColor: theme.borderStrong, borderWidth: 1 },
                  ]}
                  accessibilityLabel={tr(lang, 'copyUrl')}
                >
                  <Ionicons
                    name={copiedBanner ? 'checkmark' : 'copy-outline'}
                    size={17}
                    color={theme.ink}
                  />
                </Pressable>
              </View>
            </View>
          </ScrollView>
        )}

        {activeTab === 'send' && (
          <ScrollView
            contentContainerStyle={styles.scrollBody}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Live Mobile ↔ Laptop Clipboard Sync Card */}
            <View
              style={[
                styles.card,
                { backgroundColor: theme.accentSoft, borderColor: theme.accent },
              ]}
            >
              <View style={styles.cardHeader}>
                <View style={styles.clipHeaderMeta}>
                  <Ionicons name="clipboard-outline" size={18} color={theme.accent} />
                  <Text numberOfLines={1} style={[styles.cardTitle, { color: theme.ink }]}>
                    Live Clipboard Sync
                  </Text>
                </View>
                <Switch
                  value={clipSyncEnabled}
                  onValueChange={setClipSyncEnabled}
                  trackColor={{ false: theme.borderStrong, true: theme.accent }}
                />
              </View>
              <Text style={[styles.clipHint, { color: theme.inkMuted }]}>
                Copy on Mobile → Paste on Laptop, or copy on Laptop → Paste on Mobile automatically.
              </Text>
              <Pressable
                onPress={() => pushClipboardNow(true)}
                style={[styles.cardBtn, { backgroundColor: theme.accent }]}
              >
                <Ionicons name="sync-outline" size={16} color={theme.accentInk} />
                <Text style={[styles.cardBtnText, { color: theme.accentInk }]}>
                  Send Clipboard to All
                </Text>
              </Pressable>
            </View>

            {/* Target Peer Selector */}
            <Pressable
              onPress={() => setActiveTab('nearby')}
              style={[
                styles.targetBanner,
                {
                  backgroundColor: selectedPeer ? theme.accentSoft : theme.surface,
                  borderColor: selectedPeer ? theme.accent : theme.border,
                },
              ]}
            >
              <Ionicons
                name={selectedPeer ? 'radio-outline' : 'alert-circle-outline'}
                size={20}
                color={selectedPeer ? theme.accent : theme.inkSubtle}
              />
              <View style={styles.targetMeta}>
                <Text style={[styles.targetLabel, { color: theme.inkSubtle }]}>
                  {tr(lang, 'selectedDevice')}
                </Text>
                <Text numberOfLines={1} style={[styles.targetValue, { color: theme.ink }]}>
                  {selectedPeer
                    ? `${selectedPeer.name} (${getOsLabel(selectedPeer.os)})`
                    : tr(lang, 'noDeviceSelected')}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={theme.inkSubtle} />
            </Pressable>

            {/* Primary File Picker CTA */}
            <Pressable
              onPress={handlePickFiles}
              style={({ pressed }) => [
                styles.pickHero,
                {
                  backgroundColor: pressed ? theme.accentSoft : theme.surface,
                  borderColor: theme.accent,
                },
              ]}
            >
              <View style={[styles.pickIconCircle, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="cloud-upload-outline" size={30} color={theme.accent} />
              </View>
              <Text style={[styles.pickTitle, { color: theme.ink }]}>{tr(lang, 'pickFiles')}</Text>
              <Text style={[styles.pickSub, { color: theme.inkMuted }]}>
                {tr(lang, 'pickFilesSub')}
              </Text>
            </Pressable>

            {/* Send Text / Link Card */}
            <View
              style={[
                styles.card,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.cardTitle, { color: theme.ink }]}>
                {tr(lang, 'sendTextTitle')}
              </Text>
              <TextInput
                value={textDraft}
                onChangeText={setTextDraft}
                multiline
                placeholder={tr(lang, 'sendTextPlaceholder')}
                placeholderTextColor={theme.inkSubtle}
                style={[
                  styles.textArea,
                  {
                    backgroundColor: theme.surfaceMuted,
                    borderColor: theme.border,
                    color: theme.ink,
                  },
                ]}
              />
              <View style={styles.cardBtnRow}>
                <Pressable
                  onPress={handlePasteText}
                  style={[
                    styles.cardBtn,
                    { backgroundColor: theme.surfaceMuted, borderColor: theme.borderStrong, borderWidth: 1 },
                  ]}
                >
                  <Ionicons name="clipboard-outline" size={16} color={theme.ink} />
                  <Text style={[styles.cardBtnText, { color: theme.ink }]}>{tr(lang, 'pasteBtn')}</Text>
                </Pressable>
                <Pressable
                  onPress={handleSendText}
                  style={[styles.cardBtn, { backgroundColor: theme.accent }]}
                >
                  <Ionicons name="send" size={15} color={theme.accentInk} />
                  <Text style={[styles.cardBtnText, { color: theme.accentInk }]}>
                    {tr(lang, 'sendBtn')}
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* Active Transfers */}
            {activeTransfersList.length > 0 && (
              <View style={styles.blockGap}>
                <Text style={[styles.sectionLabel, { color: theme.inkSubtle }]}>
                  {tr(lang, 'activeTransfers')}
                </Text>
                {activeTransfersList.map((item) => (
                  <TransferCard
                    key={item.id}
                    theme={theme}
                    lang={lang}
                    item={item}
                    onCancel={() => clientRef.current?.cancelBatch(item.batchId)}
                  />
                ))}
              </View>
            )}
          </ScrollView>
        )}

        {activeTab === 'history' && (
          <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
            <View style={styles.sectionHead}>
              <Text style={[styles.pageTitle, { color: theme.ink }]}>
                {tr(lang, 'historyTitle')}
              </Text>
              {history.length > 0 && (
                <Pressable onPress={() => setHistory([])}>
                  <Text style={[styles.linkText, { color: theme.danger }]}>
                    {tr(lang, 'clearHistory')}
                  </Text>
                </Pressable>
              )}
            </View>

            {history.length === 0 ? (
              <View
                style={[
                  styles.emptyCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <Ionicons name="time-outline" size={32} color={theme.inkSubtle} />
                <Text style={[styles.emptyCardText, { color: theme.inkSubtle }]}>
                  {tr(lang, 'historyEmpty')}
                </Text>
              </View>
            ) : (
              history.map((item) => (
                <View
                  key={item.id}
                  style={[
                    styles.historyCard,
                    { backgroundColor: theme.surface, borderColor: theme.border },
                  ]}
                >
                  <View style={styles.historyTop}>
                    <View
                      style={[
                        styles.histIcon,
                        { backgroundColor: theme.accentSoft },
                      ]}
                    >
                      <Ionicons
                        name={item.kind === 'text' ? 'chatbubble-outline' : 'document-outline'}
                        size={19}
                        color={theme.accent}
                      />
                    </View>
                    <View style={styles.targetMeta}>
                      <Text
                        numberOfLines={item.kind === 'text' ? 2 : 1}
                        ellipsizeMode="middle"
                        style={[styles.historyTitle, { color: theme.ink }]}
                      >
                        {item.title}
                      </Text>
                      <Text numberOfLines={1} style={[styles.historySub, { color: theme.inkSubtle }]}>
                        {item.direction === 'send' ? `↑ ${tr(lang, 'sent')}` : `↓ ${tr(lang, 'received')}`} •{' '}
                        {item.peerName}
                        {item.size ? ` • ${formatBytes(item.size)}` : ''}
                      </Text>
                    </View>
                  </View>

                  {(item.kind === 'text' || item.localUri) && (
                    <Pressable
                      onPress={() => handleOpenOrShare(item)}
                      style={[styles.histAction, { backgroundColor: theme.surfaceMuted }]}
                    >
                      <Ionicons
                        name={item.kind === 'text' ? 'copy-outline' : 'share-outline'}
                        size={15}
                        color={theme.accent}
                      />
                      <Text style={[styles.histActionText, { color: theme.accent }]}>
                        {item.kind === 'text' ? tr(lang, 'copyUrl') : tr(lang, 'shareOpen')}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ))
            )}
          </ScrollView>
        )}
      </KeyboardAvoidingView>

      {/* Edge-Safe Native Bottom Tab Bar */}
      <SafeAreaView
        edges={['bottom']}
        style={[
          styles.tabBarWrap,
          { backgroundColor: theme.surface, borderTopColor: theme.border },
        ]}
      >
        <View style={styles.tabBar}>
          {(
            [
              ['nearby', 'tabNearby', 'radio-outline', 'radio'],
              ['send', 'tabSend', 'paper-plane-outline', 'paper-plane'],
              ['history', 'tabHistory', 'time-outline', 'time'],
            ] as const
          ).map(([key, labelKey, iconIdle, iconActive]) => {
            const active = activeTab === key;
            return (
              <Pressable
                key={key}
                onPress={() => setActiveTab(key)}
                style={styles.tabItem}
              >
                <Ionicons
                  name={active ? iconActive : iconIdle}
                  size={22}
                  color={active ? theme.accent : theme.inkSubtle}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.tabLabel,
                    { color: active ? theme.accent : theme.inkSubtle },
                  ]}
                >
                  {tr(lang, labelKey)}
                </Text>
                {key === 'send' && activeTransfersList.length > 0 && (
                  <View style={[styles.tabDot, { backgroundColor: theme.accent }]} />
                )}
              </Pressable>
            );
          })}
        </View>
      </SafeAreaView>

      <QrConnectModal
        visible={qrOpen}
        initialMode={qrMode}
        theme={theme}
        lang={lang}
        primaryUrl={primaryJoinUrl}
        room={settings.room}
        interfaces={interfaces}
        onPair={({ serverUrl, room }) => {
          setSettings((prev) => ({
            ...prev,
            serverUrl,
            room: room || prev.room,
          }));
          setActiveTab('nearby');
          flashNotice(`${tr(lang, 'qrConnected')} ${serverUrl.replace(/^https?:\/\//i, '')}`);
        }}
        onClose={() => setQrOpen(false)}
      />

      <IncomingModal
        offer={incomingOffer}
        theme={theme}
        lang={lang}
        onRespond={handleRespondIncoming}
      />

      <SettingsModal
        visible={settingsOpen}
        theme={theme}
        settings={settings}
        hasLocalHost={hasEmbeddedServer}
        onSave={setSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <DropBeamRoot />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: 1,
    gap: 12,
  },
  brandRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTextWrap: { flex: 1, minWidth: 0 },
  brandTitle: { fontSize: 17, fontWeight: '800', letterSpacing: -0.3 },
  statusInline: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusLabel: { fontSize: 12, fontWeight: '500' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconAction: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollBody: {
    padding: 16,
    gap: 14,
    paddingBottom: 28,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pageTitle: { fontSize: 22, fontWeight: '800', letterSpacing: -0.4 },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  roomPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  roomText: { fontSize: 12.5, fontWeight: '700' },
  blockGap: { gap: 10 },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modePill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
  },
  modePillText: { fontSize: 12, fontWeight: '700' },
  linkText: { fontSize: 13, fontWeight: '700' },
  cardTitle: { fontSize: 15.5, fontWeight: '700' },
  urlValue: { fontSize: 15, fontWeight: '700' },
  cardBtnRow: { flexDirection: 'row', gap: 10 },
  cardBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
  },
  cardBtnText: { fontSize: 13.5, fontWeight: '700' },
  cardBtnIconOnly: {
    width: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: 12,
  },
  targetBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  targetMeta: { flex: 1, minWidth: 0 },
  targetLabel: { fontSize: 11.5, fontWeight: '600' },
  targetValue: { fontSize: 14.5, fontWeight: '700', marginTop: 1 },
  pickHero: {
    borderRadius: 20,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    paddingVertical: 28,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  pickIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  pickTitle: { fontSize: 18, fontWeight: '800' },
  pickSub: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  textArea: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    minHeight: 88,
    textAlignVertical: 'top',
    fontSize: 14.5,
  },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 38,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 10,
  },
  emptyCardText: { fontSize: 14, textAlign: 'center' },
  historyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 10,
  },
  historyTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  histIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyTitle: { fontSize: 14.5, fontWeight: '700' },
  historySub: { fontSize: 12, marginTop: 2 },
  histAction: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
  },
  histActionText: { fontSize: 12.5, fontWeight: '700' },
  tabBarWrap: {
    borderTopWidth: 1,
  },
  tabBar: {
    flexDirection: 'row',
    paddingVertical: 7,
    paddingHorizontal: 8,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingVertical: 4,
  },
  tabLabel: { fontSize: 11.5, fontWeight: '700' },
  tabDot: {
    position: 'absolute',
    top: 3,
    right: '30%',
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  noticeText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '700',
  },
  clipHeaderMeta: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  clipHint: {
    fontSize: 12.5,
    lineHeight: 18,
  },
});
