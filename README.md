# Phone Control System

A super minimalistic 2-part phone control system consisting of:
1. **Native Android App (Kotlin)** (`android-app/`) — Offline-first app blocker, server-time timers, new-app auto-lock, local DNS VPN web & word filter, Accessibility anti-bypass lock, optional ADB Device Owner lockdown, blocked-screen request UI, and 5-minute silent health pings.
2. **Admin Website (React + TypeScript + Web Push)** (`admin-web/`) — Mobile-first 3-tab monochrome admin panel (**Control**, **Requests**, **Status**) with dark mode default, light mode toggle, instant 1-tap Approve/Deny Web Push notifications, and optional email alerts.
3. **Firebase Backend** (`firebase/`) — Firestore schema, hardened role-based Security Rules (`firestore.rules`), and Cloud Functions v2 for authoritative server time, device pairing, instant request/tamper alerts, and scheduled 5-minute missed-ping + silent FCM delete checks.

---

## Project Layout

```text
phone-control-system/
├── firebase/
│   ├── SCHEMA.md                 # Complete Firestore data model
│   ├── firebase.json             # Firestore, Functions, Hosting, Auth config
│   ├── firestore.rules           # Hardened Admin vs Device RBAC security rules
│   ├── firestore.indexes.json    # Composite query indexes
│   └── functions/
│       ├── src/index.ts          # Server time, pairing, alerts, scheduled health check
│       ├── src/alerts.ts         # FCM Web Push (with Approve/Deny tokens) + optional Email
│       └── scripts/setup-admin.ts# One-time Admin account creator
├── admin-web/                    # Mobile-first 3-tab monochrome Admin Website
│   ├── public/firebase-messaging-sw.js
│   └── src/
└── android-app/                  # Native Kotlin Android app (com.phonecontrol.guard)
    └── app/
```

---

## 1. Firebase Backend Setup

1. Create a Firebase project at https://console.firebase.google.com (enable **Blaze** billing for Cloud Functions v2 scheduled triggers).
2. Enable:
   - **Authentication** -> Sign-in method -> **Email/Password** (keep public signup disabled in your app; admin accounts are created via the setup script).
   - **Cloud Firestore** -> Create database.
   - **Cloud Messaging** -> Generate a **Web Push certificate (VAPID key)** under *Project Settings -> Cloud Messaging -> Web configuration*.
3. Update `firebase/.firebaserc` with your real `YOUR_FIREBASE_PROJECT_ID`.
4. Install dependencies and deploy rules, indexes, and functions:
   ```bash
   cd firebase/functions
   npm install
   npm run build
   cd ..
   npx firebase-tools login
   npx firebase-tools deploy --only firestore,functions
   ```
5. **(Optional) Configure Secrets for Signed Notification Actions & Email Alerts**:
   ```bash
   # Recommended: secret used to HMAC-sign 1-tap Approve/Deny Web Push buttons
   npx firebase-tools functions:secrets:set ACTION_SIGNING_SECRET

   # Optional: Resend API key for email alerts (https://resend.com)
   npx firebase-tools functions:secrets:set RESEND_API_KEY
   ```
   Set `ALERT_FROM_EMAIL` in your Cloud Functions environment if using a verified custom sender domain.

6. **Create the Admin Account (Email & Password Only)**:
   Download a Firebase Admin Service Account key JSON from *Project Settings -> Service Accounts*, then run once from your computer:
   ```bash
   cd firebase/functions
   GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccountKey.json \
   npx ts-node scripts/setup-admin.ts admin@yourdomain.com "YourStrongPassword123!"
   ```
   This assigns the custom claim `{ role: "admin" }` so only this account can sign in to the Admin Website.

---

## 2. Admin Website Setup (React + Web Push)

1. In Firebase Console -> *Project Settings -> General -> Your apps*, register a **Web App**.
2. Copy `admin-web/.env.example` to `admin-web/.env.local` and fill in your Firebase Web config + `VITE_FIREBASE_VAPID_KEY`.
3. Build and deploy to Firebase Hosting (or run locally):
   ```bash
   cd admin-web
   npm install
   npm run build
   # Deploy via Firebase Hosting
   cd ../firebase
   npx firebase-tools deploy --only hosting
   ```
4. Open the Admin Website on your own phone or desktop, sign in with your Admin email & password, go to **Tab 3 — Status**, and tap **Enable** under **Web Push Alerts** to receive instant Request (with Approve/Deny buttons), Tamper, and Deleted/Offline notifications.

---

## 3. Android App Setup (Kotlin)

1. In Firebase Console -> *Project Settings -> General -> Your apps*, register an **Android App** with package name `com.phonecontrol.guard`.
2. Download `google-services.json` and place it at `android-app/app/google-services.json` (replacing `google-services.json.example`).
3. Open `android-app/app/build.gradle.kts` and set `FUNCTIONS_BASE_URL` to your deployed Cloud Functions URL:
   ```kotlin
   "https://us-central1-<YOUR_FIREBASE_PROJECT_ID>.cloudfunctions.net"
   ```
4. Open `android-app/` in Android Studio (JDK 17, Android SDK 35) and build/install the APK onto the target Android phone:
   ```bash
   ./gradlew assembleRelease
   adb install -r app/build/outputs/apk/release/app-release.apk
   ```

### On-Phone Setup Wizard
1. On the Admin Website (**Tab 1 — Control**), tap **Generate 6-Digit Pairing Code**.
2. Open **Phone Control** on the Android phone and enter the 6-digit code. (The admin password is **never** entered on the controlled phone.)
3. Walk down the plain checklist in the app:
   - **Accessibility Service** -> Enable `Phone Control`
   - **Usage Access** -> Allow `Phone Control`
   - **Display Over Apps** -> Allow `Phone Control`
   - **Local VPN Web Filter** -> Approve VPN connection
   - **Unrestricted Battery** -> Allow background execution

---

## 4. Optional Device Owner Mode (ADB Commands)

For maximum anti-bypass protection (truly locking **Uninstall**, **Safe Mode**, **Factory Reset**, **Private DNS**, **Date & Time**, **Guest/Work Profiles**, **APK sideloading**, and forcing **Always-On VPN**):

### Prerequisites
- Android requires **zero accounts** signed into the device (`Settings -> Accounts` must be empty — remove Google/Samsung/Work accounts temporarily; you can sign back in afterward if desired).
- Enable **USB Debugging** temporarily in Developer Options, connect to a computer via USB, and authorize ADB.

### Enable Device Owner
```bash
adb shell dpm set-device-owner com.phonecontrol.guard/.admin.ControlDeviceAdminReceiver
```
Expected output:
```text
Success: Device owner set to package ComponentInfo{com.phonecontrol.guard/com.phonecontrol.guard.admin.ControlDeviceAdminReceiver}
```
Then open **Phone Control** on the phone and tap **Re-Apply Device Owner Policies** (or reboot). Finally, turn **USB Debugging** off.

### Verify Device Owner Status
```bash
adb shell dumpsys device_policy | grep -A 3 "Device Owner"
```

### Remove Device Owner (Admin Removal Only)
If you ever need to uninstall the app cleanly in the future, either remove Device Owner via ADB (requires debuggable build or clearing owner via admin policy) or clear via `dpm`:
```bash
adb shell dpm remove-active-admin com.phonecontrol.guard/.admin.ControlDeviceAdminReceiver
```
*(Note: On production release builds where `DISALLOW_FACTORY_RESET` and uninstall blocking are active, you may also factory-reset from Recovery only if permitted or add a remote admin "Release Device Owner" command in your admin policy before uninstalling.)*
