import { Timestamp } from 'firebase/firestore';

export interface DevicePermissions {
  accessibility: boolean;
  usageAccess: boolean;
  vpn: boolean;
  overlay: boolean;
}

export interface DeviceDoc {
  deviceId: string;
  name: string;
  ownerUid?: string;
  ownerName?: string;
  category?: string;
  adminUid: string | null;
  paired?: boolean;
  pairingCode?: string | null;
  status: 'online' | 'offline' | 'unregistered';
  lastPingAt: Timestamp | null;
  consecutiveMissedPings: number;
  batteryLevel: number;
  isCharging: boolean;
  deviceOwnerActive: boolean;
  appVersion: string;
  fcmToken: string | null;
  permissions: DevicePermissions;
}

export interface GlobalRulesDoc {
  allowedDomains: string[];
  blockedWords: string[];
  blockAdultSites: boolean;
  blockPlayStore: boolean;
  blockApkInstalls: boolean;
  autoLockNewApps: boolean;
  alwaysAllowedPackages: string[];
  updatedAt?: Timestamp | null;
}

export interface AppPolicyDoc {
  packageName: string;
  appName: string;
  versionName: string;
  category?: string;
  isSystemApp: boolean;
  isAlwaysAllowedSystem: boolean;
  usedTodayMinutes: number;
  usageDateKey: string;
  isNewPending: boolean;
  blocked: boolean;
  timeoutUntil?: Timestamp | null;
  selfLockUntil?: Timestamp | null;
  alwaysAllowed: boolean;
  dailyLimitMinutes: number;
  scheduleEnabled: boolean;
  blockedStartHour: number;
  blockedStartMinute: number;
  blockedEndHour: number;
  blockedEndMinute: number;
}

export interface AppGroupDoc {
  groupId: string;
  name: string;
  isAutoGroup: boolean;
  packages: string[];
  lockedUntil?: Timestamp | null;
  lockedBy?: 'self' | 'admin' | null;
  updatedAt?: Timestamp | null;
}

export interface TimeRequestDoc {
  requestId: string;
  packageName: string;
  appName: string;
  requestType: 'minutes' | 'day_pass';
  requestedMinutes: number;
  note: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: Timestamp | null;
  resolvedAt: Timestamp | null;
  expiresAt: Timestamp | null;
}

export interface ActiveGrantDoc {
  packageName: string;
  appName: string;
  grantType: 'minutes' | 'day_pass';
  minutesGranted: number;
  grantedAt: Timestamp | null;
  expiresAt: Timestamp | null;
  requestId: string;
  revoked: boolean;
}

export interface TamperEventDoc {
  eventId: string;
  type: string;
  detail: string;
  packageName: string | null;
  severity: 'info' | 'warning' | 'critical';
  createdAt: Timestamp | null;
}

export interface AdminProfileDoc {
  email: string;
  alertEmail: string | null;
  emailAlertsEnabled: boolean;
  fcmTokens: string[];
}
