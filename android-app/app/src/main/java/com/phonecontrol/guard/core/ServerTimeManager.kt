package com.phonecontrol.guard.core

import android.os.SystemClock
import com.phonecontrol.guard.data.PrefsStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs

/**
 * Provides tamper-resistant server time anchored to monotonic SystemClock.elapsedRealtime().
 * Changing the Android system clock backward or forward cannot cheat timers or schedules.
 */
class ServerTimeManager(private val prefs: PrefsStore) {

    @Volatile
    private var syncedServerMs: Long = prefs.syncedServerEpochMs

    @Volatile
    private var syncedElapsedMs: Long = prefs.syncedElapsedRealtimeMs

    fun recordServerTime(serverEpochMs: Long) {
        val elapsedNow = SystemClock.elapsedRealtime()
        syncedServerMs = serverEpochMs
        syncedElapsedMs = elapsedNow
        prefs.syncedServerEpochMs = serverEpochMs
        prefs.syncedElapsedRealtimeMs = elapsedNow
        if (serverEpochMs > prefs.lastKnownTrustedEpochMs) {
            prefs.lastKnownTrustedEpochMs = serverEpochMs
        }
    }

    /**
     * Returns current trusted epoch milliseconds.
     * - If synced since last boot: serverEpochMs + (elapsedRealtime - syncedElapsed).
     * - If device rebooted offline: monotonic max(lastKnownTrustedEpochMs + elapsedRealtime, wallClock).
     */
    fun trustedNowMs(): Long {
        val elapsedNow = SystemClock.elapsedRealtime()
        val computed = if (syncedServerMs > 0L && elapsedNow >= syncedElapsedMs) {
            syncedServerMs + (elapsedNow - syncedElapsedMs)
        } else {
            // Device rebooted before syncing again; never allow clock to move backward
            val floor = if (prefs.lastKnownTrustedEpochMs > 0L) {
                prefs.lastKnownTrustedEpochMs + elapsedNow
            } else {
                System.currentTimeMillis()
            }
            maxOf(floor, System.currentTimeMillis())
        }
        if (computed > prefs.lastKnownTrustedEpochMs) {
            prefs.lastKnownTrustedEpochMs = computed
        }
        return computed
    }

    /**
     * Detects if the local phone clock differs from server time by more than 2 minutes.
     */
    fun isLocalClockTampered(): Boolean {
        if (syncedServerMs <= 0L) return false
        val drift = abs(System.currentTimeMillis() - trustedNowMs())
        return drift > 120_000L
    }

    fun currentDateKey(): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        fmt.timeZone = TimeZone.getDefault()
        return fmt.format(Date(trustedNowMs()))
    }

    fun currentHourMinute(): Pair<Int, Int> {
        val cal = Calendar.getInstance()
        cal.timeInMillis = trustedNowMs()
        return cal.get(Calendar.HOUR_OF_DAY) to cal.get(Calendar.MINUTE)
    }

    fun startOfTodayMs(): Long {
        val cal = Calendar.getInstance()
        cal.timeInMillis = trustedNowMs()
        cal.set(Calendar.HOUR_OF_DAY, 0)
        cal.set(Calendar.MINUTE, 0)
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }

    suspend fun syncFromServer(): Boolean = withContext(Dispatchers.IO) {
        val urlStr = "${prefs.functionsBaseUrl}/getServerTime"
        var conn: HttpURLConnection? = null
        try {
            val t0 = SystemClock.elapsedRealtime()
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
                useCaches = false
                setRequestProperty("Cache-Control", "no-store")
            }
            if (conn.responseCode == 200) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val json = JSONObject(body)
                val serverMs = json.getLong("serverTimeMs")
                val rttHalf = (SystemClock.elapsedRealtime() - t0) / 2
                recordServerTime(serverMs + rttHalf)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
