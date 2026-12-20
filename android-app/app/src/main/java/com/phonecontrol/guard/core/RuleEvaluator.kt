package com.phonecontrol.guard.core

import android.content.Context
import android.content.pm.PackageManager
import com.phonecontrol.guard.data.ControlDao
import com.phonecontrol.guard.data.PrefsStore

sealed class BlockDecision {
    data object Allowed : BlockDecision()
    data class Blocked(
        val reasonTitle: String,
        val reasonDetail: String,
        val allowRequest: Boolean = true
    ) : BlockDecision()
}

/**
 * Safe deterministic policy evaluator:
 * 1. NEVER blocks any apps on install.
 * 2. Blocking turns on ONLY after:
 *    - Account signed in (Name + Password)
 *    - Paired with web dashboard
 *    - Accessibility Service granted
 *    - Usage Stats permission granted
 * 3. ALWAYS whitelists Settings, Keyboards (Samsung Keyboard etc.), Phone/Dialer, Messages,
 *    System UI, Launcher, this app, and system apps.
 * 4. Enforces Self-Lock, 1-Click Locked App Groups, Admin Instant Block, Admin Timeout,
 *    Set Hours, and Daily Limits using authoritative server time.
 */
class RuleEvaluator(
    private val context: Context,
    private val dao: ControlDao,
    private val prefs: PrefsStore,
    private val serverTime: ServerTimeManager,
    private val usageTracker: UsageTracker
) {
    fun isBlockingActive(): Boolean {
        return prefs.isSignedIn &&
            prefs.isPaired &&
            PermissionMonitor.isAccessibilityEnabled(context) &&
            PermissionMonitor.isUsageAccessEnabled(context)
    }

    suspend fun evaluate(packageName: String): BlockDecision {
        // 0. Never block anything until signed in, paired, and Accessibility + Usage granted
        if (!isBlockingActive()) {
            return BlockDecision.Allowed
        }

        // 1. Always Whitelisted: Settings, Keyboards, Phone/Dialer, Messages, System UI, Launcher, This App
        if (AlwaysAllowedPackages.isSystemAlwaysAllowed(context, packageName)) {
            return BlockDecision.Allowed
        }

        // Hide & whitelist core system apps
        val appInfo = try {
            context.packageManager.getApplicationInfo(packageName, PackageManager.GET_META_DATA)
        } catch (_: Exception) {
            null
        }
        if (AlwaysAllowedPackages.isHiddenSystemApp(context, appInfo)) {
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

        val trustedNow = serverTime.trustedNowMs()

        // 2. Active Admin-Approved Grant (Minutes or Day Pass) overrides blocks until expiry
        val grant = dao.getGrant(packageName)
        if (grant != null && !grant.revoked && grant.expiresAtMs > trustedNow) {
            return BlockDecision.Allowed
        }

        // 3. Self-Lock (user locked this app on phone — only timer expiry or Web Dashboard can unlock)
        if (policy != null && policy.selfLockUntilMs > trustedNow) {
            val remainingMins = ((policy.selfLockUntilMs - trustedNow) / 60_000L) + 1
            return BlockDecision.Blocked(
                reasonTitle = "Self-Locked",
                reasonDetail = "Locked for ${formatMinutes(remainingMins)}. Only the web dashboard can unlock early.",
                allowRequest = true
            )
        }

        // 4. 1-Click Locked App Group (only timer expiry or Web Dashboard can unlock early)
        val groups = dao.getAllGroups()
        for (group in groups) {
            if (group.lockedUntilMs > trustedNow && packageName in group.packageList()) {
                val remainingMins = ((group.lockedUntilMs - trustedNow) / 60_000L) + 1
                return BlockDecision.Blocked(
                    reasonTitle = "Group Locked: ${group.name}",
                    reasonDetail = "Locked for ${formatMinutes(remainingMins)}. Only the web dashboard can unlock early.",
                    allowRequest = true
                )
            }
        }

        // 5. Admin Policy checks (if synced; unknown apps are NEVER blocked on install unless autoLockNewApps is enabled by admin)
        if (policy == null) {
            return BlockDecision.Allowed
        }

        if (policy.isNewPending && globalRules.autoLockNewApps) {
            return BlockDecision.Blocked(
                reasonTitle = "New App Locked",
                reasonDetail = "Waiting for admin approval."
            )
        }

        if (policy.blocked) {
            return BlockDecision.Blocked(
                reasonTitle = "Blocked",
                reasonDetail = "This app is blocked from the web dashboard."
            )
        }

        if (policy.timeoutUntilMs > trustedNow) {
            val remainingMins = ((policy.timeoutUntilMs - trustedNow) / 60_000L) + 1
            return BlockDecision.Blocked(
                reasonTitle = "Timed Out",
                reasonDetail = "Locked for ${formatMinutes(remainingMins)} from the web dashboard."
            )
        }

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

    private fun formatMinutes(totalMins: Long): String {
        val h = totalMins / 60
        val m = totalMins % 60
        return when {
            h > 0 && m > 0 -> "${h}h ${m}m"
            h > 0 -> "${h}h"
            else -> "${m}m"
        }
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
            nowTotal >= startTotal || nowTotal < endTotal
        }
    }
}
