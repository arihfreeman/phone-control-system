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
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.core.RuleEvaluator
import com.phonecontrol.guard.core.UsageTracker
import com.phonecontrol.guard.ui.BlockedActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Core Anti-Bypass & Real-Time Blocker Accessibility Service.
 *
 * Blocks:
 * 1. Uninstall & Force Stop screens
 * 2. Accessibility, Date & Time, Developer Options, Private DNS, VPN, Device Admin settings
 * 3. APK Installs, Play Store (when enabled), Guest / Multiple Users / Work Profile / Samsung Secure Folder
 * 4. Any admin-blocked app, daily-limit-reached app, scheduled app, or newly installed pending app
 * 5. Browser URLs and search queries containing blocked domains, adult sites, or custom words
 */
class GuardAccessibilityService : AccessibilityService() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var evaluator: RuleEvaluator
    private lateinit var filterEngine: DomainFilterEngine
    private lateinit var syncManager: FirebaseSyncManager

    @Volatile
    private var lastTamperLogMs: Long = 0L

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

    private val settingsPackages = setOf(
        "com.android.settings",
        "com.samsung.android.settings",
        "com.miui.securitycenter",
        "com.coloros.safecenter"
    )

    private val profileOrSecureFolderPackages = setOf(
        "com.samsung.knox.securefolder",
        "com.android.managedprovisioning",
        "com.samsung.android.knox.containeragent"
    )

    override fun onServiceConnected() {
        super.onServiceConnected()
        val app = PhoneControlApp.instance
        val usageTracker = UsageTracker(this, app.serverTime)
        evaluator = RuleEvaluator(this, app.db.dao(), app.prefs, app.serverTime, usageTracker)
        filterEngine = DomainFilterEngine(this, app.prefs)
        syncManager = FirebaseSyncManager(this, app.db.dao(), app.prefs, app.serverTime, serviceScope)
        isRunning = true
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString() ?: return
        val className = event.className?.toString() ?: ""

        // Never interfere with Phone calls, 911, or our own app
        if (pkg == packageName || AlwaysAllowedPackages.isEmergencyOrDialer(this, pkg)) {
            return
        }

        currentForegroundPackage = pkg

        // 1. Block Guest/Work Profile Provisioning & Samsung Secure Folder
        if (pkg in profileOrSecureFolderPackages) {
            triggerAntiBypass(
                eventType = "settings_blocked",
                detail = "Blocked Work Profile / Secure Folder access ($pkg)",
                pkg = pkg
            )
            return
        }

        // 2. Inspect Android Settings & Package Installer screens for anti-bypass targets
        if (pkg in settingsPackages || pkg.contains("packageinstaller")) {
            val blockedTarget = detectRestrictedSettingsScreen(pkg, className, rootInActiveWindow)
            if (blockedTarget != null) {
                val (tamperType, detail) = blockedTarget
                triggerAntiBypass(tamperType, detail, pkg)
                return
            }
        }

        // 3. Evaluate app rules (instant block, new app lock, schedule, daily timer)
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            serviceScope.launch {
                val decision = evaluator.evaluate(pkg)
                if (decision is BlockDecision.Blocked) {
                    launchBlockedScreen(
                        pkg = pkg,
                        title = decision.reasonTitle,
                        detail = decision.reasonDetail,
                        allowRequest = true
                    )
                }
            }
        }

        // 4. Inspect browser URL bar & page search text for blocked sites/words (HTTPS-safe!)
        if (pkg in browserPackages) {
            inspectBrowserForBlockedContent(pkg, rootInActiveWindow)
        }
    }

    private fun detectRestrictedSettingsScreen(
        pkg: String,
        className: String,
        root: AccessibilityNodeInfo?
    ): Pair<String, String>? {
        val clsLower = className.lowercase()
        val textBlob = collectNodeText(root, maxNodes = 45).lowercase()
        val combined = "$clsLower $textBlob"

        // Uninstall / Package installer dialog
        if (pkg.contains("packageinstaller")) {
            val rules = PhoneControlApp.instance.prefs.getGlobalRules()
            if (combined.contains("uninstall") || combined.contains("phone control") || combined.contains(packageName)) {
                return "uninstall_attempt" to "Uninstall screen blocked"
            }
            if (rules.blockApkInstalls) {
                return "settings_blocked" to "APK installer blocked"
            }
        }

        // App Info for Phone Control -> Uninstall / Force Stop
        if ((combined.contains("phone control") || combined.contains(packageName)) &&
            (combined.contains("force stop") || combined.contains("uninstall") || combined.contains("clear storage") || combined.contains("clear data"))
        ) {
            val type = if (combined.contains("uninstall")) "uninstall_attempt" else "force_stop_attempt"
            return type to "Blocked App Info / Force Stop / Uninstall for Phone Control"
        }

        // Accessibility Settings
        if (clsLower.contains("accessibility") ||
            (combined.contains("accessibility") && (combined.contains("downloaded apps") || combined.contains("installed services") || combined.contains("phone control")))
        ) {
            return "settings_blocked" to "Opened Accessibility settings"
        }

        // Date & Time Settings (anti-clock-cheating)
        if (clsLower.contains("datetime") ||
            (combined.contains("date & time") || combined.contains("date and time") || combined.contains("set time automatically"))
        ) {
            return "settings_blocked" to "Opened Date & Time settings"
        }

        // Developer Options
        if (clsLower.contains("development") ||
            combined.contains("developer options") ||
            combined.contains("usb debugging")
        ) {
            return "settings_blocked" to "Opened Developer Options"
        }

        // Private DNS Settings (prevents skipping local VPN filter)
        if (clsLower.contains("privatedns") ||
            combined.contains("private dns")
        ) {
            return "settings_blocked" to "Opened Private DNS settings"
        }

        // VPN Settings (prevents disconnecting filter VPN)
        if (clsLower.contains("vpnsettings") ||
            (combined.contains("vpn") && combined.contains("phonecontrolfilter"))
        ) {
            return "settings_blocked" to "Opened VPN settings"
        }

        // Multiple Users / Guest / Work Profile / Secure Folder
        if (clsLower.contains("usersettings") ||
            combined.contains("add guest") ||
            combined.contains("multiple users") ||
            combined.contains("work profile") ||
            combined.contains("secure folder")
        ) {
            return "settings_blocked" to "Opened Guest / Work Profile / Secure Folder settings"
        }

        // Device Admin Apps
        if (clsLower.contains("deviceadmin") || combined.contains("device admin apps")) {
            return "settings_blocked" to "Opened Device Admin settings"
        }

        // Install Unknown Apps
        if (clsLower.contains("installunknown") || combined.contains("install unknown apps")) {
            return "settings_blocked" to "Opened Install Unknown Apps settings"
        }

        return null
    }

    private fun inspectBrowserForBlockedContent(pkg: String, root: AccessibilityNodeInfo?) {
        if (root == null) return
        val urlText = findBrowserUrlOrQuery(root) ?: return
        val (blocked, reason) = filterEngine.isTextOrUrlBlocked(urlText)
        if (blocked) {
            performGlobalAction(GLOBAL_ACTION_BACK)
            launchBlockedScreen(
                pkg = pkg,
                title = "Site or Word Blocked",
                detail = reason ?: "Blocked by web & word filter.",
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

    private fun collectNodeText(root: AccessibilityNodeInfo?, maxNodes: Int): String {
        if (root == null) return ""
        val sb = StringBuilder()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        var visited = 0
        while (queue.isNotEmpty() && visited < maxNodes) {
            val node = queue.removeFirst()
            visited++
            node.text?.let { if (it.isNotBlank()) sb.append(it).append(' ') }
            node.contentDescription?.let { if (it.isNotBlank()) sb.append(it).append(' ') }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return sb.toString()
    }

    private fun triggerAntiBypass(eventType: String, detail: String, pkg: String) {
        performGlobalAction(GLOBAL_ACTION_BACK)
        performGlobalAction(GLOBAL_ACTION_HOME)

        val now = SystemClock.elapsedRealtime()
        if (now - lastTamperLogMs > 5000L) {
            lastTamperLogMs = now
            serviceScope.launch {
                syncManager.recordTamperEvent(
                    type = eventType,
                    detail = detail,
                    packageName = pkg,
                    severity = "critical"
                )
            }
        }

        launchBlockedScreen(
            pkg = pkg,
            title = "Protected Setting",
            detail = detail,
            allowRequest = false
        )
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

    override fun onInterrupt() {
        // Required override
    }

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
