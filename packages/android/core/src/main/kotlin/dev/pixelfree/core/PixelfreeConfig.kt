package dev.pixelfree.core

/**
 * SDK configuration. Create with [PixelfreeConfig.builder] (Kotlin and Java):
 *
 * ```
 * PixelfreeConfig.builder("pk_live_abc", "https://analytics.example.com", "1.2.0")
 *     .sensitiveScreens("checkout_payment", "login")
 *     .build()
 * ```
 */
public class PixelfreeConfig private constructor(b: Builder) {
    /** Public project key (`pk_…`). Not a secret. */
    public val projectKey: String = b.projectKey

    /** Ingestion base URL, e.g. `https://analytics.example.com`. */
    public val endpoint: String = b.endpoint
    public val appVersion: String = b.appVersion
    public val appBuild: String? = b.appBuild

    /** Send early when this many events are queued. Default 200. */
    public val flushAt: Int = maxOf(1, b.flushAt)

    /** Everything captured in this time goes out as one upload; 0 disables the timer. Default 60 000. */
    public val flushIntervalMs: Long = maxOf(0L, b.flushIntervalMs)

    /**
     * Send what is queued when the app is closed or sent to the background. Default true.
     * With false it is only saved on the device and sent the next time the app is opened: one
     * upload less per visit, but the last minute of users who never come back is never received.
     */
    public val sendOnBackground: Boolean = b.sendOnBackground

    /** Max queued events; the oldest are dropped on overflow. Default 1000. */
    public val maxQueueSize: Int = maxOf(1, b.maxQueueSize)

    /** Max events per request (protocol cap 500). Default 500. */
    public val maxBatchSize: Int = minOf(PROTOCOL_MAX_BATCH, maxOf(1, b.maxBatchSize))

    /** Background time after which a new session starts. Default 30 min. */
    public val sessionTimeoutMs: Long = b.sessionTimeoutMs

    /** Hosts whose requests may be summarized: exact names or `*.example.com`. Empty = none. */
    public val networkHosts: List<String> = b.networkHosts.toList()

    /** Screens where taps, scrolls and layout keyframes are never captured. */
    public val sensitiveScreens: Set<String> = b.sensitiveScreens.toSet()

    /** Log dropped events and transport errors. */
    public val debug: Boolean = b.debug

    /** Custom logger; defaults to stderr when [debug] is on. */
    public val logger: Logger? = b.logger

    public fun toBuilder(): Builder = Builder(projectKey, endpoint, appVersion).also {
        it.appBuild = appBuild
        it.flushAt = flushAt
        it.flushIntervalMs = flushIntervalMs
        it.sendOnBackground = sendOnBackground
        it.maxQueueSize = maxQueueSize
        it.maxBatchSize = maxBatchSize
        it.sessionTimeoutMs = sessionTimeoutMs
        it.networkHosts = networkHosts.toMutableList()
        it.sensitiveScreens = sensitiveScreens.toMutableSet()
        it.debug = debug
        it.logger = logger
    }

    public class Builder(
        internal val projectKey: String,
        internal val endpoint: String,
        internal val appVersion: String,
    ) {
        internal var appBuild: String? = null
        internal var flushAt: Int = 200
        internal var flushIntervalMs: Long = 60_000
        internal var sendOnBackground: Boolean = true
        internal var maxQueueSize: Int = 1000
        internal var maxBatchSize: Int = PROTOCOL_MAX_BATCH
        internal var sessionTimeoutMs: Long = 30 * 60 * 1000L
        internal var networkHosts: MutableList<String> = mutableListOf()
        internal var sensitiveScreens: MutableSet<String> = mutableSetOf()
        internal var debug: Boolean = false
        internal var logger: Logger? = null

        public fun appBuild(value: String?): Builder = apply { appBuild = value }
        public fun flushAt(value: Int): Builder = apply { flushAt = value }
        public fun flushIntervalMs(value: Long): Builder = apply { flushIntervalMs = value }
        public fun sendOnBackground(value: Boolean): Builder = apply { sendOnBackground = value }
        public fun maxQueueSize(value: Int): Builder = apply { maxQueueSize = value }
        public fun maxBatchSize(value: Int): Builder = apply { maxBatchSize = value }
        public fun sessionTimeoutMs(value: Long): Builder = apply { sessionTimeoutMs = value }
        public fun networkHosts(hosts: Collection<String>): Builder = apply { networkHosts = hosts.toMutableList() }
        public fun networkHosts(vararg hosts: String): Builder = apply { networkHosts = hosts.toMutableList() }
        public fun sensitiveScreens(screens: Collection<String>): Builder = apply { sensitiveScreens = screens.toMutableSet() }
        public fun sensitiveScreens(vararg screens: String): Builder = apply { sensitiveScreens = screens.toMutableSet() }
        public fun debug(value: Boolean): Builder = apply { debug = value }
        public fun logger(value: Logger?): Builder = apply { logger = value }
        public fun build(): PixelfreeConfig = PixelfreeConfig(this)
    }

    public companion object {
        public const val PROTOCOL_MAX_BATCH: Int = 500

        @JvmStatic
        public fun builder(projectKey: String, endpoint: String, appVersion: String): Builder =
            Builder(projectKey, endpoint, appVersion)
    }
}
