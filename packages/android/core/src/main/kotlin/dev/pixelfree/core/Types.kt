package dev.pixelfree.core

import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit

/** Consent state for the three independent purposes (protocol/consent.md). All default to `false`. */
public data class Consent @JvmOverloads constructor(
    val analytics: Boolean = false,
    val diagnostics: Boolean = false,
    val replay: Boolean = false,
) {
    public companion object {
        @JvmField public val NONE: Consent = Consent(false, false, false)
        @JvmField public val ALL: Consent = Consent(true, true, true)
    }
}

/** `start_kind` of a `startup_summary` (protocol §4d). */
public enum class StartKind(public val wire: String) {
    COLD("cold"),
    WARM("warm"),
}

/** Layout node kinds allowed by protocol §4b. */
public object LayoutKind {
    public const val BUTTON: String = "button"
    public const val TEXT: String = "text"
    public const val IMAGE: String = "image"
    public const val INPUT: String = "input"
    public const val LIST: String = "list"
    public const val CARD: String = "card"
    public const val CONTAINER: String = "container"
    public const val OTHER: String = "other"
}

/** Viewport in logical px (dp on Android). */
public data class Viewport(val w: Double, val h: Double)

/** One developer-registered component, normalized by the viewport (protocol §4b). */
public data class LayoutNode(
    val id: String?,
    val kind: String?,
    val x: Double,
    val y: Double,
    val w: Double,
    val h: Double,
)

/** Envelope `device` block. `osVersion` must be a major version only; no device model. */
public data class DeviceInfo @JvmOverloads constructor(
    val platform: String,
    val uiToolkit: String,
    val osVersion: String? = null,
    val formFactor: String? = null,
)

/** Envelope `sdk` block. */
public data class SdkInfo(val name: String, val version: String) {
    public companion object {
        @JvmField public val DEFAULT: SdkInfo = SdkInfo("pixelfree-kotlin-core", "0.1.0")
    }
}

/** Result of one HTTP attempt. Use status `0` for network errors / no response. */
public class TransportResult @JvmOverloads constructor(
    public val status: Int,
    /** Parsed `Retry-After` in ms (see [RetryAfter.parse]). */
    public val retryAfterMs: Long? = null,
) {
    override fun toString(): String = "TransportResult(status=$status, retryAfterMs=$retryAfterMs)"

    public companion object {
        @JvmStatic public fun of(status: Int): TransportResult = TransportResult(status)
    }
}

/**
 * Sends one serialized batch (JSON for `POST {endpoint}/v1/events/batch`).
 * Called synchronously on the SDK's worker thread, never on the caller's thread; may block.
 * Throwing is treated as a network error.
 */
public fun interface Transport {
    public fun send(batchJson: String): TransportResult
}

/**
 * App-private key/value storage. Called on SDK worker threads only (except [getItem] during
 * [PixelfreeCore.init], which runs on the thread that calls it). Failures are tolerated.
 */
public interface KeyValueStorage {
    public fun getItem(key: String): String?
    public fun setItem(key: String, value: String)
}

/** Wall clock in epoch ms. */
public fun interface Clock {
    public fun nowMs(): Long

    public companion object {
        @JvmField public val SYSTEM: Clock = Clock { System.currentTimeMillis() }
    }
}

/** UUID source for event, session, batch and anonymous ids. */
public fun interface IdGenerator {
    public fun uuid(): String

    public companion object {
        @JvmField public val RANDOM: IdGenerator = IdGenerator { UUID.randomUUID().toString() }
    }
}

/** Uniform random number in [0, 1) used for backoff jitter. */
public fun interface RandomSource {
    public fun nextDouble(): Double

    public companion object {
        @JvmField public val DEFAULT: RandomSource = RandomSource { Math.random() }
    }
}

/** Handle for a scheduled task. */
public fun interface Cancellable {
    public fun cancel()
}

/** One-shot timer facility. Tests pass a no-op or manual implementation. */
public fun interface Timers {
    public fun schedule(delayMs: Long, task: Runnable): Cancellable
}

/** Diagnostic logger (only used when `debug` is enabled or a logger is configured). */
public fun interface Logger {
    public fun log(message: String, error: Throwable?)

    public companion object {
        @JvmField public val STDERR: Logger = Logger { message, error ->
            System.err.println("[pixelfree] $message" + (error?.let { " ($it)" } ?: ""))
        }
    }
}

/** Counters for dropped / sent data (read-only snapshot). */
public data class SdkStats(
    val droppedInvalid: Long,
    val droppedOverflow: Long,
    val droppedRejected: Long,
    val sentBatches: Long,
)

/** Default [Timers] backed by a single daemon scheduler thread. */
internal class DefaultTimers : Timers {
    private val exec = ScheduledThreadPoolExecutor(1, daemonThreads("pixelfree-timer")).apply {
        removeOnCancelPolicy = true
    }

    override fun schedule(delayMs: Long, task: Runnable): Cancellable {
        val f = exec.schedule(task, delayMs.coerceAtLeast(0), TimeUnit.MILLISECONDS)
        return Cancellable { f.cancel(false) }
    }

    fun shutdown() {
        exec.shutdownNow()
    }
}

internal fun daemonThreads(name: String): ThreadFactory {
    val base = Executors.defaultThreadFactory()
    return ThreadFactory { r ->
        base.newThread(r).apply {
            this.name = name
            isDaemon = true
        }
    }
}
