package com.phonecontrol.guard.core

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.messaging.FirebaseMessaging
import com.phonecontrol.guard.BuildConfig
import com.phonecontrol.guard.data.ActiveGrantEntity
import com.phonecontrol.guard.data.AppPolicyEntity
import com.phonecontrol.guard.data.CachedGlobalRules
import com.phonecontrol.guard.data.ControlDao
import com.phonecontrol.guard.data.PendingEventEntity
import com.phonecontrol.guard.data.PrefsStore
import com.phonecontrol.guard.data.RequestCooldownEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Date
import java.util.UUID

class FirebaseSyncManager(
    private val context: Context,
    private val dao: ControlDao,
    private val prefs: PrefsStore,
    private val serverTime: ServerTimeManager,
    private val scope: CoroutineScope
) {
    private val auth: FirebaseAuth = FirebaseAuth.getInstance()
    private val firestore: FirebaseFirestore = FirebaseFirestore.getInstance()

    private var rulesListener: ListenerRegistration? = null
    private var appsListener: ListenerRegistration? = null
    private var grantsListener: ListenerRegistration? = null

    /**
     * Registers a new filtered phone user (Name, Phone Number, Email, Password)
     * and signs them in permanently via Firebase Auth Email/Password persistence.
     */
    suspend fun registerAccount(
        name: String,
        phoneNumber: String,
        email: String,
        password: String,
        functionsBaseUrl: String
    ): Result<String> = withContext(Dispatchers.IO) {
        val cleanBase = functionsBaseUrl.trimEnd('/')
        prefs.functionsBaseUrl = cleanBase

        val fcmToken = try {
            FirebaseMessaging.getInstance().token.await().also { prefs.fcmToken = it }
        } catch (_: Exception) {
            prefs.fcmToken
        }

        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$cleanBase/registerFilteredUser").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 12_000
                readTimeout = 12_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }

            val payload = JSONObject().apply {
                put("name", name.trim())
                put("phoneNumber", phoneNumber.trim())
                put("email", email.trim().lowercase())
                put("password", password)
                put("fcmToken", fcmToken ?: JSONObject.NULL)
                put("appVersion", BuildConfig.VERSION_NAME)
            }
            conn.outputStream.bufferedWriter().use { it.write(payload.toString()) }

            val status = conn.responseCode
            val body = (if (status in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: ""

            if (status !in 200..299) {
                val errMsg = try {
                    JSONObject(body).optString("error", "Registration failed ($status)")
                } catch (_: Exception) {
                    "Registration failed ($status)"
                }
                return@withContext Result.failure(IllegalStateException(errMsg))
            }

            val json = JSONObject(body)
            val deviceId = json.getString("deviceId")
            val deviceName = json.optString("deviceName", "${name.trim()}'s Phone")
            val serverMs = json.optLong("serverTimeMs", 0L)
            if (serverMs > 0L) serverTime.recordServerTime(serverMs)

            // Sign in permanently with Firebase Auth Email/Password (persists across reboots)
            auth.signInWithEmailAndPassword(email.trim().lowercase(), password).await()

            prefs.deviceId = deviceId
            prefs.deviceName = deviceName
            prefs.ownerName = name.trim()
            prefs.ownerPhone = phoneNumber.trim()
            prefs.ownerEmail = email.trim().lowercase()

            syncInstalledApps()
            sendHealthPing()
            startRealtimeListeners()

            Result.success(deviceId)
        } catch (e: Exception) {
            Result.failure(e)
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Signs in an existing filtered phone account with Email & Password and stays signed in.
     */
    suspend fun signInExistingAccount(
        email: String,
        password: String
    ): Result<String> = withContext(Dispatchers.IO) {
        try {
            val cleanEmail = email.trim().lowercase()
            val cred = auth.signInWithEmailAndPassword(cleanEmail, password).await()
            val tokenResult = cred.user?.getIdToken(true)?.await()
            val role = tokenResult?.claims?.get("role") as? String
            val deviceId = tokenResult?.claims?.get("deviceId") as? String

            if (role != "device" || deviceId.isNullOrBlank()) {
                auth.signOut()
                return@withContext Result.failure(
                    IllegalStateException("This account is not a registered filtered phone account.")
                )
            }

            val snap = firestore.collection("devices").document(deviceId).get().await()
            prefs.deviceId = deviceId
            prefs.deviceName = snap.getString("name") ?: "Controlled Phone"
            prefs.ownerName = snap.getString("ownerName") ?: ""
            prefs.ownerPhone = snap.getString("ownerPhone") ?: ""
            prefs.ownerEmail = cleanEmail

            serverTime.syncFromServer()
            syncInstalledApps()
            sendHealthPing()
            startRealtimeListeners()

            Result.success(deviceId)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Exchanges a 6-digit admin pairing code for a device-scoped Firebase Custom Auth Token.
     */
    suspend fun pairWithCode(code: String, functionsBaseUrl: String): Result<String> =
        withContext(Dispatchers.IO) {
            val cleanBase = functionsBaseUrl.trimEnd('/')
            prefs.functionsBaseUrl = cleanBase

            val fcmToken = try {
                FirebaseMessaging.getInstance().token.await().also { prefs.fcmToken = it }
            } catch (_: Exception) {
                prefs.fcmToken
            }

            var conn: HttpURLConnection? = null
            try {
                conn = (URL("$cleanBase/pairDevice").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }

                val payload = JSONObject().apply {
                    put("code", code.trim())
                    put("fcmToken", fcmToken ?: JSONObject.NULL)
                    put("appVersion", BuildConfig.VERSION_NAME)
                }
                conn.outputStream.bufferedWriter().use { it.write(payload.toString()) }

                val status = conn.responseCode
                val body = (if (status in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() } ?: ""

                if (status !in 200..299) {
                    val errMsg = try {
                        JSONObject(body).optString("error", "Pairing failed ($status)")
                    } catch (_: Exception) {
                        "Pairing failed ($status)"
                    }
                    return@withContext Result.failure(IllegalStateException(errMsg))
                }

                val json = JSONObject(body)
                val customToken = json.getString("customToken")
                val deviceId = json.getString("deviceId")
                val deviceName = json.optString("deviceName", "Controlled Phone")
                val serverMs = json.optLong("serverTimeMs", 0L)
                if (serverMs > 0L) serverTime.recordServerTime(serverMs)

                auth.signInWithCustomToken(customToken).await()
                prefs.deviceId = deviceId
                prefs.deviceName = deviceName

                syncInstalledApps()
                sendHealthPing()
                startRealtimeListeners()

                Result.success(deviceId)
            } catch (e: Exception) {
                Result.failure(e)
            } finally {
                conn?.disconnect()
            }
        }

    fun startRealtimeListeners() {
        val deviceId = prefs.deviceId ?: return
        stopRealtimeListeners()

        val deviceRef = firestore.collection("devices").document(deviceId)

        // 1. Global rules listener -> mirrors offline into PrefsStore
        rulesListener = deviceRef.collection("config").document("rules")
            .addSnapshotListener { snap, _ ->
                if (snap == null || !snap.exists()) return@addSnapshotListener
                val allowedDomains = (snap.get("allowedDomains") as? List<*>)
                    ?.mapNotNull { it as? String }?.map { it.lowercase() }?.toSet() ?: emptySet()
                val words = (snap.get("blockedWords") as? List<*>)
                    ?.mapNotNull { it as? String }?.map { it.lowercase() }?.toSet() ?: emptySet()
                val alwaysAllowed = (snap.get("alwaysAllowedPackages") as? List<*>)
                    ?.mapNotNull { it as? String }?.toSet() ?: emptySet()

                prefs.saveGlobalRules(
                    CachedGlobalRules(
                        allowedDomains = allowedDomains,
                        blockedWords = words,
                        blockAdultSites = snap.getBoolean("blockAdultSites") ?: true,
                        blockPlayStore = snap.getBoolean("blockPlayStore") ?: true,
                        blockApkInstalls = snap.getBoolean("blockApkInstalls") ?: true,
                        autoLockNewApps = snap.getBoolean("autoLockNewApps") ?: true,
                        alwaysAllowedPackages = alwaysAllowed
                    )
                )
            }

        // 2. Per-app policies listener -> mirrors offline into Room DB
        appsListener = deviceRef.collection("apps")
            .addSnapshotListener { snap, _ ->
                if (snap == null) return@addSnapshotListener
                val entities = snap.documents.mapNotNull { doc ->
                    val pkg = doc.getString("packageName") ?: doc.id
                    AppPolicyEntity(
                        packageName = pkg,
                        appName = doc.getString("appName") ?: pkg,
                        versionName = doc.getString("versionName") ?: "",
                        isSystemApp = doc.getBoolean("isSystemApp") ?: false,
                        isAlwaysAllowedSystem = doc.getBoolean("isAlwaysAllowedSystem") ?: false,
                        isNewPending = doc.getBoolean("isNewPending") ?: false,
                        blocked = doc.getBoolean("blocked") ?: false,
                        timeoutUntilMs = doc.getTimestamp("timeoutUntil")?.toDate()?.time ?: 0L,
                        alwaysAllowed = doc.getBoolean("alwaysAllowed") ?: false,
                        dailyLimitMinutes = (doc.getLong("dailyLimitMinutes") ?: 0L).toInt(),
                        scheduleEnabled = doc.getBoolean("scheduleEnabled") ?: false,
                        blockedStartHour = (doc.getLong("blockedStartHour") ?: 0L).toInt(),
                        blockedStartMinute = (doc.getLong("blockedStartMinute") ?: 0L).toInt(),
                        blockedEndHour = (doc.getLong("blockedEndHour") ?: 0L).toInt(),
                        blockedEndMinute = (doc.getLong("blockedEndMinute") ?: 0L).toInt(),
                        usedTodayMinutes = (doc.getLong("usedTodayMinutes") ?: 0L).toInt(),
                        usageDateKey = doc.getString("usageDateKey") ?: serverTime.currentDateKey(),
                        installedAtMs = doc.getTimestamp("installedAt")?.toDate()?.time ?: 0L,
                        updatedAtMs = doc.getTimestamp("updatedAt")?.toDate()?.time ?: 0L
                    )
                }
                scope.launch(Dispatchers.IO) {
                    dao.upsertPolicies(entities)
                }
            }

        // 3. Active grants listener -> mirrors offline into Room DB
        grantsListener = deviceRef.collection("grants")
            .addSnapshotListener { snap, _ ->
                if (snap == null) return@addSnapshotListener
                val grants = snap.documents.map { doc ->
                    ActiveGrantEntity(
                        packageName = doc.getString("packageName") ?: doc.id,
                        appName = doc.getString("appName") ?: doc.id,
                        grantType = doc.getString("grantType") ?: "minutes",
                        minutesGranted = (doc.getLong("minutesGranted") ?: 0L).toInt(),
                        grantedAtMs = doc.getTimestamp("grantedAt")?.toDate()?.time ?: 0L,
                        expiresAtMs = doc.getTimestamp("expiresAt")?.toDate()?.time ?: 0L,
                        requestId = doc.getString("requestId") ?: "",
                        revoked = doc.getBoolean("revoked") ?: false
                    )
                }
                scope.launch(Dispatchers.IO) {
                    dao.clearGrants()
                    dao.upsertGrants(grants)
                }
            }
    }

    fun stopRealtimeListeners() {
        rulesListener?.remove(); rulesListener = null
        appsListener?.remove(); appsListener = null
        grantsListener?.remove(); grantsListener = null
    }

    /**
     * Scans installed launchable apps and syncs metadata to Firestore while respecting firestore.rules.
     * Newly detected apps are locked immediately locally and created in Firestore as isNewPending=true, blocked=true.
     */
    suspend fun syncInstalledApps(usageMap: Map<String, Int> = emptyMap()) = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId ?: return@withContext
        val pm = context.packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
        val launchable = pm.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL)
        val todayKey = serverTime.currentDateKey()
        val appsCol = firestore.collection("devices").document(deviceId).collection("apps")

        val seen = mutableSetOf<String>()
        for (info in launchable) {
            val pkg = info.activityInfo?.packageName ?: continue
            if (pkg == context.packageName || !seen.add(pkg)) continue

            val appName = info.loadLabel(pm)?.toString()?.take(120)?.ifBlank { pkg } ?: pkg
            val pkgInfo = try {
                pm.getPackageInfo(pkg, 0)
            } catch (_: Exception) {
                null
            }
            val versionName = (pkgInfo?.versionName ?: "").take(64)
            val isSystem = ((pkgInfo?.applicationInfo?.flags ?: 0) and ApplicationInfo.FLAG_SYSTEM) != 0
            val isAlwaysAllowedSys = isSystem && AlwaysAllowedPackages.isEmergencyOrDialer(context, pkg)
            val installedAtMs = pkgInfo?.firstInstallTime ?: serverTime.trustedNowMs()
            val usedMins = (usageMap[pkg] ?: 0).coerceIn(0, 1440)

            val localExisting = dao.getPolicy(pkg)
            if (localExisting == null) {
                val newEntity = AppPolicyEntity(
                    packageName = pkg,
                    appName = appName,
                    versionName = versionName,
                    isSystemApp = isSystem,
                    isAlwaysAllowedSystem = isAlwaysAllowedSys,
                    isNewPending = !isAlwaysAllowedSys,
                    blocked = !isAlwaysAllowedSys,
                    alwaysAllowed = false,
                    dailyLimitMinutes = 0,
                    scheduleEnabled = false,
                    blockedStartHour = 0,
                    blockedStartMinute = 0,
                    blockedEndHour = 0,
                    blockedEndMinute = 0,
                    usedTodayMinutes = usedMins,
                    usageDateKey = todayKey,
                    installedAtMs = installedAtMs,
                    updatedAtMs = serverTime.trustedNowMs()
                )
                dao.upsertPolicy(newEntity)
            } else {
                dao.updateUsage(pkg, usedMins, todayKey)
            }

            if (auth.currentUser == null) continue
            try {
                val remoteSnap = appsCol.document(pkg).get().await()
                if (!remoteSnap.exists()) {
                    // Strict schema matching firestore.rules isValidDeviceAppCreate
                    appsCol.document(pkg).set(
                        mapOf(
                            "packageName" to pkg,
                            "appName" to appName,
                            "versionName" to versionName,
                            "isSystemApp" to isSystem,
                            "isAlwaysAllowedSystem" to isAlwaysAllowedSys,
                            "installedAt" to Timestamp(Date(installedAtMs)),
                            "lastSeenAt" to FieldValue.serverTimestamp(),
                            "usedTodayMinutes" to usedMins,
                            "usageDateKey" to todayKey,
                            "isNewPending" to !isAlwaysAllowedSys,
                            "blocked" to !isAlwaysAllowedSys,
                            "timeoutUntil" to null,
                            "alwaysAllowed" to false,
                            "dailyLimitMinutes" to 0,
                            "scheduleEnabled" to false,
                            "blockedStartHour" to 0,
                            "blockedStartMinute" to 0,
                            "blockedEndHour" to 0,
                            "blockedEndMinute" to 0,
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    ).await()
                } else {
                    // Telemetry-only update matching firestore.rules isValidDeviceAppUpdate
                    appsCol.document(pkg).update(
                        mapOf(
                            "appName" to appName,
                            "versionName" to versionName,
                            "lastSeenAt" to FieldValue.serverTimestamp(),
                            "usedTodayMinutes" to usedMins,
                            "usageDateKey" to todayKey
                        )
                    ).await()
                }
            } catch (_: Exception) {
                // Offline or transient failure — Room DB already has local rule
            }
        }
    }

    /**
     * Immediately locks a newly installed package offline & pushes to Firestore.
     */
    suspend fun handleNewlyInstalledPackage(packageName: String) = withContext(Dispatchers.IO) {
        if (packageName == context.packageName) return@withContext
        val pm = context.packageManager
        val appInfo = try {
            pm.getApplicationInfo(packageName, 0)
        } catch (_: Exception) {
            return@withContext
        }
        val appName = pm.getApplicationLabel(appInfo)?.toString()?.take(120)?.ifBlank { packageName }
            ?: packageName
        val isSystem = (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
        val isAlwaysAllowedSys = isSystem && AlwaysAllowedPackages.isEmergencyOrDialer(context, packageName)
        val todayKey = serverTime.currentDateKey()
        val nowMs = serverTime.trustedNowMs()

        // Lock locally IMMEDIATELY so offline installs can never be opened
        dao.upsertPolicy(
            AppPolicyEntity(
                packageName = packageName,
                appName = appName,
                versionName = "",
                isSystemApp = isSystem,
                isAlwaysAllowedSystem = isAlwaysAllowedSys,
                isNewPending = !isAlwaysAllowedSys,
                blocked = !isAlwaysAllowedSys,
                alwaysAllowed = false,
                dailyLimitMinutes = 0,
                scheduleEnabled = false,
                blockedStartHour = 0,
                blockedStartMinute = 0,
                blockedEndHour = 0,
                blockedEndMinute = 0,
                usedTodayMinutes = 0,
                usageDateKey = todayKey,
                installedAtMs = nowMs,
                updatedAtMs = nowMs
            )
        )

        recordTamperEvent(
            type = "new_app_installed",
            detail = "New app installed and auto-locked: $appName",
            packageName = packageName,
            severity = "warning"
        )
        syncInstalledApps()
    }

    /**
     * Silent 5-minute health check-in with permission status & battery level.
     */
    suspend fun sendHealthPing() = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId ?: return@withContext
        if (auth.currentUser == null) return@withContext

        serverTime.syncFromServer()
        val snapshot = PermissionMonitor.captureSnapshot(context)

        val token = try {
            FirebaseMessaging.getInstance().token.await().also { prefs.fcmToken = it }
        } catch (_: Exception) {
            prefs.fcmToken
        }

        val updates = mutableMapOf<String, Any?>(
            "lastPingAt" to FieldValue.serverTimestamp(),
            "lastServerTimeSyncAt" to FieldValue.serverTimestamp(),
            "fcmToken" to token,
            "batteryLevel" to snapshot.batteryLevel,
            "isCharging" to snapshot.isCharging,
            "deviceOwnerActive" to snapshot.deviceOwner,
            "appVersion" to BuildConfig.VERSION_NAME,
            "permissions" to mapOf(
                "accessibility" to snapshot.accessibility,
                "usageAccess" to snapshot.usageAccess,
                "vpn" to snapshot.vpn,
                "overlay" to snapshot.overlay
            )
        )

        try {
            firestore.collection("devices").document(deviceId).update(updates).await()
            flushPendingEvents()
        } catch (_: Exception) {
            // Offline; next ping or reconnect will flush
        }
    }

    suspend fun updateFcmToken(token: String) = withContext(Dispatchers.IO) {
        prefs.fcmToken = token
        val deviceId = prefs.deviceId ?: return@withContext
        if (auth.currentUser == null) return@withContext
        try {
            firestore.collection("devices").document(deviceId)
                .update("fcmToken", token).await()
        } catch (_: Exception) {
        }
    }

    /**
     * Queues a tamper/bypass event offline and immediately flushes to Firestore when online.
     */
    suspend fun recordTamperEvent(
        type: String,
        detail: String,
        packageName: String? = null,
        severity: String = "critical"
    ) = withContext(Dispatchers.IO) {
        val event = PendingEventEntity(
            eventId = UUID.randomUUID().toString(),
            type = type,
            detail = detail.take(300),
            packageName = packageName?.take(200),
            severity = severity,
            createdAtMs = serverTime.trustedNowMs()
        )
        dao.insertPendingEvent(event)
        flushPendingEvents()
    }

    suspend fun flushPendingEvents() = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId ?: return@withContext
        if (auth.currentUser == null) return@withContext
        val pending = dao.getPendingEvents()
        val eventsCol = firestore.collection("devices").document(deviceId).collection("events")

        for (ev in pending) {
            try {
                eventsCol.document(ev.eventId).set(
                    mapOf(
                        "eventId" to ev.eventId,
                        "type" to ev.type,
                        "detail" to ev.detail,
                        "packageName" to ev.packageName,
                        "severity" to ev.severity,
                        "createdAt" to FieldValue.serverTimestamp(),
                        "alertSent" to false
                    )
                ).await()
                dao.deletePendingEvent(ev.eventId)
            } catch (_: Exception) {
                break // Still offline; keep queued
            }
        }
    }

    /**
     * Returns remaining cooldown seconds (0 if allowed to send request right now).
     * Strictly enforces 1 request per app every 10 minutes.
     */
    suspend fun getRemainingCooldownSeconds(packageName: String): Long = withContext(Dispatchers.IO) {
        val entry = dao.getCooldown(packageName) ?: return@withContext 0L
        val elapsedMs = serverTime.trustedNowMs() - entry.lastRequestedTrustedMs
        val remainingMs = COOLDOWN_MS - elapsedMs
        if (remainingMs > 0L) remainingMs / 1000L else 0L
    }

    /**
     * Submits a minute (5, 15, 30, 60) or Day Pass request with optional short note.
     */
    suspend fun submitTimeRequest(
        packageName: String,
        appName: String,
        requestType: String, // "minutes" | "day_pass"
        requestedMinutes: Int, // 5, 15, 30, 60, or 0 for day_pass
        note: String
    ): Result<Unit> = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId
            ?: return@withContext Result.failure(IllegalStateException("Phone not paired"))

        val remainingSec = getRemainingCooldownSeconds(packageName)
        if (remainingSec > 0L) {
            val mins = (remainingSec / 60) + 1
            return@withContext Result.failure(
                IllegalStateException("Wait $mins minute(s) before requesting again.")
            )
        }

        val reqId = UUID.randomUUID().toString()
        val cleanNote = note.trim().take(200)
        val cleanMinutes = if (requestType == "day_pass") 0 else requestedMinutes

        return@withContext try {
            firestore.collection("devices").document(deviceId)
                .collection("requests").document(reqId)
                .set(
                    mapOf(
                        "requestId" to reqId,
                        "packageName" to packageName.take(200),
                        "appName" to appName.take(120),
                        "requestType" to requestType,
                        "requestedMinutes" to cleanMinutes,
                        "note" to cleanNote,
                        "status" to "pending",
                        "createdAt" to FieldValue.serverTimestamp(),
                        "resolvedAt" to null,
                        "resolvedBy" to null,
                        "expiresAt" to null
                    )
                ).await()

            dao.upsertCooldown(
                RequestCooldownEntity(
                    packageName = packageName,
                    lastRequestedTrustedMs = serverTime.trustedNowMs()
                )
            )
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    companion object {
        const val COOLDOWN_MS = 10 * 60 * 1000L // 10 minutes
    }
}
