import { Platform } from 'react-native';
import type { DeviceType, OSKind } from './types';

export function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function safeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function detectNativeOs(): { os: OSKind; deviceType: DeviceType; defaultName: string } {
  const num = Math.floor(10 + Math.random() * 89);
  if (Platform.OS === 'android') {
    return { os: 'android', deviceType: 'mobile', defaultName: `Android Phone ${num}` };
  }
  if (Platform.OS === 'ios') {
    return { os: 'ios', deviceType: 'mobile', defaultName: `iPhone ${num}` };
  }
  return { os: 'unknown', deviceType: 'desktop', defaultName: `DropBeam Device ${num}` };
}

export function getOsLabel(os: OSKind): string {
  switch (os) {
    case 'android': return 'Android';
    case 'ios': return 'iOS';
    case 'windows': return 'Windows';
    case 'macos': return 'macOS';
    case 'linux': return 'Linux';
    case 'chromeos': return 'ChromeOS';
    default: return 'Device';
  }
}

export function sanitizeRoom(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'local';
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

export function toWsUrl(httpUrl: string): string {
  if (httpUrl.startsWith('https://')) {
    return httpUrl.replace(/^https:\/\//i, 'wss://') + '/ws';
  }
  return httpUrl.replace(/^http:\/\//i, 'ws://') + '/ws';
}

export function buildPairUrl(baseUrl: string, room: string): string {
  const cleanBase = normalizeServerUrl(baseUrl).replace(/\/+$/, '');
  const cleanRoom = sanitizeRoom(room);
  if (!cleanBase) return '';
  return `${cleanBase}/?room=${encodeURIComponent(cleanRoom)}`;
}

export function parseDropBeamQr(raw: string): { serverUrl: string; room?: string } | null {
  const text = (raw || '').trim();
  if (!text || text.length > 512) return null;

  // Support optional JSON payload
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj.url === 'string') {
        const parsed = parseDropBeamQr(obj.url);
        if (!parsed) return null;
        return {
          serverUrl: parsed.serverUrl,
          room: typeof obj.room === 'string' ? sanitizeRoom(obj.room) : parsed.room,
        };
      }
    } catch {
      return null;
    }
  }

  // Allow bare IP:port like 192.168.43.1:3456
  const candidate = /^https?:\/\//i.test(text)
    ? text
    : /^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?(?:\/.*)?$/.test(text)
    ? `http://${text}`
    : '';
  if (!candidate) return null;

  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const serverUrl = `${u.protocol}//${u.host}`;
    const roomParam = u.searchParams.get('room');
    return {
      serverUrl,
      room: roomParam ? sanitizeRoom(roomParam) : undefined,
    };
  } catch {
    return null;
  }
}
