package dev.pixelfree.core

import org.junit.jupiter.api.Assertions.assertDoesNotThrow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class DeliveryTest {
    private fun started(rig: Rig, consent: Consent = GRANT): Rig {
        rig.core.init()
        rig.core.setConsent(consent)
        rig.idle()
        return rig
    }

    @Test
    fun `401 drops the batch and pauses sending`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(401))))
        r.flush()
        r.core.track("after_pause")
        r.flush()
        assertEquals(1, r.sent.size)
        assertEquals(1, r.core.queueSize())
        assertEquals(1L, r.core.stats().droppedRejected)
    }

    @Test
    fun `413 splits the batch in half and retries`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(413))))
        repeat(6) { r.core.track("e") }
        r.flush()
        // 7 events (session_start + 6) → 413 → halves to 3, then the limit resets after success.
        assertEquals(listOf(7, 3, 4), r.sent.map { (it["events"] as List<*>).size })
        assertEquals(0, r.core.queueSize())
    }

    @Test
    fun `413 on a single event drops it`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(413))))
        r.flush()
        assertEquals(1, r.sent.size)
        assertEquals(0, r.core.queueSize())
    }

    @Test
    fun `429 honours Retry-After even on explicit flush`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(429, 10_000))))
        r.flush()
        r.flush()
        assertEquals(1, r.sent.size)
        assertTrue(r.timers.delays.contains(10_000L))
        r.advance(10_000)
        r.flush()
        assertEquals(2, r.sent.size)
        assertEquals(0, r.core.queueSize())
    }

    @Test
    fun `429 without Retry-After waits the default 60 s`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(429))))
        r.flush()
        assertTrue(r.timers.delays.contains(60_000L))
        r.advance(59_999)
        r.flush()
        assertEquals(1, r.sent.size)
    }

    @Test
    fun `5xx keeps the same batch_id and schedules exponential backoff`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(500), TransportResult(503))))
        r.flush()
        r.flush()
        r.flush()
        assertEquals(3, r.sent.size)
        assertEquals(1, r.sent.map { it["batch_id"] }.toSet().size)
        // 1000 ms entries include the queue-persist debounce; the backoff sequence is 1000 then 2000.
        val ms = r.timers.delays.toList()
        assertEquals(listOf(2000L), ms.filter { it != 1000L })
        assertTrue(ms.indexOf(2000L) > ms.indexOf(1000L))
        assertEquals(0, r.core.queueSize())
    }

    @Test
    fun `network errors and transport exceptions are retried`() {
        var calls = 0
        val rig = Rig(okWhen = { ++calls > 2 })
        started(rig)
        rig.flush() // 503
        rig.flush() // 503
        rig.flush() // ok
        assertEquals(1, rig.sent.map { it["batch_id"] }.toSet().size)
        assertEquals(0, rig.core.queueSize())
    }

    @Test
    fun `other 4xx drops the batch and keeps sending`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(400))))
        r.flush()
        r.core.track("next")
        r.flush()
        assertEquals(2, r.sent.size)
        assertEquals(listOf<Any?>("next"), (r.sent[1]["events"] as List<Map<String, Any?>>).map { it["name"] })
    }

    @Test
    fun `408 is transient`() {
        val r = started(Rig(responses = mutableListOf(TransportResult(408))))
        r.flush()
        assertEquals(1, r.core.queueSize())
        r.flush()
        assertEquals(0, r.core.queueSize())
    }

    @Test
    fun `automatic flush is suppressed during backoff`() {
        val r = Rig(responses = mutableListOf(TransportResult(500)), configure = { it.flushAt(1) })
        started(r)
        r.core.track("x")
        r.idle()
        assertEquals(1, r.sent.size)
    }

    @Test
    fun `flushAt triggers an automatic send`() {
        val r = Rig(configure = { it.flushAt(3) })
        started(r)
        r.core.track("a")
        r.core.track("b")
        r.idle()
        assertEquals(listOf(3), r.sent.map { (it["events"] as List<*>).size })
    }

    @Test
    fun `sendOnBackground off only saves, the next start sends`() {
        val storage = MemoryStorage()
        val first = started(Rig(storage = storage, configure = { it.sendOnBackground(false) }))
        first.core.track("bought")
        first.core.onBackground()
        first.idle()
        assertEquals(0, first.sent.size)
        first.core.dispose()

        val second = Rig(storage = storage, configure = { it.sendOnBackground(false) })
        second.core.init()
        second.idle()
        assertEquals(1, second.sent.size)
        assertEquals(
            listOf<Any?>("session_start", "custom", "app_background", "session_start"),
            (second.sent[0]["events"] as List<Map<String, Any?>>).map { it["type"] },
        )
        assertEquals(0, second.core.queueSize())
    }

    @Test
    fun `envelope carries sdk, app, device and project key`() {
        val r = Rig(configure = { it.appBuild("42") })
        started(r)
        r.flush()
        val b = r.sent.single()
        assertEquals(1L, b["protocol_version"])
        assertEquals("pk_test_unit", b["project_key"])
        assertEquals(mapOf("version" to "1.0.0", "build" to "42"), b["app"])
        assertEquals(mapOf("platform" to "android", "ui_toolkit" to "android_views", "os_version" to "15", "form_factor" to "phone"), b["device"])
        assertEquals(mapOf("name" to "pixelfree-test", "version" to "0"), b["sdk"])
        assertEquals(r.core.getAnonId(), b["anon_id"])
    }

    @Test
    fun `consent set before init wins over stored consent`() {
        val storage = MemoryStorage()
        storage.map[PixelfreeCore.KEY_CONSENT] = Json.write(mapOf("analytics" to true, "diagnostics" to true, "replay" to false))
        val r = Rig(storage = storage)
        r.core.setConsent(Consent.NONE)
        r.core.init()
        assertFalse(r.core.getConsent().analytics)
    }

    @Test
    fun `persists consent and anon id across restarts`() {
        val a = started(Rig())
        a.idle()
        val anon = a.core.getAnonId()
        assertNotNull(anon)
        a.core.dispose()

        val b = Rig(storage = a.storage)
        b.core.init()
        assertEquals(GRANT, b.core.getConsent())
        assertEquals(anon, b.core.getAnonId())
        b.flush()
        assertEquals("session_start", b.events().first()["type"])
    }

    @Test
    fun `never throws into host code`() {
        val r = started(Rig())
        assertDoesNotThrow {
            r.core.track(null, mapOf("a" to Any()))
            r.core.track("ok", mapOf("nested" to mapOf("x" to 1)))
            r.core.screen(null)
            r.core.tap(null)
            r.core.layout(null, null)
            r.core.request(null, null, -1, Double.NaN)
            r.core.startup(Double.NaN, null)
            r.core.setConsent(null)
        }
        // bad props x2, null screen, tap without target, NaN startup duration
        assertEquals(5L, r.core.stats().droppedInvalid)
    }

    @Test
    fun `reset without consent clears identity`() {
        val r = Rig()
        r.core.init()
        r.core.reset()
        r.idle()
        assertEquals(null, r.core.getAnonId())
        assertEquals("", r.storage.map[PixelfreeCore.KEY_ANON])
    }

    @Test
    fun `revoking all consent stops capture and keeps anon id`() {
        val r = started(Rig())
        val anon = r.core.getAnonId()
        r.core.setConsent(Consent.NONE)
        r.core.track("x")
        r.core.captureError("E", true)
        r.flush()
        assertTrue(r.sent.isEmpty())
        assertEquals(anon, r.core.getAnonId())
    }

    @Test
    fun `request rounding and clamping`() {
        val r = Rig(configure = { it.networkHosts("api.example.com") })
        started(r, Consent(diagnostics = true))
        assertTrue(r.core.wantsRequest("https://api.example.com/x"))
        assertFalse(r.core.wantsRequest("https://other.example.com/x"))
        r.core.request("post", "https://api.example.com/orders/42?x=1", 201, -5.0)
        r.flush()
        val e = r.events().single()
        assertEquals("POST", e["method"])
        assertEquals("/orders/:id", e["route"])
        assertEquals(2L, e["status_class"])
        assertEquals(0L, e["duration_ms"])
    }

    @Test
    fun `captureFatal persists and delivers`() {
        val r = started(Rig())
        assertTrue(r.core.captureFatal("IllegalStateException", 5_000))
        assertEquals(listOf<Any?>("session_start", "error_summary"), r.events().map { it["type"] })
        assertEquals(false, r.events()[1]["handled"])
    }
}
