export function detectDeviceInfo() {
  const ua = navigator.userAgent || '';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const lower = `${ua} ${platform}`.toLowerCase();

  let os = 'unknown';
  let osLabel = 'Device';
  let deviceType = 'desktop';

  if (/android/.test(lower)) {
    os = 'android';
    osLabel = 'Android';
    deviceType = /tablet|ipad/.test(lower) ? 'tablet' : 'mobile';
  } else if (/iphone|ipad|ipod/.test(lower) || (/macintosh/.test(lower) && navigator.maxTouchPoints > 1)) {
    os = 'ios';
    osLabel = /ipad/.test(lower) ? 'iPadOS' : 'iOS';
    deviceType = /ipad/.test(lower) ? 'tablet' : 'mobile';
  } else if (/cros/.test(lower)) {
    os = 'chromeos';
    osLabel = 'ChromeOS';
    deviceType = 'desktop';
  } else if (/win/.test(lower)) {
    os = 'windows';
    osLabel = 'Windows';
    deviceType = 'desktop';
  } else if (/mac/.test(lower)) {
    os = 'macos';
    osLabel = 'macOS';
    deviceType = 'desktop';
  } else if (/linux|x11|ubuntu|fedora|debian|arch/.test(lower)) {
    os = 'linux';
    osLabel = 'Linux';
    deviceType = 'desktop';
  }

  let browser = 'Browser';
  if (/edg\//.test(lower)) browser = 'Edge';
  else if (/opr\/|opera/.test(lower)) browser = 'Opera';
  else if (/chrome|crios/.test(lower)) browser = 'Chrome';
  else if (/firefox|fxios/.test(lower)) browser = 'Firefox';
  else if (/safari/.test(lower)) browser = 'Safari';

  return { os, osLabel, deviceType, browser };
}

export function getSavedDeviceName(info) {
  try {
    const saved = localStorage.getItem('dropbeam-device-name');
    if (saved && saved.trim()) return saved.trim().slice(0, 40);
  } catch {}
  const num = Math.floor(10 + Math.random() * 89);
  const typeWord = info.deviceType === 'mobile' ? 'Phone' : info.deviceType === 'tablet' ? 'Tablet' : 'PC';
  const defaultName = `${info.osLabel} ${typeWord} ${num}`;
  try {
    localStorage.setItem('dropbeam-device-name', defaultName);
  } catch {}
  return defaultName;
}

export function saveDeviceName(name) {
  const cleaned = (name || '').trim().slice(0, 40);
  if (!cleaned) return '';
  try {
    localStorage.setItem('dropbeam-device-name', cleaned);
  } catch {}
  return cleaned;
}

export function getOsLabel(os) {
  const map = {
    android: 'Android',
    windows: 'Windows',
    macos: 'macOS',
    linux: 'Linux',
    ios: 'iOS',
    chromeos: 'ChromeOS',
    unknown: 'Web',
  };
  return map[os] || 'Device';
}

export function getDeviceIconSvg(os, deviceType = 'desktop') {
  if (deviceType === 'mobile' || os === 'android' || os === 'ios') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.6"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;
  }
  if (deviceType === 'tablet') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2.2"/><line x1="12" y1="17.5" x2="12.01" y2="17.5"/></svg>`;
  }
  if (os === 'linux') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="15" rx="2"/><path d="M7 9l3 2.5L7 14M12.5 14H16"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>`;
}
