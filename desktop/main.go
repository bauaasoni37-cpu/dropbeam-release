package main

import (
	"crypto/rand"
	"crypto/sha1"
	"embed"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed www
var embeddedWWW embed.FS

const (
	wsGUID       = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxWSPayload = 512 * 1024
	appVersion   = "1.0.0"
)

var (
	roomSanitizeRe = regexp.MustCompile(`[^a-z0-9_-]`)
	startedAt      = time.Now()
	hub            = newSignalingHub()
	serverPort     = 3456
)

type interfaceInfo struct {
	Name     string `json:"name"`
	Address  string `json:"address"`
	Type     string `json:"type"`
	Label    string `json:"label"`
	Priority int    `json:"priority"`
	URL      string `json:"url"`
}

func classifyInterface(name, ip string) (string, string, int) {
	lower := strings.ToLower(name)
	isHotspotSubnet := strings.HasPrefix(ip, "192.168.43.") ||
		strings.HasPrefix(ip, "192.168.137.") ||
		strings.HasPrefix(ip, "172.20.10.") ||
		strings.HasPrefix(ip, "10.42.0.") ||
		strings.HasPrefix(ip, "192.168.42.") ||
		strings.HasPrefix(ip, "192.168.49.") ||
		strings.HasPrefix(ip, "192.168.225.")

	if isHotspotSubnet || containsAny(lower, "ap", "hotspot", "tether", "rndis", "softap", "p2p", "swlan") {
		return "hotspot", "Hotspot", 1
	}
	if containsAny(lower, "docker", "veth", "br-", "virbr", "tun", "tap", "vmnet", "vbox", "wsl") {
		return "virtual", "Virtual", 5
	}
	if containsAny(lower, "wlan", "wi-fi", "wifi", "wlp", "wlx", "airport") || lower == "en0" {
		return "wifi", "Wi-Fi", 2
	}
	if containsAny(lower, "eth", "enp", "eno", "ens", "ethernet", "lan") || strings.HasPrefix(lower, "en") {
		return "ethernet", "LAN / Ethernet", 3
	}
	return "network", "Network", 4
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if strings.Contains(s, sub) {
			return true
		}
	}
	return false
}

func listInterfaces(port int) []interfaceInfo {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []interfaceInfo
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok || ipNet.IP == nil || ipNet.IP.IsLoopback() {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil {
				continue
			}
			ipStr := ip4.String()
			typ, label, prio := classifyInterface(iface.Name, ipStr)
			out = append(out, interfaceInfo{
				Name:     iface.Name,
				Address:  ipStr,
				Type:     typ,
				Label:    label,
				Priority: prio,
				URL:      fmt.Sprintf("http://%s:%d", ipStr, port),
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Priority != out[j].Priority {
			return out[i].Priority < out[j].Priority
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}

func randomID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func sanitizeRoom(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = roomSanitizeRe.ReplaceAllString(s, "")
	if len(s) > 32 {
		s = s[:32]
	}
	if s == "" {
		return "local"
	}
	return s
}

func sanitizeText(raw string, maxLen int) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= 0x20 && r != 0x7F {
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	runes := []rune(s)
	if len(runes) > maxLen {
		return string(runes[:maxLen])
	}
	return s
}

func sanitizeOS(raw string) string {
	switch raw {
	case "android", "windows", "macos", "linux", "ios", "chromeos":
		return raw
	default:
		return "unknown"
	}
}

func sanitizeDeviceType(raw string) string {
	switch raw {
	case "mobile", "tablet", "desktop":
		return raw
	default:
		return "desktop"
	}
}

type peerProfile struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	OS         string `json:"os"`
	DeviceType string `json:"deviceType"`
	Browser    string `json:"browser"`
	JoinedAt   int64  `json:"joinedAt"`
}

type peerClient struct {
	id      string
	conn    net.Conn
	writeMu sync.Mutex

	mu      sync.Mutex
	roomID  string
	profile peerProfile
}

func (c *peerClient) sendFrame(opcode byte, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	header := make([]byte, 0, 10)
	header = append(header, 0x80|(opcode&0x0F))
	l := len(payload)
	switch {
	case l <= 125:
		header = append(header, byte(l))
	case l <= 65535:
		header = append(header, 126, byte(l>>8), byte(l))
	default:
		ext := make([]byte, 8)
		binary.BigEndian.PutUint64(ext, uint64(l))
		header = append(header, 127)
		header = append(header, ext...)
	}

	if _, err := c.conn.Write(header); err != nil {
		return err
	}
	if l > 0 {
		if _, err := c.conn.Write(payload); err != nil {
			return err
		}
	}
	return nil
}

func (c *peerClient) sendJSON(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	_ = c.sendFrame(0x1, b)
}

type signalingHub struct {
	mu    sync.RWMutex
	rooms map[string]map[string]*peerClient
}

func newSignalingHub() *signalingHub {
	return &signalingHub{
		rooms: make(map[string]map[string]*peerClient),
	}
}

func (h *signalingHub) totalPeers() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	n := 0
	for _, r := range h.rooms {
		n += len(r)
	}
	return n
}

func (h *signalingHub) activeRooms() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.rooms)
}

func (h *signalingHub) join(c *peerClient, roomID string, prof peerProfile) []peerProfile {
	h.remove(c)

	h.mu.Lock()
	room := h.rooms[roomID]
	if room == nil {
		room = make(map[string]*peerClient)
		h.rooms[roomID] = room
	}
	existing := make([]peerProfile, 0, len(room))
	others := make([]*peerClient, 0, len(room))
	for _, other := range room {
		other.mu.Lock()
		existing = append(existing, other.profile)
		other.mu.Unlock()
		others = append(others, other)
	}
	room[c.id] = c
	h.mu.Unlock()

	c.mu.Lock()
	c.roomID = roomID
	c.profile = prof
	c.mu.Unlock()

	msg := map[string]any{
		"type": "peer-joined",
		"peer": prof,
	}
	for _, other := range others {
		other.sendJSON(msg)
	}
	return existing
}

func (h *signalingHub) update(c *peerClient, name, osName, devType string) {
	c.mu.Lock()
	roomID := c.roomID
	if roomID == "" {
		c.mu.Unlock()
		return
	}
	if n := sanitizeText(name, 40); n != "" {
		c.profile.Name = n
	}
	if osName != "" {
		c.profile.OS = sanitizeOS(osName)
	}
	if devType != "" {
		c.profile.DeviceType = sanitizeDeviceType(devType)
	}
	prof := c.profile
	c.mu.Unlock()

	h.mu.RLock()
	room := h.rooms[roomID]
	others := make([]*peerClient, 0, len(room))
	for id, other := range room {
		if id != c.id {
			others = append(others, other)
		}
	}
	h.mu.RUnlock()

	msg := map[string]any{
		"type": "peer-updated",
		"peer": prof,
	}
	for _, other := range others {
		other.sendJSON(msg)
	}
}

func (h *signalingHub) relay(from *peerClient, targetID string, signal json.RawMessage) {
	from.mu.Lock()
	roomID := from.roomID
	from.mu.Unlock()
	if roomID == "" || targetID == "" {
		return
	}

	if targetID == "*" {
		h.mu.RLock()
		room := h.rooms[roomID]
		others := make([]*peerClient, 0, len(room))
		for id, other := range room {
			if id != from.id {
				others = append(others, other)
			}
		}
		h.mu.RUnlock()
		msg := map[string]any{
			"type":   "signal",
			"fromId": from.id,
			"signal": signal,
		}
		for _, other := range others {
			other.sendJSON(msg)
		}
		return
	}

	h.mu.RLock()
	room := h.rooms[roomID]
	var target *peerClient
	if room != nil {
		target = room[targetID]
	}
	h.mu.RUnlock()

	if target != nil {
		target.sendJSON(map[string]any{
			"type":   "signal",
			"fromId": from.id,
			"signal": signal,
		})
	}
}

func (h *signalingHub) remove(c *peerClient) {
	c.mu.Lock()
	roomID := c.roomID
	c.roomID = ""
	c.mu.Unlock()
	if roomID == "" {
		return
	}

	h.mu.Lock()
	room := h.rooms[roomID]
	var others []*peerClient
	if room != nil {
		delete(room, c.id)
		if len(room) == 0 {
			delete(h.rooms, roomID)
		} else {
			for _, other := range room {
				others = append(others, other)
			}
		}
	}
	h.mu.Unlock()

	if len(others) > 0 {
		msg := map[string]any{
			"type":   "peer-left",
			"peerId": c.id,
		}
		for _, other := range others {
			other.sendJSON(msg)
		}
	}
}

type incomingMessage struct {
	Type       string          `json:"type"`
	Room       string          `json:"room"`
	Name       string          `json:"name"`
	OS         string          `json:"os"`
	DeviceType string          `json:"deviceType"`
	Browser    string          `json:"browser"`
	TargetID   string          `json:"targetId"`
	Signal     json.RawMessage `json:"signal"`
}

func handleWS(w http.ResponseWriter, r *http.Request) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		http.Error(w, "Expected WebSocket upgrade", http.StatusUpgradeRequired)
		return
	}
	key := r.Header.Get("Sec-WebSocket-Key")
	if key == "" {
		http.Error(w, "Missing Sec-WebSocket-Key", http.StatusBadRequest)
		return
	}

	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "WebSocket hijacking unsupported", http.StatusInternalServerError)
		return
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return
	}
	defer conn.Close()

	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])

	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := conn.Write([]byte(resp)); err != nil {
		return
	}

	client := &peerClient{
		id:   randomID(),
		conn: conn,
	}
	defer hub.remove(client)

	br := brw.Reader
	var frag []byte

	for {
		hdr := make([]byte, 2)
		if _, err := io.ReadFull(br, hdr); err != nil {
			return
		}
		fin := (hdr[0] & 0x80) != 0
		opcode := hdr[0] & 0x0F
		masked := (hdr[1] & 0x80) != 0
		payloadLen := uint64(hdr[1] & 0x7F)

		switch payloadLen {
		case 126:
			ext := make([]byte, 2)
			if _, err := io.ReadFull(br, ext); err != nil {
				return
			}
			payloadLen = uint64(binary.BigEndian.Uint16(ext))
		case 127:
			ext := make([]byte, 8)
			if _, err := io.ReadFull(br, ext); err != nil {
				return
			}
			payloadLen = binary.BigEndian.Uint64(ext)
		}

		if payloadLen > maxWSPayload {
			return
		}

		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(br, mask[:]); err != nil {
				return
			}
		}

		payload := make([]byte, payloadLen)
		if payloadLen > 0 {
			if _, err := io.ReadFull(br, payload); err != nil {
				return
			}
			if masked {
				for i := range payload {
					payload[i] ^= mask[i&3]
				}
			}
		}

		switch opcode {
		case 0x8:
			_ = client.sendFrame(0x8, nil)
			return
		case 0x9:
			_ = client.sendFrame(0xA, payload)
		case 0xA:
			// pong
		case 0x1, 0x0:
			var full []byte
			if opcode == 0x1 && fin && len(frag) == 0 {
				full = payload
			} else {
				frag = append(frag, payload...)
				if len(frag) > maxWSPayload {
					return
				}
				if !fin {
					continue
				}
				full = frag
				frag = nil
			}
			handleSignalMessage(client, full)
		}
	}
}

func handleSignalMessage(c *peerClient, data []byte) {
	var msg incomingMessage
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}

	switch msg.Type {
	case "join":
		roomID := sanitizeRoom(msg.Room)
		name := sanitizeText(msg.Name, 40)
		if name == "" {
			name = "Device"
		}
		browser := sanitizeText(msg.Browser, 24)
		if browser == "" {
			browser = "Browser"
		}
		prof := peerProfile{
			ID:         c.id,
			Name:       name,
			OS:         sanitizeOS(msg.OS),
			DeviceType: sanitizeDeviceType(msg.DeviceType),
			Browser:    browser,
			JoinedAt:   time.Now().UnixMilli(),
		}
		peers := hub.join(c, roomID, prof)
		c.sendJSON(map[string]any{
			"type":   "welcome",
			"peerId": c.id,
			"room":   roomID,
			"peers":  peers,
		})
	case "update-profile":
		hub.update(c, msg.Name, msg.OS, msg.DeviceType)
	case "signal":
		hub.relay(c, msg.TargetID, msg.Signal)
	case "ping":
		c.sendJSON(map[string]any{
			"type": "pong",
			"ts":   time.Now().UnixMilli(),
		})
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func mimeFor(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".html":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".webmanifest":
		return "application/manifest+json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".ico":
		return "image/x-icon"
	default:
		return "application/octet-stream"
	}
}

func main() {
	port := flag.Int("port", 3456, "Port to listen on")
	noOpen := flag.Bool("no-open", false, "Do not automatically open the browser")
	flag.Parse()
	serverPort = *port

	wwwFS, err := fs.Sub(embeddedWWW, "www")
	if err != nil {
		log.Fatal(err)
	}

	blobDir := filepath.Join(os.TempDir(), "dropbeam_blobs")
	_ = os.MkdirAll(blobDir, 0700)
	var blobMu sync.Mutex
	blobFiles := make(map[string]string)

	// Periodically delete staged blobs older than 2 hours
	go func() {
		ticker := time.NewTicker(15 * time.Minute)
		defer ticker.Stop()
		for range ticker.C {
			cutoff := time.Now().Add(-2 * time.Hour)
			blobMu.Lock()
			for id, p := range blobFiles {
				if info, err := os.Stat(p); err != nil || info.ModTime().Before(cutoff) {
					_ = os.Remove(p)
					delete(blobFiles, id)
				}
			}
			blobMu.Unlock()
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleWS)
	mux.HandleFunc("/api/blob/", func(w http.ResponseWriter, r *http.Request) {
		rawID := strings.TrimPrefix(r.URL.Path, "/api/blob/")
		blobID := roomSanitizeRe.ReplaceAllString(strings.ToLower(rawID), "")
		if blobID == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "missing-id"})
			return
		}
		switch r.Method {
		case http.MethodPost:
			dest := filepath.Join(blobDir, blobID+".bin")
			f, err := os.Create(dest)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "create-failed"})
				return
			}
			n, copyErr := io.Copy(f, r.Body)
			_ = f.Close()
			if copyErr != nil {
				_ = os.Remove(dest)
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "write-failed"})
				return
			}
			blobMu.Lock()
			blobFiles[blobID] = dest
			blobMu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "size": n})
		case http.MethodGet:
			blobMu.Lock()
			dest, ok := blobFiles[blobID]
			blobMu.Unlock()
			if !ok {
				http.NotFound(w, r)
				return
			}
			if dlName := sanitizeText(r.URL.Query().Get("name"), 180); dlName != "" {
				dlName = strings.NewReplacer(`"`, "_", `\`, "_", `/`, "_").Replace(dlName)
				w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, dlName))
			}
			w.Header().Set("Cache-Control", "no-store")
			http.ServeFile(w, r, dest)
		case http.MethodDelete:
			blobMu.Lock()
			dest, ok := blobFiles[blobID]
			if ok {
				delete(blobFiles, blobID)
			}
			blobMu.Unlock()
			if ok {
				_ = os.Remove(dest)
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		default:
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		}
	})
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"peers": hub.totalPeers(),
		})
	})
	mux.HandleFunc("/api/network-info", func(w http.ResponseWriter, r *http.Request) {
		ifaces := listInterfaces(serverPort)
		if ifaces == nil {
			ifaces = []interfaceInfo{}
		}
		primary := fmt.Sprintf("http://localhost:%d", serverPort)
		for _, i := range ifaces {
			if i.Type != "virtual" {
				primary = i.URL
				break
			}
		}
		host, _ := os.Hostname()
		writeJSON(w, http.StatusOK, map[string]any{
			"port":        serverPort,
			"protocol":    "http",
			"hostname":    host,
			"primaryUrl":  primary,
			"interfaces":  ifaces,
			"totalPeers":  hub.totalPeers(),
			"activeRooms": hub.activeRooms(),
			"uptimeSec":   int64(time.Since(startedAt).Seconds()),
			"version":     appVersion + "-" + runtime.GOOS + "-" + runtime.GOARCH,
		})
	})
	mux.HandleFunc("/api/qr", func(w http.ResponseWriter, r *http.Request) {
		// Browser uses bundled offline DropBeamQR SVG generator
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "use-client-qr"})
	})

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(r.URL.Path)), "/")
		if clean == "" || clean == "." {
			clean = "index.html"
		}
		data, err := fs.ReadFile(wwwFS, clean)
		if err != nil {
			if filepath.Ext(clean) == "" {
				data, err = fs.ReadFile(wwwFS, "index.html")
				clean = "index.html"
			}
			if err != nil {
				http.NotFound(w, r)
				return
			}
		}
		w.Header().Set("Content-Type", mimeFor(clean))
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(data)
		}
	})

	addr := fmt.Sprintf("0.0.0.0:%d", serverPort)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("Failed to bind %s: %v", addr, err)
	}

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 30 * time.Second,
	}

	localURL := fmt.Sprintf("http://localhost:%d", serverPort)
	ifaces := listInterfaces(serverPort)
	fmt.Println("\n╔══════════════════════════════════════════════════════════╗")
	fmt.Println("║        DropBeam — Wi-Fi & Hotspot WebRTC File Share      ║")
	fmt.Println("╠══════════════════════════════════════════════════════════╣")
	fmt.Printf("║  This device : %-41s ║\n", localURL)
	for i, iface := range ifaces {
		if i >= 4 {
			break
		}
		line := fmt.Sprintf("%s (%s): %s", iface.Label, iface.Name, iface.URL)
		if len(line) > 56 {
			line = line[:56]
		}
		fmt.Printf("║  %-56s ║\n", line)
	}
	fmt.Println("╚══════════════════════════════════════════════════════════╝")
	fmt.Printf("OS: %s/%s  |  Works 100%% offline on Wi-Fi or Hotspot!\n", runtime.GOOS, runtime.GOARCH)
	fmt.Println("Press Ctrl+C to stop.")

	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Printf("Server error: %v", err)
		}
	}()

	if !*noOpen {
		go func() {
			time.Sleep(450 * time.Millisecond)
			openBrowser(localURL)
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh
	fmt.Println("\nStopping DropBeam...")
	_ = srv.Close()
}
