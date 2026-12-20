package com.phonecontrol.guard.service

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.AlwaysAllowedPackages
import com.phonecontrol.guard.core.BlockDecision
import com.phonecontrol.guard.core.DomainFilterEngine
import com.phonecontrol.guard.core.RuleEvaluator
import com.phonecontrol.guard.core.UsageTracker
import com.phonecontrol.guard.ui.BlockedActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Safe Real-Time App Blocker & Browser Whitelist Accessibility Service.
 * - Never blocks any app until signed in, paired with dashboard, and Accessibility + Usage are granted.
 * - Always whitelists Android Settings, Samsung Keyboard & other keyboards, Phone/Dialer,
 *   Messages, System UI, Launcher, and this app.
 */
class GuardAccessibilityService : AccessibilityService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var evaluator: RuleEvaluator
    private lateinit var filterEngine: DomainFilterEngine

    @Volatile
    private var lastBlockedOverlayMs: Long = 0L

    private val browserPackages = setOf(
        "com.android.chrome",
        "com.chrome.beta",
        "com.chrome.dev",
        "org.mozilla.firefox",
        "com.sec.android.app.sbrowser",
        "com.microsoft.emmx",
        "com.brave.browser",
        "com.opera.browser",
        "com.duckduckgo.mobile.android"
    )

    override fun onServiceConnected() {
        super.onServiceConnected()
        val app = PhoneControlApp.instance
        val usageTracker = UsageTracker(this, app.serverTime)
        evaluator = RuleEvaluator(this, app.db.dao(), app.prefs, app.serverTime, usageTracker)
        filterEngine = DomainFilterEngine(this, app.prefs)
        isRunning = true
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString() ?: return

        // Always whitelist Settings, Keyboards, Phone/Dialer, Messages, System UI, Launcher, and this app
        if (AlwaysAllowedPackages.isSystemAlwaysAllowed(this, pkg)) {
            return
        }

        currentForegroundPackage = pkg

        // Do not block anything until account + pairing + Accessibility + Usage Stats are all active
        if (!evaluator.isBlockingActive()) {
            return
        }

        // 1. Evaluate app rules (Self-Lock, Locked Group, Instant Block, Timeout, Schedule, Daily Limit)
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            serviceScope.launch {
                val decision = evaluator.evaluate(pkg)
                if (decision is BlockDecision.Blocked) {
                    launchBlockedScreen(
                        pkg = pkg,
                        title = decision.reasonTitle,
                        detail = decision.reasonDetail,
                        allowRequest = decision.allowRequest
                    )
                }
            }
        }

        // 2. Inspect browser URL bar against Website Whitelist & Blocked Words (only when whitelist configured)
        if (pkg in browserPackages) {
            val rules = PhoneControlApp.instance.prefs.getGlobalRules()
            if (rules.allowedDomains.isNotEmpty() || rules.blockedWords.isNotEmpty()) {
                inspectBrowserForBlockedContent(pkg, rootInActiveWindow)
            }
        }
    }

    private fun inspectBrowserForBlockedContent(pkg: String, root: AccessibilityNodeInfo?) {
        if (root == null) return
        val urlText = findBrowserUrlOrQuery(root) ?: return
        val (blocked, reason) = filterEngine.isTextOrUrlBlocked(urlText)
        if (blocked) {
            performGlobalAction(GLOBAL_ACTION_BACK)
            launchBlockedScreen(
                pkg = pkg,
                title = "Site Not Whitelisted",
                detail = reason ?: "Blocked by browser whitelist.",
                allowRequest = false
            )
        }
    }

    private fun findBrowserUrlOrQuery(root: AccessibilityNodeInfo): String? {
        val urlBarIds = listOf(
            "com.android.chrome:id/url_bar",
            "com.chrome.beta:id/url_bar",
            "com.brave.browser:id/url_bar",
            "com.microsoft.emmx:id/url_bar",
            "com.sec.android.app.sbrowser:id/location_bar_edit_text",
            "org.mozilla.firefox:id/mozac_browser_toolbar_url_view",
            "com.opera.browser:id/url_field",
            "com.duckduckgo.mobile.android:id/omnibarTextInput"
        )
        for (id in urlBarIds) {
            val nodes = root.findAccessibilityNodeInfosByViewId(id)
            if (!nodes.isNullOrEmpty()) {
                val txt = nodes[0].text?.toString()
                if (!txt.isNullOrBlank()) return txt
            }
        }
        return null
    }

    private fun launchBlockedScreen(
        pkg: String,
        title: String,
        detail: String,
        allowRequest: Boolean
    ) {
        val now = SystemClock.elapsedRealtime()
        if (now - lastBlockedOverlayMs < 800L) return
        lastBlockedOverlayMs = now

        val intent = Intent(this, BlockedActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            )
            putExtra(BlockedActivity.EXTRA_PACKAGE, pkg)
            putExtra(BlockedActivity.EXTRA_REASON_TITLE, title)
            putExtra(BlockedActivity.EXTRA_REASON_DETAIL, detail)
            putExtra(BlockedActivity.EXTRA_ALLOW_REQUEST, allowRequest)
        }
        startActivity(intent)
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        isRunning = false
        serviceScope.cancel()
        super.onDestroy()
    }

    companion object {
        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var currentForegroundPackage: String? = null
            private set
    }
}
