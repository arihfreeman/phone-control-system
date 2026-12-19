# GitHub Setup Guide — Android APK + Apple iPhone Web App

This project is split cleanly into two parts:
1. **Android Phone (Filtered Device)** — Built automatically into an `.apk` by GitHub Actions (no Android Studio needed).
2. **Apple iPhone (Admin Control Panel)** — Hosted as a Web App (Netlify) that you add to your iPhone Home Screen.

---

## PART 1: Android APK (GitHub Actions)

### 1. Push the Android Repo to GitHub
Create a **Private** repository on GitHub (e.g. `phone-control-android`), then run:

```bash
cd /Users/ari/.gemini/antigravity/scratch/phone-control-system
git remote remove origin 2>/dev/null || true
git remote add origin https://github.com/YOUR_USERNAME/phone-control-android.git
git push -u origin main
```

### 2. Add Your 2 Firebase Secrets in GitHub
In your GitHub repo → **Settings → Secrets and variables → Actions → New repository secret**:

1. **`GOOGLE_SERVICES_JSON_BASE64`**
   - Download `google-services.json` from Firebase Console (*Project Settings → Your Android app `com.phonecontrol.guard`*).
   - Encode it on your Mac:
     ```bash
     base64 -i ~/Downloads/google-services.json | pbcopy
     ```
   - Paste into the secret value.
2. **`FUNCTIONS_BASE_URL`**
   - Value: `https://us-central1-YOUR_FIREBASE_PROJECT_ID.cloudfunctions.net`

### 3. Build & Download the APK
1. Open the **Actions** tab in your GitHub repo.
2. Click **Build Android APK → Run workflow**.
3. Download **`phone-control-android-apk`** and unzip `app-debug.apk`.
4. Install `app-debug.apk` on each Android phone.
5. Open **Phone Control**, enter **Name + Password** once, tap **Create Account**, and turn on the permissions. They stay signed in permanently and appear under their Name on your iPhone.

*(Optional ADB Device Owner lock to block uninstall, Safe Mode, and factory reset — run with zero accounts signed in on the Android phone:)*
```bash
adb shell dpm set-device-owner com.phonecontrol.guard/.admin.ControlDeviceAdminReceiver
```

---

## PART 2: Apple iPhone Web App (Netlify / GitHub)

### Option A — Use Your Live Netlify Link Right Now
1. Open **https://phone-control-admin.netlify.app** in **Safari** on your iPhone.
2. Tap **Share → Add to Home Screen**.
3. Open it from your iPhone Home Screen to see all people by Name & Category, approve/deny requests, and block/timeout apps.

### Option B — Push the Standalone iPhone Web App to Its Own GitHub Repo
If you want a separate GitHub repo connected to Netlify auto-deploys:

```bash
unzip /Users/ari/.gemini/antigravity/scratch/phone-control-iphone-webapp.zip -d ~/phone-control-iphone-webapp
cd ~/phone-control-iphone-webapp
git init
git branch -M main
git add .
git commit -m "Phone Control iPhone Web App"
git remote add origin https://github.com/YOUR_USERNAME/phone-control-iphone-webapp.git
git push -u origin main
```

Then in Netlify (**Add new site → Import an existing project → GitHub**), select `phone-control-iphone-webapp` (build command `npm run build`, publish directory `dist`, already set in `netlify.toml`) and add your `VITE_FIREBASE_*` environment variables when you connect Firebase.
