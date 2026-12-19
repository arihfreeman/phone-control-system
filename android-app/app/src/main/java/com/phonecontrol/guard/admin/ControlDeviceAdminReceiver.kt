package com.phonecontrol.guard.admin

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.UserManager

/**
 * Optional Device Owner Mode (provisioned via ADB):
 * Truly locks uninstall, Safe Mode, Factory Reset, Private DNS, Date & Time,
 * Guest/Work profiles, APK sideloading, and enforces Always-On VPN.
 *
 * Provisioning command (run once on a phone with no Google/work accounts signed in yet):
 *   adb shell dpm set-device-owner com.phonecontrol.guard/.admin.ControlDeviceAdminReceiver
 */
class ControlDeviceAdminReceiver : DeviceAdminReceiver() {

    override fun onEnabled(context: Context, intent: Intent) {
        super.onEnabled(context, intent)
        applyHardenedPoliciesIfDeviceOwner(context)
    }

    override fun onProfileProvisioningComplete(context: Context, intent: Intent) {
        super.onProfileProvisioningComplete(context, intent)
        applyHardenedPoliciesIfDeviceOwner(context)
    }

    companion object {
        const val ADB_SET_DEVICE_OWNER_CMD =
            "adb shell dpm set-device-owner com.phonecontrol.guard/.admin.ControlDeviceAdminReceiver"

        fun componentName(context: Context): ComponentName =
            ComponentName(context, ControlDeviceAdminReceiver::class.java)

        fun applyHardenedPoliciesIfDeviceOwner(context: Context): Boolean {
            val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                ?: return false
            if (!dpm.isDeviceOwnerApp(context.packageName)) return false

            val admin = componentName(context)

            // 1. Truly lock uninstall of Phone Control app
            dpm.setUninstallBlocked(admin, context.packageName, true)

            // 2. Block Safe Mode, Factory Reset, Guest/Work profiles, Private DNS, Date & Time, VPN changes, APK installs
            val restrictions = mutableListOf(
                UserManager.DISALLOW_SAFE_BOOT,
                UserManager.DISALLOW_FACTORY_RESET,
                UserManager.DISALLOW_ADD_USER,
                UserManager.DISALLOW_CONFIG_VPN,
                UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES,
                UserManager.DISALLOW_CONFIG_DATE_TIME
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                restrictions.add(UserManager.DISALLOW_ADD_MANAGED_PROFILE)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                restrictions.add(UserManager.DISALLOW_CONFIG_PRIVATE_DNS)
                restrictions.add(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)
            }

            for (restriction in restrictions) {
                try {
                    dpm.addUserRestriction(admin, restriction)
                } catch (_: Exception) {
                }
            }

            // 3. Enforce Always-On Local Filter VPN
            try {
                dpm.setAlwaysOnVpnPackage(admin, context.packageName, false)
            } catch (_: Exception) {
            }

            return true
        }
    }
}
