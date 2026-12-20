package com.phonecontrol.guard.data

import android.content.Context
import android.content.SharedPreferences
import com.phonecontrol.guard.BuildConfig

data class CachedGlobalRules(
    val allowedDomains: Set<String> = emptySet(),
    val blockedWords: Set<String> = emptySet(),
    val blockAdultSites: Boolean = true,
    val blockPlayStore: Boolean = false,
    val blockApkInstalls: Boolean = false,
    val autoLockNewApps: Boolean = false,
    val alwaysAllowedPackages: Set<String> = emptySet()
)

class PrefsStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("phone_control_prefs", Context.MODE_PRIVATE)

    var deviceId: String?
        get() = prefs.getString("device_id", null)
        set(value) = prefs.edit().putString("device_id", value).apply()

    var deviceName: String
        get() = prefs.getString("device_name", "") ?: ""
        set(value) = prefs.edit().putString("device_name", value).apply()

    var ownerName: String
        get() = prefs.getString("owner_name", "") ?: ""
        set(value) = prefs.edit().putString("owner_name", value).apply()

    val isSignedIn: Boolean
        get() = !deviceId.isNullOrBlank()

    /** True ONLY after the web dashboard has paired this device (devices/{deviceId}.paired == true). */
    var isPaired: Boolean
        get() = prefs.getBoolean("is_paired_with_dashboard", false) && !deviceId.isNullOrBlank()
        set(value) = prefs.edit().putBoolean("is_paired_with_dashboard", value).apply()

    var pairingCode: String?
        get() = prefs.getString("pairing_code", null)
        set(value) = prefs.edit().putString("pairing_code", value).apply()

    var functionsBaseUrl: String
        get() = prefs.getString("functions_base_url", BuildConfig.FUNCTIONS_BASE_URL)
            ?.ifBlank { BuildConfig.FUNCTIONS_BASE_URL }
            ?: BuildConfig.FUNCTIONS_BASE_URL
        set(value) = prefs.edit().putString("functions_base_url", value.trimEnd('/')).apply()

    var fcmToken: String?
        get() = prefs.getString("fcm_token", null)
        set(value) = prefs.edit().putString("fcm_token", value).apply()

    var darkMode: Boolean
        get() = prefs.getBoolean("dark_mode", true)
        set(value) = prefs.edit().putBoolean("dark_mode", value).apply()

    // Authoritative Server Time Anchor
    var syncedServerEpochMs: Long
        get() = prefs.getLong("synced_server_epoch_ms", 0L)
        set(value) = prefs.edit().putLong("synced_server_epoch_ms", value).apply()

    var syncedElapsedRealtimeMs: Long
        get() = prefs.getLong("synced_elapsed_realtime_ms", 0L)
        set(value) = prefs.edit().putLong("synced_elapsed_realtime_ms", value).apply()

    var lastKnownTrustedEpochMs: Long
        get() = prefs.getLong("last_known_trusted_epoch_ms", 0L)
        set(value) = prefs.edit().putLong("last_known_trusted_epoch_ms", value).apply()

    fun saveGlobalRules(rules: CachedGlobalRules) {
        prefs.edit()
            .putStringSet("allowed_domains", rules.allowedDomains)
            .putStringSet("blocked_words", rules.blockedWords)
            .putBoolean("block_adult_sites", rules.blockAdultSites)
            .putBoolean("block_play_store", rules.blockPlayStore)
            .putBoolean("block_apk_installs", rules.blockApkInstalls)
            .putBoolean("auto_lock_new_apps", rules.autoLockNewApps)
            .putStringSet("always_allowed_packages", rules.alwaysAllowedPackages)
            .apply()
    }

    fun getGlobalRules(): CachedGlobalRules {
        return CachedGlobalRules(
            allowedDomains = prefs.getStringSet("allowed_domains", emptySet())?.toSet() ?: emptySet(),
            blockedWords = prefs.getStringSet("blocked_words", emptySet())?.toSet() ?: emptySet(),
            blockAdultSites = prefs.getBoolean("block_adult_sites", true),
            blockPlayStore = prefs.getBoolean("block_play_store", false),
            blockApkInstalls = prefs.getBoolean("block_apk_installs", false),
            autoLockNewApps = prefs.getBoolean("auto_lock_new_apps", false),
            alwaysAllowedPackages = prefs.getStringSet("always_allowed_packages", emptySet())?.toSet() ?: emptySet()
        )
    }

    fun getLastPerm(key: String): Boolean = prefs.getBoolean("perm_last_$key", false)
    fun setLastPerm(key: String, value: Boolean) {
        prefs.edit().putBoolean("perm_last_$key", value).apply()
    }
}
