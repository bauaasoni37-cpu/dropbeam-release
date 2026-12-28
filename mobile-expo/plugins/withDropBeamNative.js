const { withAndroidManifest, withMainApplication, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const JAVA_SERVER = `package app.dropbeam.mobile;

import android.os.Build;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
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

public class DropBeamLocalServer {
    private static final String TAG = "DropBeamLocalServer";
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_WS_PAYLOAD = 512 * 1024;

    private final File cacheDir;
    private final int port;
    private final long startedAt = System.currentTimeMillis();
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, PeerClient>> rooms = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, File> stagedBlobs = new ConcurrentHashMap<>();

    private volatile boolean running = false;
    private ServerSocket serverSocket;

    public DropBeamLocalServer(File cacheDir, int port) {
        this.cacheDir = new File(cacheDir, "dropbeam_blobs");
        if (!this.cacheDir.exists()) this.cacheDir.mkdirs();
        this.port = port;
    }

    public synchronized void start() throws IOException {
        if (running) return;
        serverSocket = new ServerSocket(port);
        serverSocket.setReuseAddress(true);
        running = true;
        executor.execute(this::acceptLoop);
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
        for (ConcurrentHashMap<String, PeerClient> room : rooms.values()) {
            for (PeerClient c : room.values()) c.closeQuietly();
        }
        rooms.clear();
        for (File f : stagedBlobs.values()) {
            try { f.delete(); } catch (Exception ignored) {}
        }
        stagedBlobs.clear();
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
            if (requestLine == null || requestLine.isEmpty()) { socket.close(); return; }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) { socket.close(); return; }
            String method = parts[0].trim();
            String rawTarget = parts[1].trim();
            int qIdx = rawTarget.indexOf('?');
            String path = qIdx >= 0 ? rawTarget.substring(0, qIdx) : rawTarget;

            String query = qIdx >= 0 ? rawTarget.substring(qIdx + 1) : "";

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    headers.put(line.substring(0, colon).trim().toLowerCase(Locale.US), line.substring(colon + 1).trim());
                }
            }

            if ("/ws".equals(path) && "websocket".equalsIgnoreCase(headers.get("upgrade"))) {
                handleWebSocket(socket, in, out, headers);
                return;
            }
            if ("/api/health".equals(path)) {
                sendJson(out, 200, "OK", "{\\"ok\\":true,\\"peers\\":" + getTotalPeers() + "}");
                socket.close();
                return;
            }
            if ("/api/network-info".equals(path)) {
                sendJson(out, 200, "OK", buildNetworkInfoJson().toString());
                socket.close();
                return;
            }
            if (path.startsWith("/api/blob/")) {
                String blobId = path.substring("/api/blob/".length()).replaceAll("[^a-zA-Z0-9_-]", "");
                if ("POST".equals(method)) {
                    handleBlobUpload(in, out, headers, blobId);
                } else if ("GET".equals(method)) {
                    handleBlobDownload(out, blobId, extractQueryParam(query, "name"));
                } else if ("DELETE".equals(method)) {
                    File f = stagedBlobs.remove(blobId);
                    if (f != null) { try { f.delete(); } catch (Exception ignored) {} }
                    sendJson(out, 200, "OK", "{\\"ok\\":true}");
                } else {
                    sendPlain(out, 405, "Method Not Allowed", "Method Not Allowed");
                }
                socket.close();
                return;
            }
            sendPlain(out, 200, "OK", "DropBeam Native Hotspot Server is running on port " + port);
            socket.close();
        } catch (Exception e) {
            try { socket.close(); } catch (IOException ignored) {}
        }
    }

    private String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return "";
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0 && key.equals(pair.substring(0, eq))) {
                try {
                    return URLDecoder.decode(pair.substring(eq + 1), "UTF-8").replaceAll("[\\\\\\\\/:*?\\"<>|]", "_");
                } catch (Exception ignored) {}
            }
        }
        return "";
    }

    private void handleBlobUpload(InputStream in, OutputStream out, Map<String, String> headers, String blobId) throws IOException {
        if (blobId.isEmpty()) { sendJson(out, 400, "Bad Request", "{\\"error\\":\\"missing-id\\"}"); return; }
        long contentLength = -1;
        String cl = headers.get("content-length");
        if (cl != null) { try { contentLength = Long.parseLong(cl); } catch (NumberFormatException ignored) {} }

        File target = new File(cacheDir, blobId + ".bin");
        byte[] buf = new byte[65536];
        long written = 0;
        try (FileOutputStream fos = new FileOutputStream(target)) {
            if (contentLength >= 0) {
                while (written < contentLength) {
                    int toRead = (int) Math.min(buf.length, contentLength - written);
                    int n = in.read(buf, 0, toRead);
                    if (n == -1) break;
                    fos.write(buf, 0, n);
                    written += n;
                }
            } else {
                int n;
                while ((n = in.read(buf)) != -1) {
                    fos.write(buf, 0, n);
                    written += n;
                }
            }
        }
        stagedBlobs.put(blobId, target);
        sendJson(out, 200, "OK", "{\\"ok\\":true,\\"size\\":" + written + "}");
    }

    private void handleBlobDownload(OutputStream out, String blobId, String downloadName) throws IOException {
        File target = stagedBlobs.get(blobId);
        if (target == null || !target.exists()) {
            sendPlain(out, 404, "Not Found", "Blob not found");
            return;
        }
        long len = target.length();
        String disp = (downloadName != null && !downloadName.isEmpty())
            ? ("Content-Disposition: attachment; filename=\\"" + downloadName + "\\"\\r\\n")
            : "";
        String resp =
            "HTTP/1.1 200 OK\\r\\n" +
            "Content-Type: application/octet-stream\\r\\n" +
            "Content-Length: " + len + "\\r\\n" +
            disp +
            "Cache-Control: no-store\\r\\n" +
            "Connection: close\\r\\n\\r\\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        byte[] buf = new byte[65536];
        try (FileInputStream fis = new FileInputStream(target)) {
            int n;
            while ((n = fis.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        }
        out.flush();
    }

    private void sendJson(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String resp =
            "HTTP/1.1 " + code + " " + reason + "\\r\\n" +
            "Content-Type: application/json; charset=utf-8\\r\\n" +
            "Content-Length: " + bytes.length + "\\r\\n" +
            "Cache-Control: no-store\\r\\n" +
            "Connection: close\\r\\n\\r\\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private void sendPlain(OutputStream out, int code, String reason, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String resp =
            "HTTP/1.1 " + code + " " + reason + "\\r\\n" +
            "Content-Type: text/plain; charset=utf-8\\r\\n" +
            "Content-Length: " + bytes.length + "\\r\\n" +
            "Connection: close\\r\\n\\r\\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int prev = -1;
        int cur;
        while ((cur = in.read()) != -1) {
            if (cur == '\\n') {
                byte[] bytes = bos.toByteArray();
                int len = (prev == '\\r' && bytes.length > 0) ? bytes.length - 1 : bytes.length;
                return new String(bytes, 0, len, StandardCharsets.US_ASCII);
            }
            bos.write(cur);
            if (bos.size() > 8192) throw new IOException("Header too long");
            prev = cur;
        }
        return bos.size() == 0 ? null : bos.toString("US-ASCII");
    }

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
        root.put("uptimeSec", (System.currentTimeMillis() - startedAt) / 1000L);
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
                    result.add(classify(name, ip));
                }
            }
        } catch (Exception ignored) {}
        Collections.sort(result, Comparator.comparingInt((InterfaceInfo a) -> a.priority).thenComparing(a -> a.name));
        return result;
    }

    private InterfaceInfo classify(String name, String ip) {
        String lower = name.toLowerCase(Locale.US);
        boolean isHotspotIp =
            ip.startsWith("192.168.43.") || ip.startsWith("192.168.137.") ||
            ip.startsWith("172.20.10.") || ip.startsWith("10.42.0.") ||
            ip.startsWith("192.168.42.") || ip.startsWith("192.168.49.") ||
            ip.startsWith("192.168.225.");
        String type = "network"; String label = "Network"; int priority = 4;
        if (isHotspotIp || lower.startsWith("ap") || lower.contains("swlan") || lower.contains("hotspot") || lower.contains("tether") || lower.contains("p2p") || lower.contains("rndis")) {
            type = "hotspot"; label = "Hotspot"; priority = 1;
        } else if (lower.startsWith("wlan") || lower.contains("wifi")) {
            type = "wifi"; label = "Wi-Fi"; priority = 2;
        } else if (lower.startsWith("eth") || lower.startsWith("en")) {
            type = "ethernet"; label = "LAN"; priority = 3;
        } else if (lower.startsWith("rmnet") || lower.startsWith("ccmni") || lower.startsWith("tun")) {
            type = "virtual"; label = "Mobile Data"; priority = 5;
        }
        return new InterfaceInfo(name, ip, type, label, priority, "http://" + ip + ":" + port);
    }

    private static class InterfaceInfo {
        final String name, address, type, label, url; final int priority;
        InterfaceInfo(String n, String a, String t, String l, int p, String u) {
            name = n; address = a; type = t; label = l; priority = p; url = u;
        }
    }

    private void handleWebSocket(Socket socket, InputStream in, OutputStream out, Map<String, String> headers) throws Exception {
        String key = headers.get("sec-websocket-key");
        if (key == null || key.isEmpty()) { socket.close(); return; }
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        String accept = Base64.encodeToString(sha1.digest((key + WS_GUID).getBytes(StandardCharsets.US_ASCII)), Base64.NO_WRAP);
        String resp =
            "HTTP/1.1 101 Switching Protocols\\r\\n" +
            "Upgrade: websocket\\r\\n" +
            "Connection: Upgrade\\r\\n" +
            "Sec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();

        PeerClient client = new PeerClient(socket, out, UUID.randomUUID().toString());
        ByteArrayOutputStream frag = null;
        try {
            while (running && !socket.isClosed()) {
                int b0 = in.read(); if (b0 == -1) break;
                int b1 = in.read(); if (b1 == -1) break;
                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;
                if (len == 126) {
                    int hi = in.read(); int lo = in.read();
                    if (hi == -1 || lo == -1) break;
                    len = ((hi & 0xFF) << 8) | (lo & 0xFF);
                } else if (len == 127) {
                    long l = 0;
                    for (int i = 0; i < 8; i++) { int b = in.read(); if (b == -1) throw new IOException("EOF"); l = (l << 8) | (b & 0xFFL); }
                    len = l;
                }
                if (len < 0 || len > MAX_WS_PAYLOAD) break;
                byte[] mask = new byte[4];
                if (masked) readFully(in, mask, 0, 4);
                byte[] payload = new byte[(int) len];
                if (len > 0) {
                    readFully(in, payload, 0, (int) len);
                    if (masked) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
                }
                if (opcode == 0x8) { client.sendFrame(0x8, new byte[0]); break; }
                else if (opcode == 0x9) client.sendFrame(0xA, payload);
                else if (opcode == 0x1 || opcode == 0x0) {
                    if (opcode == 0x1 && fin && frag == null) {
                        handleSignaling(client, new String(payload, StandardCharsets.UTF_8));
                    } else {
                        if (frag == null) frag = new ByteArrayOutputStream();
                        frag.write(payload);
                        if (fin) {
                            handleSignaling(client, new String(frag.toByteArray(), StandardCharsets.UTF_8));
                            frag = null;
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
            if (n == -1) throw new IOException("EOF");
            total += n;
        }
    }

    private void handleSignaling(PeerClient client, String jsonText) {
        try {
            JSONObject msg = new JSONObject(jsonText);
            String type = msg.optString("type", "");
            if ("join".equals(type)) {
                removeClient(client);
                String roomId = sanitizeRoom(msg.optString("room", "local"));
                client.name = sanitizeText(msg.optString("name", "Device"), 40);
                client.os = msg.optString("os", "unknown");
                client.deviceType = msg.optString("deviceType", "mobile");
                client.browser = sanitizeText(msg.optString("browser", "DropBeam"), 24);
                client.roomId = roomId;
                ConcurrentHashMap<String, PeerClient> room = rooms.computeIfAbsent(roomId, k -> new ConcurrentHashMap<>());
                room.put(client.peerId, client);
                JSONArray arr = new JSONArray();
                for (PeerClient other : room.values()) {
                    if (!other.peerId.equals(client.peerId)) arr.put(other.toJson());
                }
                JSONObject welcome = new JSONObject();
                welcome.put("type", "welcome");
                welcome.put("peerId", client.peerId);
                welcome.put("room", roomId);
                welcome.put("peers", arr);
                client.sendText(welcome.toString());

                JSONObject joined = new JSONObject();
                joined.put("type", "peer-joined");
                joined.put("peer", client.toJson());
                broadcast(roomId, joined.toString(), client.peerId);
            } else if ("update-profile".equals(type) && client.roomId != null) {
                String n = sanitizeText(msg.optString("name", ""), 40);
                if (!n.isEmpty()) client.name = n;
                JSONObject upd = new JSONObject();
                upd.put("type", "peer-updated");
                upd.put("peer", client.toJson());
                broadcast(client.roomId, upd.toString(), client.peerId);
            } else if ("signal".equals(type) && client.roomId != null) {
                String targetId = msg.optString("targetId", "");
                if ("*".equals(targetId)) {
                    JSONObject out = new JSONObject();
                    out.put("type", "signal");
                    out.put("fromId", client.peerId);
                    out.put("signal", msg.opt("signal"));
                    broadcast(client.roomId, out.toString(), client.peerId);
                } else {
                    ConcurrentHashMap<String, PeerClient> room = rooms.get(client.roomId);
                    PeerClient target = room != null ? room.get(targetId) : null;
                    if (target != null) {
                        JSONObject out = new JSONObject();
                        out.put("type", "signal");
                        out.put("fromId", client.peerId);
                        out.put("signal", msg.opt("signal"));
                        target.sendText(out.toString());
                    }
                }
            }
        } catch (JSONException ignored) {}
    }

    private void broadcast(String roomId, String text, String exclude) {
        ConcurrentHashMap<String, PeerClient> room = rooms.get(roomId);
        if (room == null) return;
        for (PeerClient c : room.values()) {
            if (exclude != null && exclude.equals(c.peerId)) continue;
            c.sendText(text);
        }
    }

    private void removeClient(PeerClient client) {
        String roomId = client.roomId;
        if (roomId == null) return;
        ConcurrentHashMap<String, PeerClient> room = rooms.get(roomId);
        if (room != null && room.remove(client.peerId, client)) {
            if (room.isEmpty()) rooms.remove(roomId);
            else {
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
        int n = 0; for (ConcurrentHashMap<String, PeerClient> r : rooms.values()) n += r.size(); return n;
    }

    private String sanitizeRoom(String raw) {
        String s = raw == null ? "" : raw.trim().toLowerCase(Locale.US).replaceAll("[^a-z0-9_-]", "");
        return s.isEmpty() ? "local" : (s.length() > 32 ? s.substring(0, 32) : s);
    }

    private String sanitizeText(String raw, int max) {
        if (raw == null) return "Device";
        String s = raw.replaceAll("[\\\\u0000-\\\\u001F\\\\u007F]", "").trim();
        return s.length() > max ? s.substring(0, max) : s;
    }

    private static class PeerClient {
        final Socket socket; final OutputStream out; final String peerId;
        volatile String roomId; volatile String name = "Device"; volatile String os = "unknown";
        volatile String deviceType = "mobile"; volatile String browser = "DropBeam";
        volatile long joinedAt = System.currentTimeMillis();
        PeerClient(Socket s, OutputStream o, String id) { socket = s; out = o; peerId = id; }
        JSONObject toJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("id", peerId); obj.put("name", name); obj.put("os", os);
            obj.put("deviceType", deviceType); obj.put("browser", browser); obj.put("joinedAt", joinedAt);
            return obj;
        }
        void sendText(String text) { sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8)); }
        synchronized void sendFrame(int opcode, byte[] payload) {
            try {
                out.write(0x80 | (opcode & 0x0F));
                int len = payload.length;
                if (len <= 125) out.write(len);
                else if (len <= 65535) { out.write(126); out.write((len >> 8) & 0xFF); out.write(len & 0xFF); }
                else { out.write(127); for (int i = 7; i >= 0; i--) out.write((int) (((long) len >> (8 * i)) & 0xFF)); }
                if (len > 0) out.write(payload);
                out.flush();
            } catch (IOException e) { closeQuietly(); }
        }
        void closeQuietly() { try { socket.close(); } catch (IOException ignored) {} }
    }
}
`;

const JAVA_MODULE = `package app.dropbeam.mobile;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

public class DropBeamServerModule extends ReactContextBaseJavaModule {
    private static DropBeamLocalServer server;

    public DropBeamServerModule(ReactApplicationContext context) {
        super(context);
    }

    @NonNull
    @Override
    public String getName() {
        return "DropBeamServer";
    }

    @ReactMethod
    public void startServer(int port, Promise promise) {
        try {
            if (server == null) {
                server = new DropBeamLocalServer(getReactApplicationContext().getCacheDir(), port);
            }
            server.start();
            promise.resolve(server.getPrimaryJoinUrl());
        } catch (Exception e) {
            promise.resolve(server != null ? server.getPrimaryJoinUrl() : ("http://127.0.0.1:" + port));
        }
    }

    @ReactMethod
    public void stopServer(Promise promise) {
        if (server != null) {
            server.stop();
            server = null;
        }
        promise.resolve(true);
    }

    @ReactMethod
    public void getPrimaryUrl(Promise promise) {
        if (server != null) {
            promise.resolve(server.getPrimaryJoinUrl());
        } else {
            promise.resolve("http://127.0.0.1:3456");
        }
    }

    @ReactMethod
    public void saveFileToDownloads(String localUri, String filename, String mimeType, Promise promise) {
        try {
            Uri srcUri = Uri.parse(localUri);
            String safeName = (filename == null || filename.trim().isEmpty())
                ? "dropbeam-file"
                : filename.replaceAll("[\\\\\\\\/:*?\\"<>|]", "_").trim();
            String mime = (mimeType == null || mimeType.isEmpty()) ? "application/octet-stream" : mimeType;

            InputStream is;
            if ("content".equals(srcUri.getScheme())) {
                is = getReactApplicationContext().getContentResolver().openInputStream(srcUri);
            } else {
                is = new FileInputStream(new File(srcUri.getPath()));
            }
            if (is == null) { promise.reject("ENOENT", "Cannot open source file"); return; }

            byte[] buf = new byte[65536];
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/DropBeam");
                ContentResolver resolver = getReactApplicationContext().getContentResolver();
                Uri dest = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (dest == null) { is.close(); promise.reject("EWRITE", "MediaStore insert failed"); return; }
                try (OutputStream os = resolver.openOutputStream(dest)) {
                    int n; while ((n = is.read(buf)) != -1) os.write(buf, 0, n);
                }
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DropBeam");
                if (!dir.exists()) dir.mkdirs();
                try (FileOutputStream fos = new FileOutputStream(new File(dir, safeName))) {
                    int n; while ((n = is.read(buf)) != -1) fos.write(buf, 0, n);
                }
            }
            is.close();
            promise.resolve(safeName);
        } catch (Exception e) {
            promise.reject("EWRITE", e.getMessage());
        }
    }
}
`;

const JAVA_PACKAGE = `package app.dropbeam.mobile;

import androidx.annotation.NonNull;
import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class DropBeamServerPackage implements ReactPackage {
    @NonNull
    @Override
    public List<NativeModule> createNativeModules(@NonNull ReactApplicationContext context) {
        List<NativeModule> modules = new ArrayList<>();
        modules.add(new DropBeamServerModule(context));
        return modules;
    }

    @NonNull
    @Override
    public List<ViewManager> createViewManagers(@NonNull ReactApplicationContext context) {
        return Collections.emptyList();
    }
}
`;

function withDropBeamNative(config) {
  config = withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (app && app.$) {
      app.$['android:usesCleartextTraffic'] = 'true';
    }
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const targetDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app/src/main/java/app/dropbeam/mobile'
      );
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'DropBeamLocalServer.java'), JAVA_SERVER);
      fs.writeFileSync(path.join(targetDir, 'DropBeamServerModule.java'), JAVA_MODULE);
      fs.writeFileSync(path.join(targetDir, 'DropBeamServerPackage.java'), JAVA_PACKAGE);
      return cfg;
    },
  ]);

  config = withMainApplication(config, (cfg) => {
    let contents = cfg.modResults.contents;
    if (!contents.includes('DropBeamServerPackage')) {
      if (cfg.modResults.language === 'kt') {
        contents = contents.replace(
          /packages\.apply\s*\{/,
          'packages.apply {\n              add(app.dropbeam.mobile.DropBeamServerPackage())'
        );
      } else {
        contents = contents.replace(
          /return packages;/,
          'packages.add(new app.dropbeam.mobile.DropBeamServerPackage());\n      return packages;'
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  return config;
}

module.exports = withDropBeamNative;
