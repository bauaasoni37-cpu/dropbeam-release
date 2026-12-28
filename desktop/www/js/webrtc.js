import { createCrc32, decodeSdpCode, encodeSdpCode, safeUuid } from './utils.js';

const STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const BUFFER_HIGH_WATERMARK = 4 * 1024 * 1024; // 4 MB
const BUFFER_LOW_THRESHOLD = 1 * 1024 * 1024; // 1 MB

export class WebRtcManager {
  constructor({ sendSignal, getIceMode, getChunkSize, callbacks }) {
    this.sendSignal = sendSignal;
    this.getIceMode = getIceMode;
    this.getChunkSize = getChunkSize;
    this.cb = callbacks;

    this.myPeerId = null;
    this.peers = new Map(); // peerId -> PeerConnectionState
    this.outgoingBatches = new Map(); // batchId -> { peerId, files, cancelled, resolveApproval }
    this.incomingBatches = new Map(); // batchId -> { peerId, filesById, activeFileId, activeChunks, activeReceived, activeCrc, accepted }
    this.manualPc = null;
    this.manualPeerId = 'manual-direct-peer';
  }

  setSelfId(id) {
    this.myPeerId = id;
  }

  getRtcConfig() {
    const mode = this.getIceMode();
    return {
      iceServers: mode === 'stun' ? STUN_SERVERS : [],
      iceCandidatePoolSize: 4,
    };
  }

  getPeerState(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return 'idle';
    if (entry.channel && entry.channel.readyState === 'open') return 'connected';
    const cs = entry.pc.connectionState;
    if (cs === 'connected') return 'connected';
    if (cs === 'connecting' || cs === 'new') return 'connecting';
    return 'idle';
  }

  ensurePeer(peerId) {
    if (this.peers.has(peerId)) return this.peers.get(peerId);

    const pc = new RTCPeerConnection(this.getRtcConfig());
    const polite = this.myPeerId ? this.myPeerId.localeCompare(peerId) > 0 : true;
    const state = {
      peerId,
      pc,
      channel: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      openWaiters: [],
      pendingIce: [],
      isManual: false,
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !state.isManual) {
        this.sendSignal(peerId, { type: 'candidate', candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      const s = this.getPeerState(peerId);
      this.cb.onPeerStateChange?.(peerId, s);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this._rejectOpenWaiters(state, new Error('Connection closed'));
      }
    };

    pc.ondatachannel = (event) => {
      this._attachChannel(state, event.channel);
    };

    this.peers.set(peerId, state);
    return state;
  }

  _attachChannel(state, channel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
    state.channel = channel;

    channel.onopen = () => {
      this.cb.onPeerStateChange?.(state.peerId, 'connected');
      const waiters = state.openWaiters.splice(0);
      for (const w of waiters) w.resolve(channel);
    };

    channel.onclose = () => {
      this.cb.onPeerStateChange?.(state.peerId, 'idle');
      this._rejectOpenWaiters(state, new Error('DataChannel closed'));
    };

    channel.onerror = () => {
      this.cb.onPeerStateChange?.(state.peerId, 'idle');
    };

    channel.onmessage = (event) => {
      this._handleMessage(state.peerId, event.data);
    };
  }

  _rejectOpenWaiters(state, err) {
    const waiters = state.openWaiters.splice(0);
    for (const w of waiters) w.reject(err);
  }

  async connectAndWait(peerId, timeoutMs = 15000) {
    const state = this.ensurePeer(peerId);
    if (state.channel && state.channel.readyState === 'open') {
      return state.channel;
    }

    const waitPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('WebRTC connection timeout'));
      }, timeoutMs);
      state.openWaiters.push({
        resolve: (ch) => {
          clearTimeout(timer);
          resolve(ch);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });

    if (!state.channel && !state.isManual) {
      const channel = state.pc.createDataChannel('dropbeam', { ordered: true });
      this._attachChannel(state, channel);
      await this._sendOffer(state);
    }

    return waitPromise;
  }

  async _sendOffer(state) {
    try {
      state.makingOffer = true;
      this.cb.onPeerStateChange?.(state.peerId, 'connecting');
      const offer = await state.pc.createOffer();
      if (state.pc.signalingState !== 'stable') return;
      await state.pc.setLocalDescription(offer);
      this.sendSignal(state.peerId, { type: 'description', description: state.pc.localDescription });
    } catch (err) {
      this.cb.onError?.(err);
    } finally {
      state.makingOffer = false;
    }
  }

  async handleSignal(fromId, signal) {
    if (!signal || typeof signal !== 'object') return;
    const state = this.ensurePeer(fromId);
    const { pc } = state;

    try {
      if (signal.type === 'description' && signal.description) {
        const desc = signal.description;
        const offerCollision =
          desc.type === 'offer' && (state.makingOffer || pc.signalingState !== 'stable');

        state.ignoreOffer = !state.polite && offerCollision;
        if (state.ignoreOffer) return;

        await pc.setRemoteDescription(desc);

        // Flush any queued ICE candidates
        while (state.pendingIce.length > 0) {
          const cand = state.pendingIce.shift();
          try {
            await pc.addIceCandidate(cand);
          } catch {}
        }

        if (desc.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.sendSignal(fromId, { type: 'description', description: pc.localDescription });
        }
      } else if (signal.type === 'candidate' && signal.candidate) {
        if (pc.remoteDescription) {
          try {
            await pc.addIceCandidate(signal.candidate);
          } catch (err) {
            if (!state.ignoreOffer) console.warn('ICE add error:', err);
          }
        } else {
          state.pendingIce.push(signal.candidate);
        }
      }
    } catch (err) {
      console.warn('Signal handling error:', err);
    }
  }

  disconnectPeer(peerId) {
    const state = this.peers.get(peerId);
    if (!state) return;
    this._rejectOpenWaiters(state, new Error('Peer disconnected'));
    try {
      state.channel?.close();
      state.pc.close();
    } catch {}
    this.peers.delete(peerId);
  }

  disconnectAll() {
    for (const peerId of Array.from(this.peers.keys())) {
      this.disconnectPeer(peerId);
    }
  }

  // Send JSON control frame
  _sendControl(channel, payload) {
    if (channel.readyState !== 'open') throw new Error('DataChannel is not open');
    channel.send(JSON.stringify(payload));
  }

  // Wait until send buffer drains below high watermark
  async _waitForDrain(channel) {
    if (channel.bufferedAmount < BUFFER_HIGH_WATERMARK) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        channel.removeEventListener('bufferedamountlow', finish);
        clearTimeout(fallback);
        resolve();
      };
      channel.addEventListener('bufferedamountlow', finish, { once: true });
      const fallback = setTimeout(finish, 80);
    });
  }

  async sendText(peerId, text) {
    const channel = await this.connectAndWait(peerId);
    const msg = {
      type: 'text-message',
      id: safeUuid(),
      text,
      ts: Date.now(),
    };
    this._sendControl(channel, msg);
    return msg;
  }

  async sendFiles(peerId, fileList) {
    const files = Array.from(fileList).filter((f) => f && f.size >= 0);
    if (files.length === 0) return;

    const batchId = safeUuid();
    const entries = files.map((file) => ({
      id: safeUuid(),
      file,
      name: file.name,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      relativePath: file.webkitRelativePath || file.name,
    }));

    const batch = {
      batchId,
      peerId,
      entries,
      cancelled: false,
      resolveApproval: null,
    };
    this.outgoingBatches.set(batchId, batch);

    const firstTransferId = `${batchId}:queue`;
    this.cb.onTransferUpdate?.({
      id: firstTransferId,
      batchId,
      peerId,
      direction: 'send',
      name: entries.length === 1 ? entries[0].name : `${entries.length} files`,
      size: entries.reduce((sum, e) => sum + e.size, 0),
      transferred: 0,
      status: 'connecting',
      speed: 0,
      eta: 0,
    });

    let channel;
    try {
      channel = await this.connectAndWait(peerId);
    } catch (err) {
      this.outgoingBatches.delete(batchId);
      this.cb.onTransferUpdate?.({
        id: firstTransferId,
        batchId,
        peerId,
        direction: 'send',
        status: 'failed',
        error: err.message,
      });
      throw err;
    }

    if (batch.cancelled) {
      this.outgoingBatches.delete(batchId);
      return;
    }

    // Ask recipient to accept batch
    this.cb.onTransferUpdate?.({
      id: firstTransferId,
      batchId,
      peerId,
      direction: 'send',
      status: 'waiting',
    });

    const approvalPromise = new Promise((resolve) => {
      batch.resolveApproval = resolve;
    });

    this._sendControl(channel, {
      type: 'batch-offer',
      batchId,
      files: entries.map((e) => ({
        id: e.id,
        name: e.name,
        size: e.size,
        mime: e.mime,
        relativePath: e.relativePath,
      })),
    });

    const accepted = await approvalPromise;
    if (!accepted || batch.cancelled) {
      this.outgoingBatches.delete(batchId);
      this.cb.onTransferUpdate?.({
        id: firstTransferId,
        batchId,
        peerId,
        direction: 'send',
        status: batch.cancelled ? 'cancelled' : 'declined',
      });
      return;
    }

    // Remove queue placeholder, stream each file
    this.cb.onTransferRemove?.(firstTransferId);
    const chunkSize = this.getChunkSize() || 65536;

    for (const entry of entries) {
      if (batch.cancelled || channel.readyState !== 'open') break;
      await this._sendSingleFile(channel, batch, entry, chunkSize);
    }

    this.outgoingBatches.delete(batchId);
  }

  async _sendSingleFile(channel, batch, entry, chunkSize) {
    const transferId = `${batch.batchId}:${entry.id}`;
    const crc = createCrc32();
    const startTime = performance.now();
    let offset = 0;
    let lastEmit = 0;

    this._sendControl(channel, {
      type: 'file-start',
      batchId: batch.batchId,
      fileId: entry.id,
      name: entry.name,
      size: entry.size,
      mime: entry.mime,
    });

    this.cb.onTransferUpdate?.({
      id: transferId,
      batchId: batch.batchId,
      peerId: batch.peerId,
      direction: 'send',
      name: entry.name,
      size: entry.size,
      transferred: 0,
      status: 'active',
      speed: 0,
      eta: 0,
    });

    while (offset < entry.size) {
      if (batch.cancelled || channel.readyState !== 'open') {
        this.cb.onTransferUpdate?.({
          id: transferId,
          batchId: batch.batchId,
          peerId: batch.peerId,
          direction: 'send',
          name: entry.name,
          size: entry.size,
          transferred: offset,
          status: 'cancelled',
        });
        return;
      }

      if (channel.bufferedAmount >= BUFFER_HIGH_WATERMARK) {
        await this._waitForDrain(channel);
      }

      const slice = entry.file.slice(offset, offset + chunkSize);
      const buffer = await slice.arrayBuffer();
      crc.update(buffer);
      channel.send(buffer);
      offset += buffer.byteLength;

      const now = performance.now();
      if (now - lastEmit > 90 || offset >= entry.size) {
        lastEmit = now;
        const elapsedSec = Math.max((now - startTime) / 1000, 0.001);
        const speed = offset / elapsedSec;
        const eta = speed > 0 ? (entry.size - offset) / speed : 0;
        this.cb.onTransferUpdate?.({
          id: transferId,
          batchId: batch.batchId,
          peerId: batch.peerId,
          direction: 'send',
          name: entry.name,
          size: entry.size,
          transferred: offset,
          status: 'active',
          speed,
          eta,
        });
      }
    }

    const digest = crc.digest();
    this._sendControl(channel, {
      type: 'file-end',
      batchId: batch.batchId,
      fileId: entry.id,
      crc32: digest,
    });

    this.cb.onTransferComplete?.({
      id: transferId,
      batchId: batch.batchId,
      peerId: batch.peerId,
      direction: 'send',
      name: entry.name,
      size: entry.size,
      mime: entry.mime,
      crc32: digest,
      verified: true,
    });
  }

  cancelBatch(batchId) {
    const out = this.outgoingBatches.get(batchId);
    if (out) {
      out.cancelled = true;
      out.resolveApproval?.(false);
      const state = this.peers.get(out.peerId);
      if (state?.channel?.readyState === 'open') {
        try {
          this._sendControl(state.channel, { type: 'transfer-cancel', batchId });
        } catch {}
      }
      return;
    }

    const inc = this.incomingBatches.get(batchId);
    if (inc) {
      const state = this.peers.get(inc.peerId);
      if (state?.channel?.readyState === 'open') {
        try {
          this._sendControl(state.channel, { type: 'transfer-cancel', batchId });
        } catch {}
      }
      if (inc.activeFileId) {
        this.cb.onTransferUpdate?.({
          id: `${batchId}:${inc.activeFileId}`,
          batchId,
          peerId: inc.peerId,
          direction: 'receive',
          status: 'cancelled',
        });
      }
      this.incomingBatches.delete(batchId);
    }
  }

  async _handleMessage(peerId, data) {
    if (typeof data === 'string') {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'text-message': {
          this.cb.onTextReceived?.(peerId, msg);
          break;
        }

        case 'batch-offer': {
          const batchId = msg.batchId;
          const files = Array.isArray(msg.files) ? msg.files : [];
          const accepted = await this.cb.onIncomingBatchOffer?.(peerId, batchId, files);
          const state = this.peers.get(peerId);
          if (accepted) {
            const filesById = new Map();
            for (const f of files) filesById.set(f.id, f);
            this.incomingBatches.set(batchId, {
              peerId,
              filesById,
              activeFileId: null,
              activeMeta: null,
              activeChunks: [],
              activeReceived: 0,
              activeCrc: null,
              activeStartTime: 0,
              lastEmit: 0,
              remainingCount: files.length,
            });
          }
          if (state?.channel?.readyState === 'open') {
            this._sendControl(state.channel, {
              type: 'batch-response',
              batchId,
              accepted: Boolean(accepted),
            });
          }
          break;
        }

        case 'batch-response': {
          const batch = this.outgoingBatches.get(msg.batchId);
          if (batch && batch.resolveApproval) {
            batch.resolveApproval(Boolean(msg.accepted));
          }
          break;
        }

        case 'file-start': {
          const inc = this.incomingBatches.get(msg.batchId);
          if (!inc) return;
          inc.activeFileId = msg.fileId;
          inc.activeMeta = {
            id: msg.fileId,
            name: msg.name || 'file',
            size: Number(msg.size) || 0,
            mime: msg.mime || 'application/octet-stream',
          };
          inc.activeChunks = [];
          inc.activeReceived = 0;
          inc.activeCrc = createCrc32();
          inc.activeStartTime = performance.now();
          inc.lastEmit = 0;

          this.cb.onTransferUpdate?.({
            id: `${msg.batchId}:${msg.fileId}`,
            batchId: msg.batchId,
            peerId,
            direction: 'receive',
            name: inc.activeMeta.name,
            size: inc.activeMeta.size,
            transferred: 0,
            status: 'active',
            speed: 0,
            eta: 0,
          });
          break;
        }

        case 'file-end': {
          const inc = this.incomingBatches.get(msg.batchId);
          if (!inc || inc.activeFileId !== msg.fileId) return;
          const computed = inc.activeCrc.digest();
          const verified = !msg.crc32 || msg.crc32 === computed;
          const blob = new Blob(inc.activeChunks, { type: inc.activeMeta.mime });
          const transferId = `${msg.batchId}:${msg.fileId}`;

          this.cb.onTransferComplete?.({
            id: transferId,
            batchId: msg.batchId,
            peerId,
            direction: 'receive',
            name: inc.activeMeta.name,
            size: inc.activeMeta.size,
            mime: inc.activeMeta.mime,
            crc32: computed,
            verified,
            blob,
          });

          inc.activeChunks = [];
          inc.activeFileId = null;
          inc.activeMeta = null;
          inc.remainingCount -= 1;
          if (inc.remainingCount <= 0) {
            this.incomingBatches.delete(msg.batchId);
          }
          break;
        }

        case 'transfer-cancel': {
          const out = this.outgoingBatches.get(msg.batchId);
          if (out) {
            out.cancelled = true;
            out.resolveApproval?.(false);
          }
          const inc = this.incomingBatches.get(msg.batchId);
          if (inc) {
            if (inc.activeFileId) {
              this.cb.onTransferUpdate?.({
                id: `${msg.batchId}:${inc.activeFileId}`,
                batchId: msg.batchId,
                peerId,
                direction: 'receive',
                status: 'cancelled',
              });
            }
            this.incomingBatches.delete(msg.batchId);
          }
          break;
        }

        default:
          break;
      }
      return;
    }

    // Binary chunk
    if (data instanceof ArrayBuffer) {
      let targetBatchId = null;
      let targetBatch = null;
      for (const [bId, inc] of this.incomingBatches.entries()) {
        if (inc.peerId === peerId && inc.activeFileId) {
          targetBatchId = bId;
          targetBatch = inc;
          break;
        }
      }
      if (!targetBatch) return;

      targetBatch.activeChunks.push(data);
      targetBatch.activeReceived += data.byteLength;
      targetBatch.activeCrc.update(data);

      const now = performance.now();
      if (now - targetBatch.lastEmit > 90 || targetBatch.activeReceived >= targetBatch.activeMeta.size) {
        targetBatch.lastEmit = now;
        const elapsedSec = Math.max((now - targetBatch.activeStartTime) / 1000, 0.001);
        const speed = targetBatch.activeReceived / elapsedSec;
        const remaining = Math.max(0, targetBatch.activeMeta.size - targetBatch.activeReceived);
        const eta = speed > 0 ? remaining / speed : 0;

        this.cb.onTransferUpdate?.({
          id: `${targetBatchId}:${targetBatch.activeFileId}`,
          batchId: targetBatchId,
          peerId,
          direction: 'receive',
          name: targetBatch.activeMeta.name,
          size: targetBatch.activeMeta.size,
          transferred: targetBatch.activeReceived,
          status: 'active',
          speed,
          eta,
        });
      }
    }
  }

  // ===== Serverless Manual SDP Pairing =====
  _waitForIceComplete(pc, timeoutMs = 6000) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        pc.removeEventListener('icegatheringstatechange', onState);
        clearTimeout(timer);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      pc.addEventListener('icegatheringstatechange', onState);
      const timer = setTimeout(done, timeoutMs);
    });
  }

  async createManualOffer() {
    this.disconnectPeer(this.manualPeerId);
    const pc = new RTCPeerConnection(this.getRtcConfig());
    const state = {
      peerId: this.manualPeerId,
      pc,
      channel: null,
      polite: false,
      makingOffer: false,
      ignoreOffer: false,
      openWaiters: [],
      pendingIce: [],
      isManual: true,
    };
    this.peers.set(this.manualPeerId, state);

    pc.onconnectionstatechange = () => {
      this.cb.onPeerStateChange?.(this.manualPeerId, this.getPeerState(this.manualPeerId));
    };

    const ch = pc.createDataChannel('dropbeam-manual', { ordered: true });
    this._attachChannel(state, ch);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this._waitForIceComplete(pc);
    return encodeSdpCode(pc.localDescription);
  }

  async acceptManualOffer(offerCode) {
    const remoteDesc = decodeSdpCode(offerCode);
    this.disconnectPeer(this.manualPeerId);
    const pc = new RTCPeerConnection(this.getRtcConfig());
    const state = {
      peerId: this.manualPeerId,
      pc,
      channel: null,
      polite: true,
      makingOffer: false,
      ignoreOffer: false,
      openWaiters: [],
      pendingIce: [],
      isManual: true,
    };
    this.peers.set(this.manualPeerId, state);

    pc.onconnectionstatechange = () => {
      this.cb.onPeerStateChange?.(this.manualPeerId, this.getPeerState(this.manualPeerId));
    };
    pc.ondatachannel = (event) => {
      this._attachChannel(state, event.channel);
    };

    await pc.setRemoteDescription(remoteDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this._waitForIceComplete(pc);
    return encodeSdpCode(pc.localDescription);
  }

  async applyManualAnswer(answerCode) {
    const state = this.peers.get(this.manualPeerId);
    if (!state) throw new Error('Create an offer first');
    const remoteDesc = decodeSdpCode(answerCode);
    await state.pc.setRemoteDescription(remoteDesc);
  }
}
