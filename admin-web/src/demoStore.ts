export interface SyncedPhoneApp {
  packageName: string;
  appName: string;
  category: string;
  isAlwaysAllowedSystem: boolean;
  isNewPending: boolean;
  blocked: boolean;
  timeoutUntilMs: number | null;
  alwaysAllowed: boolean;
  dailyLimitMinutes: number;
  usedTodayMinutes: number;
  scheduleEnabled: boolean;
  blockedStartHour: number;
  blockedStartMinute: number;
  blockedEndHour: number;
  blockedEndMinute: number;
}

export interface SyncedRequest {
  requestId: string;
  personId: string;
  personName: string;
  personCategory: string;
  packageName: string;
  appName: string;
  requestType: 'minutes' | 'day_pass';
  requestedMinutes: number;
  note: string;
  status: 'pending' | 'approved' | 'denied';
  timeLabel: string;
}

export interface SyncedGrant {
  personId: string;
  personName: string;
  packageName: string;
  appName: string;
  grantType: 'minutes' | 'day_pass';
  expiresAtMs: number;
}

export interface SyncedEvent {
  eventId: string;
  personId: string;
  personName: string;
  type: string;
  detail: string;
  time: string;
}

export interface SyncedFilterRules {
  allowedDomains: string;
  blockedWords: string;
  blockAdultSites: boolean;
  autoLockNewApps: boolean;
  blockPlayStore: boolean;
  blockApkInstalls: boolean;
}

export interface SyncedPersonDevice {
  id: string;
  name: string;
  phoneNumber: string;
  email: string;
  category: string;
  status: 'online' | 'offline';
  lastCheckIn: string;
  batteryLevel: number;
  deviceOwnerActive: boolean;
  permissions: {
    accessibility: boolean;
    usageAccess: boolean;
    vpn: boolean;
    overlay: boolean;
  };
  apps: SyncedPhoneApp[];
  rules: SyncedFilterRules;
}

export interface DemoSystemState {
  people: SyncedPersonDevice[];
  requests: SyncedRequest[];
  grants: SyncedGrant[];
  events: SyncedEvent[];
}

const STORAGE_KEY = 'pc_multi_person_state_v4';
const PHONE_SESSION_KEY = 'pc_phone_signed_in_person_id';

export const INSTALLABLE_DEMO_APPS: Array<{
  packageName: string;
  appName: string;
  category: string;
}> = [
  { packageName: 'tv.twitch.android.app', appName: 'Twitch', category: 'Video' },
  { packageName: 'com.twitter.android', appName: 'X (Twitter)', category: 'Social' },
  { packageName: 'com.netflix.mediaclient', appName: 'Netflix', category: 'Video' },
  { packageName: 'org.telegram.messenger', appName: 'Telegram', category: 'Messaging' },
  { packageName: 'com.supercell.brawlstars', appName: 'Brawl Stars', category: 'Games' },
  { packageName: 'com.pinterest', appName: 'Pinterest', category: 'Social' },
];

export function createStandardApps(now: number, opts?: { tiktokNew?: boolean; snapTimeout?: boolean; robloxLimit?: boolean }): SyncedPhoneApp[] {
  return [
    {
      packageName: 'com.zhiliaoapp.musically',
      appName: 'TikTok',
      category: 'Social',
      isAlwaysAllowedSystem: false,
      isNewPending: Boolean(opts?.tiktokNew),
      blocked: true,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 0,
      scheduleEnabled: false,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.google.android.dialer',
      appName: 'Phone',
      category: 'System',
      isAlwaysAllowedSystem: true,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: true,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 4,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.google.android.apps.messaging',
      appName: 'Messages',
      category: 'Messaging',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: true,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 9,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.google.android.youtube',
      appName: 'YouTube',
      category: 'Video',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 30,
      usedTodayMinutes: 24,
      scheduleEnabled: true,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.instagram.android',
      appName: 'Instagram',
      category: 'Social',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: true,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 0,
      scheduleEnabled: false,
      blockedStartHour: 21,
      blockedStartMinute: 0,
      blockedEndHour: 8,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.snapchat.android',
      appName: 'Snapchat',
      category: 'Social',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: opts?.snapTimeout ? now + 30 * 60 * 1000 : null,
      alwaysAllowed: false,
      dailyLimitMinutes: 20,
      usedTodayMinutes: 11,
      scheduleEnabled: false,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.android.chrome',
      appName: 'Chrome',
      category: 'Browser',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 60,
      usedTodayMinutes: 18,
      scheduleEnabled: false,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.whatsapp',
      appName: 'WhatsApp',
      category: 'Messaging',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: true,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 12,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.discord',
      appName: 'Discord',
      category: 'Social',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 45,
      usedTodayMinutes: 15,
      scheduleEnabled: false,
      blockedStartHour: 22,
      blockedStartMinute: 0,
      blockedEndHour: 7,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.reddit.frontpage',
      appName: 'Reddit',
      category: 'Social',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: true,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 0,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.roblox.client',
      appName: 'Roblox',
      category: 'Games',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 30,
      usedTodayMinutes: opts?.robloxLimit ? 30 : 10,
      scheduleEnabled: false,
      blockedStartHour: 21,
      blockedStartMinute: 0,
      blockedEndHour: 8,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.spotify.music',
      appName: 'Spotify',
      category: 'Music',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 35,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.google.android.gm',
      appName: 'Gmail',
      category: 'Productivity',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 6,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.google.android.apps.maps',
      appName: 'Google Maps',
      category: 'Navigation',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: false,
      timeoutUntilMs: null,
      alwaysAllowed: true,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 5,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
    {
      packageName: 'com.android.vending',
      appName: 'Play Store',
      category: 'System',
      isAlwaysAllowedSystem: false,
      isNewPending: false,
      blocked: true,
      timeoutUntilMs: null,
      alwaysAllowed: false,
      dailyLimitMinutes: 0,
      usedTodayMinutes: 0,
      scheduleEnabled: false,
      blockedStartHour: 0,
      blockedStartMinute: 0,
      blockedEndHour: 0,
      blockedEndMinute: 0,
    },
  ];
}

export function createInitialRules(): SyncedFilterRules {
  return {
    allowedDomains: 'wikipedia.org\nkhanacademy.org\nclassroom.google.com\ndocs.google.com',
    blockedWords: 'proxy\nunblock\nfree vpn',
    blockAdultSites: true,
    autoLockNewApps: true,
    blockPlayStore: true,
    blockApkInstalls: true,
  };
}

export function createInitialState(): DemoSystemState {
  const now = Date.now();
  return {
    people: [
      {
        id: 'person-david',
        name: 'David Cohen',
        phoneNumber: '+1 555-204-8811',
        email: 'david.cohen@mail.com',
        category: 'Family',
        status: 'online',
        lastCheckIn: '2m ago',
        batteryLevel: 82,
        deviceOwnerActive: true,
        permissions: { accessibility: true, usageAccess: true, vpn: true, overlay: true },
        apps: createStandardApps(now, { tiktokNew: true, snapTimeout: true, robloxLimit: true }),
        rules: createInitialRules(),
      },
      {
        id: 'person-sarah',
        name: 'Sarah Miller',
        phoneNumber: '+1 555-319-4420',
        email: 'sarah.m@mail.com',
        category: 'Family',
        status: 'online',
        lastCheckIn: '4m ago',
        batteryLevel: 64,
        deviceOwnerActive: true,
        permissions: { accessibility: true, usageAccess: true, vpn: true, overlay: false },
        apps: createStandardApps(now, { tiktokNew: false, snapTimeout: false, robloxLimit: false }),
        rules: {
          ...createInitialRules(),
          allowedDomains: 'wikipedia.org\nduolingo.com\nclassroom.google.com',
        },
      },
      {
        id: 'person-jake',
        name: 'Jake Rivera',
        phoneNumber: '+1 555-842-1190',
        email: 'jake.rivera@school.edu',
        category: 'Students',
        status: 'online',
        lastCheckIn: '1m ago',
        batteryLevel: 91,
        deviceOwnerActive: true,
        permissions: { accessibility: true, usageAccess: true, vpn: true, overlay: true },
        apps: createStandardApps(now, { tiktokNew: false, snapTimeout: true, robloxLimit: true }),
        rules: {
          ...createInitialRules(),
          allowedDomains: 'khanacademy.org\nclassroom.google.com\ndesmos.com',
        },
      },
      {
        id: 'person-eli',
        name: 'Eli Brooks',
        phoneNumber: '+1 555-609-7733',
        email: 'eli@workteam.org',
        category: 'Team',
        status: 'offline',
        lastCheckIn: '18m ago (3 missed pings)',
        batteryLevel: 19,
        deviceOwnerActive: false,
        permissions: { accessibility: true, usageAccess: false, vpn: true, overlay: true },
        apps: createStandardApps(now),
        rules: {
          ...createInitialRules(),
          allowedDomains: 'mail.google.com\ndocs.google.com\nslack.com',
        },
      },
    ],
    requests: [
      {
        requestId: 'req-1',
        personId: 'person-david',
        personName: 'David Cohen',
        personCategory: 'Family',
        packageName: 'com.roblox.client',
        appName: 'Roblox',
        requestType: 'minutes',
        requestedMinutes: 15,
        note: 'Finished homework',
        status: 'pending',
        timeLabel: '06:38 PM',
      },
      {
        requestId: 'req-2',
        personId: 'person-jake',
        personName: 'Jake Rivera',
        personCategory: 'Students',
        packageName: 'com.google.android.youtube',
        appName: 'YouTube',
        requestType: 'minutes',
        requestedMinutes: 30,
        note: 'Physics lab video for class',
        status: 'pending',
        timeLabel: '06:32 PM',
      },
      {
        requestId: 'req-3',
        personId: 'person-sarah',
        personName: 'Sarah Miller',
        personCategory: 'Family',
        packageName: 'com.instagram.android',
        appName: 'Instagram',
        requestType: 'day_pass',
        requestedMinutes: 0,
        note: 'Family trip photos',
        status: 'pending',
        timeLabel: '06:15 PM',
      },
    ],
    grants: [
      {
        personId: 'person-david',
        personName: 'David Cohen',
        packageName: 'com.android.chrome',
        appName: 'Chrome',
        grantType: 'minutes',
        expiresAtMs: now + 15 * 60 * 1000,
      },
    ],
    events: [
      {
        eventId: 'ev-1',
        personId: 'person-david',
        personName: 'David Cohen',
        type: 'settings_blocked',
        detail: 'Opened Private DNS settings',
        time: '06:35 PM',
      },
      {
        eventId: 'ev-2',
        personId: 'person-eli',
        personName: 'Eli Brooks',
        type: 'offline_gap',
        detail: 'Missed 3 pings in a row (18 minutes since last check-in)',
        time: '06:25 PM',
      },
      {
        eventId: 'ev-3',
        personId: 'person-sarah',
        personName: 'Sarah Miller',
        type: 'permission_lost',
        detail: 'Overlay permission turned off',
        time: '06:11 PM',
      },
      {
        eventId: 'ev-4',
        personId: 'person-david',
        personName: 'David Cohen',
        type: 'new_app_installed',
        detail: 'New app installed and auto-locked: TikTok',
        time: '05:47 PM',
      },
    ],
  };
}

export function loadDemoState(): DemoSystemState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoSystemState;
      if (parsed && Array.isArray(parsed.people) && parsed.people.length > 0) {
        return parsed;
      }
    }
  } catch {
    // fallback
  }
  const initial = createInitialState();
  saveDemoState(initial);
  return initial;
}

export function saveDemoState(state: DemoSystemState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export function getSavedPhoneSessionPersonId(): string | null {
  try {
    return localStorage.getItem(PHONE_SESSION_KEY);
  } catch {
    return null;
  }
}

export function setSavedPhoneSessionPersonId(personId: string | null): void {
  try {
    if (personId) localStorage.setItem(PHONE_SESSION_KEY, personId);
    else localStorage.removeItem(PHONE_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function formatRemainingMs(untilMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((untilMs - nowMs) / 1000));
  if (diffSec === 0) return '';
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m left`;
  if (mins > 0) return `${mins}m left`;
  return `${secs}s left`;
}

export interface EvaluatedPhoneAppStatus {
  allowed: boolean;
  badge: string;
  reasonTitle: string;
  reasonDetail: string;
}

export function evaluateDemoApp(
  personId: string,
  app: SyncedPhoneApp,
  grants: SyncedGrant[],
  nowMs: number
): EvaluatedPhoneAppStatus {
  if (app.isAlwaysAllowedSystem || app.alwaysAllowed) {
    return { allowed: true, badge: 'Always Allowed', reasonTitle: '', reasonDetail: '' };
  }

  const activeGrant = grants.find(
    (g) => g.personId === personId && g.packageName === app.packageName && g.expiresAtMs > nowMs
  );
  if (activeGrant) {
    return {
      allowed: true,
      badge: `Approved · ${formatRemainingMs(activeGrant.expiresAtMs, nowMs)}`,
      reasonTitle: '',
      reasonDetail: '',
    };
  }

  if (app.isNewPending) {
    return {
      allowed: false,
      badge: 'New App Lock',
      reasonTitle: 'New App Locked',
      reasonDetail: 'Waiting for admin to allow this app.',
    };
  }

  if (app.blocked) {
    return {
      allowed: false,
      badge: 'Blocked',
      reasonTitle: 'Blocked',
      reasonDetail: 'This app is blocked by admin.',
    };
  }

  if (app.timeoutUntilMs && app.timeoutUntilMs > nowMs) {
    const left = formatRemainingMs(app.timeoutUntilMs, nowMs);
    return {
      allowed: false,
      badge: `Timed out · ${left}`,
      reasonTitle: 'Timed Out',
      reasonDetail: `Locked by admin (${left}).`,
    };
  }

  if (app.dailyLimitMinutes > 0 && app.usedTodayMinutes >= app.dailyLimitMinutes) {
    return {
      allowed: false,
      badge: `${app.usedTodayMinutes}/${app.dailyLimitMinutes}m`,
      reasonTitle: 'Daily Limit Reached',
      reasonDetail: `Used ${app.usedTodayMinutes} of ${app.dailyLimitMinutes} minutes today.`,
    };
  }

  const parts: string[] = [];
  if (app.dailyLimitMinutes > 0) {
    parts.push(`${app.usedTodayMinutes}/${app.dailyLimitMinutes}m`);
  }
  if (app.scheduleEnabled) {
    const p2 = (n: number) => String(n).padStart(2, '0');
    parts.push(
      `Locked ${p2(app.blockedStartHour)}:${p2(app.blockedStartMinute)}–${p2(app.blockedEndHour)}:${p2(app.blockedEndMinute)}`
    );
  }
  return {
    allowed: true,
    badge: parts.length > 0 ? parts.join(' · ') : 'Allowed',
    reasonTitle: '',
    reasonDetail: '',
  };
}

export function evaluateDemoWebsite(
  rawInput: string,
  rules: SyncedFilterRules
): { allowed: boolean; host: string; reason: string } {
  const trimmed = rawInput.trim().toLowerCase();
  const host = trimmed
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/\.+$/, '');

  const words = rules.blockedWords
    .split('\n')
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 2);
  for (const w of words) {
    if (trimmed.includes(w)) {
      return { allowed: false, host: host || trimmed, reason: `Blocked word: ${w}` };
    }
  }

  const whitelist = rules.allowedDomains
    .split('\n')
    .map((d) =>
      d
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .split('/')[0]
        .replace(/\.+$/, '')
    )
    .filter(Boolean);

  const isAllowed = whitelist.some((d) => host === d || host.endsWith(`.${d}`));
  if (isAllowed) {
    return { allowed: true, host, reason: 'Allowed by website whitelist' };
  }
  return {
    allowed: false,
    host: host || trimmed,
    reason: `Not on allowed websites whitelist: ${host || trimmed}`,
  };
}
