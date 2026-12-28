export type OSKind = 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'chromeos' | 'unknown';
export type DeviceType = 'mobile' | 'tablet' | 'desktop';
export type ThemePreference = 'system' | 'light' | 'dark';
export type LanguageCode = 'en' | 'hi';

export interface PeerInfo {
  id: string;
  name: string;
  os: OSKind;
  deviceType: DeviceType;
  browser: string;
  joinedAt?: number;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  type: string;
  label: string;
  url: string;
}

export interface TransferItem {
  id: string;
  batchId: string;
  peerId: string;
  peerName: string;
  direction: 'send' | 'receive';
  name: string;
  size: number;
  transferred: number;
  speed: number;
  status: 'waiting' | 'active' | 'done' | 'declined' | 'cancelled' | 'failed';
  error?: string;
}

export interface HistoryItem {
  id: string;
  kind: 'file' | 'text';
  direction: 'send' | 'receive';
  peerName: string;
  title: string;
  size?: number;
  mime?: string;
  localUri?: string;
  text?: string;
  timestamp: number;
}

export interface IncomingFileMeta {
  id: string;
  name: string;
  size: number;
  mime: string;
}

export interface IncomingOffer {
  fromId: string;
  fromName: string;
  fromOs: OSKind;
  batchId: string;
  files: IncomingFileMeta[];
}

export interface AppSettings {
  deviceName: string;
  serverUrl: string; // empty = local built-in Hotspot server on Android
  room: string;
  theme: ThemePreference;
  lang: LanguageCode;
  autoAccept: boolean;
}
