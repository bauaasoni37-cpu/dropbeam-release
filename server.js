import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERTS_DIR = path.join(__dirname, '.certs');

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return fallback;
}

const PORT = Number(process.env.PORT || getArg('--port', '3456'));
const HOST = process.env.HOST || getArg('--host', '0.0.0.0');
const USE_HTTPS = args.includes('--https') || process.env.HTTPS === 'true';
const STARTED_AT = Date.now();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function classifyInterface(name, address) {
  const lower = name.toLowerCase();
  const isHotspotSubnet =
    address.startsWith('192.168.43.') || // Android Wi-Fi hotspot default
    address.startsWith('192.168.137.') || // Windows Mobile Hotspot default
    address.startsWith('172.20.10.') || // iOS Personal Hotspot default
    address.startsWith('10.42.0.') || // Linux NetworkManager Hotspot default
    address.startsWith('192.168.42.') || // USB tethering
    address.startsWith('192.168.49.') || // Wi-Fi Direct
    address.startsWith('192.168.225.'); // Jio / Android hotspot alt

  if (
    isHotspotSubnet ||
    /(ap\d|hotspot|tether|rndis|softap|p2p|usb\d)/.test(lower)
  ) {
    return { type: 'hotspot', label: 'Hotspot', priority: 1 };
  }
  if (/(docker|veth|br-|virbr|tun|tap|vmnet|vbox|wsl|lo)/.test(lower)) {
    return { type: 'virtual', label: 'Virtual', priority: 5 };
  }
  if (/(wlan|wi-fi|wifi|wlp|wlx|airport)/.test(lower) || lower === 'en0') {
    return { type: 'wifi', label: 'Wi-Fi', priority: 2 };
  }
  if (/(eth|enp|eno|ens|en\d|ethernet|lan)/.test(lower)) {
    return { type: 'ethernet', label: 'LAN / Ethernet', priority: 3 };
  }
  return { type: 'network', label: 'Network', priority: 4 };
}

function getNetworkInterfaces(protocol, port) {
  const nets = os.networkInterfaces();
  const list = [];

  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.internal || addr.family !== 'IPv4') continue;
      const meta = classifyInterface(name, addr.address);
      list.push({
        name,
        address: addr.address,
        type: meta.type,
        label: meta.label,
        priority: meta.priority,
        url: `${protocol}://${addr.address}:${port}`,
      });
    }
  }

  list.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  return list;
}

function sanitizeRoom(raw) {
  if (typeof raw !== 'string') return 'local';
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  return cleaned || 'local';
}

function sanitizeText(raw, maxLen = 48) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function sanitizeOs(raw) {
  const allowed = new Set(['android', 'windows', 'macos', 'linux', 'ios', 'chromeos', 'unknown']);
  return allowed.has(raw) ? raw : 'unknown';
}

function sanitizeDeviceType(raw) {
  const allowed = new Set(['mobile', 'tablet', 'desktop']);
  return allowed.has(raw) ? raw : 'desktop';
}

function ensureSelfSignedCert() {
  const keyPath = path.join(CERTS_DIR, 'key.pem');
  const certPath = path.join(CERTS_DIR, 'cert.pem');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    return {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
  }

  fs.mkdirSync(CERTS_DIR, { recursive: true });
  const localIps = getNetworkInterfaces('https', PORT).map((i) => `IP:${i.address}`);
  const sanEntries = ['DNS:localhost', 'IP:127.0.0.1', ...localIps].join(',');
  const extCfgPath = path.join(CERTS_DIR, 'ext.cnf');
  fs.writeFileSync(
    extCfgPath,
    `[req]\ndistinguished_name=dn\nx509_extensions=v3_req\nprompt=no\n[dn]\nCN=DropBeam Local\n[v3_req]\nsubjectAltName=${sanEntries}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`
  );

  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-sha256',
      '-days',
      '365',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-config',
      extCfgPath,
    ],
    { stdio: 'pipe' }
  );
  fs.unlinkSync(extCfgPath);

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

// Track rooms -> Map<peerId, PeerEntry>
const rooms = new Map();

function getTotalPeers() {
  let total = 0;
  for (const room of rooms.values()) total += room.size;
  return total;
}

function getRoomPeers(roomId, excludeId = null) {
  const room = rooms.get(roomId);
  if (!room) return [];
  const result = [];
  for (const [id, entry] of room.entries()) {
    if (id === excludeId) continue;
    result.push({
      id,
      name: entry.name,
      os: entry.os,
      deviceType: entry.deviceType,
      browser: entry.browser,
      joinedAt: entry.joinedAt,
    });
  }
  return result;
}

function broadcastToRoom(roomId, payload, excludeId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const [id, entry] of room.entries()) {
    if (id === excludeId) continue;
    if (entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(serialized);
    }
  }
}

function removeClientFromRoom(client) {
  if (!client.roomId || !client.peerId) return;
  const room = rooms.get(client.roomId);
  if (!room) return;
  const existing = room.get(client.peerId);
  if (!existing || existing.ws !== client.ws) return;

  room.delete(client.peerId);
  if (room.size === 0) {
    rooms.delete(client.roomId);
  } else {
    broadcastToRoom(client.roomId, {
      type: 'peer-left',
      peerId: client.peerId,
    });
  }
  client.roomId = null;
}

const protocol = USE_HTTPS ? 'https' : 'http';

async function handleRequest(req, res) {
  const hostHeader = req.headers.host || `localhost:${PORT}`;
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `${protocol}://${hostHeader}`);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const pathname = decodeURIComponent(parsedUrl.pathname);

  // API: network info
  if (pathname === '/api/network-info' && req.method === 'GET') {
    const interfaces = getNetworkInterfaces(protocol, PORT);
    const primary = interfaces.find((i) => i.type !== 'virtual') || interfaces[0];
    sendJson(res, 200, {
      port: PORT,
      protocol,
      hostname: os.hostname(),
      primaryUrl: primary ? primary.url : `${protocol}://localhost:${PORT}`,
      interfaces,
      totalPeers: getTotalPeers(),
      activeRooms: rooms.size,
      uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
      version: '1.0.0',
    });
    return;
  }

  // API: offline SVG QR code generator
  if (pathname === '/api/qr' && req.method === 'GET') {
    const targetUrl = parsedUrl.searchParams.get('url') || '';
    if (!targetUrl || targetUrl.length > 512) {
      sendJson(res, 400, { error: 'Invalid URL parameter' });
      return;
    }
    try {
      const check = new URL(targetUrl);
      if (check.protocol !== 'http:' && check.protocol !== 'https:') {
        sendJson(res, 400, { error: 'Only http/https URLs are supported' });
        return;
      }
    } catch {
      sendJson(res, 400, { error: 'Malformed URL' });
      return;
    }

    try {
      const svg = await QRCode.toString(targetUrl, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#141816',
          light: '#FFFFFF',
        },
      });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(svg);
    } catch (err) {
      sendJson(res, 500, { error: 'Failed to generate QR code' });
    }
    return;
  }

  // API: disk-streamed blob staging for unlimited-size Mobile ↔ Laptop transfers
  if (pathname.startsWith('/api/blob/')) {
    const rawId = pathname.slice('/api/blob/'.length);
    const blobId = rawId.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!blobId) {
      sendJson(res, 400, { error: 'Invalid blob ID' });
      return;
    }
    const blobDir = path.join(os.tmpdir(), 'dropbeam_blobs');
    fs.mkdirSync(blobDir, { recursive: true });
    const filePath = path.join(blobDir, `${blobId}.bin`);

    if (req.method === 'POST') {
      let bytes = 0;
      const wsStream = fs.createWriteStream(filePath);
      req.on('data', (chunk) => { bytes += chunk.length; });
      req.pipe(wsStream);
      wsStream.on('finish', () => {
        sendJson(res, 200, { ok: true, size: bytes });
      });
      wsStream.on('error', () => {
        try { fs.unlinkSync(filePath); } catch {}
        sendJson(res, 500, { error: 'Upload failed' });
      });
      return;
    }

    if (req.method === 'GET') {
      if (!fs.existsSync(filePath)) {
        sendJson(res, 404, { error: 'Blob not found' });
        return;
      }
      const stat = fs.statSync(filePath);
      const rawName = sanitizeText(parsedUrl.searchParams.get('name') || '', 180)
        .replace(/["\\/]/g, '_');
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (rawName) {
        headers['Content-Disposition'] = `attachment; filename="${rawName}"`;
      }
      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    if (req.method === 'DELETE') {
      try { fs.unlinkSync(filePath); } catch {}
      sendJson(res, 200, { ok: true });
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  // API: health check
  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, peers: getTotalPeers() });
    return;
  }

  // Static files
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }

  const relativePath = pathname === '/' ? '/index.html' : pathname;
  const resolvedPath = path.resolve(PUBLIC_DIR, `.${relativePath}`);

  // Prevent directory traversal
  if (!resolvedPath.startsWith(PUBLIC_DIR + path.sep) && resolvedPath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolvedPath;
  try {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
  } catch {
    // SPA fallback for extensionless paths
    if (!path.extname(relativePath)) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    } else {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }

  try {
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    const cacheHeader =
      ext === '.html' || ext === '.css' || ext === '.js' || filePath.endsWith('sw.js')
        ? 'no-cache'
        : 'public, max-age=3600';

    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cacheHeader,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

let server;
if (USE_HTTPS) {
  try {
    const creds = ensureSelfSignedCert();
    server = https.createServer(creds, handleRequest);
  } catch (err) {
    console.error('Could not generate HTTPS certificate, falling back to HTTP:', err.message);
    server = http.createServer(handleRequest);
  }
} else {
  server = http.createServer(handleRequest);
}

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 512 * 1024, // 512 KB max signaling message
});

wss.on('connection', (ws) => {
  const client = {
    ws,
    peerId: crypto.randomUUID(),
    roomId: null,
    isAlive: true,
  };

  ws.on('pong', () => {
    client.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON' }));
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'join': {
        removeClientFromRoom(client);
        const roomId = sanitizeRoom(msg.room);
        const profile = {
          ws,
          name: sanitizeText(msg.name, 40) || 'Device',
          os: sanitizeOs(msg.os),
          deviceType: sanitizeDeviceType(msg.deviceType),
          browser: sanitizeText(msg.browser, 24) || 'Browser',
          joinedAt: Date.now(),
        };

        if (!rooms.has(roomId)) {
          rooms.set(roomId, new Map());
        }
        rooms.get(roomId).set(client.peerId, profile);
        client.roomId = roomId;

        ws.send(
          JSON.stringify({
            type: 'welcome',
            peerId: client.peerId,
            room: roomId,
            peers: getRoomPeers(roomId, client.peerId),
          })
        );

        broadcastToRoom(
          roomId,
          {
            type: 'peer-joined',
            peer: {
              id: client.peerId,
              name: profile.name,
              os: profile.os,
              deviceType: profile.deviceType,
              browser: profile.browser,
              joinedAt: profile.joinedAt,
            },
          },
          client.peerId
        );
        break;
      }

      case 'update-profile': {
        if (!client.roomId) return;
        const room = rooms.get(client.roomId);
        const entry = room?.get(client.peerId);
        if (!entry) return;

        if (typeof msg.name === 'string') {
          const nextName = sanitizeText(msg.name, 40);
          if (nextName) entry.name = nextName;
        }
        if (typeof msg.os === 'string') entry.os = sanitizeOs(msg.os);
        if (typeof msg.deviceType === 'string') entry.deviceType = sanitizeDeviceType(msg.deviceType);

        broadcastToRoom(
          client.roomId,
          {
            type: 'peer-updated',
            peer: {
              id: client.peerId,
              name: entry.name,
              os: entry.os,
              deviceType: entry.deviceType,
              browser: entry.browser,
              joinedAt: entry.joinedAt,
            },
          },
          client.peerId
        );
        break;
      }

      case 'signal': {
        if (!client.roomId || typeof msg.targetId !== 'string') return;
        if (msg.targetId === '*') {
          broadcastToRoom(
            client.roomId,
            {
              type: 'signal',
              fromId: client.peerId,
              signal: msg.signal,
            },
            client.peerId
          );
          return;
        }
        const room = rooms.get(client.roomId);
        const target = room?.get(msg.targetId);
        if (!target || target.ws.readyState !== WebSocket.OPEN) return;

        target.ws.send(
          JSON.stringify({
            type: 'signal',
            fromId: client.peerId,
            signal: msg.signal,
          })
        );
        break;
      }

      case 'ping': {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    removeClientFromRoom(client);
  });

  ws.on('error', () => {
    removeClientFromRoom(client);
  });
});

// Periodic heartbeat to clear disconnected Wi-Fi/Hotspot clients
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    // Note: browser WebSockets respond automatically to ws.ping() frames
    ws.ping();
  }
}, 25000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

server.listen(PORT, HOST, async () => {
  const actualProtocol = server instanceof https.Server ? 'https' : 'http';
  const interfaces = getNetworkInterfaces(actualProtocol, PORT);
  const primary = interfaces.find((i) => i.type !== 'virtual') || interfaces[0];
  const localUrl = `${actualProtocol}://localhost:${PORT}`;

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║        DropBeam — Wi-Fi & Hotspot WebRTC File Share      ║');
  console.log('╠══════════════════════════════════════════════════════════╣');
  console.log(`║  This device : ${localUrl.padEnd(41)} ║`);
  if (interfaces.length > 0) {
    for (const iface of interfaces.slice(0, 5)) {
      const line = `${iface.label} (${iface.name}): ${iface.url}`;
      console.log(`║  ${line.slice(0, 56).padEnd(56)} ║`);
    }
  } else {
    console.log('║  No LAN interface detected (enable Wi-Fi or Hotspot).    ║');
  }
  console.log('╚══════════════════════════════════════════════════════════╝\n');

  if (primary) {
    try {
      const asciiQr = await QRCode.toString(primary.url, { type: 'terminal', small: true });
      console.log(`Scan on Android / iOS / other device (${primary.url}):\n`);
      console.log(asciiQr);
    } catch {
      // Ignore terminal QR failure on constrained consoles
    }
  }
  console.log('Works 100% offline on the same Wi-Fi or mobile Hotspot!\n');
});

function gracefulShutdown() {
  clearInterval(heartbeat);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
