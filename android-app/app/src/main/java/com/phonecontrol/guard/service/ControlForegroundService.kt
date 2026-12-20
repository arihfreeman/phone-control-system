package com.phonecontrol.guard.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.AlwaysAllowedPackages
import com.phonecontrol.guard.core.BlockDecision
import com.phonecontrol.guard.core.FirebaseSyncManager
import com.phonecontrol.guard.core.PermissionMonitor
import com.phonecontrol.guard.core.RuleEvaluator
import com.phonecontrol.guard.core.UsageTracker
import com.phonecontrol.guard.ui.BlockedActivity
import com.phonecontrol.guard.worker.HealthPingWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

class ControlForegroundService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var syncManager: FirebaseSyncManager
    private lateinit var usageTracker: UsageTracker
    private lateinit var evaluator: RuleEvaluator

    private var watchdogJob: Job? = null
    private var pingJob: Job? = null

    override fun onCreate() {
        super.onCreate()
        val app = PhoneControlApp.instance
        usageTracker = UsageTracker(this, app.serverTime)
        evaluator = RuleEvaluator(this, app.db.dao(), app.prefs, app.serverTime, usageTracker)
        syncManager = FirebaseSyncManager(this, app.db.dao(), app.prefs, app.serverTime, serviceScope)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForegroundNotification()
        scheduleBackupPingWorker()

        if (PhoneControlApp.instance.prefs.isSignedIn) {
            syncManager.startRealtimeListeners()
            startWatchdogLoop()
            startFiveMinuteHealthPingLoop()
        }

        if (intent?.action == ACTION_SYNC_NOW) {
            serviceScope.launch {
                PhoneControlApp.instance.serverTime.syncFromServer()
                syncManager.sendHealthPing()
                syncManager.syncInstalledApps(usageTracker.getTodayUsageMinutesMap())
            }
        }

        return START_STICKY
    }

    private fun startForegroundNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Phone Control Service",
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }
        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Phone Control")
            .setContentText("Active")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setOngoing(true)
            .setSilent(true)
            .build()
        startForeground(NOTIF_ID, notif)
    }

    private fun startWatchdogLoop() {
        if (watchdogJob?.isActive == true) return
        watchdogJob = serviceScope.launch {
            var tickCounter = 0
            while (isActive) {
                delay(1000L)
                tickCounter++

                if (evaluator.isBlockingActive()) {
                    val fgPkg = GuardAccessibilityService.currentForegroundPackage
                    if (!fgPkg.isNullOrBlank() &&
                        !AlwaysAllowedPackages.isSystemAlwaysAllowed(this@ControlForegroundService, fgPkg)
                    ) {
                        usageTracker.tickForegroundSecond(fgPkg)
                        val decision = evaluator.evaluate(fgPkg)
                        if (decision is BlockDecision.Blocked) {
                            val blockIntent = Intent(this@ControlForegroundService, BlockedActivity::class.java).apply {
                                addFlags(
                                    Intent.FLAG_ACTIVITY_NEW_TASK or
                                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                                )
                                putExtra(BlockedActivity.EXTRA_PACKAGE, fgPkg)
                                putExtra(BlockedActivity.EXTRA_REASON_TITLE, decision.reasonTitle)
                                putExtra(BlockedActivity.EXTRA_REASON_DETAIL, decision.reasonDetail)
                                putExtra(BlockedActivity.EXTRA_ALLOW_REQUEST, decision.allowRequest)
                            }
                            startActivity(blockIntent)
                        }
                    }
                }

                // Every 10 seconds: check permissions & clock tamper (only once paired)
                if (tickCounter % 10 == 0 && PhoneControlApp.instance.prefs.isPaired) {
                    checkPermissionsForTampering()
                    if (PhoneControlApp.instance.serverTime.isLocalClockTampered()) {
                        syncManager.recordTamperEvent(
                            type = "clock_tamper",
                            detail = "Phone clock changed away from server time",
                            severity = "critical"
                        )
                    }
                }

                // Every 60 seconds: persist usage counters
                if (tickCounter % 60 == 0 && PhoneControlApp.instance.prefs.isPaired) {
                    val usageMap = usageTracker.getTodayUsageMinutesMap()
                    val todayKey = PhoneControlApp.instance.serverTime.currentDateKey()
                    val dao = PhoneControlApp.instance.db.dao()
                    for ((pkg, mins) in usageMap) {
                        dao.updateUsage(pkg, mins, todayKey)
                    }
                }
            }
        }
    }

    private suspend fun checkPermissionsForTampering() {
        val prefs = PhoneControlApp.instance.prefs
        val snap = PermissionMonitor.captureSnapshot(this)
        val checks = listOf(
            Triple("accessibility", "Accessibility", snap.accessibility),
            Triple("usageAccess", "Usage Access", snap.usageAccess),
            Triple("vpn", "VPN Filter", snap.vpn),
            Triple("overlay", "Overlay", snap.overlay)
        )

        var dropped = false
        for ((key, label, current) in checks) {
            val previous = prefs.getLastPerm(key)
            if (previous && !current) {
                dropped = true
                syncManager.recordTamperEvent(
                    type = "permission_lost",
                    detail = "$label permission was turned off",
                    severity = "critical"
                )
            }
            prefs.setLastPerm(key, current)
        }

        if (dropped) {
            syncManager.sendHealthPing()
        }
    }

    private fun startFiveMinuteHealthPingLoop() {
        if (pingJob?.isActive == true) return
        pingJob = serviceScope.launch {
            while (isActive) {
                syncManager.sendHealthPing()
                syncManager.syncInstalledApps(usageTracker.getTodayUsageMinutesMap())
                delay(5 * 60 * 1000L)
            }
        }
    }

    private fun scheduleBackupPingWorker() {
        val req = PeriodicWorkRequestBuilder<HealthPingWorker>(15, TimeUnit.MINUTES).build()
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "phone_control_backup_ping",
            ExistingPeriodicWorkPolicy.KEEP,
            req
        )
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        syncManager.stopRealtimeListeners()
        serviceScope.cancel()
        super.onDestroy()
    }

    companion object {
        const val ACTION_SYNC_NOW = "com.phonecontrol.guard.ACTION_SYNC_NOW"
        private const val CHANNEL_ID = "phone_control_core"
        private const val NOTIF_ID = 1001

        fun start(context: Context, syncNow: Boolean = false) {
            val intent = Intent(context, ControlForegroundService::class.java).apply {
                if (syncNow) action = ACTION_SYNC_NOW
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
