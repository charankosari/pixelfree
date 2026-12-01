package dev.pixelfree.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class PersistenceTest {
    private val grantReplay = Consent(analytics = true, diagnostics = false, replay = true)

    @Test
    fun `ignores corrupted stored queue without throwing`() {
        val storage = MemoryStorage()
        storage.map[PixelfreeCore.KEY_QUEUE] = "{not json"
        storage.map[PixelfreeCore.KEY_CONSENT] = Json.write(mapOf("analytics" to true, "diagnostics" to false, "replay" to true))
        val r = Rig(storage = storage)
        r.core.init()
        r.flush()
        assertEquals(listOf<Any?>("session_start"), r.types())
    }

    @Test
    fun `keeps working in memory when storage writes fail`() {
        val r = Rig(storage = MemoryStorage(failWrites = true))
        r.core.init()
        r.core.setConsent(grantReplay)
        r.core.track("still_works")
        r.idle()
        r.flush()
        assertEquals(listOf<Any?>("session_start", "still_works"), r.types())
    }

    @Test
    fun `caps a restored queue to maxQueueSize (oldest dropped)`() {
        val storage = MemoryStorage()
        val a = Rig(storage = storage, okWhen = { false })
        a.core.init()
        a.core.setConsent(Consent(analytics = true))
        for (i in 0 until 9) a.core.track("e$i")
        a.core.onBackground()
        a.idle()
        a.core.dispose()

        val b = Rig(storage = storage, configure = { it.maxQueueSize(3) })
        b.core.init()
        b.flush()
        // 11 stored -> capped to 3 on restore; the new session_start then evicts the oldest again.
        assertEquals(listOf<Any?>("e8", "app_background", "session_start"), b.types())
    }

    @Test
    fun `strips coordinates from restored taps when replay was revoked before init`() {
        val storage = MemoryStorage()
        val a = Rig(storage = storage, okWhen = { false })
        a.core.init()
        a.core.setConsent(grantReplay)
        a.core.screen("home")
        a.core.tap("buy", 0.5, 0.5)
        a.core.onBackground()
        a.idle()
        a.core.dispose()

        val b = Rig(storage = storage)
        b.core.setConsent(Consent(analytics = true)) // decided before init completes
        b.core.init()
        b.flush()
        val tap = b.events().first { it["type"] == "tap" }
        assertFalse(tap.containsKey("x"))
        assertFalse(tap.containsKey("y"))
    }

    @Test
    fun `pending batch id survives a restart after a failed send`() {
        val storage = MemoryStorage()
        val a = Rig(storage = storage, okWhen = { false })
        a.core.init()
        a.core.setConsent(Consent(analytics = true))
        a.core.track("x")
        a.flush()
        val batchId = a.sent.single()["batch_id"]
        a.core.dispose()

        val b = Rig(storage = storage)
        b.core.init()
        b.flush()
        assertEquals(batchId, b.sent.first()["batch_id"])
        assertEquals(listOf<Any?>("session_start", "x"), (b.sent.first()["events"] as List<Map<String, Any?>>).map { it["name"] ?: it["type"] })
        assertEquals(a.sent.single()["events"].let { (it as List<Map<String, Any?>>).map { e -> e["id"] } },
            (b.sent.first()["events"] as List<Map<String, Any?>>).map { it["id"] })
    }

    @Test
    fun `acknowledged batches are removed from storage immediately`() {
        val r = Rig()
        r.core.init()
        r.core.setConsent(Consent(analytics = true))
        r.core.track("x")
        r.flush()
        val stored = Json.parse(r.storage.map[PixelfreeCore.KEY_QUEUE]!!) as Map<*, *>
        assertTrue((stored["entries"] as List<*>).isEmpty())
        assertEquals(null, stored["pending"])
    }

    @Test
    fun `ordinary enqueues are persisted with a debounce, background immediately`() {
        // Offline: backgrounding also triggers a flush, which must not empty the queue here.
        val r = Rig(okWhen = { false })
        r.core.init()
        r.core.setConsent(Consent(analytics = true))
        r.idle()
        val afterConsent = r.storage.map[PixelfreeCore.KEY_QUEUE]
        r.core.track("x")
        r.idle()
        assertEquals(afterConsent, r.storage.map[PixelfreeCore.KEY_QUEUE], "track() must not write synchronously")
        assertTrue(r.timers.delays.contains(PixelfreeCore.PERSIST_DEBOUNCE_MS))
        r.core.onBackground()
        r.idle()
        val stored = Json.parse(r.storage.map[PixelfreeCore.KEY_QUEUE]!!) as Map<*, *>
        val names = (stored["entries"] as List<Map<*, *>>).map { (it["e"] as Map<*, *>).let { e -> e["name"] ?: e["type"] } }
        assertEquals(listOf<Any?>("session_start", "x", "app_background"), names)
    }

    @Test
    fun `stored events keep the anon id they were captured under`() {
        val storage = MemoryStorage()
        val a = Rig(storage = storage, okWhen = { false })
        a.core.init()
        a.core.setConsent(Consent(analytics = true))
        val first = a.core.getAnonId()
        a.core.reset()
        a.idle()
        a.core.dispose()

        val b = Rig(storage = storage)
        b.core.init()
        b.flush()
        val anons = b.sent.map { it["anon_id"] }
        assertNotNull(first)
        assertEquals(first, anons.first())
        assertTrue(anons.toSet().size == 2)
    }
}
