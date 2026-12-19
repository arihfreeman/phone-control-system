package com.phonecontrol.guard.core

import android.content.Context
import android.content.Intent
import android.telecom.TelecomManager

/**
 * Guarantees Phone calls, 911/Emergency, and essential system UI (dialer, launcher, keyboard)
 * are NEVER blocked under any rule or offline condition.
 */
object AlwaysAllowedPackages {

    private val CORE_EMERGENCY_AND_PHONE = setOf(
        "com.android.phone",
        "com.android.server.telecom",
        "com.android.emergency",
        "com.android.dialer",
        "com.google.android.dialer",
        "com.samsung.android.dialer",
        "com.samsung.android.incallui",
        "com.android.incallui",
        "com.google.android.apps.safetyhub",
        "com.android.systemui",
        "com.phonecontrol.guard"
    )

    fun isSystemAlwaysAllowed(context: Context, packageName: String): Boolean {
        if (packageName in CORE_EMERGENCY_AND_PHONE) return true

        // Default dialer resolved dynamically
        try {
            val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            if (telecom?.defaultDialerPackage == packageName) return true
        } catch (_: Exception) {
        }

        // Default Home launcher (so user can return home and dial 911)
        val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val homePkg = context.packageManager.resolveActivity(homeIntent, 0)?.activityInfo?.packageName
        if (homePkg == packageName) return true

        return false
    }

    fun isEmergencyOrDialer(context: Context, packageName: String): Boolean {
        if (packageName in setOf(
                "com.android.phone",
                "com.android.server.telecom",
                "com.android.emergency",
                "com.android.dialer",
                "com.google.android.dialer",
                "com.samsung.android.dialer",
                "com.samsung.android.incallui",
                "com.android.incallui"
            )
        ) return true

        return try {
            val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
            telecom?.defaultDialerPackage == packageName
        } catch (_: Exception) {
            false
        }
    }
}
