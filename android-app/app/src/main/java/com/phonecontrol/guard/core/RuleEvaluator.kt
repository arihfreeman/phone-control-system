package com.phonecontrol.guard.core

import android.content.Context
import com.phonecontrol.guard.data.ControlDao
import com.phonecontrol.guard.data.PrefsStore

sealed class BlockDecision {
    data object Allowed : BlockDecision()
    data class Blocked(val reasonTitle: String, val reasonDetail: String) : BlockDecision()
}

/**
 * Deterministic offline-capable policy evaluator using authoritative server time.
 */
class RuleEvaluator(
    private val context: Context,
    private val dao: ControlDao,
    private val prefs: PrefsStore,
    private val serverTime: ServerTimeManager,
    private val usageTracker: UsageTracker
) {
    private val playStorePackages = setOf("com.android.vending")
    private val apkInstallerPackages = setOf(
        "com.google.android.packageinstaller",
        "com.android.packageinstaller",
        "com.samsung.android.packageinstaller"
    )

    suspend fun evaluate(packageName: String): BlockDecision {
        // 1. Always Allowed: Phone calls, 911, system dialer, launcher, our control app
        if (AlwaysAllowedPackages.isSystemAlwaysAllowed(context, packageName)) {
            return BlockDecision.Allowed
        }

        val globalRules = prefs.getGlobalRules()
        if (packageName in globalRules.alwaysAllowedPackages) {
            return BlockDecision.Allowed
        }

        val policy = dao.getPolicy(packageName)
        if (policy != null && (policy.alwaysAllowed || policy.isAlwaysAllowedSystem)) {
            return BlockDecision.Allowed
        }

        // 2. Active Admin-Approved Grant (Minutes or Day Pass) verified against server time
        val trustedNow = serverTime.trustedNowMs()
        val grant = dao.getGrant(packageName)
        if (grant != null && !grant.revoked && grant.expiresAtMs > trustedNow) {
            return BlockDecision.Allowed
        }

        // 3. Play Store & APK Installer Anti-Bypass Locks
        if (globalRules.blockPlayStore && packageName in playStorePackages) {
            return BlockDecision.Blocked(
                reasonTitle = "Play Store Blocked",
                reasonDetail = "Installing apps is locked by admin."
            )
        }
        if (globalRules.blockApkInstalls && packageName in apkInstallerPackages) {
            return BlockDecision.Blocked(
                reasonTitle = "APK Install Blocked",
                reasonDetail = "Sideloading apps is locked by admin."
            )
        }

        // 4. Unknown / Newly Installed App Lock
        if (policy == null) {
            if (globalRules.autoLockNewApps) {
                return BlockDecision.Blocked(
                    reasonTitle = "New App Locked",
                    reasonDetail = "Waiting for admin approval."
                )
            }
            return BlockDecision.Allowed
        }

        if (policy.isNewPending) {
            return BlockDecision.Blocked(
                reasonTitle = "New App Locked",
                reasonDetail = "Waiting for admin to allow this app."
            )
        }

        // 5. Instant Block
        if (policy.blocked) {
            return BlockDecision.Blocked(
                reasonTitle = "Blocked",
                reasonDetail = "This app is blocked by admin."
            )
        }

        // 5b. Temporary Admin Timeout (evaluated against server time)
        if (policy.timeoutUntilMs > trustedNow) {
            val remainingMins = ((policy.timeoutUntilMs - trustedNow) / 60_000L) + 1
            return BlockDecision.Blocked(
                reasonTitle = "Timed Out",
                reasonDetail = "Locked for $remainingMins more minute(s) by admin."
            )
        }

        // 6. Scheduled Blocked Hours (evaluated against server time)
        if (policy.scheduleEnabled && isInsideBlockedWindow(
                policy.blockedStartHour,
                policy.blockedStartMinute,
                policy.blockedEndHour,
                policy.blockedEndMinute
            )
        ) {
            val startStr = "%02d:%02d".format(policy.blockedStartHour, policy.blockedStartMinute)
            val endStr = "%02d:%02d".format(policy.blockedEndHour, policy.blockedEndMinute)
            return BlockDecision.Blocked(
                reasonTitle = "Scheduled Lock",
                reasonDetail = "Blocked from $startStr to $endStr."
            )
        }

        // 7. Daily Minute Limit (locks immediately at 0 remaining)
        if (policy.dailyLimitMinutes > 0) {
            val todayKey = serverTime.currentDateKey()
            val storedToday = if (policy.usageDateKey == todayKey) policy.usedTodayMinutes else 0
            val usedToday = maxOf(storedToday, usageTracker.getUsedMinutesToday(packageName))
            if (usedToday >= policy.dailyLimitMinutes) {
                return BlockDecision.Blocked(
                    reasonTitle = "Daily Limit Reached",
                    reasonDetail = "Used $usedToday of ${policy.dailyLimitMinutes} minutes today."
                )
            }
        }

        return BlockDecision.Allowed
    }

    private fun isInsideBlockedWindow(
        startH: Int,
        startM: Int,
        endH: Int,
        endM: Int
    ): Boolean {
        val (nowH, nowM) = serverTime.currentHourMinute()
        val nowTotal = nowH * 60 + nowM
        val startTotal = startH * 60 + startM
        val endTotal = endH * 60 + endM

        return if (startTotal <= endTotal) {
            nowTotal in startTotal until endTotal
        } else {
            // Overnight window (e.g., 22:00 to 07:00)
            nowTotal >= startTotal || nowTotal < endTotal
        }
    }
}
