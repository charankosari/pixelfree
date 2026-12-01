package dev.pixelfree.core

import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/**
 * URL → (host, route template) as specified in protocol §4d. Pure string handling,
 * identical to every other SDK and verified by the conformance scenarios.
 */
public object NetworkRules {
    private val URL_RE = Regex("^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?//([^/?#]*)([^?#]*)")
    private val PORT_RE = Regex(":\\d*\\z")
    private val HOST_RE = Regex("[a-z0-9.-]{1,253}")
    private val SAFE_SEGMENT = Regex("[A-Za-z0-9_.-]+")
    private val DIGITS = Regex("\\d+")
    private val UUID_SEG = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
    private val HEX8 = Regex("[0-9a-fA-F]{8,}")
    private val QUERY_OR_FRAGMENT = Regex("[?#]")
    private const val MAX_SEGMENTS = 8
    private const val MAX_ROUTE = 128
    private val HTTP_METHODS = setOf("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")

    /** Upper-cases and maps anything unknown to `OTHER`. */
    @JvmStatic
    public fun normalizeMethod(method: String?): String {
        val m = (method ?: "").uppercase(Locale.ROOT)
        return if (m in HTTP_METHODS) m else "OTHER"
    }

    /** Lower-cased hostname without credentials or port; null if [url] is not absolute. */
    @JvmStatic
    public fun hostOf(url: String?): String? {
        val m = URL_RE.find(url ?: return null) ?: return null
        var authority = m.groupValues[1]
        val at = authority.lastIndexOf('@')
        if (at >= 0) authority = authority.substring(at + 1)
        if (authority.startsWith("[")) return null // IPv6 literals are not supported as hosts
        val host = authority.replace(PORT_RE, "").lowercase(Locale.ROOT)
        return if (HOST_RE.matches(host)) host else null
    }

    /** `exact.host` or `*.suffix` (subdomains only, not the apex). */
    @JvmStatic
    public fun hostAllowed(host: String, allow: Collection<String>): Boolean {
        for (rule in allow) {
            val r = rule.lowercase(Locale.ROOT)
            if (r.startsWith("*.")) {
                if (host.endsWith(r.substring(1)) && host.length > r.length - 1) return true
            } else if (host == r) {
                return true
            }
        }
        return false
    }

    private fun templateSegment(seg: String): String =
        if (DIGITS.matches(seg) || UUID_SEG.matches(seg) || HEX8.matches(seg) || seg.length > 32 || !SAFE_SEGMENT.matches(seg)) {
            ":id"
        } else {
            seg
        }

    /** Path template: ids replaced by `:id`, ≤ 8 segments (+ `:rest`), ≤ 128 chars. */
    @JvmStatic
    public fun templateRoute(url: String?): String {
        val u = url ?: ""
        val m = URL_RE.find(u)
        val path = m?.groupValues?.get(2) ?: u.split(QUERY_OR_FRAGMENT, 2)[0]
        val segs = path.split('/').filter { it.isNotEmpty() }.map(::templateSegment).toMutableList()
        var rest = false
        if (segs.size > MAX_SEGMENTS) {
            while (segs.size > MAX_SEGMENTS) segs.removeAt(segs.size - 1)
            rest = true
        }
        fun build() = "/" + (if (rest) segs + ":rest" else segs).joinToString("/")
        var route = build()
        while (route.length > MAX_ROUTE && segs.isNotEmpty()) {
            segs.removeAt(segs.size - 1)
            rest = true
            route = build()
        }
        return route
    }
}

/** `Retry-After` header parsing: delay-seconds or an HTTP date. */
public object RetryAfter {
    private val NUMERIC = Regex("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")

    /** Returns the delay in ms, or null when absent/unparseable. */
    @JvmStatic
    @JvmOverloads
    public fun parse(value: String?, nowMs: Long = System.currentTimeMillis()): Long? {
        if (value.isNullOrBlank()) return null
        val t = value.trim()
        if (NUMERIC.matches(t)) {
            val secs = t.toDouble()
            return if (!secs.isNaN() && !secs.isInfinite() && secs >= 0) Math.round(secs * 1000) else null
        }
        for (pattern in arrayOf("EEE, dd MMM yyyy HH:mm:ss zzz", "EEEE, dd-MMM-yy HH:mm:ss zzz", "EEE MMM d HH:mm:ss yyyy")) {
            val f = SimpleDateFormat(pattern, Locale.US).apply {
                timeZone = TimeZone.getTimeZone("GMT")
                isLenient = false
            }
            val pos = ParsePosition(0)
            val d = f.parse(t, pos) ?: continue
            return maxOf(0L, d.time - nowMs)
        }
        return null
    }
}
