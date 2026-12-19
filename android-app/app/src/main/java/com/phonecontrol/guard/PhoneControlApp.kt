package com.phonecontrol.guard

import android.app.Application
import com.phonecontrol.guard.data.ControlDatabase
import com.phonecontrol.guard.data.PrefsStore
import com.phonecontrol.guard.core.ServerTimeManager

class PhoneControlApp : Application() {

    lateinit var db: ControlDatabase
        private set
    lateinit var prefs: PrefsStore
        private set
    lateinit var serverTime: ServerTimeManager
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        prefs = PrefsStore(this)
        db = ControlDatabase.getInstance(this)
        serverTime = ServerTimeManager(prefs)
    }

    companion object {
        @Volatile
        lateinit var instance: PhoneControlApp
            private set
    }
}
