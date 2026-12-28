import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 3499;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {}
    await wait(150);
  }
  throw new Error('Server did not start in time');
}

function waitForMessage(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, timeoutMs);
    const onMsg = (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
  });
}

async function main() {
  const proc = spawn('node', ['server.js', '--port', String(PORT)], {
    cwd: new URL('.', import.meta.url).pathname,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer();

    // 1. Verify HTML shell & static assets
    const indexRes = await fetch(`${BASE_URL}/`);
    assert.equal(indexRes.status, 200);
    const html = await indexRes.text();
    assert.ok(html.includes('DropBeam'), 'HTML should contain DropBeam');
    assert.ok(html.includes('manifest.webmanifest'), 'HTML should link manifest');

    const jsRes = await fetch(`${BASE_URL}/js/webrtc.js`);
    assert.equal(jsRes.status, 200);

    // 2. Verify network info API
    const netRes = await fetch(`${BASE_URL}/api/network-info`);
    assert.equal(netRes.status, 200);
    const netJson = await netRes.json();
    assert.equal(netJson.port, PORT);
    assert.ok(Array.isArray(netJson.interfaces));

    // 3. Verify offline SVG QR code API
    const qrRes = await fetch(`${BASE_URL}/api/qr?url=${encodeURIComponent('http://192.168.43.1:3456')}`);
    assert.equal(qrRes.status, 200);
    const qrSvg = await qrRes.text();
    assert.ok(qrSvg.includes('<svg'), 'QR endpoint should return SVG markup');

    // 4. Verify WebSocket signaling bad-URL security check
    const badQrRes = await fetch(`${BASE_URL}/api/qr?url=${encodeURIComponent('javascript:alert(1)')}`);
    assert.equal(badQrRes.status, 400);

    // 5. Verify WebSocket room discovery & WebRTC SDP/ICE relay
    const wsA = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const wsB = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);

    await Promise.all([
      new Promise((r) => wsA.once('open', r)),
      new Promise((r) => wsB.once('open', r)),
    ]);

    const welcomeAP = waitForMessage(wsA, (m) => m.type === 'welcome');
    wsA.send(JSON.stringify({ type: 'join', room: 'test-room', name: 'Android Phone', os: 'android', deviceType: 'mobile' }));
    const welcomeA = await welcomeAP;
    assert.ok(welcomeA.peerId);
    assert.equal(welcomeA.peers.length, 0);

    const peerJoinedP = waitForMessage(wsA, (m) => m.type === 'peer-joined');
    const welcomeBP = waitForMessage(wsB, (m) => m.type === 'welcome');
    wsB.send(JSON.stringify({ type: 'join', room: 'test-room', name: 'Linux Laptop', os: 'linux', deviceType: 'desktop' }));
    const [peerJoined, welcomeB] = await Promise.all([peerJoinedP, welcomeBP]);

    assert.equal(welcomeB.peers.length, 1);
    assert.equal(welcomeB.peers[0].id, welcomeA.peerId);
    assert.equal(peerJoined.peer.name, 'Linux Laptop');

    // Relay signal from A -> B
    const signalP = waitForMessage(wsB, (m) => m.type === 'signal');
    wsA.send(JSON.stringify({
      type: 'signal',
      targetId: welcomeB.peerId,
      signal: { type: 'description', description: { type: 'offer', sdp: 'v=0\r\nfake-sdp' } },
    }));
    const relayed = await signalP;
    assert.equal(relayed.fromId, welcomeA.peerId);
    assert.equal(relayed.signal.description.type, 'offer');

    // Disconnect B -> A receives peer-left
    const leftP = waitForMessage(wsA, (m) => m.type === 'peer-left');
    wsB.close();
    const left = await leftP;
    assert.equal(left.peerId, welcomeB.peerId);

    // 6. Verify path traversal blocked
    const travRes = await fetch(`${BASE_URL}/../server.js`);
    assert.ok(travRes.status === 403 || travRes.status === 404);

    wsA.close();
    console.log('✅ All DropBeam smoke tests passed!');
  } finally {
    proc.kill('SIGTERM');
    await wait(200);
  }
}

main().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
