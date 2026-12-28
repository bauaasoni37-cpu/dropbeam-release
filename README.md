# DropBeam — Cross-Platform Wi-Fi & Hotspot WebRTC File Share

**DropBeam** is a fast, privacy-first, **100% offline-capable** file sharing app powered by **WebRTC DataChannel**. It works across **Android, iOS, Windows, macOS, and Linux** over any shared **Wi-Fi** network or mobile **Hotspot**.

---

## Supported Device Combinations

DropBeam works between **any two devices** — not just Android + laptop:

- **Android ↔ Android** (Turn on Hotspot on Phone A → open DropBeam APK → Phone B connects to Phone A's Hotspot Wi-Fi → scan QR in Chrome OR open DropBeam APK on Phone B and tap **Server** to enter Phone A's Hotspot URL such as `http://192.168.43.1:3456`!)
- **Android ↔ iOS** (via Hotspot QR in Safari or the iOS app)
- **Android ↔ Windows / macOS / Linux**
- **Windows ↔ macOS / Linux / iOS**
- **iOS ↔ iOS** (via a shared Wi-Fi host or serverless **Direct P2P** Offer/Answer pairing)

---

## Key Features

- **5 Platforms**: Native React Native / Expo Android APK (zero WebView, built-in Hotspot server), Windows `.exe`, macOS binary (Apple Silicon & Intel), Linux binary (`amd64` & `arm64`), and iOS SwiftUI app (with GitHub Actions unsigned `.ipa`).
- **Unlimited-Size Streaming Transfers (Mobile ↔ Laptop)**: Files stream straight to disk via `/api/blob/:id` (`POST` / `GET` with `Content-Disposition: attachment` and zero browser RAM buffering) — send multi-GB videos, APKs, ZIPs, and folders over Wi-Fi or Hotspot at full local speed.
- **Live Copy-Paste / Clipboard Sync**: Copy text on **Mobile → Paste on Laptop**, or copy on **Laptop → Paste on Mobile** automatically via room broadcast (`targetId: "*"`) with auto-sync toggles and one-tap **Send Clipboard to All** buttons.
- **Unified Mobile ↔ Desktop Protocol**: Native Expo mobile app and Windows/macOS/Linux desktop browsers share the exact same `/ws` + `/api/blob/` protocol (plus serverless WebRTC Direct P2P pairing fallback).
- **100% Offline LAN / Hotspot**: Auto-detects `Hotspot`, `Wi-Fi`, and `LAN` IPv4 addresses and renders offline SVG QR codes.
- **English Default + Optional Hindi Toggle**: Starts in **English** with a one-click `हिं / EN` switcher.

---

## How to Run

### Android
1. Install **`DropBeam.apk`** (Android 7.0–15, signed v2+v3).
2. Turn on your Hotspot (or join the same Wi-Fi).
3. DropBeam automatically starts a local HTTP + WebSocket signaling server on port `3456`.
4. Share the QR code or URL with any other device — received files save directly to **`Downloads/DropBeam/`**.
5. To rebuild locally: `./build-apk.sh`.

### Windows
- Run **`DropBeam-windows-amd64.exe`** (or `arm64`) — no Node.js required. Allow port `3456` on Private networks if Windows Firewall asks.
- Or run from source: double-click `start-windows.bat`.

### Linux & macOS
- Run **`./DropBeam-linux-amd64`** / **`./DropBeam-macos-arm64`** (`chmod +x` first; on macOS run `xattr -d com.apple.quarantine DropBeam-macos-arm64` if Gatekeeper prompts).
- Or run from source: `./start-linux-mac.sh`.

### iOS
- Install **`DropBeam-unsigned.ipa`** via AltStore / Sideloadly / TrollStore (built automatically by `.github/workflows/release-all.yml` on `macos-latest`), or open `DropBeam-iOS-Source.zip` with XcodeGen + Xcode.
- Or simply scan the QR code in Safari and choose **Share → Add to Home Screen** (PWA).

---

## Optional Node.js HTTPS Mode
For Secure Context features (`navigator.clipboard` and full PWA install prompt) over LAN IPs:
```bash
npm install
npm run start:https
```

## Automated Smoke Test
```bash
npm test
```
