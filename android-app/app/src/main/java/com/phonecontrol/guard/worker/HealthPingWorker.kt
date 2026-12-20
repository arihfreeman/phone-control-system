package com.phonecontrol.guard.worker

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.service.ControlForegroundService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class HealthPingWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val app = PhoneControlApp.instance
        if (!app.prefs.isSignedIn) return Result.success()

        // Ensure foreground service is running
        try {
            ControlForegroundService.start(applicationContext)
        } catch (_: Exception) {
        }

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val sync = FirebaseSyncManager(applicationContext, app.db.dao(), app.prefs, app.serverTime, scope)
        sync.sendHealthPing()
        return Result.success()
    }
}
