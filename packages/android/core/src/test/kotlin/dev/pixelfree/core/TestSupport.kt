package dev.pixelfree.core

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import org.junit.jupiter.api.Assertions.assertTrue

const val START_MS = 1764590400000L

class MemoryStorage(
    val map: MutableMap<String, String> = ConcurrentHashMap(),
    var failWrites: Boolean = false,
) : KeyValueStorage {
    override fun getItem(key: String): String? = map[key]

    override fun setItem(key: String, value: String) {
        if (failWrites) throw IllegalStateException("disk full")
        map[key] = value
    }
}

/** Records scheduled delays; never fires. */
class RecordingTimers : Timers {
    val delays = CopyOnWriteArrayList<Long>()

    override fun schedule(delayMs: Long, task: Runnable): Cancellable {
        delays.add(delayMs)
        return Cancellable { }
    }
}

/** A test rig around [PixelfreeCore] with fake clock, scripted transport and in-memory storage. */
class Rig(
    val storage: MemoryStorage = MemoryStorage(),
    val responses: MutableList<TransportResult> = mutableListOf(),
    configure: (PixelfreeConfig.Builder) -> Unit = {},
    val okWhen: () -> Boolean = { true },
) {
    val clock = AtomicLong(START_MS)
    val sent = CopyOnWriteArrayList<Map<String, Any?>>()
    val timers = RecordingTimers()
    val config: PixelfreeConfig = PixelfreeConfig.builder("pk_test_unit", "http://x", "1.0.0")
        .flushAt(1000)
        .flushIntervalMs(0)
        .also(configure)
        .build()
    val core = PixelfreeCore(
        config,
        Transport { json ->
            @Suppress("UNCHECKED_CAST")
            sent.add(Json.parse(json) as Map<String, Any?>)
            when {
                !okWhen() -> TransportResult(503)
                responses.isNotEmpty() -> responses.removeAt(0)
                else -> TransportResult(202)
            }
        },
        storage,
        DeviceInfo("android", "android_views", "15", "phone"),
        Clock { clock.get() },
        null,
        timers,
        SdkInfo("pixelfree-test", "0"),
        RandomSource { 1.0 },
    )

    fun advance(ms: Long) = clock.addAndGet(ms)

    fun flush() {
        core.flush().get(10, TimeUnit.SECONDS)
        idle()
    }

    fun idle() = assertTrue(core.idle(10_000), "core did not become idle")

    @Suppress("UNCHECKED_CAST")
    fun events(): List<Map<String, Any?>> = sent.flatMap { it["events"] as List<Map<String, Any?>> }

    fun types(): List<Any?> = events().map { it["name"] ?: it["type"] }
}

val GRANT = Consent(analytics = true, diagnostics = true, replay = false)
