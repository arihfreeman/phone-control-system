# Backend Schema (Cloud Firestore — Project: `phone-control-system`)

## Roles (Firebase Auth Custom Claims)
- **Admin**: `{ role: "admin" }` (iPhone Web Dashboard — Email & Password).
- **Device**: `{ role: "device", deviceId: "<deviceId>" }` (Android Phone — Name & Password).

---

## Collections

### 1. `admins/{adminUid}`
- `email`: `string`
- `alertEmail`: `string | null`
- `emailAlertsEnabled`: `boolean`
- `fcmTokens`: `string[]` (<= 20)
- `updatedAt`: `timestamp`

### 2. `pairingCodes/{code}`
Short-lived 6-digit pairing codes (can be generated on Android during signup/sign-in OR by Admin on the web dashboard).
- `code`: `string` (6 digits)
- `deviceId`: `string | null` (set when Android generates a code waiting to be claimed by Admin)
- `ownerName`: `string | null`
- `adminUid`: `string | null` (set when Admin generates a code waiting to be claimed by Android)
- `deviceName`: `string`
- `used`: `boolean`
- `expiresAt`: `timestamp`
- `createdAt`: `timestamp`

### 3. `devices/{deviceId}`
- `deviceId`: `string`
- `name`: `string`
- `ownerUid`: `string`
- `ownerName`: `string`
- `category`: `string` (`"Family"`, `"Students"`, `"Team"`, `"Unassigned"`, or custom)
- `adminUid`: `string | null` (set once paired to an admin)
- `paired`: `boolean` (`false` until paired with web dashboard; blocking stays OFF while `false`)
- `pairingCode`: `string | null` (active 6-digit code shown on Android while unpaired)
- `pairedAt`: `timestamp`
- `status`: `"online" | "offline" | "unregistered"`
- `lastPingAt`: `timestamp`
- `lastServerTimeSyncAt`: `timestamp`
- `consecutiveMissedPings`: `number`
- `offlineAlertSent`: `boolean`
- `unregisteredAlertSent`: `boolean`
- `fcmToken`: `string | null`
- `batteryLevel`: `number` (`0..100`)
- `isCharging`: `boolean`
- `deviceOwnerActive`: `boolean`
- `appVersion`: `string`
- `permissions`: `{ accessibility: bool, usageAccess: bool, vpn: bool, overlay: bool }`

### 4. `devices/{deviceId}/config/rules`
Admin-only writable rules; device read-only.
- `allowedDomains`: `string[]` (strict browser whitelist)
- `blockedWords`: `string[]`
- `blockAdultSites`: `boolean`
- `blockPlayStore`: `boolean`
- `blockApkInstalls`: `boolean`
- `autoLockNewApps`: `boolean`
- `alwaysAllowedPackages`: `string[]`
- `updatedAt`: `timestamp`
- `updatedBy`: `string`

### 5. `devices/{deviceId}/apps/{packageName}`
User-installed apps synced from the Android phone (system apps & critical system packages are hidden and always whitelisted).
- `packageName`: `string`
- `appName`: `string`
- `versionName`: `string`
- `category`: `string` (`"Social" | "Video" | "Games" | "Browsers" | "Other"`)
- `isSystemApp`: `boolean`
- `isAlwaysAllowedSystem`: `boolean`
- `installedAt`: `timestamp`
- `lastSeenAt`: `timestamp`
- `usedTodayMinutes`: `number`
- `usageDateKey`: `string` (`YYYY-MM-DD`)
- `isNewPending`: `boolean` (`false` on initial install — no apps blocked on install)
- `blocked`: `boolean` (`false` on initial install)
- `timeoutUntil`: `timestamp | null` (admin timeout)
- `selfLockUntil`: `timestamp | null` (Android user self-lock; device may set/extend ONLY, NEVER shorten or clear — only Admin can unlock early or change timer)
- `alwaysAllowed`: `boolean`
- `dailyLimitMinutes`: `number`
- `scheduleEnabled`: `boolean`
- `blockedStartHour`: `number`
- `blockedStartMinute`: `number`
- `blockedEndHour`: `number`
- `blockedEndMinute`: `number`
- `updatedAt`: `timestamp`

### 6. `devices/{deviceId}/groups/{groupId}`
Auto-groups (`Social`, `Video`, `Games`, `Browsers`, `Other`) and user-created custom App Groups (e.g., `Distractions`, `Focus Mode`).
- `groupId`: `string`
- `name`: `string` (1..60 chars)
- `isAutoGroup`: `boolean`
- `packages`: `string[]` (<= 200 user-installed package names)
- `lockedUntil`: `timestamp | null` (while `lockedUntil > request.time`, device CANNOT edit `name`, `packages`, delete the group, or shorten/clear `lockedUntil`; only timer expiry or Admin can unlock early)
- `lockedBy`: `"self" | "admin" | null`
- `updatedAt`: `timestamp`

### 7. `devices/{deviceId}/grants/{packageName}`
Admin-only temporary unlock grants; device read-only.

### 8. `devices/{deviceId}/requests/{requestId}`
Device read/create only; Admin read/update/delete.

### 9. `devices/{deviceId}/events/{eventId}`
Append-only device tamper/audit log (device create-only; Admin read/delete).
