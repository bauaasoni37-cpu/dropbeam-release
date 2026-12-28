import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { ThemePalette } from '../theme';
import type { AppSettings, LanguageCode, ThemePreference } from '../types';
import { tr } from '../i18n';
import { normalizeServerUrl, sanitizeRoom } from '../utils';

interface Props {
  visible: boolean;
  theme: ThemePalette;
  settings: AppSettings;
  hasLocalHost: boolean;
  onSave: (next: AppSettings) => void;
  onClose: () => void;
}

export function SettingsModal({
  visible,
  theme,
  settings,
  hasLocalHost,
  onSave,
  onClose,
}: Props) {
  const [name, setName] = useState(settings.deviceName);
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [room, setRoom] = useState(settings.room);
  const [mode, setMode] = useState<ThemePreference>(settings.theme);
  const [lang, setLang] = useState<LanguageCode>(settings.lang);
  const [autoAccept, setAutoAccept] = useState(settings.autoAccept);

  useEffect(() => {
    if (visible) {
      setName(settings.deviceName);
      setServerUrl(settings.serverUrl);
      setRoom(settings.room);
      setMode(settings.theme);
      setLang(settings.lang);
      setAutoAccept(settings.autoAccept);
    }
  }, [visible, settings]);

  const handleSave = () => {
    onSave({
      deviceName: name.trim().slice(0, 36) || settings.deviceName,
      serverUrl: normalizeServerUrl(serverUrl),
      room: sanitizeRoom(room),
      theme: mode,
      lang,
      autoAccept,
    });
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top', 'bottom', 'left', 'right']}>
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[styles.title, { color: theme.ink }]}>{tr(lang, 'settingsTitle')}</Text>
            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: theme.surfaceMuted }]}
            >
              <Ionicons name="close" size={20} color={theme.ink} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.inkMuted }]}>{tr(lang, 'deviceNameLabel')}</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                maxLength={36}
                placeholder="My Phone"
                placeholderTextColor={theme.inkSubtle}
                style={[
                  styles.input,
                  { backgroundColor: theme.surface, borderColor: theme.borderStrong, color: theme.ink },
                ]}
              />
            </View>

            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.inkMuted }]}>{tr(lang, 'serverUrlLabel')}</Text>
              <TextInput
                value={serverUrl}
                onChangeText={setServerUrl}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="http://192.168.43.1:3456"
                placeholderTextColor={theme.inkSubtle}
                style={[
                  styles.input,
                  { backgroundColor: theme.surface, borderColor: theme.borderStrong, color: theme.ink },
                ]}
              />
              {hasLocalHost && serverUrl.trim().length > 0 ? (
                <Pressable
                  onPress={() => setServerUrl('')}
                  style={[styles.hostBtn, { backgroundColor: theme.accentSoft }]}
                >
                  <Text style={[styles.hostBtnText, { color: theme.accent }]}>
                    {tr(lang, 'useLocalHost')}
                  </Text>
                </Pressable>
              ) : null}
              <Text style={[styles.hint, { color: theme.inkSubtle }]}>{tr(lang, 'serverHint')}</Text>
            </View>

            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.inkMuted }]}>{tr(lang, 'roomLabel')}</Text>
              <TextInput
                value={room}
                onChangeText={setRoom}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={24}
                placeholder="local"
                placeholderTextColor={theme.inkSubtle}
                style={[
                  styles.input,
                  { backgroundColor: theme.surface, borderColor: theme.borderStrong, color: theme.ink },
                ]}
              />
            </View>

            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.inkMuted }]}>{tr(lang, 'themeLabel')}</Text>
              <View style={[styles.segmented, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
                {(['system', 'light', 'dark'] as ThemePreference[]).map((opt) => {
                  const active = mode === opt;
                  const label =
                    opt === 'system'
                      ? tr(lang, 'themeSystem')
                      : opt === 'light'
                      ? tr(lang, 'themeLight')
                      : tr(lang, 'themeDark');
                  return (
                    <Pressable
                      key={opt}
                      onPress={() => setMode(opt)}
                      style={[
                        styles.segBtn,
                        active ? { backgroundColor: theme.surface } : null,
                      ]}
                    >
                      <Text style={[styles.segText, { color: active ? theme.ink : theme.inkMuted }]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.field}>
              <Text style={[styles.label, { color: theme.inkMuted }]}>{tr(lang, 'languageLabel')}</Text>
              <View style={[styles.segmented, { backgroundColor: theme.surfaceMuted, borderColor: theme.border }]}>
                {([
                  ['en', 'English'],
                  ['hi', 'हिन्दी'],
                ] as const).map(([code, label]) => {
                  const active = lang === code;
                  return (
                    <Pressable
                      key={code}
                      onPress={() => setLang(code)}
                      style={[
                        styles.segBtn,
                        active ? { backgroundColor: theme.surface } : null,
                      ]}
                    >
                      <Text style={[styles.segText, { color: active ? theme.ink : theme.inkMuted }]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.switchRow, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[styles.switchLabel, { color: theme.ink }]}>
                {tr(lang, 'autoAcceptLabel')}
              </Text>
              <Switch
                value={autoAccept}
                onValueChange={setAutoAccept}
                trackColor={{ false: theme.borderStrong, true: theme.accent }}
              />
            </View>

            <Pressable
              onPress={handleSave}
              style={[styles.saveBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[styles.saveText, { color: theme.accentInk }]}>{tr(lang, 'save')}</Text>
            </Pressable>
          </ScrollView>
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
  },
  title: { fontSize: 18, fontWeight: '700' },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: 18, gap: 16, paddingBottom: 32 },
  field: { gap: 7 },
  label: { fontSize: 13, fontWeight: '700' },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  hostBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
  },
  hostBtnText: { fontSize: 12.5, fontWeight: '700' },
  hint: { fontSize: 12, lineHeight: 17 },
  segmented: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    alignItems: 'center',
  },
  segText: { fontSize: 13.5, fontWeight: '700' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
  },
  switchLabel: { flex: 1, fontSize: 14.5, fontWeight: '600' },
  saveBtn: {
    marginTop: 6,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
  },
  saveText: { fontSize: 15.5, fontWeight: '700' },
});
