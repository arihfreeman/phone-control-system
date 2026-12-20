package com.phonecontrol.guard.ui

import android.content.Intent
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.core.PermissionMonitor
import com.phonecontrol.guard.data.AppGroupEntity
import com.phonecontrol.guard.data.AppPolicyEntity
import com.phonecontrol.guard.service.ControlForegroundService
import com.phonecontrol.guard.service.FilterVpnService
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Super Minimalist Monochrome Dark-Mode Android App (zero animations):
 * 1. Name + Password signup/sign-in -> real 6-digit pairing code (clears immediately when paired).
 * 2. Safe setup: no apps blocked until account + Accessibility + Usage Access + paired.
 * 3. 1-Click App Groups (auto-groups Social/Video/Games/Browsers/Other + custom groups).
 * 4. Self-Lock any user-installed app with 15m/30m/1h/2h/Custom timer (cannot unlock early on phone).
 */
class MainActivity : ComponentActivity() {

    private val vpnPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK) {
                startLocalVpn()
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val app = PhoneControlApp.instance
        if (app.prefs.isSignedIn) {
            ControlForegroundService.start(this)
        }

        setContent {
            PhoneControlRootScreen(
                onOpenAccessibility = {
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                },
                onOpenUsageAccess = {
                    startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                },
                onOpenOverlay = {
                    startActivity(
                        Intent(
                            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                            Uri.parse("package:$packageName")
                        )
                    )
                },
                onStartVpn = { requestAndStartVpn() }
            )
        }
    }

    private fun requestAndStartVpn() {
        val prepareIntent = VpnService.prepare(this)
        if (prepareIntent != null) {
            vpnPermissionLauncher.launch(prepareIntent)
        } else {
            startLocalVpn()
        }
    }

    private fun startLocalVpn() {
        val intent = Intent(this, FilterVpnService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }
}

private enum class HomeTab { GROUPS, APPS, SETUP }

@Composable
private fun PhoneControlRootScreen(
    onOpenAccessibility: () -> Unit,
    onOpenUsageAccess: () -> Unit,
    onOpenOverlay: () -> Unit,
    onStartVpn: () -> Unit
) {
    val app = PhoneControlApp.instance
    val scope = rememberCoroutineScope()
    val sync = remember {
        FirebaseSyncManager(app, app.db.dao(), app.prefs, app.serverTime, scope)
    }
    val p = MonoTheme.Dark

    var isSignedIn by remember { mutableStateOf(app.prefs.isSignedIn) }
    var isPaired by remember { mutableStateOf(app.prefs.isPaired) }
    var pairingCode by remember { mutableStateOf(app.prefs.pairingCode) }

    var authModeSignIn by remember { mutableStateOf(false) }
    var nameInput by remember { mutableStateOf("") }
    var passwordInput by remember { mutableStateOf("") }
    var authBusy by remember { mutableStateOf(false) }

    var errorBanner by remember { mutableStateOf<String?>(null) }
    var infoBanner by remember { mutableStateOf<String?>(null) }

    var health by remember { mutableStateOf(PermissionMonitor.captureSnapshot(app)) }
    var activeTab by remember { mutableStateOf(HomeTab.GROUPS) }

    var userApps by remember { mutableStateOf<List<AppPolicyEntity>>(emptyList()) }
    var groups by remember { mutableStateOf<List<AppGroupEntity>>(emptyList()) }
    var nowMs by remember { mutableStateOf(app.serverTime.trustedNowMs()) }

    // Timer picker state (shared for Self-Lock app OR Lock Group)
    var lockTargetApp by remember { mutableStateOf<AppPolicyEntity?>(null) }
    var lockTargetGroup by remember { mutableStateOf<AppGroupEntity?>(null) }
    var selectedMins by remember { mutableIntStateOf(30) }
    var customMinsInput by remember { mutableStateOf("") }

    // Custom Group creator / editor state
    var showGroupEditor by remember { mutableStateOf(false) }
    var editingGroupId by remember { mutableStateOf<String?>(null) }
    var groupNameInput by remember { mutableStateOf("") }
    var selectedGroupPkgs by remember { mutableStateOf<Set<String>>(emptySet()) }

    // Keep live state synced from PrefsStore + Room DB every 2 seconds (removes "Phone not paired" immediately!)
    LaunchedEffect(isSignedIn) {
        if (isSignedIn) {
            sync.startRealtimeListeners()
            sync.syncInstalledApps()
        }
        while (true) {
            health = PermissionMonitor.captureSnapshot(app)
            isSignedIn = app.prefs.isSignedIn
            isPaired = app.prefs.isPaired
            pairingCode = app.prefs.pairingCode
            nowMs = app.serverTime.trustedNowMs()
            if (isSignedIn) {
                userApps = app.db.dao().getAllPolicies().filter { !it.isSystemApp && !it.isAlwaysAllowedSystem }
                groups = app.db.dao().getAllGroups()
            }
            delay(2000L)
        }
    }

    val blockingReady = isSignedIn && isPaired && health.accessibility && health.usageAccess

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .verticalScroll(rememberScrollState())
            .padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp)
    ) {
        // Minimal Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Phone Control",
                color = p.text,
                fontSize = 20.sp,
                fontWeight = FontWeight.SemiBold
            )
            if (isSignedIn) {
                Text(
                    text = if (blockingReady) "ACTIVE" else if (!isPaired) "NOT PAIRED" else "SETUP",
                    color = p.textMuted,
                    fontSize = 12.sp,
                    fontFamily = FontFamily.Monospace
                )
            }
        }

        if (!errorBanner.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.text)
                    .background(p.surface)
                    .padding(14.dp)
            ) {
                Text(text = errorBanner!!, color = p.text, fontSize = 14.sp)
            }
        }

        if (!infoBanner.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.border)
                    .background(p.surface)
                    .padding(14.dp)
            ) {
                Text(text = infoBanner!!, color = p.textMuted, fontSize = 14.sp)
            }
        }

        // STEP 1: Name + Password Account Setup
        if (!isSignedIn) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.border)
                    .background(p.surface)
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = if (authModeSignIn) "SIGN IN" else "CREATE ACCOUNT",
                        color = p.textMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = if (authModeSignIn) "Create Account" else "Sign In",
                        color = p.text,
                        fontSize = 13.sp,
                        modifier = Modifier.clickable {
                            authModeSignIn = !authModeSignIn
                            errorBanner = null
                        }
                    )
                }

                Text(
                    text = "No apps are blocked until you sign in, grant Accessibility & Usage Access, and pair with the web dashboard.",
                    color = p.textMuted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp
                )

                MonoInputField(label = "Name", value = nameInput, onValueChange = { nameInput = it }, palette = p)
                MonoInputField(
                    label = "Password (min 6 chars)",
                    value = passwordInput,
                    onValueChange = { passwordInput = it },
                    palette = p,
                    isPassword = true
                )

                MonoButton(
                    label = if (authBusy) "Please wait..." else if (authModeSignIn) "Sign In" else "Create Account",
                    primary = true,
                    enabled = !authBusy && nameInput.trim().isNotEmpty() && passwordInput.length >= 6,
                    palette = p
                ) {
                    authBusy = true
                    errorBanner = null
                    infoBanner = null
                    scope.launch {
                        val res = if (authModeSignIn) {
                            sync.signInExistingAccount(nameInput, passwordInput)
                        } else {
                            sync.registerAccount(nameInput, passwordInput)
                        }
                        authBusy = false
                        if (res.isSuccess) {
                            val data = res.getOrThrow()
                            isSignedIn = true
                            isPaired = data.paired
                            pairingCode = data.pairingCode
                            ControlForegroundService.start(app, syncNow = true)
                            infoBanner = if (data.paired) {
                                "Signed in and paired."
                            } else {
                                "Account ready. Enter the 6-digit code below on the web dashboard."
                            }
                        } else {
                            errorBanner = res.exceptionOrNull()?.message ?: "Sign in failed."
                        }
                    }
                }
            }
        } else {
            // Live Pairing Card — automatically disappears the instant web dashboard pairs this phone!
            if (!isPaired) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, p.text)
                        .background(p.surface)
                        .padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = "PAIR WITH WEB DASHBOARD",
                        color = p.textMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = "Enter this 6-digit code on your iPhone Web Dashboard. Blocking stays off until paired.",
                        color = p.textMuted,
                        fontSize = 13.sp
                    )
                    Text(
                        text = pairingCode ?: "------",
                        color = p.text,
                        fontSize = 34.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 8.sp
                    )
                    MonoButton(
                        label = "Refresh Pairing Code",
                        primary = false,
                        enabled = !authBusy,
                        palette = p
                    ) {
                        authBusy = true
                        errorBanner = null
                        scope.launch {
                            val res = sync.requestPairingCode()
                            authBusy = false
                            if (res.isSuccess) {
                                val data = res.getOrThrow()
                                isPaired = data.paired
                                pairingCode = data.pairingCode
                                infoBanner = if (data.paired) "Phone paired." else "New pairing code generated."
                            } else {
                                errorBanner = res.exceptionOrNull()?.message ?: "Failed to refresh pairing code."
                            }
                        }
                    }
                }
            }

            // Permissions Notice when Accessibility or Usage Access is missing
            if (!health.accessibility || !health.usageAccess) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, p.border)
                        .background(p.surface)
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = "REQUIRED PERMISSIONS",
                        color = p.textMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.sp
                    )
                    WizardRow("Accessibility Service", health.accessibility, p, onOpenAccessibility)
                    WizardRow("Usage Access", health.usageAccess, p, onOpenUsageAccess)
                }
            }

            // Simple 3-Tab Switcher: Groups | Apps | Setup
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.border),
                horizontalArrangement = Arrangement.SpaceEvenly
            ) {
                listOf(
                    HomeTab.GROUPS to "Groups",
                    HomeTab.APPS to "Apps",
                    HomeTab.SETUP to "Setup"
                ).forEach { (tab, label) ->
                    val selected = activeTab == tab
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .background(if (selected) p.buttonBg else p.bg)
                            .clickable { activeTab = tab }
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = label,
                            color = if (selected) p.buttonText else p.textMuted,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }

            // Inline Timer Picker for Self-Lock App OR 1-Click Lock Group
            if (lockTargetApp != null || lockTargetGroup != null) {
                val targetTitle = lockTargetGroup?.let { "Lock Group: ${it.name}" }
                    ?: "Self-Lock: ${lockTargetApp!!.appName}"

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, p.text)
                        .background(p.surface)
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp)
                ) {
                    Text(text = targetTitle, color = p.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    Text(
                        text = "Locks immediately. You cannot unlock early on this phone — only the timer ending or the web dashboard can unlock early.",
                        color = p.textMuted,
                        fontSize = 13.sp
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf(15 to "15m", 30 to "30m", 60 to "1h", 120 to "2h").forEach { (mins, label) ->
                            val isSel = customMinsInput.isBlank() && selectedMins == mins
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .border(1.dp, if (isSel) p.text else p.border)
                                    .background(if (isSel) p.buttonBg else p.bg)
                                    .clickable {
                                        selectedMins = mins
                                        customMinsInput = ""
                                    }
                                    .padding(vertical = 11.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = label,
                                    color = if (isSel) p.buttonText else p.text,
                                    fontSize = 13.sp
                                )
                            }
                        }
                    }

                    MonoInputField(
                        label = "Or custom minutes",
                        value = customMinsInput,
                        onValueChange = { customMinsInput = it.filter(Char::isDigit) },
                        palette = p
                    )

                    val finalMins = customMinsInput.toIntOrNull() ?: selectedMins
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        MonoButton(
                            label = "Lock Now (${finalMins}m)",
                            primary = true,
                            enabled = finalMins > 0,
                            palette = p,
                            modifier = Modifier.weight(1f)
                        ) {
                            errorBanner = null
                            val appTarget = lockTargetApp
                            val grpTarget = lockTargetGroup
                            lockTargetApp = null
                            lockTargetGroup = null
                            customMinsInput = ""
                            scope.launch {
                                val res = if (grpTarget != null) {
                                    sync.lockGroup(grpTarget.groupId, finalMins)
                                } else {
                                    sync.selfLockApp(appTarget!!.packageName, finalMins)
                                }
                                if (res.isSuccess) {
                                    infoBanner = "Locked for ${finalMins}m."
                                } else {
                                    errorBanner = res.exceptionOrNull()?.message ?: "Lock failed."
                                }
                            }
                        }
                        MonoButton(
                            label = "Cancel",
                            primary = false,
                            enabled = true,
                            palette = p,
                            modifier = Modifier.weight(1f)
                        ) {
                            lockTargetApp = null
                            lockTargetGroup = null
                            customMinsInput = ""
                        }
                    }
                }
            }

            // TAB 1: 1-CLICK APP GROUPS
            if (activeTab == HomeTab.GROUPS) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "APP GROUPS (${groups.size})",
                        color = p.textMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = if (showGroupEditor) "Close" else "+ New Group",
                        color = p.text,
                        fontSize = 13.sp,
                        modifier = Modifier.clickable {
                            showGroupEditor = !showGroupEditor
                            editingGroupId = null
                            groupNameInput = ""
                            selectedGroupPkgs = emptySet()
                        }
                    )
                }

                // Custom Group Builder / Editor
                if (showGroupEditor) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, p.border)
                            .background(p.surface)
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text(
                            text = if (editingGroupId == null) "NEW CUSTOM GROUP" else "EDIT GROUP",
                            color = p.textMuted,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        MonoInputField(
                            label = "Group Name (e.g. Distractions, Focus Mode)",
                            value = groupNameInput,
                            onValueChange = { groupNameInput = it },
                            palette = p
                        )
                        Text(text = "Tap apps to include (${selectedGroupPkgs.size}):", color = p.textMuted, fontSize = 12.sp)
                        userApps.forEach { appEntity ->
                            val picked = appEntity.packageName in selectedGroupPkgs
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .border(1.dp, if (picked) p.text else p.border)
                                    .background(if (picked) p.buttonBg else p.bg)
                                    .clickable {
                                        selectedGroupPkgs = if (picked) {
                                            selectedGroupPkgs - appEntity.packageName
                                        } else {
                                            selectedGroupPkgs + appEntity.packageName
                                        }
                                    }
                                    .padding(12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = appEntity.appName,
                                    color = if (picked) p.buttonText else p.text,
                                    fontSize = 14.sp
                                )
                                Text(
                                    text = if (picked) "ADDED" else "ADD",
                                    color = if (picked) p.buttonText else p.textMuted,
                                    fontSize = 12.sp
                                )
                            }
                        }

                        MonoButton(
                            label = "Save Group",
                            primary = true,
                            enabled = groupNameInput.trim().isNotEmpty() && selectedGroupPkgs.isNotEmpty(),
                            palette = p
                        ) {
                            scope.launch {
                                val res = sync.saveCustomGroup(
                                    existingGroupId = editingGroupId,
                                    name = groupNameInput,
                                    packages = selectedGroupPkgs.toList()
                                )
                                if (res.isSuccess) {
                                    showGroupEditor = false
                                    editingGroupId = null
                                    groupNameInput = ""
                                    selectedGroupPkgs = emptySet()
                                    infoBanner = "Group saved."
                                } else {
                                    errorBanner = res.exceptionOrNull()?.message ?: "Could not save group."
                                }
                            }
                        }
                    }
                }

                if (groups.isEmpty()) {
                    Text(
                        text = "No user-installed apps detected yet.",
                        color = p.textMuted,
                        fontSize = 14.sp
                    )
                } else {
                    groups.forEach { grp ->
                        val isLocked = grp.lockedUntilMs > nowMs
                        val pkgCount = grp.packageList().size
                        val leftLabel = if (isLocked) formatRemaining(grp.lockedUntilMs, nowMs) else ""

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .border(1.dp, if (isLocked) p.text else p.border)
                                .background(p.surface)
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = grp.name,
                                        color = p.text,
                                        fontSize = 16.sp,
                                        fontWeight = FontWeight.Medium
                                    )
                                    Text(
                                        text = if (isLocked) {
                                            "$pkgCount apps · Locked ($leftLabel)"
                                        } else {
                                            "$pkgCount apps · ${if (grp.isAutoGroup) "Auto" else "Custom"}"
                                        },
                                        color = p.textMuted,
                                        fontSize = 13.sp
                                    )
                                }

                                // Single "Lock Group" button next to each group
                                Box(
                                    modifier = Modifier
                                        .border(1.dp, p.text)
                                        .background(if (isLocked) p.bg else p.buttonBg)
                                        .clickable(enabled = !isLocked && blockingReady) {
                                            lockTargetApp = null
                                            lockTargetGroup = grp
                                            selectedMins = 30
                                            customMinsInput = ""
                                        }
                                        .padding(horizontal = 14.dp, vertical = 9.dp)
                                ) {
                                    Text(
                                        text = if (isLocked) "Locked" else "Lock Group",
                                        color = if (isLocked) p.textMuted else p.buttonText,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.Medium
                                    )
                                }
                            }

                            if (!grp.isAutoGroup && !isLocked) {
                                Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                                    Text(
                                        text = "Edit",
                                        color = p.textMuted,
                                        fontSize = 13.sp,
                                        modifier = Modifier.clickable {
                                            editingGroupId = grp.groupId
                                            groupNameInput = grp.name
                                            selectedGroupPkgs = grp.packageList().toSet()
                                            showGroupEditor = true
                                        }
                                    )
                                    Text(
                                        text = "Delete",
                                        color = p.textMuted,
                                        fontSize = 13.sp,
                                        modifier = Modifier.clickable {
                                            scope.launch {
                                                val res = sync.deleteCustomGroup(grp.groupId)
                                                if (res.isFailure) {
                                                    errorBanner = res.exceptionOrNull()?.message
                                                }
                                            }
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // TAB 2: INDIVIDUAL APPS (SELF-LOCK)
            if (activeTab == HomeTab.APPS) {
                Text(
                    text = "USER APPS (${userApps.size})",
                    color = p.textMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.sp
                )
                Text(
                    text = "System apps, Settings, Keyboards, Phone, and Messages stay hidden and always allowed.",
                    color = p.textMuted,
                    fontSize = 12.sp
                )

                userApps.forEach { item ->
                    val isSelfLocked = item.selfLockUntilMs > nowMs
                    val isAdminLocked = item.blocked || item.timeoutUntilMs > nowMs
                    val statusText = when {
                        isSelfLocked -> "Self-Locked · ${formatRemaining(item.selfLockUntilMs, nowMs)}"
                        item.blocked -> "Blocked by admin"
                        item.timeoutUntilMs > nowMs -> "Timed out · ${formatRemaining(item.timeoutUntilMs, nowMs)}"
                        else -> item.category
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, if (isSelfLocked || isAdminLocked) p.text else p.border)
                            .background(p.surface)
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                            Text(text = item.appName, color = p.text, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                            Text(text = statusText, color = p.textMuted, fontSize = 12.sp)
                        }
                        Box(
                            modifier = Modifier
                                .border(1.dp, p.border)
                                .background(if (isSelfLocked) p.bg else p.buttonBg)
                                .clickable(enabled = !isSelfLocked && blockingReady) {
                                    lockTargetGroup = null
                                    lockTargetApp = item
                                    selectedMins = 30
                                    customMinsInput = ""
                                }
                                .padding(horizontal = 12.dp, vertical = 8.dp)
                        ) {
                            Text(
                                text = if (isSelfLocked) "Locked" else "Self-Lock",
                                color = if (isSelfLocked) p.textMuted else p.buttonText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium
                            )
                        }
                    }
                }
            }

            // TAB 3: SETUP & PERMISSIONS
            if (activeTab == HomeTab.SETUP) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        text = "ACCOUNT & PERMISSIONS",
                        color = p.textMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.sp
                    )
                    Text(
                        text = "${app.prefs.ownerName} · ${if (isPaired) "Paired" else "Not Paired"}",
                        color = p.text,
                        fontSize = 15.sp
                    )
                    WizardRow("Accessibility Service", health.accessibility, p, onOpenAccessibility)
                    WizardRow("Usage Access", health.usageAccess, p, onOpenUsageAccess)
                    WizardRow("Display Over Apps", health.overlay, p, onOpenOverlay)
                    WizardRow("Local VPN Web Filter", health.vpn, p, onStartVpn)
                    Spacer(modifier = Modifier.height(6.dp))
                    MonoButton(label = "Sync Apps Now", primary = false, enabled = true, palette = p) {
                        scope.launch {
                            sync.syncInstalledApps()
                            sync.sendHealthPing()
                            infoBanner = "Apps and status synced."
                        }
                    }
                }
            }
        }
    }
}

private fun formatRemaining(untilMs: Long, nowMs: Long): String {
    val diffMins = ((untilMs - nowMs) / 60_000L).coerceAtLeast(0L) + 1L
    val h = diffMins / 60
    val m = diffMins % 60
    return when {
        h > 0 && m > 0 -> "${h}h ${m}m left"
        h > 0 -> "${h}h left"
        else -> "${m}m left"
    }
}

@Composable
private fun MonoInputField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    palette: MonoPalette,
    isPassword: Boolean = false
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(text = label, color = palette.textMuted, fontSize = 13.sp)
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            visualTransformation = if (isPassword) PasswordVisualTransformation() else VisualTransformation.None,
            textStyle = TextStyle(color = palette.text, fontSize = 15.sp),
            cursorBrush = SolidColor(palette.text),
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.bg)
                .border(1.dp, palette.border)
                .padding(12.dp)
        )
    }
}

@Composable
private fun WizardRow(
    title: String,
    enabled: Boolean,
    palette: MonoPalette,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, palette.border)
            .background(palette.bg)
            .clickable(onClick = onClick)
            .padding(14.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(text = title, color = palette.text, fontSize = 15.sp)
        Text(
            text = if (enabled) "ON" else "ENABLE",
            color = if (enabled) palette.textMuted else palette.text,
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold
        )
    }
}

@Composable
fun MonoButton(
    label: String,
    primary: Boolean,
    enabled: Boolean,
    palette: MonoPalette,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    val bg = if (primary) palette.buttonBg else palette.bg
    val fg = if (primary) palette.buttonText else palette.text
    Box(
        modifier = modifier
            .fillMaxWidth()
            .border(1.dp, if (primary) palette.buttonBg else palette.border)
            .background(if (enabled) bg else palette.surface)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = 13.dp, horizontal = 14.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = if (enabled) fg else palette.textMuted,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium
        )
    }
}
