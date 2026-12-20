package com.phonecontrol.guard.service

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Handles silent FCM data-only messages:
 * - DEVICE_PAIRED: Marks paired immediately and triggers full app + group sync.
 * - SILENT_HEALTH_CHECK: Responds silently with a fresh ping.
 * - RULES_UPDATED / GRANT_APPROVED: Refreshes server time & rules right away.
 */
class ControlMessagingService : FirebaseMessagingService() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val app = PhoneControlApp.instance
        app.prefs.fcmToken = token
        val sync = FirebaseSyncManager(this, app.db.dao(), app.prefs, app.serverTime, scope)
        scope.launch {
            sync.updateFcmToken(token)
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        val type = data["type"] ?: return
        val serverTimeMs = data["serverTimeMs"]?.toLongOrNull()
        val app = PhoneControlApp.instance

        if (serverTimeMs != null && serverTimeMs > 0L) {
            app.serverTime.recordServerTime(serverTimeMs)
        }

        when (type) {
            "DEVICE_PAIRED" -> {
                app.prefs.isPaired = true
                app.prefs.pairingCode = null
                ControlForegroundService.start(this, syncNow = true)
            }
            "SILENT_HEALTH_CHECK" -> {
                val sync = FirebaseSyncManager(this, app.db.dao(), app.prefs, app.serverTime, scope)
                scope.launch {
                    sync.sendHealthPing()
                }
            }
            "RULES_UPDATED", "GRANT_APPROVED" -> {
                ControlForegroundService.start(this, syncNow = true)
            }
        }
    }
}
