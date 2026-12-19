# Push to GitHub & Build Android APK Automatically

This folder is ready to push straight to a GitHub repository. GitHub Actions will automatically compile the Kotlin Android app into an installable `.apk` file — no Android Studio required.

## 1. Push This Folder to GitHub

Create a new **Private** repository on GitHub (e.g., `phone-control-system`), then run:

```bash
cd /Users/ari/.gemini/antigravity/scratch/phone-control-system
git init
git add .
git commit -m "Initial Phone Control System"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/phone-control-system.git
git push -u origin main
```

## 2. Add Your 2 GitHub Repository Secrets

In your GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret**:

1. **`GOOGLE_SERVICES_JSON_BASE64`**
   - Download `google-services.json` from Firebase Console (*Project Settings → Your Android app `com.phonecontrol.guard`*).
   - Encode it to base64 on your Mac:
     ```bash
     base64 -i ~/Downloads/google-services.json | pbcopy
     ```
   - Paste the result as the secret value.
2. **`FUNCTIONS_BASE_URL`**
   - Value: `https://us-central1-YOUR_FIREBASE_PROJECT_ID.cloudfunctions.net`

## 3. Download Your Built APK from GitHub

1. Open the **Actions** tab in your GitHub repo.
2. Click **Build Android APK → Run workflow** (or wait for your push to finish).
3. Download the **`phone-control-android-apk`** artifact and unzip `app-debug.apk`.
4. Transfer `app-debug.apk` to each Android phone and install it (or install via `adb install app-debug.apk`).
5. On the Android phone, open **Phone Control**, enter **Full Name, Phone Number, Email, and Password**, tap **Create Account**, and enable the 5 permissions. The user stays permanently signed in on that phone and immediately appears under their name on your iPhone Admin Web App!

## 4. Add Admin Web App to Your iPhone Home Screen

1. Open your Netlify site (`https://phone-control-admin.netlify.app`) in **Safari** on your iPhone.
2. Tap the **Share** button → **Add to Home Screen**.
3. Sign in once — your iPhone stays signed in so you can open it anytime to see all people categorized by group, approve/deny requests, and lock/timeout apps.
