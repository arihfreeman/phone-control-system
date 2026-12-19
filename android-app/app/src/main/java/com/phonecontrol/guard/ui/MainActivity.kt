package com.phonecontrol.guard.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import com.phonecontrol.guard.admin.ControlDeviceAdminReceiver
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.core.PermissionMonitor
import com.phonecontrol.guard.service.ControlForegroundService
import com.phonecontrol.guard.service.FilterVpnService
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Plain Setup Wizard & Minimal Monochrome Status Screen.
 * No password reset or admin login ever appears on the phone.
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
        if (app.prefs.isPaired) {
            ControlForegroundService.start(this)
            if (ControlDeviceAdminReceiver.applyHardenedPoliciesIfDeviceOwner(this)) {
                startLocalVpnIfPrepared()
            }
        }

        setContent {
            SetupAndStatusScreen(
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
                onStartVpn = { requestAndStartVpn() },
                onIgnoreBattery = {
                    startActivity(
                        Intent(
                            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:$packageName")
                        )
                    )
                },
                onCopyAdbCommand = {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(
                        ClipData.newPlainText("ADB", ControlDeviceAdminReceiver.ADB_SET_DEVICE_OWNER_CMD)
                    )
                },
                onApplyDeviceOwner = {
                    ControlDeviceAdminReceiver.applyHardenedPoliciesIfDeviceOwner(this)
                }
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

    private fun startLocalVpnIfPrepared() {
        if (VpnService.prepare(this) == null) {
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

@Composable
private fun SetupAndStatusScreen(
    onOpenAccessibility: () -> Unit,
    onOpenUsageAccess: () -> Unit,
    onOpenOverlay: () -> Unit,
    onStartVpn: () -> Unit,
    onIgnoreBattery: () -> Unit,
    onCopyAdbCommand: () -> Unit,
    onApplyDeviceOwner: () -> Boolean
) {
    val app = PhoneControlApp.instance
    val scope = rememberCoroutineScope()

    var darkMode by remember { mutableStateOf(app.prefs.darkMode) }
    var isPaired by remember { mutableStateOf(app.prefs.isPaired) }
    var authModeSignIn by remember { mutableStateOf(false) }
    var fullName by remember { mutableStateOf("") }
    var phoneNumber by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var functionsUrl by remember { mutableStateOf(app.prefs.functionsBaseUrl) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var authBusy by remember { mutableStateOf(false) }

    var health by remember { mutableStateOf(PermissionMonitor.captureSnapshot(app)) }

    // Refresh permission status every 2 seconds while screen is visible
    LaunchedEffect(Unit) {
        while (true) {
            health = PermissionMonitor.captureSnapshot(app)
            delay(2000L)
        }
    }

    val p = MonoTheme.palette(darkMode)
    val allCoreReady = isPaired && health.accessibility && health.usageAccess && health.overlay && health.vpn

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(p.bg)
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(24.dp)
    ) {
        // Header
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Phone Control",
                color = p.text,
                fontSize = 22.sp,
                fontWeight = FontWeight.SemiBold
            )
            Text(
                text = if (darkMode) "Light" else "Dark",
                color = p.textMuted,
                fontSize = 15.sp,
                modifier = Modifier.clickable {
                    darkMode = !darkMode
                    app.prefs.darkMode = darkMode
                }
            )
        }

        if (!statusMsg.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.border)
                    .background(p.surface)
                    .padding(14.dp)
            ) {
                Text(text = statusMsg!!, color = p.text, fontSize = 14.sp)
            }
        }

        // Step 1: Create Account or Sign In once (stays permanently signed in on the phone)
        if (!isPaired) {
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
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (authModeSignIn) "STEP 1 — SIGN IN" else "STEP 1 — CREATE ACCOUNT",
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
                            statusMsg = null
                        }
                    )
                }

                Text(
                    text = if (authModeSignIn) {
                        "Sign in once with your email and password. This phone will stay signed in."
                    } else {
                        "Create your account once so this phone stays signed in and appears under your name on the Admin dashboard."
                    },
                    color = p.textMuted,
                    fontSize = 14.sp,
                    lineHeight = 20.sp
                )

                if (!authModeSignIn) {
                    MonoInputField(label = "Full Name", value = fullName, onValueChange = { fullName = it }, palette = p)
                    MonoInputField(label = "Phone Number", value = phoneNumber, onValueChange = { phoneNumber = it }, palette = p)
                }

                MonoInputField(label = "Email", value = email, onValueChange = { email = it }, palette = p)
                MonoInputField(
                    label = "Password (min 8 characters)",
                    value = password,
                    onValueChange = { password = it },
                    palette = p,
                    isPassword = true
                )

                val formValid = if (authModeSignIn) {
                    email.contains("@") && password.length >= 6
                } else {
                    fullName.trim().isNotEmpty() &&
                        phoneNumber.trim().length >= 5 &&
                        email.contains("@") &&
                        password.length >= 8
                }

                MonoButton(
                    label = if (authBusy) {
                        "Please wait..."
                    } else if (authModeSignIn) {
                        "Sign In"
                    } else {
                        "Create Account"
                    },
                    primary = true,
                    enabled = !authBusy && formValid,
                    palette = p
                ) {
                    authBusy = true
                    statusMsg = null
                    scope.launch {
                        val sync = FirebaseSyncManager(app, app.db.dao(), app.prefs, app.serverTime, scope)
                        val result = if (authModeSignIn) {
                            sync.signInExistingAccount(email, password)
                        } else {
                            sync.registerAccount(fullName, phoneNumber, email, password, functionsUrl)
                        }
                        authBusy = false
                        if (result.isSuccess) {
                            isPaired = true
                            ControlForegroundService.start(app, syncNow = true)
                            statusMsg = "Signed in permanently. Complete permissions below."
                        } else {
                            statusMsg = result.exceptionOrNull()?.message ?: "Authentication failed."
                        }
                    }
                }
            }
        } else {
            // Permanently Signed-In Summary (no Sign Out button on phone)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, p.border)
                    .background(p.surface)
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = if (allCoreReady) "PROTECTION ACTIVE" else "SETUP INCOMPLETE",
                    color = p.textMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.sp
                )
                Text(
                    text = app.prefs.ownerName.ifBlank { app.prefs.deviceName },
                    color = p.text,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Medium
                )
                if (app.prefs.ownerEmail.isNotBlank() || app.prefs.ownerPhone.isNotBlank()) {
                    Text(
                        text = listOf(app.prefs.ownerPhone, app.prefs.ownerEmail)
                            .filter { it.isNotBlank() }
                            .joinToString(" · "),
                        color = p.textMuted,
                        fontSize = 13.sp
                    )
                }
                Text(
                    text = if (allCoreReady) {
                        "Signed in permanently. All core protections are active offline."
                    } else {
                        "Enable all required permissions below to finish setup."
                    },
                    color = p.textMuted,
                    fontSize = 14.sp
                )
                Spacer(modifier = Modifier.height(6.dp))
                MonoButton(label = "Sync Now", primary = false, enabled = true, palette = p) {
                    ControlForegroundService.start(app, syncNow = true)
                    statusMsg = "Sync requested."
                }
            }
        }

        // Permissions Setup Checklist
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = "REQUIRED PERMISSIONS",
                color = p.textMuted,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = 1.sp
            )

            WizardRow(
                title = "Accessibility Service",
                subtitle = "Blocks restricted apps, settings tampering, and search words",
                enabled = health.accessibility,
                palette = p,
                onClick = onOpenAccessibility
            )

            WizardRow(
                title = "Usage Access",
                subtitle = "Tracks daily app time and locks at zero",
                enabled = health.usageAccess,
                palette = p,
                onClick = onOpenUsageAccess
            )

            WizardRow(
                title = "Display Over Apps",
                subtitle = "Shows blocked screen over locked apps",
                enabled = health.overlay,
                palette = p,
                onClick = onOpenOverlay
            )

            WizardRow(
                title = "Local VPN Web Filter",
                subtitle = "Blocks chosen websites, adult sites, and custom words",
                enabled = health.vpn,
                palette = p,
                onClick = onStartVpn
            )

            WizardRow(
                title = "Unrestricted Battery",
                subtitle = "Keeps 5-minute check-ins running in background",
                enabled = health.batteryOptimizedIgnored,
                palette = p,
                onClick = onIgnoreBattery
            )
        }

        // Optional Device Owner Lockdown (ADB)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, p.border)
                .background(p.surface)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "OPTIONAL — DEVICE OWNER LOCK (ADB)",
                color = p.textMuted,
                fontSize = 12.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = 1.sp
            )
            Text(
                text = if (health.deviceOwner) {
                    "Active. Uninstall, Safe Mode, Factory Reset, Private DNS, and Date & Time are locked at OS level."
                } else {
                    "Not enabled. To truly lock uninstall, Safe Mode, and factory reset, remove all accounts on the phone and run this ADB command from a computer:"
                },
                color = p.text,
                fontSize = 14.sp,
                lineHeight = 20.sp
            )

            if (!health.deviceOwner) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(p.bg)
                        .border(1.dp, p.border)
                        .padding(12.dp)
                ) {
                    Text(
                        text = ControlDeviceAdminReceiver.ADB_SET_DEVICE_OWNER_CMD,
                        color = p.text,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
                MonoButton(label = "Copy ADB Command", primary = false, enabled = true, palette = p) {
                    onCopyAdbCommand()
                    statusMsg = "ADB command copied."
                }
            } else {
                MonoButton(label = "Re-Apply Device Owner Policies", primary = false, enabled = true, palette = p) {
                    val ok = onApplyDeviceOwner()
                    statusMsg = if (ok) "Device Owner policies enforced." else "Not Device Owner."
                }
            }
        }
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
    subtitle: String,
    enabled: Boolean,
    palette: MonoPalette,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, palette.border)
            .background(palette.surface)
            .clickable(onClick = onClick)
            .padding(16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(end = 12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(text = title, color = palette.text, fontSize = 16.sp, fontWeight = FontWeight.Medium)
            Text(text = subtitle, color = palette.textMuted, fontSize = 13.sp)
        }
        Text(
            text = if (enabled) "ON" else "ENABLE",
            color = if (enabled) palette.textMuted else palette.text,
            fontSize = 13.sp,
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
            .padding(vertical = 14.dp, horizontal = 16.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = if (enabled) fg else palette.textMuted,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium
        )
    }
}
