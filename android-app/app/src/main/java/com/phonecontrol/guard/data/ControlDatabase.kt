package com.phonecontrol.guard.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [
        AppPolicyEntity::class,
        AppGroupEntity::class,
        ActiveGrantEntity::class,
        RequestCooldownEntity::class,
        PendingEventEntity::class
    ],
    version = 3,
    exportSchema = false
)
abstract class ControlDatabase : RoomDatabase() {
    abstract fun dao(): ControlDao

    companion object {
        @Volatile
        private var INSTANCE: ControlDatabase? = null

        fun getInstance(context: Context): ControlDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    ControlDatabase::class.java,
                    "phone_control_offline.db"
                ).fallbackToDestructiveMigration().build().also { INSTANCE = it }
            }
        }
    }
}
