package com.phonecontrol.guard.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.service.ControlForegroundService
import com.phonecontrol.guard.service.FilterVpnService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Auto-starts Foreground Service & Local VPN Filter on device reboot,
 * and logs clock tampering if Date & Time is altered.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return

        when (action) {
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                ControlForegroundService.start(context, syncNow = true)

                // Re-start Local VPN if permission was previously granted
                if (VpnService.prepare(context) == null) {
                    val vpnIntent = Intent(context, FilterVpnService::class.java)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        context.startForegroundService(vpnIntent)
                    } else {
                        context.startService(vpnIntent)
                    }
                }
            }

            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED -> {
                val app = PhoneControlApp.instance
                if (app.prefs.isPaired && app.serverTime.isLocalClockTampered()) {
                    val pending = goAsync()
                    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
                    scope.launch {
                        try {
                            val sync = FirebaseSyncManager(
                                context,
                                app.db.dao(),
                                app.prefs,
                                app.serverTime,
                                scope
                            )
                            sync.recordTamperEvent(
                                type = "clock_tamper",
                                detail = "Device time or timezone was modified manually",
                                severity = "critical"
                            )
                        } finally {
                            pending.finish()
                        }
                    }
                }
            }
        }
    }
}
