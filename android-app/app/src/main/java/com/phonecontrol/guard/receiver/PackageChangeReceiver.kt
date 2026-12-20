package com.phonecontrol.guard.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.phonecontrol.guard.PhoneControlApp
import com.phonecontrol.guard.core.FirebaseSyncManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Syncs newly installed user apps into the app list and auto-groups without blocking on install.
 */
class PackageChangeReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val pkg = intent.data?.schemeSpecificPart ?: return
        if (pkg == context.packageName) return

        val app = PhoneControlApp.instance
        if (!app.prefs.isSignedIn) return

        if (action == Intent.ACTION_PACKAGE_ADDED &&
            !intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)
        ) {
            val pending = goAsync()
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            scope.launch {
                try {
                    val sync = FirebaseSyncManager(
                        context,
                        app.db.dao(),
                        app.prefs,
                        app.serverTime,
                        scope
                    )
                    sync.handleNewlyInstalledPackage(pkg)
                } finally {
                    pending.finish()
                }
            }
        }
    }
}
