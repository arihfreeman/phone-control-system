package com.phonecontrol.guard.core

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.provider.Telephony
import android.telecom.TelecomManager
import android.view.inputmethod.InputMethodManager

/**
 * Strictly whitelists essential OS and communication apps so they are NEVER blocked:
 * - Android Settings
 * - Samsung Keyboard & all installed keyboards / IMEs
 * - Phone / Dialer & 911 / Emergency
 * - Messages / SMS
 * - System UI
 * - Default Launcher
 * - This app (com.phonecontrol.guard)
 * - System apps (hidden from block lists and always allowed)
 */
object AlwaysAllowedPackages {

    private val CORE_WHITELIST = setOf(
        // This app
        "com.phonecontrol.guard",
        // Android Settings
        "com.android.settings",
        "com.samsung.android.settings",
        "com.google.android.settings.intelligence",
        "com.miui.securitycenter",
        "com.coloros.safecenter",
        // Keyboards (Samsung Keyboard, Gboard, SwiftKey, AOSP)
        "com.samsung.android.honeyboard",
        "com.google.android.inputmethod.latin",
        "com.android.inputmethod.latin",
        "com.touchtype.swiftkey",
        "com.microsoft.swiftkey",
        // Phone / Dialer & Emergency 911
        "com.android.phone",
        "com.android.server.telecom",
        "com.android.emergency",
        "com.android.dialer",
        "com.google.android.dialer",
        "com.samsung.android.dialer",
        "com.samsung.android.incallui",
        "com.android.incallui",
        "com.google.android.apps.safetyhub",
        // Messages / SMS
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.android.mms",
        // System UI & Launchers
        "com.android.systemui",
        "com.sec.android.app.launcher",
        "com.google.android.apps.nexuslauncher",
        "com.android.launcher3",
        "com.android.launcher"
    )

    fun isSystemAlwaysAllowed(context: Context, packageName: String): Boolean {
        if (packageName in CORE_WHITELIST) return true

        // Dynamic default dialer
        try {
            val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            if (telecom?.defaultDialerPackage == packageName) return true
        } catch (_: Exception) {
        }

        // Dynamic default SMS / Messages app
        try {
            if (Telephony.Sms.getDefaultSmsPackage(context) == packageName) return true
        } catch (_: Exception) {
        }

        // Dynamic installed keyboards / IMEs (Samsung Keyboard, Gboard, etc.)
        try {
            val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
            if (imm != null) {
                if (imm.enabledInputMethodList.any { it.packageName == packageName }) return true
                if (imm.inputMethodList.any { it.packageName == packageName }) return true
            }
        } catch (_: Exception) {
        }

        // Dynamic default Home launcher
        try {
            val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            val homePkg = context.packageManager.resolveActivity(homeIntent, 0)?.activityInfo?.packageName
            if (homePkg == packageName) return true
        } catch (_: Exception) {
        }

        return false
    }

    /**
     * Returns true if this is a non-user-installed system app that should stay hidden & whitelisted.
     */
    fun isHiddenSystemApp(context: Context, appInfo: ApplicationInfo?): Boolean {
        if (appInfo == null) return true
        if (isSystemAlwaysAllowed(context, appInfo.packageName)) return true
        val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
        val isUpdatedSystem = (appInfo.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0
        return isSystem && !isUpdatedSystem
    }

    fun isEmergencyOrDialer(context: Context, packageName: String): Boolean {
        return isSystemAlwaysAllowed(context, packageName)
    }
}
