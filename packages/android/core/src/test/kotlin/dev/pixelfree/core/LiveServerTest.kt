package dev.pixelfree.core

import java.net.HttpURLConnection
import java.net.URI
import java.util.zip.GZIPOutputStream
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledIfSystemProperty

/**
 * End-to-end check against a running pixelfree server (skipped by default):
 *
 *   ./gradlew :core:test --tests '*LiveServerTest*' \
 *     -Dpixelfree.liveEndpoint=http://localhost:8090 -Dpixelfree.liveAdminToken=dev-admin-token
 *
 * Sends a real gzip'd session over HTTP with the production code path of the core, then reads
 * it back through the admin API and checks the server stored exactly what was captured.
 */
@EnabledIfSystemProperty(named = "pixelfree.liveEndpoint", matches = ".+")
class LiveServerTest {
    private val endpoint = System.getProperty("pixelfree.liveEndpoint").trimEnd('/')
    private val adminToken = System.getProperty("pixelfree.liveAdminToken", "dev-admin-token")
    private val project = System.getProperty("pixelfree.liveProjectId", "00000000-0000-4000-8000-000000000001")
    private val key = System.getProperty("pixelfree.liveProjectKey", "pk_demo_local")

    /** Same wire behaviour as the Android binding: JSON, gzip ≥ 1 KB, X-Project-Key. */
    private val httpTransport = Transport { json ->
        val conn = URI("$endpoint/v1/events/batch").toURL().openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-Project-Key", key)
            val bytes = json.toByteArray(Charsets.UTF_8)
            if (bytes.size >= 1024) {
                conn.setRequestProperty("Content-Encoding", "gzip")
                GZIPOutputStream(conn.outputStream).use { it.write(bytes) }
            } else {
                conn.outputStream.use { it.write(bytes) }
            }
            TransportResult(conn.responseCode)
        } catch (e: java.io.IOException) {
            TransportResult(0)
        } finally {
            conn.disconnect()
        }
    }

    private fun adminGet(path: String): String {
        val conn = URI("$endpoint/v1/admin/projects/$project$path").toURL().openConnection() as HttpURLConnection
        conn.setRequestProperty("Authorization", "Bearer $adminToken")
        return conn.inputStream.bufferedReader().use { it.readText() }.also { conn.disconnect() }
    }

    @Test
    fun `kotlin core session round-trips through the real server`() {
        val config = PixelfreeConfig.builder(key, endpoint, "9.0.0-kotlin-live")
            .flushIntervalMs(0)
            .networkHosts("api.shop.example")
            .build()
        val core = PixelfreeCore(config, httpTransport, MemoryStorage(), DeviceInfo("android", "android_views", "15", "phone"))
        core.init()
        core.setConsent(Consent(analytics = true, diagnostics = true, replay = true))
        core.screen("home")
        core.layout(
            Viewport(411.4, 817.5),
            (1..20).map { LayoutNode("product_card_$it", "button", 0.04, 0.1 + it * 0.04, 0.92, 0.035) },
        )
        core.tap("product_card_3", 0.5, 0.23)
        core.track("add_to_cart", mapOf("item_count" to 1, "currency" to "INR"))
        core.request("GET", "https://api.shop.example/v1/products/42?token=secret", 200, 87.0)
        core.flush().get()
        assertTrue(core.idle(10_000))
        assertEquals(0, core.queueSize(), "everything must be accepted (202)")

        val sessions = Json.parse(adminGet("/sessions?limit=20")) as Map<*, *>
        val session = (sessions["sessions"] as List<*>).map { it as Map<*, *> }
            .first { it["app_version"] == "9.0.0-kotlin-live" }
        val events = (Json.parse(adminGet("/sessions/${session["session_id"]}/events")) as Map<*, *>)["events"] as List<*>
        val types = events.map { (it as Map<*, *>)["type"] }
        assertEquals(
            listOf("session_start", "screen_view", "layout_keyframe", "tap", "custom", "request_summary"),
            types,
        )
        val req = events.map { it as Map<*, *> }.first { it["type"] == "request_summary" }
        assertTrue(!Json.write(events).contains("secret"), "query strings must never reach the server")
        assertEquals(session["anon_id"], core.getAnonId())
        println("live round-trip ok: session ${session["session_id"]}, ${events.size} events, request=$req")
        core.dispose()
    }
}
