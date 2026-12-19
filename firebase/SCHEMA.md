# Backend Schema (Cloud Firestore)

This document defines the complete Firestore schema for the Phone Control System.

## Authentication & Roles

1. **Admin User**:
   - Signed in via Firebase Authentication **Email & Password only** (no self-registration, no password reset UI on the phone).
   - Assigned custom claim `{ role: "admin" }` via `functions/scripts/setup-admin.ts`.
   - Profile & notification settings stored in `admins/{adminUid}`.

2. **Controlled Android Device (Filtered User Account)**:
   - On first launch on the Android phone, the user signs up with **Name, Phone Number, Email, and Password** (via `registerFilteredUser` Cloud Function) or signs in with Email & Password, and **stays signed in persistently** via Firebase Auth.
   - The Cloud Function assigns custom claims `{ role: "device", deviceId: "<deviceId>" }` and attaches the device to the admin account automatically (optional 6-digit pairing code still supported as fallback).
   - The phone **never** possesses admin credentials and is strictly limited by `firestore.rules` to:
     - Reading its own config, apps, grants, and requests.
     - Updating only device-owned telemetry/status fields (pings, battery, permissions, FCM token, installed app metadata).
     - Creating new time/Day Pass requests (cannot modify `status` or approve/deny).
     - Creating tamper/bypass events (append-only, cannot edit or delete).

---

## Collections

### 1. `admins/{adminUid}`
Admin notification preferences and Web Push FCM tokens.
- `email`: `string`
- `alertEmail`: `string | null` (optional email address for alerts)
- `emailAlertsEnabled`: `boolean`
- `fcmTokens`: `string[]` (Web Push registration tokens from admin browsers/phones)
- `updatedAt`: `timestamp`

### 2. `pairingCodes/{code}`
Short-lived 6-digit pairing codes created by an admin (Admin-only write; Cloud Function reads/consumes via Admin SDK).
- `code`: `string` (6 digits)
- `adminUid`: `string`
- `deviceName`: `string` (e.g., `"Main Phone"`)
- `deviceId`: `string` (pre-allocated UUID)
- `used`: `boolean`
- `expiresAt`: `timestamp` (15 minutes from creation)
- `createdAt`: `timestamp`

### 3. `devices/{deviceId}`
Root document for a controlled Android phone.
- `deviceId`: `string`
- `name`: `string` (display label, defaults to `ownerName`'s Phone)
- `ownerUid`: `string` (filtered user's Firebase Auth UID)
- `ownerName`: `string` (full name provided at phone signup)
- `ownerPhone`: `string` (phone number provided at phone signup)
- `ownerEmail`: `string` (email provided at phone signup)
- `category`: `string` (admin-assigned group, e.g. `"Family"`, `"Students"`, `"Team"`, `"Unassigned"`)
- `adminUid`: `string`
- `pairedAt`: `timestamp`
- `status`: `"online" | "offline" | "unregistered"`
- `lastPingAt`: `timestamp`
- `lastServerTimeSyncAt`: `timestamp`
- `consecutiveMissedPings`: `number` (reset to `0` on every health ping)
- `offlineAlertSent`: `boolean` (prevents repeated alerts during one outage; reset when ping resumes)
- `unregisteredAlertSent`: `boolean`
- `fcmToken`: `string | null`
- `batteryLevel`: `number` (`0..100`)
- `isCharging`: `boolean`
- `deviceOwnerActive`: `boolean`
- `appVersion`: `string`
- `permissions`:
  - `accessibility`: `boolean`
  - `usageAccess`: `boolean`
  - `vpn`: `boolean`
  - `overlay`: `boolean`
- **Admin-controlled global rules** (nested in `rules` or separate `config/rules` doc — stored in `devices/{deviceId}/config/rules` so device cannot overwrite rules while updating `devices/{deviceId}` heartbeat!):

### 4. `devices/{deviceId}/config/rules`
Admin-only writable configuration synced in real time to the Android phone and persisted offline in Room DB.
- `allowedDomains`: `string[]` (strict whitelist of lowercase hostnames allowed in the browser, e.g. `["wikipedia.org", "khanacademy.org"]`; all other websites are blocked)
- `blockedWords`: `string[]` (lowercase words/phrases blocked in browser URLs and searches even on allowed sites)
- `blockAdultSites`: `boolean` (uses Cloudflare Family DNS `1.1.1.3` for allowed domains)
- `blockPlayStore`: `boolean` (default `true`)
- `blockApkInstalls`: `boolean` (default `true`)
- `autoLockNewApps`: `boolean` (default `true`)
- `alwaysAllowedPackages`: `string[]` (admin-picked safe packages; Dialer & 911 are hardcoded always-allowed on device too)
- `updatedAt`: `timestamp`
- `updatedBy`: `string` (`adminUid`)

### 5. `devices/{deviceId}/apps/{packageName}`
One document per installed user-launchable app on the phone.
- **Device-synced fields** (phone may create on new install or update `appName`, `versionName`, `installedAt`, `usedTodayMinutes`, `usageDateKey`, `lastSeenAt`):
  - `packageName`: `string`
  - `appName`: `string`
  - `versionName`: `string`
  - `isSystemApp`: `boolean`
  - `isAlwaysAllowedSystem`: `boolean` (e.g., dialer/emergency)
  - `installedAt`: `timestamp`
  - `lastSeenAt`: `timestamp`
  - `usedTodayMinutes`: `number`
  - `usageDateKey`: `string` (`YYYY-MM-DD` in server UTC/configured timezone)
- **Admin-controlled policy fields** (device may ONLY initialize `isNewPending: true, blocked: true` on first creation; device can NEVER modify policy fields after creation):
  - `isNewPending`: `boolean` (`true` for newly installed apps until admin allows or configures)
  - `blocked`: `boolean` (instant block)
  - `timeoutUntil`: `timestamp | null` (temporary lock until this server timestamp; `null` when not timed out)
  - `alwaysAllowed`: `boolean` (admin-picked safe app)
  - `dailyLimitMinutes`: `number` (`0` = no daily limit)
  - `scheduleEnabled`: `boolean`
  - `blockedStartHour`: `number` (`0..23`)
  - `blockedStartMinute`: `number` (`0..59`)
  - `blockedEndHour`: `number` (`0..23`)
  - `blockedEndMinute`: `number` (`0..59`)
  - `updatedAt`: `timestamp`

### 6. `devices/{deviceId}/grants/{packageName}`
Active temporary unlock grants created by admin/Cloud Function when a minute request or Day Pass is approved. Admin-only write, device read-only.
- `packageName`: `string`
- `appName`: `string`
- `grantType`: `"minutes" | "day_pass"`
- `minutesGranted`: `number` (`5 | 15 | 30 | 60 | 0` for day pass)
- `grantedAt`: `timestamp`
- `expiresAt`: `timestamp` (authoritative server timestamp; Day Pass = end of day)
- `requestId`: `string`
- `revoked`: `boolean`

### 7. `devices/{deviceId}/requests/{requestId}`
Minute and Day Pass requests submitted from the phone's blocked screen.
- `requestId`: `string`
- `packageName`: `string`
- `appName`: `string`
- `requestType`: `"minutes" | "day_pass"`
- `requestedMinutes`: `number` (`5 | 15 | 30 | 60 | 0`)
- `note`: `string` (max 200 chars)
- `status`: `"pending" | "approved" | "denied" | "expired"`
- `createdAt`: `timestamp` (must be `request.time`)
- `resolvedAt`: `timestamp | null`
- `resolvedBy`: `string | null`
- `expiresAt`: `timestamp | null` (set when approved)

### 8. `devices/{deviceId}/events/{eventId}`
Append-only audit log of tamper attempts, lost permissions, offline gaps, and FCM unregistered events.
- `eventId`: `string`
- `type`:
  - `"uninstall_attempt"`
  - `"force_stop_attempt"`
  - `"settings_blocked"` (Accessibility, Date & Time, Developer Options, Private DNS, VPN, Guest/Work/Secure Folder, APK Install, Play Store)
  - `"permission_lost"`
  - `"clock_tamper"`
  - `"offline_gap"`
  - `"app_unregistered"`
  - `"new_app_installed"`
- `detail`: `string` (plain human-readable summary, e.g. `"Opened Accessibility settings"`)
- `packageName`: `string | null`
- `severity`: `"info" | "warning" | "critical"`
- `createdAt`: `timestamp`
- `alertSent`: `boolean`
