package com.phonecontrol.guard.core

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

/**
 * Auto-categorizes user-installed apps into 5 clean App Groups:
 * Social, Video, Games, Browsers, Other.
 * System apps & always-whitelisted apps are hidden and never grouped.
 */
object AppCategoryMapper {

    const val CAT_SOCIAL = "Social"
    const val CAT_VIDEO = "Video"
    const val CAT_GAMES = "Games"
    const val CAT_BROWSERS = "Browsers"
    const val CAT_OTHER = "Other"

    val AUTO_CATEGORIES = listOf(CAT_SOCIAL, CAT_VIDEO, CAT_GAMES, CAT_BROWSERS, CAT_OTHER)

    fun autoGroupId(category: String): String = "auto_${category.lowercase()}"

    private val knownSocial = setOf(
        "com.instagram.android",
        "com.snapchat.android",
        "com.zhiliaoapp.musically",
        "com.ss.android.ugc.trill",
        "com.facebook.katana",
        "com.facebook.orca",
        "com.twitter.android",
        "com.reddit.frontpage",
        "com.discord",
        "com.whatsapp",
        "org.telegram.messenger",
        "com.pinterest",
        "com.linkedin.android",
        "com.threads.android",
        "com.instagram.barcelona"
    )

    private val knownVideo = setOf(
        "com.google.android.youtube",
        "com.netflix.mediaclient",
        "tv.twitch.android.app",
        "com.disney.disneyplus",
        "com.amazon.avod.thirdpartyclient",
        "com.hulu.plus",
        "com.hbo.hbonow",
        "com.wbd.stream",
        "com.vimeo.android.videoapp"
    )

    private val knownBrowsers = setOf(
        "com.android.chrome",
        "com.chrome.beta",
        "com.chrome.dev",
        "org.mozilla.firefox",
        "com.sec.android.app.sbrowser",
        "com.microsoft.emmx",
        "com.brave.browser",
        "com.opera.browser",
        "com.opera.mini.native",
        "com.duckduckgo.mobile.android",
        "com.vivaldi.browser"
    )

    fun detectInstalledBrowsers(context: Context): Set<String> {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        val resolved = context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL)
        return resolved.mapNotNull { it.activityInfo?.packageName }.toSet() + knownBrowsers
    }

    fun classify(appInfo: ApplicationInfo, browserPackages: Set<String>): String {
        val pkg = appInfo.packageName
        if (pkg in browserPackages) return CAT_BROWSERS
        if (pkg in knownSocial) return CAT_SOCIAL
        if (pkg in knownVideo) return CAT_VIDEO

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            when (appInfo.category) {
                ApplicationInfo.CATEGORY_GAME -> return CAT_GAMES
                ApplicationInfo.CATEGORY_SOCIAL -> return CAT_SOCIAL
                ApplicationInfo.CATEGORY_VIDEO -> return CAT_VIDEO
            }
        }

        @Suppress("DEPRECATION")
        if ((appInfo.flags and ApplicationInfo.FLAG_IS_GAME) != 0) {
            return CAT_GAMES
        }

        return CAT_OTHER
    }
}
