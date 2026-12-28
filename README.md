# DropBeam — Cross-Platform Wi-Fi & Hotspot WebRTC File Share

**DropBeam** एक तेज़, सुरक्षित और **100% ऑफ़लाइन** फ़ाइल शेयरिंग ऐप है जो **WebRTC DataChannel** का उपयोग करके **Android, Windows, macOS और Linux** के बीच सीधे **Wi-Fi** या **मोबाइल Hotspot** पर फ़ाइलें और टेक्स्ट शेयर करता है।

---

## मुख्य फ़ीचर्स (Key Features)

- **Cross-Platform (4 OS)**: Android, Windows, macOS और Linux — कोई App Store झंझट नहीं, सीधे ब्राउज़र में खोलें या **PWA ऐप** की तरह इंस्टॉल करें।
- **100% Offline Hotspot / Wi-Fi WebRTC**: `iceServers: []` LAN-only मोड की वजह से इंटरनेट के बिना भी सीधी P2P ट्रांसफ़र स्पीड मिलती है।
- **Auto Hotspot & Wi-Fi Detection**: सर्वर अपने आप `Hotspot`, `Wi-Fi` और `LAN` IP पते पहचानता है और **ऑफ़लाइन SVG + Terminal QR कोड** बनाता है।
- **Smart Chunked File Transfer**: `16 KB / 64 KB / 128 KB` चंक साइज़, बैकप्रेशर कंट्रोल, लाइव स्पीड (`MB/s`), ETA और **CRC32 चेकसम वेरिफ़िकेशन**।
- **Multi-file & Folder Support**: ड्रैग-एंड-ड्रॉप, फ़ाइल पिकर, फ़ोल्डर पिकर और इंस्टेंट **टेक्स्ट / लिंक / OTP शेयरिंग**।
- **Accept / Decline Prompt**: आने वाली फ़ाइलों के लिए अनुमति प्रॉम्प्ट + ऑटो-एक्सेप्ट विकल्प।
- **Direct P2P Serverless Pairing**: बिना WebSocket के भी मैन्युअल Offer/Answer कोड से WebRTC पेयरिंग।
- **Bilingual UI (हिन्दी / English)** और **Light / Dark / System** थीम।

---

## कैसे चलाएँ (How to Run)

### 1. Linux & macOS
```bash
cd dropbeam
chmod +x start-linux-mac.sh
./start-linux-mac.sh
```

### 2. Windows
`start-windows.bat` पर डबल-क्लिक करें (या PowerShell में चलाएँ):
```powershell
npm install
npm start
```

### 3. Android (तीनों तरीके)
1. **सीधा APK इंस्टॉल करें (Built-in Hotspot Server सहित)**:
   - पहले से बना और साइन किया हुआ APK यहाँ है: `DropBeam.apk`
   - इसे फ़ोन में कॉपी करके इंस्टॉल करें (दोबारा बनाने के लिए `./build-apk.sh` चलाएँ)।
   - यह बिना PC के भी आपके फ़ोन पर अपना **लोकल Hotspot/Wi-Fi HTTP + WebSocket सर्वर (पोर्ट `3456`)** चलाता है, QR कोड दिखाता है और मिली हुई फ़ाइलें सीधे **`Downloads/DropBeam/`** में सेव करता है।
2. **Browser / PWA**:
   - कंप्यूटर या फ़ोन का Hotspot / एक ही Wi-Fi चालू करें।
   - टर्मिनल या स्क्रीन पर दिखने वाला **QR कोड** Android के कैमरे से स्कैन करें।
   - Chrome में **Add to Home screen / Install App** दबाएँ।
3. **Android पर Node.js सर्वर चलाना (Termux)**:
   - Termux में `pkg install nodejs` चलाएँ।
   - `dropbeam` फ़ोल्डर में जाकर `npm install && npm start` चलाएँ और Hotspot चालू रखें!

---

## HTTPS मोड (Optional — Secure Context)
अगर आप LAN IP (`192.168.x.x`) पर `navigator.clipboard` और फुल PWA इंस्टॉल प्रॉम्प्ट चालू करना चाहते हैं, तो:
```bash
npm run start:https
```
(OpenSSL से एक लोकल सेल्फ़-साइन्ड सर्टिफ़िकेट `.certs/` में बन जाएगा। ब्राउज़र में पहली बार "Proceed / Continue" चुनें।)

---

## फ़ायरवॉल टिप (Firewall Tip)
- **Windows**: पहली बार Node.js के लिए "Allow access on Private networks" चुनें (पोर्ट `3456`)।
- **Linux (`ufw`)**:
  ```bash
  sudo ufw allow 3456/tcp
  ```
- **macOS**: System Settings → Network → Firewall में Node.js को Allow करें।

---

## Automated Smoke Test
```bash
npm test
```
