package com.phonecontrol.guard.ui

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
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
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import kotlinx.coroutines.launch

/**
 * Full-screen ultra-minimal monochrome Blocked Screen.
 * Shows plain text + 1 button ("Ask for Time") to request 5/15/30/60 minutes or a Day Pass + short note.
 * Enforces 1 request per app every 10 minutes to stop spam.
 */
class BlockedActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Pressing Back returns to Home screen instead of the blocked app
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                goHome()
            }
        })

        renderFromIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        renderFromIntent(intent)
    }

    private fun renderFromIntent(intent: Intent) {
        val pkg = intent.getStringExtra(EXTRA_PACKAGE) ?: ""
        val reasonTitle = intent.getStringExtra(EXTRA_REASON_TITLE) ?: "Blocked"
        val reasonDetail = intent.getStringExtra(EXTRA_REASON_DETAIL) ?: "This app is locked by admin."
        val allowRequest = intent.getBooleanExtra(EXTRA_ALLOW_REQUEST, true)

        val appName = resolveAppName(pkg)

        setContent {
            BlockedScreen(
                packageName = pkg,
                appName = appName,
                reasonTitle = reasonTitle,
                reasonDetail = reasonDetail,
                allowRequest = allowRequest,
                onGoHome = { goHome() }
            )
        }
    }

    private fun resolveAppName(pkg: String): String {
        if (pkg.isBlank()) return "App"
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            pkg
        }
    }

    private fun goHome() {
        val home = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        startActivity(home)
        finish()
    }

    companion object {
        const val EXTRA_PACKAGE = "extra_package"
        const val EXTRA_REASON_TITLE = "extra_reason_title"
        const val EXTRA_REASON_DETAIL = "extra_reason_detail"
        const val EXTRA_ALLOW_REQUEST = "extra_allow_request"
    }
}

@Composable
private fun BlockedScreen(
    packageName: String,
    appName: String,
    reasonTitle: String,
    reasonDetail: String,
    allowRequest: Boolean,
    onGoHome: () -> Unit
) {
    val app = PhoneControlApp.instance
    val palette = MonoTheme.palette(app.prefs.darkMode)
    val scope = rememberCoroutineScope()
    val sync = remember {
        FirebaseSyncManager(app, app.db.dao(), app.prefs, app.serverTime, scope)
    }

    var showRequestForm by remember { mutableStateOf(false) }
    var selectedOption by remember { mutableIntStateOf(15) } // 5, 15, 30, 60, or 0 for Day Pass
    var note by remember { mutableStateOf("") }
    var submitting by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf<String?>(null) }
    var cooldownSec by remember { mutableStateOf(0L) }

    LaunchedEffect(packageName) {
        if (packageName.isNotBlank()) {
            cooldownSec = sync.getRemainingCooldownSeconds(packageName)
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.bg)
            .padding(28.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text(
            text = reasonTitle,
            color = palette.text,
            fontSize = 28.sp,
            fontWeight = FontWeight.SemiBold
        )
        Spacer(modifier = Modifier.height(10.dp))
        Text(
            text = appName,
            color = palette.text,
            fontSize = 18.sp
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = reasonDetail,
            color = palette.textMuted,
            fontSize = 15.sp,
            lineHeight = 22.sp
        )

        Spacer(modifier = Modifier.height(32.dp))

        if (!feedback.isNullOrBlank()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, palette.border)
                    .background(palette.surface)
                    .padding(16.dp)
            ) {
                Text(text = feedback!!, color = palette.text, fontSize = 15.sp)
            }
            Spacer(modifier = Modifier.height(20.dp))
        }

        if (allowRequest && packageName.isNotBlank()) {
            if (!showRequestForm) {
                // Exactly 1 primary button on the blocked screen
                MonoButton(
                    label = if (cooldownSec > 0L) {
                        "Ask Again in ${(cooldownSec / 60) + 1}m"
                    } else {
                        "Ask for Time"
                    },
                    primary = true,
                    enabled = cooldownSec == 0L,
                    palette = palette
                ) {
                    showRequestForm = true
                }
            } else {
                // Plain request picker: 5, 15, 30, 60 min or Day Pass + short note
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, palette.border)
                        .background(palette.surface)
                        .padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Text(
                        text = "Choose time",
                        color = palette.textMuted,
                        fontSize = 13.sp
                    )

                    val options = listOf(
                        5 to "5m",
                        15 to "15m",
                        30 to "30m",
                        60 to "60m",
                        0 to "Day Pass"
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        options.take(4).forEach { (value, label) ->
                            val selected = selectedOption == value
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .border(1.dp, if (selected) palette.text else palette.border)
                                    .background(if (selected) palette.buttonBg else palette.bg)
                                    .clickable { selectedOption = value }
                                    .padding(vertical = 12.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    text = label,
                                    color = if (selected) palette.buttonText else palette.text,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }

                    val dayPassSelected = selectedOption == 0
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, if (dayPassSelected) palette.text else palette.border)
                            .background(if (dayPassSelected) palette.buttonBg else palette.bg)
                            .clickable { selectedOption = 0 }
                            .padding(vertical = 12.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = "Day Pass",
                            color = if (dayPassSelected) palette.buttonText else palette.text,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }

                    Text(
                        text = "Short note (optional)",
                        color = palette.textMuted,
                        fontSize = 13.sp
                    )
                    BasicTextField(
                        value = note,
                        onValueChange = { if (it.length <= 200) note = it },
                        singleLine = true,
                        textStyle = TextStyle(color = palette.text, fontSize = 15.sp),
                        cursorBrush = SolidColor(palette.text),
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(palette.bg)
                            .border(1.dp, palette.border)
                            .padding(12.dp)
                    )

                    MonoButton(
                        label = if (submitting) "Sending..." else "Send Request",
                        primary = true,
                        enabled = !submitting,
                        palette = palette
                    ) {
                        submitting = true
                        feedback = null
                        scope.launch {
                            val reqType = if (selectedOption == 0) "day_pass" else "minutes"
                            val res = sync.submitTimeRequest(
                                packageName = packageName,
                                appName = appName,
                                requestType = reqType,
                                requestedMinutes = selectedOption,
                                note = note
                            )
                            submitting = false
                            if (res.isSuccess) {
                                showRequestForm = false
                                cooldownSec = FirebaseSyncManager.COOLDOWN_MS / 1000L
                                feedback = "Request sent to admin."
                            } else {
                                feedback = res.exceptionOrNull()?.message ?: "Could not send request."
                            }
                        }
                    }
                }
            }
        }

        Spacer(modifier = Modifier.height(24.dp))
        Text(
            text = "Close",
            color = palette.textMuted,
            fontSize = 15.sp,
            modifier = Modifier
                .align(Alignment.CenterHorizontally)
                .clickable(onClick = onGoHome)
                .padding(8.dp)
        )
    }
}
