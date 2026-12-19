package com.phonecontrol.guard.core

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import java.util.concurrent.ConcurrentHashMap

/**
 * Tracks daily foreground app usage using UsageStatsManager anchored to ServerTimeManager
 * plus real-time active session accumulation so apps lock immediately at zero remaining minutes.
 */
class UsageTracker(
    private val context: Context,
    private val serverTime: ServerTimeManager
) {
    private val liveSecondsToday = ConcurrentHashMap<String, Long>()
    @Volatile
    private var trackedDateKey: String = serverTime.currentDateKey()

    fun tickForegroundSecond(packageName: String) {
        val today = serverTime.currentDateKey()
        if (today != trackedDateKey) {
            liveSecondsToday.clear()
            trackedDateKey = today
        }
        liveSecondsToday.compute(packageName) { _, prev -> (prev ?: 0L) + 1L }
    }

    /**
     * Queries Android UsageStatsManager for today's total foreground minutes per package,
     * merging with our live monotonic counter so clock shifts cannot reset usage.
     */
    fun getTodayUsageMinutesMap(): Map<String, Int> {
        val today = serverTime.currentDateKey()
        if (today != trackedDateKey) {
            liveSecondsToday.clear()
            trackedDateKey = today
        }

        val resultMs = mutableMapOf<String, Long>()

        if (PermissionMonitor.isUsageAccessEnabled(context)) {
            val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
            if (usm != null) {
                val startMs = serverTime.startOfTodayMs()
                val endMs = maxOf(System.currentTimeMillis(), serverTime.trustedNowMs())
                val events = usm.queryEvents(startMs, endMs)
                val event = UsageEvents.Event()
                val activeStart = mutableMapOf<String, Long>()

                while (events.hasNextEvent()) {
                    events.getNextEvent(event)
                    val pkg = event.packageName ?: continue
                    when (event.eventType) {
                        UsageEvents.Event.ACTIVITY_RESUMED -> {
                            activeStart[pkg] = event.timeStamp
                        }
                        UsageEvents.Event.ACTIVITY_PAUSED,
                        UsageEvents.Event.ACTIVITY_STOPPED -> {
                            val started = activeStart.remove(pkg)
                            if (started != null && event.timeStamp >= started) {
                                resultMs[pkg] = (resultMs[pkg] ?: 0L) + (event.timeStamp - started)
                            }
                        }
                    }
                }
                // Count any currently resumed app up to now
                for ((pkg, started) in activeStart) {
                    if (endMs > started) {
                        resultMs[pkg] = (resultMs[pkg] ?: 0L) + (endMs - started)
                    }
                }
            }
        }

        val mergedMinutes = mutableMapOf<String, Int>()
        val allPkgs = resultMs.keys + liveSecondsToday.keys
        for (pkg in allPkgs) {
            val osMins = ((resultMs[pkg] ?: 0L) / 60_000L).toInt()
            val liveMins = ((liveSecondsToday[pkg] ?: 0L) / 60L).toInt()
            mergedMinutes[pkg] = maxOf(osMins, liveMins).coerceIn(0, 1440)
        }
        return mergedMinutes
    }

    fun getUsedMinutesToday(packageName: String): Int {
        return getTodayUsageMinutesMap()[packageName] ?: ((liveSecondsToday[packageName] ?: 0L) / 60L).toInt()
    }
}
