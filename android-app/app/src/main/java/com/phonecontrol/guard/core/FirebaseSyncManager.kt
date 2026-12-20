package com.phonecontrol.guard.core

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.messaging.FirebaseMessaging
import com.phonecontrol.guard.BuildConfig
import com.phonecontrol.guard.data.ActiveGrantEntity
import com.phonecontrol.guard.data.AppGroupEntity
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

data class AuthPairingResult(
    val deviceId: String,
    val ownerName: String,
    val paired: Boolean,
    val pairingCode: String?
)

class FirebaseSyncManager(
    private val context: Context,
    private val dao: ControlDao,
    private val prefs: PrefsStore,
    private val serverTime: ServerTimeManager,
    private val scope: CoroutineScope
) {
    private val auth: FirebaseAuth = FirebaseAuth.getInstance()
    private val firestore: FirebaseFirestore = FirebaseFirestore.getInstance()

    private var deviceListener: ListenerRegistration? = null
    private var rulesListener: ListenerRegistration? = null
    private var appsListener: ListenerRegistration? = null
    private var groupsListener: ListenerRegistration? = null
    private var grantsListener: ListenerRegistration? = null

    private fun nameToInternalEmail(name: String): String {
        val slug = name.trim().lowercase()
            .replace(Regex("[^a-z0-9]+"), ".")
            .trim('.')
            .ifEmpty { "user" }
        return "$slug@phonecontrol.local"
    }

    /**
     * Registers a new filtered phone user (Name + Password), generates a real 6-digit pairing code,
     * signs them in permanently via Firebase Auth, and starts real-time listeners.
     */
    suspend fun registerAccount(
        name: String,
        password: String
    ): Result<AuthPairingResult> = withContext(Dispatchers.IO) {
        val baseUrl = prefs.functionsBaseUrl
        val fcmToken = try {
            FirebaseMessaging.getInstance().token.await().also { prefs.fcmToken = it }
        } catch (_: Exception) {
            prefs.fcmToken
        }

        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$baseUrl/registerFilteredUser").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 15_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }

            val payload = JSONObject().apply {
                put("name", name.trim())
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
                    JSONObject(body).optString("error", "Registration failed (HTTP $status)")
                } catch (_: Exception) {
                    "Registration failed (HTTP $status)"
                }
                return@withContext Result.failure(IllegalStateException(errMsg))
            }

            val json = JSONObject(body)
            val deviceId = json.getString("deviceId")
            val internalEmail = json.optString("internalEmail", nameToInternalEmail(name))
            val pairingCode = json.optString("pairingCode", "").ifBlank { null }
            val paired = json.optBoolean("paired", false)
            val serverMs = json.optLong("serverTimeMs", 0L)
            if (serverMs > 0L) serverTime.recordServerTime(serverMs)

            auth.signInWithEmailAndPassword(internalEmail, password).await()

            prefs.deviceId = deviceId
            prefs.deviceName = name.trim()
            prefs.ownerName = name.trim()
            prefs.isPaired = paired
            prefs.pairingCode = pairingCode

            syncInstalledApps()
            sendHealthPing()
            startRealtimeListeners()

            Result.success(AuthPairingResult(deviceId, name.trim(), paired, pairingCode))
        } catch (e: Exception) {
            Result.failure(IllegalStateException(e.message ?: "Network error creating account."))
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Signs in an existing account (Name + Password) and immediately returns/creates a real pairing code if unpaired.
     */
    suspend fun signInExistingAccount(
        name: String,
        password: String
    ): Result<AuthPairingResult> = withContext(Dispatchers.IO) {
        try {
            val internalEmail = nameToInternalEmail(name)
            val cred = auth.signInWithEmailAndPassword(internalEmail, password).await()
            val tokenResult = cred.user?.getIdToken(true)?.await()
            val role = tokenResult?.claims?.get("role") as? String
            val deviceId = tokenResult?.claims?.get("deviceId") as? String

            if (role != "device" || deviceId.isNullOrBlank()) {
                auth.signOut()
                return@withContext Result.failure(
                    IllegalStateException("Account not recognized as a phone device.")
                )
            }

            val snap = firestore.collection("devices").document(deviceId).get().await()
            val savedName = snap.getString("ownerName") ?: name.trim()
            var paired = snap.getBoolean("paired") == true && !snap.getString("adminUid").isNullOrBlank()
            var pairingCode = snap.getString("pairingCode")

            prefs.deviceId = deviceId
            prefs.deviceName = savedName
            prefs.ownerName = savedName
            prefs.isPaired = paired
            prefs.pairingCode = if (paired) null else pairingCode

            if (!paired) {
                val codeResult = requestPairingCode()
                if (codeResult.isSuccess) {
                    val fresh = codeResult.getOrThrow()
                    paired = fresh.paired
                    pairingCode = fresh.pairingCode
                }
            }

            serverTime.syncFromServer()
            syncInstalledApps()
            sendHealthPing()
            startRealtimeListeners()

            Result.success(AuthPairingResult(deviceId, savedName, paired, pairingCode))
        } catch (e: Exception) {
            Result.failure(IllegalStateException(e.message ?: "Sign in failed. Check name and password."))
        }
    }

    /**
     * Calls Cloud Function `requestPairingCode` to generate a fresh 6-digit pairing code right away.
     */
    suspend fun requestPairingCode(): Result<AuthPairingResult> = withContext(Dispatchers.IO) {
        val user = auth.currentUser
            ?: return@withContext Result.failure(IllegalStateException("Sign in first to get a pairing code."))
        val deviceId = prefs.deviceId
            ?: return@withContext Result.failure(IllegalStateException("Device ID missing. Sign in again."))

        var conn: HttpURLConnection? = null
        try {
            val idToken = user.getIdToken(true).await().token
                ?: return@withContext Result.failure(IllegalStateException("Could not verify auth session."))

            conn = (URL("${prefs.functionsBaseUrl}/requestPairingCode").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 12_000
                readTimeout = 12_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Bearer $idToken")
            }
            conn.outputStream.bufferedWriter().use { it.write("{}") }

            val status = conn.responseCode
            val body = (if (status in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: ""

            if (status !in 200..299) {
                val errMsg = try {
                    JSONObject(body).optString("error", "Could not get pairing code (HTTP $status)")
                } catch (_: Exception) {
                    "Could not get pairing code (HTTP $status)"
                }
                return@withContext Result.failure(IllegalStateException(errMsg))
            }

            val json = JSONObject(body)
            val paired = json.optBoolean("paired", false)
            val code = json.optString("pairingCode", "").ifBlank { null }
            val serverMs = json.optLong("serverTimeMs", 0L)
            if (serverMs > 0L) serverTime.recordServerTime(serverMs)

            prefs.isPaired = paired
            prefs.pairingCode = if (paired) null else code

            Result.success(AuthPairingResult(deviceId, prefs.ownerName, paired, code))
        } catch (e: Exception) {
            Result.failure(IllegalStateException(e.message ?: "Network error requesting pairing code."))
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Real-time Firestore listeners for device pairing state, global rules, apps, groups, and grants.
     */
    fun startRealtimeListeners() {
        val deviceId = prefs.deviceId ?: return
        stopRealtimeListeners()

        val deviceRef = firestore.collection("devices").document(deviceId)

        // 0. Live pairing status listener -> removes "Phone not paired" immediately when dashboard pairs!
        deviceListener = deviceRef.addSnapshotListener { snap, _ ->
            if (snap == null || !snap.exists()) return@addSnapshotListener
            val isNowPaired = snap.getBoolean("paired") == true && !snap.getString("adminUid").isNullOrBlank()
            val remoteCode = snap.getString("pairingCode")
            val wasPaired = prefs.isPaired
            prefs.isPaired = isNowPaired
            prefs.pairingCode = if (isNowPaired) null else remoteCode
            if (!wasPaired && isNowPaired) {
                scope.launch(Dispatchers.IO) {
                    syncInstalledApps()
                    sendHealthPing()
                }
            }
        }

        // 1. Global rules listener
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
                        blockPlayStore = snap.getBoolean("blockPlayStore") ?: false,
                        blockApkInstalls = snap.getBoolean("blockApkInstalls") ?: false,
                        autoLockNewApps = snap.getBoolean("autoLockNewApps") ?: false,
                        alwaysAllowedPackages = alwaysAllowed
                    )
                )
            }

        // 2. Per-app policies (including admin early-unlock / timer changes on selfLockUntil!)
        appsListener = deviceRef.collection("apps")
            .addSnapshotListener { snap, _ ->
                if (snap == null) return@addSnapshotListener
                val entities = snap.documents.map { doc ->
                    val pkg = doc.getString("packageName") ?: doc.id
                    AppPolicyEntity(
                        packageName = pkg,
                        appName = doc.getString("appName") ?: pkg,
                        versionName = doc.getString("versionName") ?: "",
                        category = doc.getString("category") ?: AppCategoryMapper.CAT_OTHER,
                        isSystemApp = doc.getBoolean("isSystemApp") ?: false,
                        isAlwaysAllowedSystem = doc.getBoolean("isAlwaysAllowedSystem") ?: false,
                        isNewPending = doc.getBoolean("isNewPending") ?: false,
                        blocked = doc.getBoolean("blocked") ?: false,
                        timeoutUntilMs = doc.getTimestamp("timeoutUntil")?.toDate()?.time ?: 0L,
                        selfLockUntilMs = doc.getTimestamp("selfLockUntil")?.toDate()?.time ?: 0L,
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

        // 3. App Groups listener (syncs admin early unlocks & timer changes immediately!)
        groupsListener = deviceRef.collection("groups")
            .addSnapshotListener { snap, _ ->
                if (snap == null) return@addSnapshotListener
                val groups = snap.documents.map { doc ->
                    val pkgs = (doc.get("packages") as? List<*>)
                        ?.mapNotNull { it as? String } ?: emptyList()
                    AppGroupEntity(
                        groupId = doc.getString("groupId") ?: doc.id,
                        name = doc.getString("name") ?: doc.id,
                        isAutoGroup = doc.getBoolean("isAutoGroup") ?: false,
                        packagesCsv = pkgs.joinToString(","),
                        lockedUntilMs = doc.getTimestamp("lockedUntil")?.toDate()?.time ?: 0L,
                        lockedBy = doc.getString("lockedBy"),
                        updatedAtMs = doc.getTimestamp("updatedAt")?.toDate()?.time ?: 0L
                    )
                }
                scope.launch(Dispatchers.IO) {
                    dao.clearGroups()
                    dao.upsertGroups(groups)
                }
            }

        // 4. Active grants listener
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
        deviceListener?.remove(); deviceListener = null
        rulesListener?.remove(); rulesListener = null
        appsListener?.remove(); appsListener = null
        groupsListener?.remove(); groupsListener = null
        grantsListener?.remove(); grantsListener = null
    }

    /**
     * Scans ONLY user-installed non-whitelisted apps (hiding all system apps & critical OS apps),
     * NEVER blocks any app on install, and builds/syncs the 5 Auto-Groups (Social, Video, Games, Browsers, Other).
     */
    suspend fun syncInstalledApps(usageMap: Map<String, Int> = emptyMap()) = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId ?: return@withContext
        val pm = context.packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
        val launchable = pm.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL)
        val browsers = AppCategoryMapper.detectInstalledBrowsers(context)
        val todayKey = serverTime.currentDateKey()
        val appsCol = firestore.collection("devices").document(deviceId).collection("apps")

        val categoryBuckets = mutableMapOf<String, MutableList<String>>().apply {
            AppCategoryMapper.AUTO_CATEGORIES.forEach { put(it, mutableListOf()) }
        }

        val seen = mutableSetOf<String>()
        for (info in launchable) {
            val pkg = info.activityInfo?.packageName ?: continue
            if (!seen.add(pkg)) continue

            val appInfo = try {
                pm.getApplicationInfo(pkg, PackageManager.GET_META_DATA)
            } catch (_: Exception) {
                continue
            }

            // Keep all system apps & always-whitelisted apps hidden and unblocked
            if (AlwaysAllowedPackages.isHiddenSystemApp(context, appInfo)) {
                continue
            }

            val appName = info.loadLabel(pm)?.toString()?.take(120)?.ifBlank { pkg } ?: pkg
            val pkgInfo = try {
                pm.getPackageInfo(pkg, 0)
            } catch (_: Exception) {
                null
            }
            val versionName = (pkgInfo?.versionName ?: "").take(64)
            val category = AppCategoryMapper.classify(appInfo, browsers)
            val installedAtMs = pkgInfo?.firstInstallTime ?: serverTime.trustedNowMs()
            val usedMins = (usageMap[pkg] ?: 0).coerceIn(0, 1440)

            categoryBuckets[category]?.add(pkg)

            val localExisting = dao.getPolicy(pkg)
            if (localExisting == null) {
                dao.upsertPolicy(
                    AppPolicyEntity(
                        packageName = pkg,
                        appName = appName,
                        versionName = versionName,
                        category = category,
                        isSystemApp = false,
                        isAlwaysAllowedSystem = false,
                        isNewPending = false,
                        blocked = false, // NEVER block apps on install
                        timeoutUntilMs = 0L,
                        selfLockUntilMs = 0L,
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
                )
            } else {
                dao.updateUsage(pkg, usedMins, todayKey)
            }

            if (auth.currentUser == null) continue
            try {
                val remoteSnap = appsCol.document(pkg).get().await()
                if (!remoteSnap.exists()) {
                    appsCol.document(pkg).set(
                        mapOf(
                            "packageName" to pkg,
                            "appName" to appName,
                            "versionName" to versionName,
                            "category" to category,
                            "isSystemApp" to false,
                            "isAlwaysAllowedSystem" to false,
                            "installedAt" to Timestamp(Date(installedAtMs)),
                            "lastSeenAt" to FieldValue.serverTimestamp(),
                            "usedTodayMinutes" to usedMins,
                            "usageDateKey" to todayKey,
                            "isNewPending" to false,
                            "blocked" to false,
                            "timeoutUntil" to null,
                            "selfLockUntil" to null,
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
                    appsCol.document(pkg).update(
                        mapOf(
                            "appName" to appName,
                            "versionName" to versionName,
                            "category" to category,
                            "lastSeenAt" to FieldValue.serverTimestamp(),
                            "usedTodayMinutes" to usedMins,
                            "usageDateKey" to todayKey
                        )
                    ).await()
                }
            } catch (_: Exception) {
            }
        }

        // Sync Auto-Groups (Social, Video, Games, Browsers, Other) without mutating locked groups
        syncAutoGroups(deviceId, categoryBuckets)
    }

    private suspend fun syncAutoGroups(
        deviceId: String,
        buckets: Map<String, List<String>>
    ) {
        val trustedNow = serverTime.trustedNowMs()
        val groupsCol = firestore.collection("devices").document(deviceId).collection("groups")

        for (category in AppCategoryMapper.AUTO_CATEGORIES) {
            val pkgs = buckets[category]?.distinct()?.sorted() ?: emptyList()
            if (pkgs.isEmpty()) continue

            val groupId = AppCategoryMapper.autoGroupId(category)
            val existingLocal = dao.getGroup(groupId)
            val isLocked = existingLocal != null && existingLocal.lockedUntilMs > trustedNow
            if (isLocked) continue // Never modify a locked group

            val entity = AppGroupEntity(
                groupId = groupId,
                name = category,
                isAutoGroup = true,
                packagesCsv = pkgs.joinToString(","),
                lockedUntilMs = 0L,
                lockedBy = null,
                updatedAtMs = trustedNow
            )
            dao.upsertGroup(entity)

            if (auth.currentUser == null) continue
            try {
                val remoteSnap = groupsCol.document(groupId).get().await()
                val remoteLockMs = remoteSnap.getTimestamp("lockedUntil")?.toDate()?.time ?: 0L
                if (remoteSnap.exists() && remoteLockMs > trustedNow) {
                    continue
                }
                groupsCol.document(groupId).set(
                    mapOf(
                        "groupId" to groupId,
                        "name" to category,
                        "isAutoGroup" to true,
                        "packages" to pkgs,
                        "lockedUntil" to null,
                        "lockedBy" to null,
                        "updatedAt" to FieldValue.serverTimestamp()
                    )
                ).await()
            } catch (_: Exception) {
            }
        }
    }

    /**
     * Self-Lock a single app immediately with NO admin approval needed.
     * Cannot be unlocked early on the phone — only timer expiry or Web Dashboard can unlock early.
     */
    suspend fun selfLockApp(packageName: String, durationMinutes: Int): Result<Long> =
        withContext(Dispatchers.IO) {
            if (durationMinutes < 1 || durationMinutes > 10_080) {
                return@withContext Result.failure(IllegalArgumentException("Enter a timer between 1 and 10080 minutes."))
            }
            if (AlwaysAllowedPackages.isSystemAlwaysAllowed(context, packageName)) {
                return@withContext Result.failure(IllegalStateException("Essential system apps cannot be locked."))
            }

            val deviceId = prefs.deviceId
                ?: return@withContext Result.failure(IllegalStateException("Sign in first."))
            val trustedNow = serverTime.trustedNowMs()
            val untilMs = trustedNow + durationMinutes * 60_000L

            val existing = dao.getPolicy(packageName)
            if (existing != null && existing.selfLockUntilMs > untilMs) {
                return@withContext Result.failure(
                    IllegalStateException("Cannot shorten an active self-lock. Only the web dashboard can unlock early.")
                )
            }

            dao.updateSelfLock(packageName, untilMs, trustedNow)

            return@withContext try {
                firestore.collection("devices").document(deviceId)
                    .collection("apps").document(packageName)
                    .update(
                        mapOf(
                            "selfLockUntil" to Timestamp(Date(untilMs)),
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    ).await()
                Result.success(untilMs)
            } catch (e: Exception) {
                Result.failure(IllegalStateException("Locked locally, but sync failed: ${e.message}"))
            }
        }

    /**
     * 1-Click Lock Group: immediately locks ALL apps in the group with NO admin approval needed.
     * While locked, the phone cannot edit the group, remove apps, or unlock early.
     */
    suspend fun lockGroup(groupId: String, durationMinutes: Int): Result<Long> =
        withContext(Dispatchers.IO) {
            if (durationMinutes < 1 || durationMinutes > 10_080) {
                return@withContext Result.failure(IllegalArgumentException("Enter a timer between 1 and 10080 minutes."))
            }
            val deviceId = prefs.deviceId
                ?: return@withContext Result.failure(IllegalStateException("Sign in first."))
            val group = dao.getGroup(groupId)
                ?: return@withContext Result.failure(IllegalStateException("Group not found."))

            val trustedNow = serverTime.trustedNowMs()
            val untilMs = trustedNow + durationMinutes * 60_000L

            if (group.lockedUntilMs > untilMs) {
                return@withContext Result.failure(
                    IllegalStateException("Cannot shorten an active group lock. Only the web dashboard can unlock early.")
                )
            }

            val updated = group.copy(
                lockedUntilMs = untilMs,
                lockedBy = "self",
                updatedAtMs = trustedNow
            )
            dao.upsertGroup(updated)

            return@withContext try {
                firestore.collection("devices").document(deviceId)
                    .collection("groups").document(groupId)
                    .set(
                        mapOf(
                            "groupId" to updated.groupId,
                            "name" to updated.name,
                            "isAutoGroup" to updated.isAutoGroup,
                            "packages" to updated.packageList(),
                            "lockedUntil" to Timestamp(Date(untilMs)),
                            "lockedBy" to "self",
                            "updatedAt" to FieldValue.serverTimestamp()
                        )
                    ).await()
                Result.success(untilMs)
            } catch (e: Exception) {
                Result.failure(IllegalStateException("Group locked locally, but sync failed: ${e.message}"))
            }
        }

    suspend fun saveCustomGroup(
        existingGroupId: String?,
        name: String,
        packages: List<String>
    ): Result<AppGroupEntity> = withContext(Dispatchers.IO) {
        val cleanName = name.trim().take(60)
        if (cleanName.isEmpty()) {
            return@withContext Result.failure(IllegalArgumentException("Enter a group name."))
        }
        val cleanPkgs = packages.filter { !AlwaysAllowedPackages.isSystemAlwaysAllowed(context, it) }.distinct()
        if (cleanPkgs.isEmpty()) {
            return@withContext Result.failure(IllegalArgumentException("Select at least one app."))
        }

        val deviceId = prefs.deviceId
            ?: return@withContext Result.failure(IllegalStateException("Sign in first."))
        val trustedNow = serverTime.trustedNowMs()

        val groupId = existingGroupId ?: "custom_${UUID.randomUUID().toString().take(12)}"
        val existing = dao.getGroup(groupId)
        if (existing != null && existing.lockedUntilMs > trustedNow) {
            return@withContext Result.failure(
                IllegalStateException("This group is locked and cannot be edited until unlocked.")
            )
        }

        val entity = AppGroupEntity(
            groupId = groupId,
            name = cleanName,
            isAutoGroup = false,
            packagesCsv = cleanPkgs.joinToString(","),
            lockedUntilMs = 0L,
            lockedBy = null,
            updatedAtMs = trustedNow
        )
        dao.upsertGroup(entity)

        return@withContext try {
            firestore.collection("devices").document(deviceId)
                .collection("groups").document(groupId)
                .set(
                    mapOf(
                        "groupId" to entity.groupId,
                        "name" to entity.name,
                        "isAutoGroup" to false,
                        "packages" to cleanPkgs,
                        "lockedUntil" to null,
                        "lockedBy" to null,
                        "updatedAt" to FieldValue.serverTimestamp()
                    )
                ).await()
            Result.success(entity)
        } catch (e: Exception) {
            Result.failure(IllegalStateException("Saved locally, but sync failed: ${e.message}"))
        }
    }

    suspend fun deleteCustomGroup(groupId: String): Result<Unit> = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId
            ?: return@withContext Result.failure(IllegalStateException("Sign in first."))
        val existing = dao.getGroup(groupId)
            ?: return@withContext Result.success(Unit)
        if (existing.isAutoGroup) {
            return@withContext Result.failure(IllegalStateException("Auto-groups cannot be deleted."))
        }
        if (existing.lockedUntilMs > serverTime.trustedNowMs()) {
            return@withContext Result.failure(IllegalStateException("Locked groups cannot be deleted."))
        }

        dao.deleteGroup(groupId)
        return@withContext try {
            firestore.collection("devices").document(deviceId)
                .collection("groups").document(groupId).delete().await()
            Result.success(Unit)
        } catch (e: Exception) {
            Result.failure(IllegalStateException("Failed to sync group delete: ${e.message}"))
        }
    }

    suspend fun handleNewlyInstalledPackage(packageName: String) = withContext(Dispatchers.IO) {
        if (AlwaysAllowedPackages.isSystemAlwaysAllowed(context, packageName)) return@withContext
        syncInstalledApps()
    }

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
                break
            }
        }
    }

    suspend fun getRemainingCooldownSeconds(packageName: String): Long = withContext(Dispatchers.IO) {
        val entry = dao.getCooldown(packageName) ?: return@withContext 0L
        val elapsedMs = serverTime.trustedNowMs() - entry.lastRequestedTrustedMs
        val remainingMs = COOLDOWN_MS - elapsedMs
        if (remainingMs > 0L) remainingMs / 1000L else 0L
    }

    suspend fun submitTimeRequest(
        packageName: String,
        appName: String,
        requestType: String,
        requestedMinutes: Int,
        note: String
    ): Result<Unit> = withContext(Dispatchers.IO) {
        val deviceId = prefs.deviceId
            ?: return@withContext Result.failure(IllegalStateException("Phone not signed in."))
        if (!prefs.isPaired) {
            return@withContext Result.failure(IllegalStateException("Phone not paired with dashboard yet."))
        }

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
            Result.failure(IllegalStateException(e.message ?: "Failed to send request."))
        }
    }

    companion object {
        const val COOLDOWN_MS = 10 * 60 * 1000L
    }
}
