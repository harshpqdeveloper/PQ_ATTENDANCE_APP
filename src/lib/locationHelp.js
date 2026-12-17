// Step-by-step fixes for location problems, per phone platform and browser.
// Menu names differ slightly between phone makers and OS versions, so the
// steps name the setting to look for rather than relying on exact positions.

let deviceInfo = null;
let deviceInfoPromise = null;

/**
 * Real OS version and phone model, where the browser offers them (Chrome / Edge
 * on Android and computers). The user-agent string cannot be used for this:
 * Chrome always reports a frozen "Android 10; K" there.
 */
export function loadDeviceDetails() {
  if (!deviceInfoPromise) {
    const uad = typeof navigator !== 'undefined' ? navigator.userAgentData : null;
    deviceInfoPromise = uad?.getHighEntropyValues
      ? uad.getHighEntropyValues(['platformVersion', 'model'])
        .then((v) => {
          deviceInfo = { platform: v.platform || null, version: v.platformVersion || null, model: v.model || null };
          return deviceInfo;
        })
        .catch(() => null)
      : Promise.resolve(null);
  }
  return deviceInfoPromise;
}

/** Details from loadDeviceDetails(), or null until they have arrived. */
export const deviceDetails = () => deviceInfo;

export function detectPlatform(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '', details = deviceDetails()) {
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  let browser = 'browser';
  if (/SamsungBrowser/i.test(ua)) browser = 'samsung';
  else if (/CriOS/i.test(ua)) browser = 'chrome';
  else if (/FxiOS|Firefox/i.test(ua)) browser = 'firefox';
  else if (/EdgiOS|EdgA|Edg\//i.test(ua)) browser = 'edge';
  else if (/Chrome\//i.test(ua)) browser = 'chrome';
  else if (/Safari/i.test(ua)) browser = 'safari';
  const os = ios ? 'ios' : android ? 'android' : 'desktop';
  // Browsers built into other apps (Android WebView, Facebook, Instagram, …) often block or limit GPS.
  const inApp = /; wv\)|FBAN|FBAV|FB_IAB|Instagram|Line\/|Snapchat|LinkedInApp|MicroMessenger/i.test(ua)
    || (ios && !/Safari\//i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua) && /AppleWebKit/i.test(ua));
  const names = { samsung: 'Samsung Internet', chrome: 'Chrome', firefox: 'Firefox', edge: 'Edge', safari: 'Safari', browser: 'your browser' };
  const device = os === 'ios' ? 'iPhone' : os === 'android' ? 'Android' : 'computer';
  const label = inApp ? `In-app browser on ${device}` : `${names[browser]} on ${device}`;
  // Client hints describe the real OS; ignore them when they disagree with the user agent ("Desktop site" mode).
  const hintsMatch = os === 'android' ? /android/i.test(details?.platform ?? '') : os === 'ios' ? /ios/i.test(details?.platform ?? '') : false;
  const version = hintsMatch && details?.version ? String(details.version).replace(/(\.0)+$/, '') : null;
  const osMajor = version ? Number.parseInt(version, 10) : null;
  const osName = os === 'ios' ? 'iOS' : os === 'android' ? 'Android' : details?.platform || 'Computer';
  return {
    os, browser, inApp, browserName: inApp ? 'this app' : names[browser], label,
    osMajor: Number.isFinite(osMajor) ? osMajor : null,
    osLabel: version ? `${osName} ${version}` : osName,
    model: (hintsMatch && details?.model) || null,
  };
}

function appName(p) {
  return p.browserName === 'your browser' ? 'your browser app' : p.browserName;
}

/** Turn on precise location for the browser app (the usual cause of "1–2 km away"). */
function preciseSteps(p) {
  if (p.os === 'android') {
    const app = appName(p);
    // "Use precise location" exists from Android 12. Older phones have no such switch.
    const noPreciseSwitch = p.osMajor != null && p.osMajor < 12;
    return [
      `Open your phone's Settings → Apps → ${app} → Permissions → Location. Change it for ${app} itself: Google Maps has its own location permission, which is why Maps can be right while ${app} is not.`,
      'Choose "Allow only while using the app".',
      noPreciseSwitch
        ? `Android ${p.osMajor} has no "Use precise location" switch. If your phone's own privacy settings give ${app} an "approximate" or "blurred" location, turn that off.`
        : 'Turn ON "Use precise location".',
      `Close ${app} completely (open Recent apps and swipe it away), then open this page again.`,
      'Check Live location: the accuracy should now be a few metres to a few tens of metres, not ±2000 m.',
    ];
  }
  if (p.os === 'ios') {
    const safari = p.browser === 'safari' || p.browser === 'browser';
    const entry = safari ? 'Safari Websites' : appName(p);
    return [
      'Open Settings → Privacy & Security → Location Services and make sure it is ON.',
      `Tap "${entry}" and choose "While Using the App".`,
      'Turn ON "Precise Location".',
      ...(safari ? ['In Safari, tap "aA" in the address bar → Website Settings → Location → Allow, so it does not ask again at Punch Out.'] : []),
      'Come back here and tap Refresh.',
    ];
  }
  return [
    'Computers usually know only an approximate (Wi-Fi based) location.',
    'Please punch from your phone with GPS / Location turned on.',
  ];
}

function deniedSteps(p) {
  if (p.os === 'android') {
    const site = p.browser === 'samsung'
      ? 'Tap the lock icon next to the address → Permissions → Location → Allow.'
      : 'Tap the icon at the left of the address bar → Permissions (or Site settings) → Location → Allow.';
    return [
      site,
      `If it is still blocked: phone Settings → Apps → ${appName(p)} → Permissions → Location → "Allow only while using the app", and turn ON "Use precise location".`,
      'Reload this page.',
    ];
  }
  if (p.os === 'ios') {
    if (p.browser === 'safari' || p.browser === 'browser') {
      return [
        'Tap "aA" in the address bar → Website Settings → Location → Allow.',
        'Then open Settings → Privacy & Security → Location Services → Safari Websites → "While Using the App", with "Precise Location" ON.',
        'Reload this page.',
      ];
    }
    return [
      `Open Settings → ${appName(p)} → Location → "While Using the App", and turn ON "Precise Location".`,
      'Reload this page and tap Allow when asked.',
    ];
  }
  return ['Click the icon at the left of the address bar → Site settings → Location → Allow, then reload the page.'];
}

function offSteps(p) {
  if (p.os === 'android') {
    return [
      'Swipe down from the top of the screen and turn ON "Location".',
      'In Settings → Location → Location services, turn ON "Google Location Accuracy".',
      'Come back here and tap Refresh.',
    ];
  }
  if (p.os === 'ios') {
    return ['Open Settings → Privacy & Security → Location Services and turn it ON.', 'Come back here and tap Refresh.'];
  }
  return ['Turn on location services for this computer, or punch from your phone.'];
}

/** Android gave a Wi-Fi / mobile-tower estimate (±1–2 km) instead of a GPS fix. */
function networkSteps() {
  return [
    'Swipe down from the top of the screen and make sure "Location" is ON.',
    'In Settings → Location → Location services, turn ON "Google Location Accuracy" (and Wi-Fi scanning).',
    'Turn Wi-Fi ON (you do not need to connect) and turn off Battery saver.',
    'Step near a window or outside for 10–20 seconds, then tap Refresh.',
  ];
}

function weakSteps(p) {
  const steps = [
    'Step near a window or outside for a few seconds — GPS needs a view of the sky.',
    'Turn Wi-Fi ON (you do not need to connect); it helps the phone find its position.',
  ];
  if (p.os === 'android') {
    steps.push('Turn off Battery saver, and make sure "Google Location Accuracy" is ON in Settings → Location → Location services.');
  }
  if (p.os === 'ios') {
    const entry = p.browser === 'safari' || p.browser === 'browser' ? 'Safari Websites' : appName(p);
    steps.push(`Check Settings → Privacy & Security → Location Services → ${entry} → "Precise Location" is ON, and Low Power Mode is off.`);
  }
  steps.push('Keep this page open for 10–20 seconds, then tap Refresh.');
  return steps;
}

function inAppSteps(p) {
  if (p.os === 'ios') {
    return [
      'Tap the Share or compass icon (or ••• menu) in this screen → "Open in Safari".',
      'Or copy the page address and paste it into Safari.',
      'Allow location when Safari asks, then punch from there.',
    ];
  }
  return [
    'Tap the ⋮ menu (top-right) → "Open in Chrome" / "Open in browser".',
    'Or copy the page address and paste it into Chrome.',
    'Allow location when Chrome asks, then punch from there.',
  ];
}

const ISSUES = {
  inapp: {
    title: 'Open this page in Chrome or Safari',
    why: () => 'This page is open inside another app’s built-in browser (for example Instagram, Facebook or an app link). These browsers often block GPS or give only a rough location.',
    steps: inAppSteps,
  },
  approximate: {
    title: 'Your phone is sharing only an approximate location',
    why: (p) => `${appName(p)} has permission for an approximate location only, so this website receives a position that can be 1–3 km off${p.os === 'android' ? ' (Android reports it as ±2000 m)' : ''} — even though apps like Google Maps (which have their own "precise" permission) show the right place. The office zone needs your precise location.`,
    steps: preciseSteps,
  },
  network: {
    title: 'Your phone is not using GPS right now',
    why: () => 'This position was estimated from mobile towers / Wi-Fi only (±1–2 km), so the distance to the office cannot be measured. GPS is off, asleep or blocked indoors.',
    steps: networkSteps,
  },
  denied: {
    title: 'Location access is blocked',
    why: () => 'This website is not allowed to read your location, so attendance cannot be verified.',
    steps: deniedSteps,
  },
  off: {
    title: 'Location is turned off',
    why: () => 'Your phone did not provide any location.',
    steps: offSteps,
  },
  weak: {
    title: 'GPS signal is weak',
    why: () => 'The phone has not got a precise GPS fix yet (common indoors, in basements or with Battery saver on).',
    steps: weakSteps,
  },
  cached: {
    title: 'Your phone returned an old location',
    why: () => 'The position your phone gave is several minutes old. This usually happens when precise location is off or GPS is asleep.',
    steps: (p) => [...preciseSteps(p).slice(0, -1), 'Come back here and tap Refresh.'],
  },
};

export function locationHelp(issue, platform = detectPlatform()) {
  const def = ISSUES[issue];
  if (!def) return null;
  return { issue, title: def.title, why: def.why(platform), steps: def.steps(platform), platform };
}
