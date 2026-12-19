package com.phonecontrol.guard.core

import android.content.Context
import com.phonecontrol.guard.data.PrefsStore

/**
 * Strict Website Whitelist (Allowlist-Only) + Blocked Word Filter Engine:
 * - Only domains on the admin's `allowedDomains` whitelist (and their subdomains) can be visited
 *   in the browser. Every other domain is blocked automatically.
 * - Custom `blockedWords` are blocked in both DNS queries and browser URLs/searches even on allowed sites.
 * - Minimal Android OS connectivity/push infrastructure hosts stay reachable so device telemetry
 *   and system calls never break.
 */
class DomainFilterEngine(
    context: Context,
    private val prefs: PrefsStore
) {
    private val builtInAdultDomains: Set<String> = loadAdultDomains(context)

    // Minimal OS connectivity & push infrastructure hosts (not general web browsing)
    private val systemInfraHosts = setOf(
        "connectivitycheck.gstatic.com",
        "clients3.google.com",
        "mtalk.google.com",
        "fcm.googleapis.com",
        "firestore.googleapis.com",
        "identitytoolkit.googleapis.com",
        "securetoken.googleapis.com",
        "time.android.com"
    )

    private fun loadAdultDomains(context: Context): Set<String> {
        return try {
            context.assets.open("adult_domains.txt").bufferedReader().useLines { lines ->
                lines.map { it.trim().lowercase() }
                    .filter { it.isNotEmpty() && !it.startsWith("#") }
                    .toSet()
            }
        } catch (_: Exception) {
            emptySet()
        }
    }

    private fun matchesDomainSet(host: String, domainSet: Set<String>): Boolean {
        for (entry in domainSet) {
            val clean = normalizeDomain(entry)
            if (clean.isEmpty()) continue
            if (host == clean || host.endsWith(".$clean")) {
                return true
            }
        }
        return false
    }

    private fun normalizeDomain(raw: String): String {
        return raw.trim()
            .lowercase()
            .removePrefix("https://")
            .removePrefix("http://")
            .removePrefix("www.")
            .substringBefore("/")
            .substringBefore(":")
            .trimEnd('.')
    }

    /**
     * Used by local DNS FilterVpnService:
     * Returns (true, reason) if the DNS lookup must be blocked with NXDOMAIN.
     */
    fun isDomainBlocked(rawHost: String): Pair<Boolean, String?> {
        val host = normalizeDomain(rawHost)
        if (host.isEmpty()) return false to null

        if (host in systemInfraHosts) return false to null

        val rules = prefs.getGlobalRules()

        // 1. Always block adult domains if adult filter is enabled
        if (rules.blockAdultSites && matchesDomainSet(host, builtInAdultDomains)) {
            return true to "Blocked adult site"
        }

        // 2. Always block custom blocked words in domain names
        for (word in rules.blockedWords) {
            if (word.length >= 2 && host.contains(word)) {
                return true to "Blocked word: $word"
            }
        }

        // 3. Strict Whitelist: ONLY domains in allowedDomains are permitted
        if (matchesDomainSet(host, rules.allowedDomains)) {
            return false to null
        }

        return true to "Not on allowed websites whitelist: $host"
    }

    /**
     * Used by GuardAccessibilityService to inspect browser URL bar & search text (HTTPS-safe).
     */
    fun isTextOrUrlBlocked(text: String): Pair<Boolean, String?> {
        val trimmed = text.trim().lowercase()
        if (trimmed.length < 3) return false to null

        val rules = prefs.getGlobalRules()

        // 1. Check custom blocked words first (even inside allowed sites/search bars)
        for (word in rules.blockedWords) {
            if (word.length >= 2 && trimmed.contains(word)) {
                return true to "Blocked word: $word"
            }
        }

        // 2. Ignore internal browser chrome pages (newtab, blank)
        if (trimmed.startsWith("about:") || trimmed.startsWith("chrome://")) {
            return false to null
        }

        // 3. Extract hostname from URL bar and enforce strict whitelist
        val hostCandidate = normalizeDomain(trimmed)
        if (hostCandidate.contains(".")) {
            if (rules.blockAdultSites && matchesDomainSet(hostCandidate, builtInAdultDomains)) {
                return true to "Blocked adult site"
            }
            if (!matchesDomainSet(hostCandidate, rules.allowedDomains)) {
                return true to "Site not on whitelist: $hostCandidate"
            }
        }

        return false to null
    }
}
