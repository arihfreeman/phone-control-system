package com.phonecontrol.guard.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query

@Dao
interface ControlDao {

    // App Policies
    @Query("SELECT * FROM app_policies ORDER BY appName ASC")
    suspend fun getAllPolicies(): List<AppPolicyEntity>

    @Query("SELECT * FROM app_policies WHERE packageName = :pkg LIMIT 1")
    suspend fun getPolicy(pkg: String): AppPolicyEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertPolicy(policy: AppPolicyEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertPolicies(policies: List<AppPolicyEntity>)

    @Query("UPDATE app_policies SET usedTodayMinutes = :minutes, usageDateKey = :dateKey WHERE packageName = :pkg")
    suspend fun updateUsage(pkg: String, minutes: Int, dateKey: String)

    @Query("UPDATE app_policies SET selfLockUntilMs = :untilMs, updatedAtMs = :updatedAtMs WHERE packageName = :pkg")
    suspend fun updateSelfLock(pkg: String, untilMs: Long, updatedAtMs: Long)

    // App Groups (Auto-Groups & Custom Groups)
    @Query("SELECT * FROM app_groups ORDER BY isAutoGroup DESC, name ASC")
    suspend fun getAllGroups(): List<AppGroupEntity>

    @Query("SELECT * FROM app_groups WHERE groupId = :groupId LIMIT 1")
    suspend fun getGroup(groupId: String): AppGroupEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertGroup(group: AppGroupEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertGroups(groups: List<AppGroupEntity>)

    @Query("DELETE FROM app_groups WHERE groupId = :groupId")
    suspend fun deleteGroup(groupId: String)

    @Query("DELETE FROM app_groups")
    suspend fun clearGroups()

    // Active Grants
    @Query("SELECT * FROM active_grants WHERE packageName = :pkg LIMIT 1")
    suspend fun getGrant(pkg: String): ActiveGrantEntity?

    @Query("SELECT * FROM active_grants")
    suspend fun getAllGrants(): List<ActiveGrantEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertGrant(grant: ActiveGrantEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertGrants(grants: List<ActiveGrantEntity>)

    @Query("DELETE FROM active_grants WHERE packageName = :pkg")
    suspend fun deleteGrant(pkg: String)

    @Query("DELETE FROM active_grants")
    suspend fun clearGrants()

    // 10-minute Request Cooldowns (offline-safe)
    @Query("SELECT * FROM request_cooldowns WHERE packageName = :pkg LIMIT 1")
    suspend fun getCooldown(pkg: String): RequestCooldownEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertCooldown(cooldown: RequestCooldownEntity)

    // Offline Tamper Event Queue
    @Query("SELECT * FROM pending_events ORDER BY createdAtMs ASC LIMIT 50")
    suspend fun getPendingEvents(): List<PendingEventEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertPendingEvent(event: PendingEventEntity)

    @Query("DELETE FROM pending_events WHERE eventId = :eventId")
    suspend fun deletePendingEvent(eventId: String)
}
