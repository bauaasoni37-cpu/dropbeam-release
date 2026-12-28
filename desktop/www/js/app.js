import { applyTranslations, getLang, initLanguage, setLang, t } from './i18n.js';
import { detectDeviceInfo, getDeviceIconSvg, getOsLabel, getSavedDeviceName, saveDeviceName } from './device.js';
import { escapeHtml, formatBytes, formatEta, formatSpeed, isLikelyUrl, playChime, safeUuid } from './utils.js';
import { WebRtcManager } from './webrtc.js';

// ===== Preferences & State =====
const deviceInfo = detectDeviceInfo();
let deviceName = getSavedDeviceName(deviceInfo);

const prefs = {
  iceMode: loadPref('dropbeam-ice-mode', 'lan'),
  chunkSize: Number(loadPref('dropbeam-chunk-size', '65536')) || 65536,
  autoAccept: loadPref('dropbeam-auto-accept', 'false') === 'true',
  sound: loadPref('dropbeam-sound', 'true') !== 'false',
  room: (() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('room');
      if (fromUrl) {
        const cleaned = fromUrl.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
        if (cleaned) {
          localStorage.setItem('dropbeam-room', cleaned);
          return cleaned;
        }
      }
    } catch {}
    return loadPref('dropbeam-room', 'local') || 'local';
  })(),
};

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function savePref(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {}
}

let ws = null;
let myPeerId = null;
let reconnectTimer = null;
let selectedPeerId = null;
const peersMap = new Map(); // id -> { id, name, os, deviceType, browser, rtcState }
const trustedPeers = new Set();
const activeTransfers = new Map(); // transferId -> state
const blobUrlsToRevoke = [];
let networkInfo = null;
let deferredInstallPrompt = null;

// ===== Modern Web Guidance Fallbacks =====
function installDialogLightDismissFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

function installInvokerCommandsFallback() {
  if ('CommandEvent' in window) return;
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const btn = event.target.closest('button[command][commandfor]');
    if (!btn) return;
    const cmd = btn.getAttribute('command');
    const target = document.getElementById(btn.getAttribute('commandfor'));
    if (!target) return;

    if (cmd === 'show-modal' && typeof target.showModal === 'function') {
      target.showModal();
    } else if (cmd === 'close' && typeof target.close === 'function') {
      target.close();
    } else if (cmd.startsWith('--copy')) {
      handleCopy(btn, target);
    }
  });
}

// ===== Copy Button Logic (Modern Web Guidance) =====
const copyTimers = new WeakMap();
let lastCopyMessage = '';

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

async function handleCopy(button, target) {
  const text = target.matches('input, textarea') ? target.value : (target.innerText || target.textContent || '').trim();
  if (!text) return;
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      ok = true;
    } else {
      ok = legacyCopy(text);
    }
  } catch {
    ok = legacyCopy(text);
  }
  reportCopy(button, ok);
}

function reportCopy(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');
  let msg = ok ? t('copied') : t('copyFailed');
  if (msg === lastCopyMessage) msg += '\u00A0';
  lastCopyMessage = msg;
  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  if (tip) requestAnimationFrame(() => { tip.textContent = msg; });
  copyTimers.set(button, setTimeout(() => {
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    if (tip) tip.textContent = '';
  }, 2000));
}

if ('CommandEvent' in window) {
  document.addEventListener('command', (event) => {
    if (event.command.startsWith('--copy')) {
      handleCopy(event.source, event.target);
    }
  }, true);
}

// ===== Color Scheme Helpers (Modern Web Guidance) =====
function getStoredScheme() {
  try {
    const v = localStorage.getItem('dropbeam-color-scheme');
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function applyColorScheme(mode) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (mode === 'light' || mode === 'dark') {
    if (meta) meta.content = mode;
    savePref('dropbeam-color-scheme', mode);
  } else {
    if (meta) meta.content = 'light dark';
    try { localStorage.removeItem('dropbeam-color-scheme'); } catch {}
  }
}

window.addEventListener('storage', (e) => {
  if (e.key === 'dropbeam-color-scheme') {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.content = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
  }
});

// ===== Toast =====
function showToast(message) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  region.append(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

// ===== WebRTC Manager =====
const rtc = new WebRtcManager({
  sendSignal: (targetId, signal) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'signal', targetId, signal }));
    }
  },
  getIceMode: () => prefs.iceMode,
  getChunkSize: () => prefs.chunkSize,
  callbacks: {
    onPeerStateChange: (peerId, state) => {
      if (peerId === rtc.manualPeerId && state === 'connected' && !peersMap.has(peerId)) {
        peersMap.set(peerId, {
          id: peerId,
          name: t('directPeerName'),
          os: 'unknown',
          deviceType: 'desktop',
          browser: 'Direct P2P',
          rtcState: 'connected',
        });
        selectedPeerId = peerId;
        const statusEl = document.getElementById('manual-pair-status');
        if (statusEl) statusEl.textContent = t('manualConnected');
        showToast(t('manualConnected'));
      }
      const peer = peersMap.get(peerId);
      if (peer) {
        peer.rtcState = state;
      }
      renderPeers();
      updateSelectedPeerHint();
    },

    onIncomingBatchOffer: async (peerId, batchId, files) => {
      if (prefs.autoAccept || trustedPeers.has(peerId)) return true;
      return promptIncomingBatch(peerId, files);
    },

    onTransferUpdate: (info) => {
      const existing = activeTransfers.get(info.id) || {};
      activeTransfers.set(info.id, { ...existing, ...info });
      if (info.status === 'declined') {
        showToast(t('declinedToast'));
        setTimeout(() => {
          activeTransfers.delete(info.id);
          renderActiveTransfers();
        }, 2500);
      } else if (info.status === 'cancelled' || info.status === 'failed') {
        if (info.status === 'failed') showToast(t('transferFailed'));
        setTimeout(() => {
          activeTransfers.delete(info.id);
          renderActiveTransfers();
        }, 2500);
      }
      renderActiveTransfers();
    },

    onTransferRemove: (id) => {
      activeTransfers.delete(id);
      renderActiveTransfers();
    },

    onTransferComplete: (info) => {
      activeTransfers.delete(info.id);
      renderActiveTransfers();
      addFileHistoryItem(info);
      if (prefs.sound) playChime();
      if (info.direction === 'receive' && info.blob) {
        triggerDownload(info.blob, info.name);
        showToast(`${t('fileSavedToast')} ${info.name}`);
      }
    },

    onTextReceived: (peerId, msg) => {
      const peer = peersMap.get(peerId);
      addTextHistoryItem({
        id: msg.id || safeUuid(),
        direction: 'receive',
        peerName: peer?.name || 'Device',
        text: msg.text || '',
        ts: msg.ts || Date.now(),
      });
      if (prefs.sound) playChime();
      showToast(t('textReceivedToast'));
    },

    onError: (err) => {
      console.warn('WebRTC error:', err);
    },
  },
});

// ===== Incoming Transfer Approval Dialog =====
let pendingIncomingQueue = Promise.resolve();

function promptIncomingBatch(peerId, files) {
  return new Promise((resolve) => {
    pendingIncomingQueue = pendingIncomingQueue.then(
      () =>
        new Promise((next) => {
          const dialog = document.getElementById('dialog-incoming');
          const peer = peersMap.get(peerId);
          const totalBytes = files.reduce((s, f) => s + (Number(f.size) || 0), 0);

          document.getElementById('incoming-os-badge').innerHTML = getDeviceIconSvg(peer?.os, peer?.deviceType);
          document.getElementById('incoming-sender-name').textContent = peer?.name || 'Device';
          document.getElementById('incoming-total-meta').textContent = `${files.length} ${t('filesCount')} • ${formatBytes(totalBytes)}`;

          const list = document.getElementById('incoming-files-list');
          list.innerHTML = '';
          for (const f of files.slice(0, 30)) {
            const li = document.createElement('li');
            const nameSpan = document.createElement('span');
            nameSpan.textContent = f.name || 'file';
            const sizeSpan = document.createElement('span');
            sizeSpan.textContent = formatBytes(f.size);
            li.append(nameSpan, sizeSpan);
            list.append(li);
          }
          if (files.length > 30) {
            const li = document.createElement('li');
            li.textContent = `+ ${files.length - 30} more…`;
            list.append(li);
          }

          const trustCheckbox = document.getElementById('incoming-trust-device');
          trustCheckbox.checked = false;

          const onClose = () => {
            const choice = dialog.returnValue;
            dialog.returnValue = ''; // Reset per Modern Web Guidance
            const accepted = choice === 'accept';
            if (accepted && trustCheckbox.checked) {
              trustedPeers.add(peerId);
            }
            resolve(accepted);
            next();
          };
          dialog.addEventListener('close', onClose, { once: true });
          dialog.showModal();
        })
    );
  });
}

function triggerDownload(blob, filename) {
  const safeName = filename || 'download';
  if (window.DropBeamBridge && typeof window.DropBeamBridge.saveBase64File === 'function') {
    const reader = new FileReader();
    reader.onloadend = () => {
      try {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
        window.DropBeamBridge.saveBase64File(safeName, blob.type || 'application/octet-stream', base64);
      } catch (err) {
        console.warn('Native Android download failed:', err);
      }
    };
    reader.readAsDataURL(blob);
    return;
  }

  const url = URL.createObjectURL(blob);
  blobUrlsToRevoke.push(url);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
}

// ===== WebSocket Signaling =====
function setConnectionUi(state, extraText = '') {
  const chip = document.getElementById('connection-status');
  const label = document.getElementById('connection-label');
  if (!chip || !label) return;
  chip.dataset.state = state;
  if (state === 'online') {
    label.textContent = extraText || t('statusOnline');
  } else if (state === 'offline') {
    label.textContent = t('statusOffline');
  } else {
    label.textContent = t('statusConnecting');
  }
}

function connectWebSocket() {
  clearTimeout(reconnectTimer);
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    ws.close();
  }

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProto}//${window.location.host}/ws`;
  setConnectionUi('connecting');

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    ws.send(
      JSON.stringify({
        type: 'join',
        room: prefs.room,
        name: deviceName,
        os: deviceInfo.os,
        deviceType: deviceInfo.deviceType,
        browser: deviceInfo.browser,
      })
    );
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'welcome': {
        myPeerId = msg.peerId;
        rtc.setSelfId(myPeerId);
        // Preserve manual direct peer if active
        const manualPeer = peersMap.get(rtc.manualPeerId);
        peersMap.clear();
        if (manualPeer) peersMap.set(rtc.manualPeerId, manualPeer);

        for (const p of msg.peers || []) {
          peersMap.set(p.id, { ...p, rtcState: 'idle' });
        }
        if (selectedPeerId && !peersMap.has(selectedPeerId)) {
          selectedPeerId = null;
        }
        if (!selectedPeerId && peersMap.size === 1) {
          selectedPeerId = peersMap.keys().next().value;
        }
        updateOnlineBadge();
        renderPeers();
        updateSelectedPeerHint();
        break;
      }

      case 'peer-joined': {
        const p = msg.peer;
        peersMap.set(p.id, { ...p, rtcState: 'idle' });
        if (!selectedPeerId) selectedPeerId = p.id;
        updateOnlineBadge();
        renderPeers();
        updateSelectedPeerHint();
        break;
      }

      case 'peer-updated': {
        const p = msg.peer;
        const prev = peersMap.get(p.id);
        peersMap.set(p.id, { ...p, rtcState: prev?.rtcState || 'idle' });
        renderPeers();
        updateSelectedPeerHint();
        break;
      }

      case 'peer-left': {
        peersMap.delete(msg.peerId);
        rtc.disconnectPeer(msg.peerId);
        if (selectedPeerId === msg.peerId) {
          selectedPeerId = peersMap.size > 0 ? peersMap.keys().next().value : null;
        }
        updateOnlineBadge();
        renderPeers();
        updateSelectedPeerHint();
        break;
      }

      case 'signal': {
        if (msg.signal && typeof msg.signal === 'object' && typeof msg.signal.kind === 'string') {
          handleRelaySignal(msg.fromId, msg.signal);
        } else {
          rtc.handleSignal(msg.fromId, msg.signal);
        }
        break;
      }

      default:
        break;
    }
  };

  ws.onclose = () => {
    setConnectionUi('offline');
    reconnectTimer = setTimeout(connectWebSocket, 2500);
  };

  ws.onerror = () => {
    setConnectionUi('offline');
  };
}

function updateOnlineBadge() {
  const count = peersMap.size;
  setConnectionUi('online', count > 0 ? `${count} ${t('statusOnlineCount')}` : t('statusOnline'));
}

// ===== Rendering =====
function renderSelf() {
  document.getElementById('self-name-display').textContent = deviceName;
  document.getElementById('self-os-display').textContent = `${deviceInfo.osLabel} • ${deviceInfo.browser}`;
  document.getElementById('self-os-icon').innerHTML = getDeviceIconSvg(deviceInfo.os, deviceInfo.deviceType);
  document.getElementById('ice-mode-indicator').textContent =
    prefs.iceMode === 'stun' ? t('iceWithStun') : t('iceLanOnly');
}

function renderPeers() {
  const orbit = document.getElementById('peer-orbit');
  const cards = document.getElementById('peer-cards');
  const listWrap = document.getElementById('peer-list-wrap');
  const emptyMsg = document.getElementById('radar-empty');

  orbit.innerHTML = '';
  cards.innerHTML = '';

  const list = Array.from(peersMap.values());
  if (list.length === 0) {
    emptyMsg.hidden = false;
    listWrap.hidden = true;
    return;
  }

  emptyMsg.hidden = true;
  listWrap.hidden = false;

  // Compute balanced orbit coordinates around radar center (50%, 52%)
  const count = list.length;
  list.forEach((peer, idx) => {
    const isSelected = peer.id === selectedPeerId;
    const angleDeg = count === 1 ? -90 : -90 + (360 / count) * idx + (count === 2 ? 45 : 0);
    const angleRad = (angleDeg * Math.PI) / 180;
    const radiusX = count <= 4 ? 33 : 36;
    const radiusY = count <= 4 ? 31 : 34;
    const x = 50 + Math.cos(angleRad) * radiusX;
    const y = 52 + Math.sin(angleRad) * radiusY;

    // Radar Node
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'peer-node';
    node.style.insetInlineStart = `${x}%`;
    node.style.insetBlockStart = `${y}%`;
    node.setAttribute('role', 'listitem');
    node.setAttribute('aria-pressed', String(isSelected));
    node.dataset.rtc = peer.rtcState || 'idle';
    node.innerHTML = `
      <span class="peer-conn-dot" aria-hidden="true"></span>
      <span class="peer-node-avatar" aria-hidden="true">${getDeviceIconSvg(peer.os, peer.deviceType)}</span>
      <span class="peer-node-name">${escapeHtml(peer.name)}</span>
    `;
    node.addEventListener('click', () => selectPeer(peer.id));
    orbit.append(node);

    // Linear Accessible Card
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'peer-card';
    card.setAttribute('aria-pressed', String(isSelected));
    const stateLabel =
      peer.rtcState === 'connected'
        ? t('rtcStateConnected')
        : peer.rtcState === 'connecting'
        ? t('rtcStateConnecting')
        : t('rtcStateIdle');
    card.innerHTML = `
      <span class="peer-card-icon" aria-hidden="true">${getDeviceIconSvg(peer.os, peer.deviceType)}</span>
      <span class="peer-card-meta">
        <strong>${escapeHtml(peer.name)}</strong>
        <span>${escapeHtml(getOsLabel(peer.os))} • ${escapeHtml(stateLabel)}</span>
      </span>
    `;
    card.addEventListener('click', () => selectPeer(peer.id));
    cards.append(card);
  });
}

function selectPeer(peerId) {
  selectedPeerId = peerId;
  renderPeers();
  updateSelectedPeerHint();
}

function updateSelectedPeerHint() {
  const el = document.getElementById('selected-peer-hint');
  if (!el) return;
  const peer = selectedPeerId ? peersMap.get(selectedPeerId) : null;
  if (peer) {
    el.textContent = `${t('sendingTo')} ${peer.name} (${getOsLabel(peer.os)})`;
  } else {
    el.textContent = t('selectPeerHint');
  }
}

function renderActiveTransfers() {
  const section = document.getElementById('active-transfers-section');
  const list = document.getElementById('active-transfers-list');
  const aggSpeedEl = document.getElementById('aggregate-speed');

  const items = Array.from(activeTransfers.values());
  if (items.length === 0) {
    section.hidden = true;
    list.innerHTML = '';
    aggSpeedEl.textContent = '';
    return;
  }

  section.hidden = false;
  list.innerHTML = '';
  let totalSpeed = 0;

  for (const item of items) {
    if (item.status === 'active' && item.speed) totalSpeed += item.speed;
    const pct = item.size > 0 ? Math.min(100, Math.round(((item.transferred || 0) / item.size) * 100)) : 0;
    const li = document.createElement('li');
    li.className = 'transfer-item';

    let statusText = '';
    if (item.status === 'connecting') statusText = t('connectingPeer');
    else if (item.status === 'waiting') statusText = t('waitingApproval');
    else if (item.status === 'declined') statusText = t('declinedToast');
    else if (item.status === 'cancelled') statusText = t('cancelled');
    else if (item.status === 'failed') statusText = t('transferFailed');
    else {
      const parts = [
        `${formatBytes(item.transferred || 0)} / ${formatBytes(item.size || 0)}`,
        `${pct}%`,
      ];
      if (item.speed) parts.push(formatSpeed(item.speed));
      if (item.eta) parts.push(`ETA ${formatEta(item.eta)}`);
      statusText = parts.join(' • ');
    }

    const progId = `prog-${item.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const isIndeterminate = item.status === 'connecting' || item.status === 'waiting';

    li.innerHTML = `
      <div class="item-top">
        <div class="item-meta">
          <div class="item-name">${escapeHtml(item.name || 'File')}</div>
          <div class="item-sub">
            <span class="badge-dir">${item.direction === 'send' ? '↑ ' + t('sent') : '↓ ' + t('received')}</span>
            <span class="mono">${escapeHtml(statusText)}</span>
          </div>
        </div>
        ${
          item.status === 'active' || item.status === 'waiting' || item.status === 'connecting'
            ? `<button type="button" class="btn btn-danger-ghost btn-xs" data-cancel-batch="${escapeHtml(item.batchId)}">${t('cancelBtn')}</button>`
            : ''
        }
      </div>
      <progress id="${progId}" max="100" ${isIndeterminate ? '' : `value="${pct}"`} aria-label="${escapeHtml(item.name || 'Transfer progress')}"></progress>
    `;

    const cancelBtn = li.querySelector('[data-cancel-batch]');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        const rb = relayOutgoingBatches.get(item.batchId);
        if (rb) {
          rb.cancelled = true;
          rb.resolveApproval?.(false);
          try { rb.activeXhr?.abort(); } catch {}
          wsRelay(rb.peerId, { kind: 'transfer-cancel', batchId: item.batchId });
        }
        rtc.cancelBatch(item.batchId);
      });
    }

    list.append(li);
  }

  aggSpeedEl.textContent = totalSpeed > 0 ? formatSpeed(totalSpeed) : '';
}

function ensureHistoryActive() {
  const empty = document.getElementById('history-empty');
  if (empty) empty.remove();
  document.getElementById('btn-clear-history').hidden = false;
}

function addFileHistoryItem(info) {
  ensureHistoryActive();
  const list = document.getElementById('history-list');
  const li = document.createElement('li');
  li.className = 'history-item';

  const peer = peersMap.get(info.peerId);
  const badge = info.verified
    ? `<span class="badge-ok">✓ ${escapeHtml(t('verified'))}</span>`
    : `<span class="badge-dir">${escapeHtml(t('mismatch'))}</span>`;

  const row = document.createElement('div');
  row.className = 'item-top';
  row.innerHTML = `
    <div class="item-meta">
      <div class="item-name">${escapeHtml(info.name)}</div>
      <div class="item-sub">
        <span class="badge-dir">${info.direction === 'send' ? '↑ ' + t('sent') : '↓ ' + t('received')}</span>
        <span>${escapeHtml(peer?.name || 'Device')}</span>
        <span class="mono">${escapeHtml(formatBytes(info.size))}</span>
        ${badge}
      </div>
    </div>
  `;

  if (info.direction === 'receive' && info.blob) {
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-secondary btn-xs';
    dlBtn.textContent = t('download');
    dlBtn.addEventListener('click', () => triggerDownload(info.blob, info.name));
    row.append(dlBtn);
  } else if (info.direction === 'receive' && info.downloadUrl) {
    const dlLink = document.createElement('a');
    dlLink.className = 'btn btn-secondary btn-xs';
    dlLink.href = info.downloadUrl;
    dlLink.download = info.name || 'download';
    dlLink.textContent = t('download');
    row.append(dlLink);
  }

  li.append(row);
  list.prepend(li);
}

function addTextHistoryItem({ id, direction, peerName, text, ts }) {
  ensureHistoryActive();
  const list = document.getElementById('history-list');
  const li = document.createElement('li');
  li.className = 'history-item';

  const textId = `msg-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const timeStr = new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const linkAction = isLikelyUrl(text)
    ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(text.trim())}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('openLink'))}</a>`
    : '';

  li.innerHTML = `
    <div class="item-top">
      <div class="item-meta">
        <div class="item-sub">
          <span class="badge-dir">${direction === 'send' ? '↑ ' + t('sent') : '↓ ' + t('received')}</span>
          <strong>${escapeHtml(peerName)}</strong>
          <span class="mono">${escapeHtml(timeStr)}</span>
        </div>
      </div>
      <div class="btn-group">
        ${linkAction}
        <span class="copy">
          <button type="button" class="btn btn-secondary btn-xs copy-button" command="--copy" commandfor="${textId}" aria-label="Copy message">
            <svg class="icon icon-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <svg class="icon icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>
          </button>
          <span class="tip" role="status"></span>
        </span>
      </div>
    </div>
    <p class="history-text-preview" id="${textId}">${escapeHtml(text)}</p>
  `;
  list.prepend(li);
}

// ===== Network Info & Offline QR Code =====
async function loadNetworkInfo() {
  try {
    const res = await fetch('/api/network-info');
    if (!res.ok) return;
    networkInfo = await res.json();

    const select = document.getElementById('interface-select');
    select.innerHTML = '';

    const interfaces = networkInfo.interfaces || [];
    if (interfaces.length === 0) {
      const opt = document.createElement('option');
      opt.value = networkInfo.primaryUrl || window.location.origin;
      opt.textContent = `Local (${opt.value})`;
      select.append(opt);
    } else {
      for (const iface of interfaces) {
        const opt = document.createElement('option');
        opt.value = iface.url;
        opt.textContent = `${iface.label} (${iface.name}) — ${iface.address}`;
        opt.dataset.type = iface.type;
        opt.dataset.label = iface.label;
        select.append(opt);
      }
    }

    const best = interfaces.find((i) => i.type === 'hotspot') || interfaces.find((i) => i.type === 'wifi') || interfaces[0];
    const primaryUrl = best ? best.url : (networkInfo.primaryUrl || window.location.origin);
    document.getElementById('primary-lan-url').textContent = primaryUrl;
    const badgeEl = document.getElementById('network-type-badge');
    badgeEl.removeAttribute('data-i18n');
    badgeEl.textContent = best ? best.label : 'LAN / Local';
    document.getElementById('dialog-url-code').textContent = primaryUrl;
    await renderQrForUrl(primaryUrl);
  } catch {
    const fallback = window.location.origin;
    document.getElementById('primary-lan-url').textContent = fallback;
    document.getElementById('dialog-url-code').textContent = fallback;
  }
}

async function renderQrForUrl(url) {
  const container = document.getElementById('qr-container');
  let pairUrl = url;
  try {
    const u = new URL(url);
    u.searchParams.set('room', prefs.room || 'local');
    pairUrl = u.toString();
  } catch {}
  document.getElementById('dialog-url-code').textContent = pairUrl;
  try {
    const res = await fetch(`/api/qr?url=${encodeURIComponent(pairUrl)}`);
    if (!res.ok) throw new Error('QR fetch failed');
    const svg = await res.text();
    container.innerHTML = svg;
  } catch {
    try {
      if (window.DropBeamQR && typeof window.DropBeamQR.toString === 'function') {
        const svg = await window.DropBeamQR.toString(pairUrl, {
          type: 'svg',
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#141816', light: '#FFFFFF' },
        });
        container.innerHTML = svg;
        return;
      }
    } catch {}
    container.innerHTML = `<div class="qr-loading">${escapeHtml(pairUrl)}</div>`;
  }
}

// ===== Unified Streaming Relay (/api/blob/) & Live Clipboard Sync =====
const relayOutgoingBatches = new Map();
let lastSyncedClipboard = '';

function wsRelay(targetId, signal) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'signal', targetId, signal }));
  }
}

async function syncClipboardText(text, showConfirmToast = false) {
  const clean = String(text || '').trim();
  if (!clean) return;
  if (!showConfirmToast && clean === lastSyncedClipboard) return;
  lastSyncedClipboard = clean;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  wsRelay('*', {
    kind: 'clipboard-sync',
    id: safeUuid(),
    text: clean.slice(0, 100000),
    ts: Date.now(),
  });
  if (showConfirmToast) {
    showToast('Clipboard synced to connected devices!');
  }
}

async function handleIncomingClipboard(peerName, msg) {
  const text = String(msg.text || '');
  if (!text) return;
  lastSyncedClipboard = text.trim();

  let copied = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {}

  addTextHistoryItem({
    id: msg.id || safeUuid(),
    direction: 'receive',
    peerName: `${peerName} • Clipboard`,
    text,
    ts: msg.ts || Date.now(),
  });
  if (prefs.sound) playChime();
  showToast(copied ? `Clipboard synced from ${peerName} — ready to paste!` : `New clipboard text from ${peerName}`);
}

async function handleRelaySignal(fromId, signal) {
  const peer = peersMap.get(fromId);
  const peerName = peer?.name || 'Device';

  switch (signal.kind) {
    case 'clipboard-sync': {
      await handleIncomingClipboard(peerName, signal);
      break;
    }
    case 'text-message': {
      addTextHistoryItem({
        id: signal.id || safeUuid(),
        direction: 'receive',
        peerName,
        text: signal.text || '',
        ts: signal.ts || Date.now(),
      });
      if (prefs.sound) playChime();
      showToast(t('textReceivedToast'));
      break;
    }
    case 'file-offer': {
      const files = Array.isArray(signal.files) ? signal.files : [];
      const accepted =
        prefs.autoAccept || trustedPeers.has(fromId)
          ? true
          : await promptIncomingBatch(fromId, files);
      wsRelay(fromId, {
        kind: 'file-response',
        batchId: signal.batchId,
        accepted,
      });
      break;
    }
    case 'file-response': {
      const batch = relayOutgoingBatches.get(signal.batchId);
      if (batch?.resolveApproval) {
        batch.resolveApproval(Boolean(signal.accepted));
      }
      break;
    }
    case 'transfer-cancel': {
      const batch = relayOutgoingBatches.get(signal.batchId);
      if (batch) {
        batch.cancelled = true;
        batch.resolveApproval?.(false);
        try { batch.activeXhr?.abort(); } catch {}
      }
      break;
    }
    case 'file-ready': {
      // Stream directly to disk via native browser download (zero JS RAM buffering — supports multi-GB files!)
      const dlUrl = `${signal.downloadPath || `/api/blob/${encodeURIComponent(signal.fileId)}`}?name=${encodeURIComponent(signal.name || 'download')}`;
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = signal.name || 'download';
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();

      addFileHistoryItem({
        id: `${signal.batchId}:${signal.fileId}`,
        batchId: signal.batchId,
        peerId: fromId,
        direction: 'receive',
        name: signal.name || 'download',
        size: Number(signal.size) || 0,
        verified: true,
        blob: null,
        downloadUrl: dlUrl,
      });
      if (prefs.sound) playChime();
      showToast(`${t('fileSavedToast')} ${signal.name || 'file'}`);
      break;
    }
    default:
      break;
  }
}

function uploadFileStreaming(file, fileId, batch, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    batch.activeXhr = xhr;
    xhr.open('POST', `/api/blob/${encodeURIComponent(fileId)}`, true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));

    xhr.upload.onprogress = (e) => {
      onProgress(e.loaded, e.total || file.size);
    };
    xhr.onload = () => {
      batch.activeXhr = null;
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload HTTP ${xhr.status}`));
    };
    xhr.onerror = () => {
      batch.activeXhr = null;
      reject(new Error('Network upload error'));
    };
    xhr.onabort = () => {
      batch.activeXhr = null;
      reject(new Error('Cancelled'));
    };
    xhr.send(file);
  });
}

async function sendFilesUnified(peerId, fileList) {
  if (peerId === rtc.manualPeerId) {
    await rtc.sendFiles(peerId, fileList);
    return;
  }

  const files = Array.from(fileList).filter((f) => f && f.size >= 0);
  if (files.length === 0) return;

  const batchId = safeUuid();
  const metas = files.map((f) => ({
    id: safeUuid(),
    file: f,
    name: f.name,
    size: f.size,
    mime: f.type || 'application/octet-stream',
  }));
  const totalSize = metas.reduce((s, m) => s + m.size, 0);
  const batch = { batchId, peerId, cancelled: false, resolveApproval: null, activeXhr: null };
  relayOutgoingBatches.set(batchId, batch);

  const queueId = `${batchId}:queue`;
  activeTransfers.set(queueId, {
    id: queueId,
    batchId,
    peerId,
    direction: 'send',
    name: metas.length === 1 ? metas[0].name : `${metas.length} files`,
    size: totalSize,
    transferred: 0,
    status: 'waiting',
    speed: 0,
    eta: 0,
  });
  renderActiveTransfers();

  const accepted = await new Promise((resolve) => {
    batch.resolveApproval = resolve;
    wsRelay(peerId, {
      kind: 'file-offer',
      batchId,
      files: metas.map((m) => ({ id: m.id, name: m.name, size: m.size, mime: m.mime })),
    });
  });

  if (!accepted || batch.cancelled) {
    relayOutgoingBatches.delete(batchId);
    activeTransfers.set(queueId, {
      ...activeTransfers.get(queueId),
      status: batch.cancelled ? 'cancelled' : 'declined',
    });
    renderActiveTransfers();
    showToast(batch.cancelled ? t('cancelled') : t('declinedToast'));
    setTimeout(() => {
      activeTransfers.delete(queueId);
      renderActiveTransfers();
    }, 2400);
    return;
  }

  activeTransfers.delete(queueId);
  renderActiveTransfers();

  for (const m of metas) {
    if (batch.cancelled) break;
    const transferId = `${batchId}:${m.id}`;
    const startTs = performance.now();
    activeTransfers.set(transferId, {
      id: transferId,
      batchId,
      peerId,
      direction: 'send',
      name: m.name,
      size: m.size,
      transferred: 0,
      status: 'active',
      speed: 0,
      eta: 0,
    });
    renderActiveTransfers();

    try {
      await uploadFileStreaming(m.file, m.id, batch, (loaded, total) => {
        const elapsed = Math.max((performance.now() - startTs) / 1000, 0.05);
        const speed = loaded / elapsed;
        const eta = speed > 0 ? Math.max(0, (total - loaded) / speed) : 0;
        activeTransfers.set(transferId, {
          id: transferId,
          batchId,
          peerId,
          direction: 'send',
          name: m.name,
          size: total,
          transferred: loaded,
          status: 'active',
          speed,
          eta,
        });
        renderActiveTransfers();
      });

      wsRelay(peerId, {
        kind: 'file-ready',
        batchId,
        fileId: m.id,
        name: m.name,
        size: m.size,
        mime: m.mime,
        downloadPath: `/api/blob/${m.id}`,
      });

      activeTransfers.delete(transferId);
      renderActiveTransfers();
      addFileHistoryItem({
        id: transferId,
        batchId,
        peerId,
        direction: 'send',
        name: m.name,
        size: m.size,
        verified: true,
      });
      if (prefs.sound) playChime();
    } catch {
      activeTransfers.delete(transferId);
      renderActiveTransfers();
      if (!batch.cancelled) showToast(t('transferFailed'));
    }
  }
  relayOutgoingBatches.delete(batchId);
}

// ===== File Sending Helpers =====
async function handleFilesSelected(fileList) {
  if (!fileList || fileList.length === 0) return;
  if (!selectedPeerId || !peersMap.has(selectedPeerId)) {
    if (peersMap.size === 1) {
      selectedPeerId = peersMap.keys().next().value;
      renderPeers();
      updateSelectedPeerHint();
    } else {
      showToast(t('noPeerSelectedToast'));
      return;
    }
  }

  try {
    await sendFilesUnified(selectedPeerId, fileList);
  } catch (err) {
    console.warn('Send files failed:', err);
  }
}

// ===== Event Wiring =====
function initUi() {
  initLanguage();
  applyTranslations();
  installDialogLightDismissFallback();
  installInvokerCommandsFallback();

  document.getElementById('room-input').value = prefs.room;
  renderSelf();
  renderPeers();
  updateSelectedPeerHint();

  // Language toggle
  document.getElementById('lang-toggle').addEventListener('click', () => {
    setLang(getLang() === 'hi' ? 'en' : 'hi');
    renderSelf();
    renderPeers();
    renderActiveTransfers();
    updateSelectedPeerHint();
    updateOnlineBadge();
  });

  // Room join
  const applyRoom = () => {
    const raw = document.getElementById('room-input').value;
    const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'local';
    document.getElementById('room-input').value = cleaned;
    prefs.room = cleaned;
    savePref('dropbeam-room', cleaned);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'join',
          room: cleaned,
          name: deviceName,
          os: deviceInfo.os,
          deviceType: deviceInfo.deviceType,
          browser: deviceInfo.browser,
        })
      );
      showToast(`${t('roomJoinedToast')} #${cleaned}`);
    } else {
      connectWebSocket();
    }
  };
  document.getElementById('btn-room-apply').addEventListener('click', applyRoom);
  document.getElementById('room-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyRoom();
  });

  // Tabs
  const tabFiles = document.getElementById('tab-files');
  const tabText = document.getElementById('tab-text');
  const panelFiles = document.getElementById('panel-files');
  const panelText = document.getElementById('panel-text');
  const activateTab = (which) => {
    const isFiles = which === 'files';
    tabFiles.setAttribute('aria-selected', String(isFiles));
    tabText.setAttribute('aria-selected', String(!isFiles));
    panelFiles.hidden = !isFiles;
    panelText.hidden = isFiles;
  };
  tabFiles.addEventListener('click', () => activateTab('files'));
  tabText.addEventListener('click', () => activateTab('text'));

  // File pickers & Drag/Drop
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('file-input');
  const folderInput = document.getElementById('folder-input');

  document.getElementById('btn-pick-files').addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });
  document.getElementById('btn-pick-folder').addEventListener('click', (e) => {
    e.stopPropagation();
    folderInput.click();
  });
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    handleFilesSelected(fileInput.files);
    fileInput.value = '';
  });
  folderInput.addEventListener('change', () => {
    handleFilesSelected(folderInput.files);
    folderInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
    });
  });
  dropzone.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) {
      handleFilesSelected(e.dataTransfer.files);
    }
  });

  // Text share
  const textArea = document.getElementById('text-share-input');
  const charCount = document.getElementById('text-char-count');
  textArea.addEventListener('input', () => {
    charCount.textContent = `${textArea.value.length} / 100000`;
  });
  document.getElementById('btn-paste-text').addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      textArea.value = txt;
      charCount.textContent = `${textArea.value.length} / 100000`;
    } catch {
      textArea.focus();
    }
  });
  // Live Clipboard Sync (Copy on Laptop -> Paste on Mobile & vice versa)
  const clipSyncToggle = document.getElementById('toggle-clipboard-sync');
  if (clipSyncToggle) {
    clipSyncToggle.checked = loadPref('dropbeam-clip-sync', 'true') !== 'false';
    clipSyncToggle.addEventListener('change', () => {
      savePref('dropbeam-clip-sync', clipSyncToggle.checked);
    });
  }
  const syncBtn = document.getElementById('btn-sync-clipboard-now');
  if (syncBtn) {
    syncBtn.addEventListener('click', async () => {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt && txt.trim()) {
          await syncClipboardText(txt, true);
        } else {
          showToast(t('textEmptyToast'));
        }
      } catch {
        const fallback = textArea.value.trim();
        if (fallback) await syncClipboardText(fallback, true);
        else showToast('Allow clipboard permission or paste in the box below.');
      }
    });
  }
  document.addEventListener('copy', () => {
    if (clipSyncToggle && !clipSyncToggle.checked) return;
    setTimeout(async () => {
      try {
        const sel = window.getSelection()?.toString() || '';
        if (sel.trim()) {
          await syncClipboardText(sel, false);
        } else if (navigator.clipboard && window.isSecureContext) {
          const txt = await navigator.clipboard.readText();
          if (txt.trim()) await syncClipboardText(txt, false);
        }
      } catch {}
    }, 60);
  });
  window.addEventListener('focus', async () => {
    if (clipSyncToggle && !clipSyncToggle.checked) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        const txt = await navigator.clipboard.readText();
        if (txt && txt.trim()) await syncClipboardText(txt, false);
      }
    } catch {}
  });

  document.getElementById('btn-send-text').addEventListener('click', async () => {
    const text = textArea.value.trim();
    if (!text) {
      showToast(t('textEmptyToast'));
      return;
    }
    if (!selectedPeerId || !peersMap.has(selectedPeerId)) {
      if (peersMap.size === 1) {
        selectedPeerId = peersMap.keys().next().value;
        renderPeers();
        updateSelectedPeerHint();
      } else {
        showToast(t('noPeerSelectedToast'));
        return;
      }
    }
    try {
      const msg =
        selectedPeerId === rtc.manualPeerId
          ? await rtc.sendText(selectedPeerId, text)
          : (() => {
              const payload = { kind: 'text-message', id: safeUuid(), text, ts: Date.now() };
              wsRelay(selectedPeerId, payload);
              return payload;
            })();
      const peer = peersMap.get(selectedPeerId);
      addTextHistoryItem({
        id: msg.id,
        direction: 'send',
        peerName: peer?.name || 'Device',
        text,
        ts: msg.ts,
      });
      textArea.value = '';
      charCount.textContent = '0 / 100000';
      showToast(t('textSentToast'));
    } catch {
      showToast(t('transferFailed'));
    }
  });

  // Clear history
  document.getElementById('btn-clear-history').addEventListener('click', () => {
    while (blobUrlsToRevoke.length > 0) {
      URL.revokeObjectURL(blobUrlsToRevoke.pop());
    }
    const list = document.getElementById('history-list');
    list.innerHTML = `<li class="history-empty" id="history-empty">${escapeHtml(t('historyEmpty'))}</li>`;
    document.getElementById('btn-clear-history').hidden = true;
  });

  // Interface select & Show/Scan QR tabs in QR modal
  const interfaceSel = document.getElementById('interface-select');
  interfaceSel.addEventListener('change', (e) => {
    renderQrForUrl(e.target.value);
  });

  const connectDialog = document.getElementById('dialog-connect');
  const tabQrShow = document.getElementById('tab-qr-show');
  const tabQrScan = document.getElementById('tab-qr-scan');
  const panelQrShow = document.getElementById('panel-qr-show');
  const panelQrScan = document.getElementById('panel-qr-scan');
  const scanVideo = document.getElementById('qr-scan-video');
  const scanStatus = document.getElementById('qr-scan-status');
  const btnStartScan = document.getElementById('btn-start-scan');
  const btnStopScan = document.getElementById('btn-stop-scan');
  let scanStream = null;
  let scanLoopTimer = null;

  const stopCameraScan = () => {
    if (scanLoopTimer) {
      clearInterval(scanLoopTimer);
      scanLoopTimer = null;
    }
    if (scanStream) {
      scanStream.getTracks().forEach((tr) => tr.stop());
      scanStream = null;
    }
    if (scanVideo) {
      scanVideo.srcObject = null;
      scanVideo.hidden = true;
    }
    if (btnStartScan) btnStartScan.hidden = false;
    if (btnStopScan) btnStopScan.hidden = true;
  };

  const navigateOrJoinPairUrl = (raw) => {
    const text = (raw || '').trim();
    const candidate = /^https?:\/\//i.test(text)
      ? text
      : /^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?(?:\/.*)?$/.test(text)
      ? `http://${text}`
      : '';
    if (!candidate) {
      showToast('Enter a valid DropBeam URL (e.g. http://192.168.43.1:3456)');
      return;
    }
    try {
      const target = new URL(candidate);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('bad');
      stopCameraScan();
      if (target.origin === window.location.origin) {
        const roomParam = target.searchParams.get('room');
        if (roomParam) {
          document.getElementById('room-input').value = roomParam;
          applyRoom();
        }
        connectDialog.close();
        showToast('Connected to room!');
      } else {
        window.location.href = target.toString();
      }
    } catch {
      showToast('Invalid DropBeam QR or URL.');
    }
  };

  if (tabQrShow && tabQrScan) {
    const setQrTab = (which) => {
      const show = which === 'show';
      tabQrShow.setAttribute('aria-selected', String(show));
      tabQrScan.setAttribute('aria-selected', String(!show));
      panelQrShow.hidden = !show;
      panelQrScan.hidden = show;
      if (show) stopCameraScan();
    };
    tabQrShow.addEventListener('click', () => setQrTab('show'));
    tabQrScan.addEventListener('click', () => setQrTab('scan'));
  }

  if (btnStartScan && btnStopScan) {
    btnStartScan.addEventListener('click', async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        scanStatus.textContent = 'Camera scanning requires HTTPS or localhost. Paste the Join URL below instead.';
        return;
      }
      if (!('BarcodeDetector' in window)) {
        scanStatus.textContent = 'Live QR scan works in Chrome/Edge. On this browser, paste the Join URL below.';
        return;
      }
      try {
        scanStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        scanVideo.srcObject = scanStream;
        scanVideo.hidden = false;
        await scanVideo.play();
        btnStartScan.hidden = true;
        btnStopScan.hidden = false;
        scanStatus.textContent = 'Point webcam at the other device’s DropBeam QR code…';
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        scanLoopTimer = setInterval(async () => {
          try {
            const codes = await detector.detect(scanVideo);
            if (codes?.length && codes[0].rawValue) {
              navigateOrJoinPairUrl(codes[0].rawValue);
            }
          } catch {}
        }, 350);
      } catch {
        scanStatus.textContent = 'Could not access camera. Paste the Join URL below.';
        stopCameraScan();
      }
    });
    btnStopScan.addEventListener('click', stopCameraScan);
  }

  const pairBtn = document.getElementById('btn-pair-url-go');
  const pairInput = document.getElementById('input-pair-url');
  if (pairBtn && pairInput) {
    pairBtn.addEventListener('click', () => navigateOrJoinPairUrl(pairInput.value));
    pairInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') navigateOrJoinPairUrl(pairInput.value);
    });
  }
  connectDialog.addEventListener('close', () => {
    stopCameraScan();
    connectDialog.returnValue = '';
  });

  // Settings dialog hydration & save
  const settingsDialog = document.getElementById('dialog-settings');
  const openSettingsPopulate = () => {
    document.getElementById('setting-device-name').value = deviceName;
    document.getElementById('setting-ice-mode').value = prefs.iceMode;
    document.getElementById('setting-chunk-size').value = String(prefs.chunkSize);
    document.getElementById('setting-auto-accept').checked = prefs.autoAccept;
    document.getElementById('setting-sound').checked = prefs.sound;
    const scheme = getStoredScheme();
    const radio = document.querySelector(`input[name="theme-mode"][value="${scheme}"]`);
    if (radio) radio.checked = true;
  };
  document.getElementById('btn-settings').addEventListener('click', openSettingsPopulate);
  document.getElementById('btn-edit-name').addEventListener('click', openSettingsPopulate);

  document.getElementById('settings-form').addEventListener('submit', () => {
    const nextName = saveDeviceName(document.getElementById('setting-device-name').value);
    if (nextName) deviceName = nextName;
    const nextIce = document.getElementById('setting-ice-mode').value;
    if (nextIce !== prefs.iceMode) {
      prefs.iceMode = nextIce;
      savePref('dropbeam-ice-mode', nextIce);
      rtc.disconnectAll();
    }
    prefs.chunkSize = Number(document.getElementById('setting-chunk-size').value) || 65536;
    savePref('dropbeam-chunk-size', prefs.chunkSize);
    prefs.autoAccept = document.getElementById('setting-auto-accept').checked;
    savePref('dropbeam-auto-accept', prefs.autoAccept);
    prefs.sound = document.getElementById('setting-sound').checked;
    savePref('dropbeam-sound', prefs.sound);

    const selectedTheme = document.querySelector('input[name="theme-mode"]:checked')?.value || 'system';
    applyColorScheme(selectedTheme);

    renderSelf();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'update-profile',
          name: deviceName,
          os: deviceInfo.os,
          deviceType: deviceInfo.deviceType,
        })
      );
    }
    showToast(t('settingsSavedToast'));
  });
  settingsDialog.addEventListener('close', () => {
    settingsDialog.returnValue = '';
  });

  // Manual Serverless SDP Pairing
  const manualStatus = document.getElementById('manual-pair-status');
  document.getElementById('btn-create-offer').addEventListener('click', async () => {
    manualStatus.textContent = t('manualGathering');
    try {
      const code = await rtc.createManualOffer();
      document.getElementById('manual-offer-out').value = code;
      manualStatus.textContent = '';
    } catch {
      manualStatus.textContent = t('manualError');
    }
  });
  document.getElementById('btn-accept-offer').addEventListener('click', async () => {
    manualStatus.textContent = t('manualGathering');
    try {
      const offerCode = document.getElementById('manual-offer-in').value;
      const answerCode = await rtc.acceptManualOffer(offerCode);
      document.getElementById('manual-answer-out').value = answerCode;
      manualStatus.textContent = '';
    } catch {
      manualStatus.textContent = t('manualError');
    }
  });
  document.getElementById('btn-apply-answer').addEventListener('click', async () => {
    try {
      const answerCode = document.getElementById('manual-answer-in').value;
      await rtc.applyManualAnswer(answerCode);
    } catch {
      manualStatus.textContent = t('manualError');
    }
  });

  // PWA Install Prompt
  const installBtn = document.getElementById('btn-install-pwa');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installBtn.hidden = true;
  });

  // Register Service Worker for offline Hotspot loading
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Boot network info + WebSocket signaling
  loadNetworkInfo();
  connectWebSocket();
}

initUi();
