package com.phonecontrol.guard.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "app_policies")
data class AppPolicyEntity(
    @PrimaryKey val packageName: String,
    val appName: String,
    val versionName: String,
    val category: String = "Other",
    val isSystemApp: Boolean,
    val isAlwaysAllowedSystem: Boolean,
    val isNewPending: Boolean,
    val blocked: Boolean,
    val timeoutUntilMs: Long = 0L,
    val selfLockUntilMs: Long = 0L,
    val alwaysAllowed: Boolean,
    val dailyLimitMinutes: Int,
    val scheduleEnabled: Boolean,
    val blockedStartHour: Int,
    val blockedStartMinute: Int,
    val blockedEndHour: Int,
    val blockedEndMinute: Int,
    val usedTodayMinutes: Int,
    val usageDateKey: String,
    val installedAtMs: Long,
    val updatedAtMs: Long
)

@Entity(tableName = "app_groups")
data class AppGroupEntity(
    @PrimaryKey val groupId: String,
    val name: String,
    val isAutoGroup: Boolean,
    val packagesCsv: String,
    val lockedUntilMs: Long = 0L,
    val lockedBy: String? = null,
    val updatedAtMs: Long = 0L
) {
    fun packageList(): List<String> =
        packagesCsv.split(",").map { it.trim() }.filter { it.isNotEmpty() }
}

@Entity(tableName = "active_grants")
data class ActiveGrantEntity(
    @PrimaryKey val packageName: String,
    val appName: String,
    val grantType: String, // "minutes" | "day_pass"
    val minutesGranted: Int,
    val grantedAtMs: Long,
    val expiresAtMs: Long,
    val requestId: String,
    val revoked: Boolean
)

@Entity(tableName = "request_cooldowns")
data class RequestCooldownEntity(
    @PrimaryKey val packageName: String,
    val lastRequestedTrustedMs: Long
)

@Entity(tableName = "pending_events")
data class PendingEventEntity(
    @PrimaryKey val eventId: String,
    val type: String,
    val detail: String,
    val packageName: String?,
    val severity: String, // "info" | "warning" | "critical"
    val createdAtMs: Long
)
