package app.dropbeam;

import android.content.res.AssetManager;
import android.os.Build;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class LocalSignalingServer {
    private static final String TAG = "DropBeamServer";
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_WS_PAYLOAD = 512 * 1024;

    private final AssetManager assets;
    private final int port;
    private final long startedAt = System.currentTimeMillis();
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, PeerClient>> rooms = new ConcurrentHashMap<>();

    private volatile boolean running = false;
    private ServerSocket serverSocket;

    public LocalSignalingServer(AssetManager assets, int port) {
        this.assets = assets;
        this.port = port;
    }

    public int getPort() {
        return port;
    }

    public void start() throws IOException {
        if (running) return;
        serverSocket = new ServerSocket(port);
        serverSocket.setReuseAddress(true);
        running = true;
        executor.execute(this::acceptLoop);
    }

    public void stop() {
        running = false;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {}
        for (ConcurrentHashMap<String, PeerClient> room : rooms.values()) {
            for (PeerClient client : room.values()) {
                client.closeQuietly();
            }
        }
        rooms.clear();
        executor.shutdownNow();
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket socket = serverSocket.accept();
                socket.setTcpNoDelay(true);
                executor.execute(() -> handleConnection(socket));
            } catch (IOException e) {
                if (running) Log.w(TAG, "Accept error: " + e.getMessage());
            }
        }
    }

    private void handleConnection(Socket socket) {
        try {
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = new BufferedOutputStream(socket.getOutputStream());

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) {
                socket.close();
                return;
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                socket.close();
                return;
            }
            String method = parts[0].trim();
            String rawTarget = parts[1].trim();
            int qIdx = rawTarget.indexOf('?');
            String path = qIdx >= 0 ? rawTarget.substring(0, qIdx) : rawTarget;

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    headers.put(
                        line.substring(0, colon).trim().toLowerCase(Locale.US),
                        line.substring(colon + 1).trim()
                    );
                }
            }

            String upgrade = headers.get("upgrade");
            if ("/ws".equals(path) && upgrade != null && "websocket".equalsIgnoreCase(upgrade)) {
                handleWebSocket(socket, in, out, headers);
                return;
            }

            if ("/api/health".equals(path)) {
                JSONObject obj = new JSONObject();
                obj.put("ok", true);
                obj.put("peers", getTotalPeers());
                sendJson(out, 200, "OK", obj.toString());
                socket.close();
                return;
            }

            if ("/api/network-info".equals(path)) {
                sendJson(out, 200, "OK", buildNetworkInfoJson().toString());
                socket.close();
                return;
            }

            if ("/api/qr".equals(path)) {
                // Client uses bundled offline DropBeamQR SVG generator
                sendJson(out, 404, "Not Found", "{\"error\":\"use-client-qr\"}");
                socket.close();
                return;
            }

            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                sendPlain(out, 405, "Method Not Allowed", "Method Not Allowed");
                socket.close();
                return;
            }

            serveAsset(out, path, "HEAD".equals(method));
            socket.close();
        } catch (Exception e) {
            try { socket.close(); } catch (IOException ignored) {}
        }
    }

    private void serveAsset(OutputStream out, String path, boolean headOnly) throws IOException {
        String clean = path.replace("\\", "/");
        if (clean.contains("..")) {
            sendPlain(out, 403, "Forbidden", "Forbidden");
            return;
        }
        if ("/".equals(clean) || clean.isEmpty()) {
            clean = "/index.html";
        }
        if (clean.startsWith("/")) clean = clean.substring(1);

        String assetPath = "www/" + clean;
        byte[] data = readAssetBytes(assetPath);
        if (data == null && !clean.contains(".")) {
            data = readAssetBytes("www/index.html");
            clean = "index.html";
        }
        if (data == null) {
            sendPlain(out, 404, "Not Found", "Not Found");
            return;
        }

        String mime = guessMime(clean);
        String headers =
            "HTTP/1.1 200 OK\r\n" +
            "Content-Type: " + mime + "\r\n" +
            "Content-Length: " + data.length + "\r\n" +
            "Cache-Control: no-cache\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        if (!headOnly) {
            out.write(data);
        }
        out.flush();
    }

    private byte[] readAssetBytes(String assetPath) {
        try (InputStream is = assets.open(assetPath);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private String guessMime(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    private void sendJson(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String headers =
            "HTTP/1.1 " + code + " " + reason + "\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: " + bytes.length + "\r\n" +
            "Cache-Control: no-store\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private void sendPlain(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String headers =
            "HTTP/1.1 " + code + " " + reason + "\r\n" +
            "Content-Type: text/plain; charset=utf-8\r\n" +
            "Content-Length: " + bytes.length + "\r\n" +
            "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int prev = -1;
        int cur;
        while ((cur = in.read()) != -1) {
            if (cur == '\n') {
                byte[] bytes = bos.toByteArray();
                int len = (prev == '\r' && bytes.length > 0) ? bytes.length - 1 : bytes.length;
                return new String(bytes, 0, len, StandardCharsets.US_ASCII);
            }
            bos.write(cur);
            if (bos.size() > 8192) throw new IOException("Header line too long");
            prev = cur;
        }
        return bos.size() == 0 ? null : bos.toString("US-ASCII");
    }

    // ===== Network Interface Discovery (Hotspot & Wi-Fi) =====
    public String getPrimaryJoinUrl() {
        List<InterfaceInfo> list = listInterfaces();
        if (!list.isEmpty()) return list.get(0).url;
        return "http://127.0.0.1:" + port;
    }

    private JSONObject buildNetworkInfoJson() throws JSONException {
        List<InterfaceInfo> list = listInterfaces();
        JSONArray arr = new JSONArray();
        for (InterfaceInfo info : list) {
            JSONObject obj = new JSONObject();
            obj.put("name", info.name);
            obj.put("address", info.address);
            obj.put("type", info.type);
            obj.put("label", info.label);
            obj.put("priority", info.priority);
            obj.put("url", info.url);
            arr.put(obj);
        }

        JSONObject root = new JSONObject();
        root.put("port", port);
        root.put("protocol", "http");
        root.put("hostname", Build.MODEL != null ? Build.MODEL : "Android");
        root.put("primaryUrl", list.isEmpty() ? ("http://127.0.0.1:" + port) : list.get(0).url);
        root.put("interfaces", arr);
        root.put("totalPeers", getTotalPeers());
        root.put("activeRooms", rooms.size());
        root.put("uptimeSec", (System.currentTimeMillis() - startedAt) / 1000L);
        root.put("version", "1.0.0-android");
        return root;
    }

    private List<InterfaceInfo> listInterfaces() {
        List<InterfaceInfo> result = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> nets = NetworkInterface.getNetworkInterfaces();
            while (nets != null && nets.hasMoreElements()) {
                NetworkInterface ni = nets.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    String name = ni.getName() != null ? ni.getName() : "net";
                    InterfaceInfo info = classify(name, ip);
                    result.add(info);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Interface scan error: " + e.getMessage());
        }
        Collections.sort(result, Comparator.comparingInt((InterfaceInfo a) -> a.priority)
                .thenComparing(a -> a.name));
        return result;
    }

    private InterfaceInfo classify(String name, String ip) {
        String lower = name.toLowerCase(Locale.US);
        boolean isHotspotIp =
            ip.startsWith("192.168.43.") ||
            ip.startsWith("192.168.137.") ||
            ip.startsWith("172.20.10.") ||
            ip.startsWith("10.42.0.") ||
            ip.startsWith("192.168.42.") ||
            ip.startsWith("192.168.49.") ||
            ip.startsWith("192.168.225.");

        String type = "network";
        String label = "Network";
        int priority = 4;

        if (isHotspotIp || lower.startsWith("ap") || lower.contains("swlan") || lower.contains("hotspot") || lower.contains("tether") || lower.contains("p2p") || lower.contains("rndis")) {
            type = "hotspot";
            label = "Hotspot";
            priority = 1;
        } else if (lower.startsWith("wlan") || lower.contains("wifi")) {
            type = "wifi";
            label = "Wi-Fi";
            priority = 2;
        } else if (lower.startsWith("eth") || lower.startsWith("en")) {
            type = "ethernet";
            label = "LAN";
            priority = 3;
        } else if (lower.startsWith("rmnet") || lower.startsWith("ccmni") || lower.startsWith("tun")) {
            type = "virtual";
            label = "Mobile Data";
            priority = 5;
        }
        return new InterfaceInfo(name, ip, type, label, priority, "http://" + ip + ":" + port);
    }

    private static class InterfaceInfo {
        final String name, address, type, label, url;
        final int priority;
        InterfaceInfo(String name, String address, String type, String label, int priority, String url) {
            this.name = name;
            this.address = address;
            this.type = type;
            this.label = label;
            this.priority = priority;
            this.url = url;
        }
    }

    // ===== RFC 6455 WebSocket Signaling =====
    private void handleWebSocket(Socket socket, InputStream in, OutputStream out, Map<String, String> headers) throws Exception {
        String key = headers.get("sec-websocket-key");
        if (key == null || key.isEmpty()) {
            sendPlain(out, 400, "Bad Request", "Missing Sec-WebSocket-Key");
            socket.close();
            return;
        }

        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        byte[] hash = sha1.digest((key + WS_GUID).getBytes(StandardCharsets.US_ASCII));
        String accept = Base64.encodeToString(hash, Base64.NO_WRAP);

        String response =
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        out.write(response.getBytes(StandardCharsets.US_ASCII));
        out.flush();

        PeerClient client = new PeerClient(socket, out, UUID.randomUUID().toString());
        ByteArrayOutputStream fragBuffer = null;

        try {
            while (running && !socket.isClosed()) {
                int b0 = in.read();
                if (b0 == -1) break;
                int b1 = in.read();
                if (b1 == -1) break;

                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long payloadLen = b1 & 0x7F;

                if (payloadLen == 126) {
                    int hi = in.read();
                    int lo = in.read();
                    if (hi == -1 || lo == -1) break;
                    payloadLen = ((hi & 0xFF) << 8) | (lo & 0xFF);
                } else if (payloadLen == 127) {
                    long len = 0;
                    for (int i = 0; i < 8; i++) {
                        int b = in.read();
                        if (b == -1) throw new IOException("EOF in length");
                        len = (len << 8) | (b & 0xFFL);
                    }
                    payloadLen = len;
                }

                if (payloadLen < 0 || payloadLen > MAX_WS_PAYLOAD) {
                    break;
                }

                byte[] mask = new byte[4];
                if (masked) {
                    readFully(in, mask, 0, 4);
                }

                byte[] payload = new byte[(int) payloadLen];
                if (payloadLen > 0) {
                    readFully(in, payload, 0, (int) payloadLen);
                    if (masked) {
                        for (int i = 0; i < payload.length; i++) {
                            payload[i] ^= mask[i & 3];
                        }
                    }
                }

                if (opcode == 0x8) {
                    // Close frame
                    client.sendFrame(0x8, new byte[0]);
                    break;
                } else if (opcode == 0x9) {
                    // Ping -> Pong
                    client.sendFrame(0xA, payload);
                } else if (opcode == 0xA) {
                    // Pong
                } else if (opcode == 0x1 || opcode == 0x0) {
                    if (opcode == 0x1 && fin && fragBuffer == null) {
                        handleSignalingMessage(client, new String(payload, StandardCharsets.UTF_8));
                    } else {
                        if (fragBuffer == null) fragBuffer = new ByteArrayOutputStream();
                        fragBuffer.write(payload);
                        if (fin) {
                            String full = new String(fragBuffer.toByteArray(), StandardCharsets.UTF_8);
                            fragBuffer = null;
                            handleSignalingMessage(client, full);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            removeClient(client);
            client.closeQuietly();
        }
    }

    private void readFully(InputStream in, byte[] buf, int off, int len) throws IOException {
        int total = 0;
        while (total < len) {
            int n = in.read(buf, off + total, len - total);
            if (n == -1) throw new IOException("Unexpected EOF");
            total += n;
        }
    }

    private void handleSignalingMessage(PeerClient client, String jsonText) {
        JSONObject msg;
        try {
            msg = new JSONObject(jsonText);
        } catch (JSONException e) {
            return;
        }

        String type = msg.optString("type", "");
        try {
            switch (type) {
                case "join": {
                    removeClient(client);
                    String roomId = sanitizeRoom(msg.optString("room", "local"));
                    client.name = sanitizeText(msg.optString("name", "Device"), 40);
                    if (client.name.isEmpty()) client.name = "Device";
                    client.os = sanitizeOs(msg.optString("os", "unknown"));
                    client.deviceType = sanitizeDeviceType(msg.optString("deviceType", "desktop"));
                    client.browser = sanitizeText(msg.optString("browser", "Browser"), 24);
                    client.joinedAt = System.currentTimeMillis();
                    client.roomId = roomId;

                    ConcurrentHashMap<String, PeerClient> room = rooms.computeIfAbsent(roomId, k -> new ConcurrentHashMap<>());
                    room.put(client.peerId, client);

                    JSONArray peersArr = new JSONArray();
                    for (PeerClient other : room.values()) {
                        if (!other.peerId.equals(client.peerId)) {
                            peersArr.put(other.toJson());
                        }
                    }

                    JSONObject welcome = new JSONObject();
                    welcome.put("type", "welcome");
                    welcome.put("peerId", client.peerId);
                    welcome.put("room", roomId);
                    welcome.put("peers", peersArr);
                    client.sendText(welcome.toString());

                    JSONObject joined = new JSONObject();
                    joined.put("type", "peer-joined");
                    joined.put("peer", client.toJson());
                    broadcast(roomId, joined.toString(), client.peerId);
                    break;
                }

                case "update-profile": {
                    if (client.roomId == null) return;
                    String nextName = sanitizeText(msg.optString("name", ""), 40);
                    if (!nextName.isEmpty()) client.name = nextName;
                    if (msg.has("os")) client.os = sanitizeOs(msg.optString("os", client.os));
                    if (msg.has("deviceType")) client.deviceType = sanitizeDeviceType(msg.optString("deviceType", client.deviceType));

                    JSONObject updated = new JSONObject();
                    updated.put("type", "peer-updated");
                    updated.put("peer", client.toJson());
                    broadcast(client.roomId, updated.toString(), client.peerId);
                    break;
                }

                case "signal": {
                    if (client.roomId == null) return;
                    String targetId = msg.optString("targetId", "");
                    if (targetId.isEmpty()) return;
                    ConcurrentHashMap<String, PeerClient> room = rooms.get(client.roomId);
                    if (room == null) return;
                    PeerClient target = room.get(targetId);
                    if (target == null) return;

                    JSONObject out = new JSONObject();
                    out.put("type", "signal");
                    out.put("fromId", client.peerId);
                    out.put("signal", msg.opt("signal"));
                    target.sendText(out.toString());
                    break;
                }

                case "ping": {
                    JSONObject pong = new JSONObject();
                    pong.put("type", "pong");
                    pong.put("ts", System.currentTimeMillis());
                    client.sendText(pong.toString());
                    break;
                }
            }
        } catch (JSONException ignored) {}
    }

    private void broadcast(String roomId, String text, String excludePeerId) {
        ConcurrentHashMap<String, PeerClient> room = rooms.get(roomId);
        if (room == null) return;
        for (PeerClient other : room.values()) {
            if (excludePeerId != null && excludePeerId.equals(other.peerId)) continue;
            other.sendText(text);
        }
    }

    private void removeClient(PeerClient client) {
        String roomId = client.roomId;
        if (roomId == null) return;
        ConcurrentHashMap<String, PeerClient> room = rooms.get(roomId);
        if (room == null) return;
        if (room.remove(client.peerId, client)) {
            if (room.isEmpty()) {
                rooms.remove(roomId);
            } else {
                try {
                    JSONObject left = new JSONObject();
                    left.put("type", "peer-left");
                    left.put("peerId", client.peerId);
                    broadcast(roomId, left.toString(), null);
                } catch (JSONException ignored) {}
            }
        }
        client.roomId = null;
    }

    private int getTotalPeers() {
        int total = 0;
        for (ConcurrentHashMap<String, PeerClient> r : rooms.values()) total += r.size();
        return total;
    }

    private String sanitizeRoom(String raw) {
        String s = raw == null ? "" : raw.trim().toLowerCase(Locale.US).replaceAll("[^a-z0-9_-]", "");
        if (s.length() > 32) s = s.substring(0, 32);
        return s.isEmpty() ? "local" : s;
    }

    private String sanitizeText(String raw, int max) {
        if (raw == null) return "";
        String s = raw.replaceAll("[\\u0000-\\u001F\\u007F]", "").trim();
        return s.length() > max ? s.substring(0, max) : s;
    }

    private String sanitizeOs(String raw) {
        switch (raw) {
            case "android":
            case "windows":
            case "macos":
            case "linux":
            case "ios":
            case "chromeos":
                return raw;
            default:
                return "unknown";
        }
    }

    private String sanitizeDeviceType(String raw) {
        switch (raw) {
            case "mobile":
            case "tablet":
            case "desktop":
                return raw;
            default:
                return "desktop";
        }
    }

    private static class PeerClient {
        final Socket socket;
        final OutputStream out;
        final String peerId;
        volatile String roomId;
        volatile String name = "Device";
        volatile String os = "unknown";
        volatile String deviceType = "desktop";
        volatile String browser = "Browser";
        volatile long joinedAt = System.currentTimeMillis();

        PeerClient(Socket socket, OutputStream out, String peerId) {
            this.socket = socket;
            this.out = out;
            this.peerId = peerId;
        }

        JSONObject toJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("id", peerId);
            obj.put("name", name);
            obj.put("os", os);
            obj.put("deviceType", deviceType);
            obj.put("browser", browser);
            obj.put("joinedAt", joinedAt);
            return obj;
        }

        void sendText(String text) {
            sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
        }

        synchronized void sendFrame(int opcode, byte[] payload) {
            try {
                out.write(0x80 | (opcode & 0x0F));
                int len = payload.length;
                if (len <= 125) {
                    out.write(len);
                } else if (len <= 65535) {
                    out.write(126);
                    out.write((len >> 8) & 0xFF);
                    out.write(len & 0xFF);
                } else {
                    out.write(127);
                    for (int i = 7; i >= 0; i--) {
                        out.write((int) (((long) len >> (8 * i)) & 0xFF));
                    }
                }
                if (len > 0) out.write(payload);
                out.flush();
            } catch (IOException ignored) {
                closeQuietly();
            }
        }

        void closeQuietly() {
            try { socket.close(); } catch (IOException ignored) {}
        }
    }
}
