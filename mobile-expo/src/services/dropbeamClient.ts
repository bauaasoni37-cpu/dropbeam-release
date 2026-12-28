import { File, Paths } from 'expo-file-system';
import type {
  DeviceType,
  IncomingFileMeta,
  IncomingOffer,
  NetworkInterfaceInfo,
  OSKind,
  PeerInfo,
} from '../types';
import { safeId, toWsUrl } from '../utils';
import { saveToAndroidDownloads } from '../nativeServer';

export interface ClientCallbacks {
  onStatusChange: (status: 'connecting' | 'online' | 'offline') => void;
  onPeersChange: (peers: PeerInfo[]) => void;
  onTextReceived: (peerName: string, text: string, ts: number) => void;
  onClipboardReceived: (peerName: string, text: string, ts: number) => void;
  onIncomingOffer: (offer: IncomingOffer) => Promise<boolean>;
  onTransferUpdate: (update: {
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
    localUri?: string;
    mime?: string;
  }) => void;
}

interface OutgoingBatch {
  batchId: string;
  peerId: string;
  cancelled: boolean;
  resolveApproval?: (accepted: boolean) => void;
}

export class DropBeamClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private serverUrl = '';
  private room = 'local';
  private profile: { name: string; os: OSKind; deviceType: DeviceType } = {
    name: 'Device',
    os: 'android',
    deviceType: 'mobile',
  };
  private myPeerId: string | null = null;
  private peers = new Map<string, PeerInfo>();
  private outgoing = new Map<string, OutgoingBatch>();
  private disposed = false;

  constructor(private cb: ClientCallbacks) {}

  connect(serverUrl: string, room: string, profile: { name: string; os: OSKind; deviceType: DeviceType }) {
    this.disposed = false;
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.room = room || 'local';
    this.profile = profile;
    this._openSocket();
  }

  updateProfile(profile: { name: string; os: OSKind; deviceType: DeviceType }) {
    this.profile = profile;
    this._send({
      type: 'update-profile',
      name: profile.name,
      os: profile.os,
      deviceType: profile.deviceType,
    });
  }

  dispose() {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  async fetchNetworkInfo(): Promise<{ primaryUrl: string; interfaces: NetworkInterfaceInfo[] } | null> {
    if (!this.serverUrl) return null;
    try {
      const res = await fetch(`${this.serverUrl}/api/network-info`);
      if (!res.ok) return null;
      const json = await res.json();
      return {
        primaryUrl: json.primaryUrl || this.serverUrl,
        interfaces: Array.isArray(json.interfaces) ? json.interfaces : [],
      };
    } catch {
      return null;
    }
  }

  private _openSocket() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    if (!this.serverUrl || this.disposed) return;

    this.cb.onStatusChange('connecting');
    const ws = new WebSocket(toWsUrl(this.serverUrl));
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this._send({
        type: 'join',
        room: this.room,
        name: this.profile.name,
        os: this.profile.os,
        deviceType: this.profile.deviceType,
        browser: 'DropBeam Native',
      });
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let msg: any;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this._handleMessage(msg);
    };

    ws.onerror = () => {
      if (this.ws === ws) this.cb.onStatusChange('offline');
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.cb.onStatusChange('offline');
      if (!this.disposed) {
        this.reconnectTimer = setTimeout(() => this._openSocket(), 2500);
      }
    };
  }

  private _send(payload: Record<string, any>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private _relay(targetId: string, signal: Record<string, any>) {
    this._send({ type: 'signal', targetId, signal });
  }

  private _emitPeers() {
    this.cb.onPeersChange(Array.from(this.peers.values()));
  }

  private async _handleMessage(msg: any) {
    switch (msg.type) {
      case 'welcome': {
        this.myPeerId = msg.peerId;
        this.peers.clear();
        for (const p of msg.peers || []) {
          this.peers.set(p.id, p);
        }
        this.cb.onStatusChange('online');
        this._emitPeers();
        break;
      }
      case 'peer-joined': {
        if (msg.peer?.id) {
          this.peers.set(msg.peer.id, msg.peer);
          this._emitPeers();
        }
        break;
      }
      case 'peer-updated': {
        if (msg.peer?.id) {
          this.peers.set(msg.peer.id, msg.peer);
          this._emitPeers();
        }
        break;
      }
      case 'peer-left': {
        if (msg.peerId) {
          this.peers.delete(msg.peerId);
          this._emitPeers();
        }
        break;
      }
      case 'signal': {
        await this._handleRelay(msg.fromId, msg.signal);
        break;
      }
    }
  }

  private async _handleRelay(fromId: string, signal: any) {
    if (!signal || typeof signal !== 'object') return;
    const peer = this.peers.get(fromId);
    const peerName = peer?.name || 'Device';

    if (signal.kind === 'clipboard-sync') {
      this.cb.onClipboardReceived(peerName, String(signal.text || ''), Number(signal.ts) || Date.now());
      return;
    }

    if (signal.kind === 'text-message') {
      this.cb.onTextReceived(peerName, String(signal.text || ''), Number(signal.ts) || Date.now());
      return;
    }

    if (signal.kind === 'file-offer') {
      const files: IncomingFileMeta[] = Array.isArray(signal.files) ? signal.files : [];
      const accepted = await this.cb.onIncomingOffer({
        fromId,
        fromName: peerName,
        fromOs: peer?.os || 'unknown',
        batchId: signal.batchId,
        files,
      });
      this._relay(fromId, {
        kind: 'file-response',
        batchId: signal.batchId,
        accepted,
      });
      return;
    }

    if (signal.kind === 'file-response') {
      const batch = this.outgoing.get(signal.batchId);
      if (batch?.resolveApproval) {
        batch.resolveApproval(Boolean(signal.accepted));
      }
      return;
    }

    if (signal.kind === 'transfer-cancel') {
      const batch = this.outgoing.get(signal.batchId);
      if (batch) {
        batch.cancelled = true;
        batch.resolveApproval?.(false);
      }
      return;
    }

    if (signal.kind === 'file-ready') {
      await this._downloadReceivedFile(fromId, peerName, signal);
    }
  }

  sendClipboardToAll(text: string) {
    this._relay('*', {
      kind: 'clipboard-sync',
      id: safeId(),
      text: text.slice(0, 100000),
      ts: Date.now(),
    });
  }

  sendText(peerId: string, text: string) {
    this._relay(peerId, {
      kind: 'text-message',
      id: safeId(),
      text,
      ts: Date.now(),
    });
  }

  cancelBatch(batchId: string) {
    const batch = this.outgoing.get(batchId);
    if (!batch) return;
    batch.cancelled = true;
    batch.resolveApproval?.(false);
    this._relay(batch.peerId, { kind: 'transfer-cancel', batchId });
  }

  async sendFiles(
    peerId: string,
    files: Array<{ uri: string; name: string; size: number; mimeType?: string }>
  ) {
    if (files.length === 0) return;
    const peer = this.peers.get(peerId);
    const peerName = peer?.name || 'Device';
    const batchId = safeId();

    const metas: IncomingFileMeta[] = files.map((f) => ({
      id: safeId(),
      name: f.name,
      size: f.size || 0,
      mime: f.mimeType || 'application/octet-stream',
    }));

    const batch: OutgoingBatch = { batchId, peerId, cancelled: false };
    this.outgoing.set(batchId, batch);

    const queueId = `${batchId}:queue`;
    const totalSize = metas.reduce((sum, m) => sum + m.size, 0);
    this.cb.onTransferUpdate({
      id: queueId,
      batchId,
      peerId,
      peerName,
      direction: 'send',
      name: metas.length === 1 ? metas[0].name : `${metas.length} files`,
      size: totalSize,
      transferred: 0,
      speed: 0,
      status: 'waiting',
    });

    const accepted = await new Promise<boolean>((resolve) => {
      batch.resolveApproval = resolve;
      this._relay(peerId, {
        kind: 'file-offer',
        batchId,
        files: metas,
      });
    });

    if (!accepted || batch.cancelled) {
      this.outgoing.delete(batchId);
      this.cb.onTransferUpdate({
        id: queueId,
        batchId,
        peerId,
        peerName,
        direction: 'send',
        name: metas.length === 1 ? metas[0].name : `${metas.length} files`,
        size: totalSize,
        transferred: 0,
        speed: 0,
        status: batch.cancelled ? 'cancelled' : 'declined',
      });
      return;
    }

    for (let i = 0; i < files.length; i++) {
      if (batch.cancelled) break;
      const f = files[i];
      const meta = metas[i];
      const transferId = `${batchId}:${meta.id}`;
      const startTs = Date.now();

      this.cb.onTransferUpdate({
        id: transferId,
        batchId,
        peerId,
        peerName,
        direction: 'send',
        name: meta.name,
        size: meta.size,
        transferred: 0,
        speed: 0,
        status: 'active',
      });

      try {
        await this._uploadFileWithProgress(
          `${this.serverUrl}/api/blob/${meta.id}`,
          f.uri,
          meta.name,
          meta.mime,
          meta.size,
          (loaded, total) => {
            const elapsed = Math.max((Date.now() - startTs) / 1000, 0.05);
            this.cb.onTransferUpdate({
              id: transferId,
              batchId,
              peerId,
              peerName,
              direction: 'send',
              name: meta.name,
              size: total || meta.size,
              transferred: loaded,
              speed: loaded / elapsed,
              status: 'active',
            });
          }
        );

        this._relay(peerId, {
          kind: 'file-ready',
          batchId,
          fileId: meta.id,
          name: meta.name,
          size: meta.size,
          mime: meta.mime,
          downloadPath: `/api/blob/${meta.id}`,
        });

        this.cb.onTransferUpdate({
          id: transferId,
          batchId,
          peerId,
          peerName,
          direction: 'send',
          name: meta.name,
          size: meta.size,
          transferred: meta.size,
          speed: 0,
          status: 'done',
          mime: meta.mime,
        });
      } catch (err: any) {
        this.cb.onTransferUpdate({
          id: transferId,
          batchId,
          peerId,
          peerName,
          direction: 'send',
          name: meta.name,
          size: meta.size,
          transferred: 0,
          speed: 0,
          status: 'failed',
          error: err?.message || 'Upload failed',
        });
      }
    }

    this.outgoing.delete(batchId);
  }

  private _uploadFileWithProgress(
    uploadUrl: string,
    fileUri: string,
    name: string,
    mime: string,
    expectedSize: number,
    onProgress: (loaded: number, total: number) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', uploadUrl, true);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(name));
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        onProgress(ev.loaded, ev.total || expectedSize);
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(expectedSize, expectedSize);
          resolve();
        } else {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };

      xhr.onerror = () => reject(new Error('Network upload error'));
      xhr.send({ uri: fileUri, type: mime, name } as any);
    });
  }

  private async _downloadReceivedFile(fromId: string, peerName: string, signal: any) {
    const transferId = `${signal.batchId}:${signal.fileId}`;
    const name = String(signal.name || 'dropbeam-file').replace(/[\\/:*?"<>|]/g, '_');
    const size = Number(signal.size) || 0;
    const mime = String(signal.mime || 'application/octet-stream');
    const downloadUrl = `${this.serverUrl}${signal.downloadPath || `/api/blob/${signal.fileId}`}?name=${encodeURIComponent(name)}`;
    const startTs = Date.now();

    this.cb.onTransferUpdate({
      id: transferId,
      batchId: signal.batchId,
      peerId: fromId,
      peerName,
      direction: 'receive',
      name,
      size,
      transferred: 0,
      speed: 0,
      status: 'active',
    });

    try {
      const destFile = new File(Paths.document, `${Date.now()}-${name}`);
      const downloaded = await File.downloadFileAsync(downloadUrl, destFile, {
        idempotent: true,
      });

      // Best-effort copy into public Downloads/DropBeam/ on Android
      await saveToAndroidDownloads(downloaded.uri, name, mime);

      const elapsed = Math.max((Date.now() - startTs) / 1000, 0.05);
      this.cb.onTransferUpdate({
        id: transferId,
        batchId: signal.batchId,
        peerId: fromId,
        peerName,
        direction: 'receive',
        name,
        size,
        transferred: size,
        speed: size / elapsed,
        status: 'done',
        localUri: downloaded.uri,
        mime,
      });
    } catch (err: any) {
      this.cb.onTransferUpdate({
        id: transferId,
        batchId: signal.batchId,
        peerId: fromId,
        peerName,
        direction: 'receive',
        name,
        size,
        transferred: 0,
        speed: 0,
        status: 'failed',
        error: err?.message || 'Download failed',
      });
    }
  }
}
