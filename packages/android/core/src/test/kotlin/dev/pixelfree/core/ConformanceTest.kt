package dev.pixelfree.core

import com.fasterxml.jackson.databind.ObjectMapper
import com.networknt.schema.JsonSchema
import com.networknt.schema.JsonSchemaFactory
import com.networknt.schema.SpecVersion
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.fail

/**
 * Runs protocol/fixtures/conformance/scenarios.v1.json against [PixelfreeCore], following the
 * rules in protocol/fixtures/conformance/README.md (same runner semantics as
 * packages/js-core/test/conformance.test.ts).
 */
@Suppress("UNCHECKED_CAST")
class ConformanceTest {
    private val protocolDir = File(System.getProperty("pixelfree.protocolDir") ?: "../../../protocol")
    private val scenarios = listOf("scenarios.v1.json", "scenarios.v1_1.json").flatMap {
        Json.parse(File(protocolDir, "fixtures/conformance/$it").readText()) as List<Map<String, Any?>>
    }
    private val mapper = ObjectMapper()
    private val schema: JsonSchema = JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012)
        .getSchema(File(protocolDir, "schema/batch.v1.schema.json").readText())

    @Test
    fun `fixture files have all 38 scenarios`() {
        assertEquals(38, scenarios.size)
    }

    @TestFactory
    fun conformance(): List<DynamicTest> = scenarios.map { s ->
        DynamicTest.dynamicTest(s["name"] as String) { check(s) }
    }

    private class Delivered(val anonId: String, val json: String, val body: Map<String, Any?>)

    private fun run(s: Map<String, Any?>): List<Delivered> {
        val clock = AtomicLong(START_MS)
        val networkOk = java.util.concurrent.atomic.AtomicBoolean(true)
        val accepted = CopyOnWriteArrayList<Delivered>()
        val storage = MemoryStorage()
        val cfg = (s["config"] as? Map<String, Any?>).orEmpty()

        fun create(): PixelfreeCore {
            val b = PixelfreeConfig.builder("pk_test_conformance", "http://test.invalid", "1.0.0")
                .flushAt(num(cfg["flushAt"] ?: 1000).toInt())
                .maxQueueSize(num(cfg["maxQueueSize"] ?: 1000).toInt())
                .sessionTimeoutMs(num(cfg["sessionTimeoutMs"] ?: 1800000).toLong())
                .sensitiveScreens((cfg["sensitiveScreens"] as? List<String>).orEmpty())
                .networkHosts((cfg["networkHosts"] as? List<String>).orEmpty())
                .flushIntervalMs(0)
            return PixelfreeCore(
                b.build(),
                Transport { json ->
                    if (!networkOk.get()) return@Transport TransportResult(503)
                    val body = Json.parse(json) as Map<String, Any?>
                    accepted.add(Delivered(body["anon_id"] as String, json, body))
                    TransportResult(202)
                },
                storage,
                DeviceInfo("android", "android_views", "15", "phone"),
                Clock { clock.get() },
                IdGenerator.RANDOM,
                Timers { _, _ -> Cancellable { } },
                SdkInfo("pixelfree-android-test", "0.0.0-test"),
            )
        }

        var core = create()
        core.init()
        fun settle() = assertTrue(core.idle(10_000), "idle timeout")

        for (st in s["steps"] as List<Map<String, Any?>>) {
            when (st["op"]) {
                "set_consent" -> core.setConsent(st["analytics"] == true, st["diagnostics"] == true, st["replay"] == true)
                "screen" -> core.screen(st["screen_id"] as String?, st["layout_id"] as String?)
                "tap" -> core.tap(st["target_id"] as String?, st["x"]?.let { num(it) }, st["y"]?.let { num(it) },
                    st["node"]?.let { TreeHit(it as String, num(st["nx"]), num(st["ny"]), st["tree_hash"] as String) })
                "tree" -> {
                    val vp = st["viewport"] as Map<String, Any?>
                    core.screenTree(Viewport(num(vp["w"]), num(vp["h"])), st["nodes"] as List<Map<String, Any?>>)
                }
                "scroll_sample" -> core.scrollSample(
                    st["screen_id"] as String?, st["node"] as String?, num(st["started_at"]).toLong(),
                    (st["samples"] as List<List<Any?>>).map { s -> DoubleArray(3) { num(s[it]) } },
                )
                "scroll" -> core.scroll(st["target_id"] as String?, num(st["max_offset_y"]), num(st["duration_ms"]))
                "track" -> core.track(st["name"] as String?, st["props"] as Map<String, Any?>?)
                "error" -> core.captureError(st["error_type"] as String?, st["handled"] == true)
                "background" -> core.onBackground()
                "foreground" -> core.onForeground()
                "advance_time" -> clock.addAndGet(num(st["ms"]).toLong())
                "network" -> networkOk.set(st["mode"] == "ok")
                "flush" -> core.flush().get(10, TimeUnit.SECONDS)
                "reset" -> core.reset()
                "layout" -> {
                    val vp = st["viewport"] as Map<String, Any?>
                    val nodes = (st["nodes"] as List<Map<String, Any?>>).map {
                        LayoutNode(it["id"] as String?, it["kind"] as String?, num(it["x"]), num(it["y"]), num(it["w"]), num(it["h"]))
                    }
                    core.layout(Viewport(num(vp["w"]), num(vp["h"])), nodes)
                }
                "request" -> core.request(st["method"] as String?, st["url"] as String?, num(st["status"]).toInt(), num(st["duration_ms"]))
                "startup" -> core.startup(num(st["duration_ms"]), if (st["start_kind"] == "warm") StartKind.WARM else StartKind.COLD)
                "frames" -> core.frames(
                    num(st["frames"]).toInt(),
                    num(st["slow_frames"]).toInt(),
                    num(st["frozen_frames"]).toInt(),
                    num(st["duration_ms"]),
                )
                "restart" -> {
                    // Process death: no flush, no persist-on-exit; only what is already in storage survives.
                    settle()
                    core.dispose()
                    core = create()
                    core.init()
                }
                else -> fail("unknown op ${st["op"]}")
            }
            settle()
        }
        networkOk.set(true)
        core.flush().get(10, TimeUnit.SECONDS)
        settle()
        core.dispose()
        return accepted
    }

    private fun check(s: Map<String, Any?>) {
        val batches = run(s)
        val expect = s["expect"] as Map<String, Any?>
        val expEvents = expect["events"] as List<Map<String, Any?>>
        val events = batches.flatMap { it.body["events"] as List<Map<String, Any?>> }
        val anons = batches.flatMap { b -> (b.body["events"] as List<*>).map { b.anonId } }

        assertEquals(expEvents.size, events.size, "delivered events: ${events.map { "${it["type"]}:${it["seq"]}" }}")
        expEvents.forEachIndexed { i, exp -> partialMatch(events[i], exp, "events[$i]") }
        assertEquals(events.size, events.map { it["id"] }.toSet().size, "duplicate event ids")
        checkLabels(events.map { it["session_id"] as String }, expEvents.map { it["\$session"] as String? }, "session")
        checkLabels(anons, expEvents.map { it["\$anon"] as String? }, "anon")
        (expect["batch_sizes"] as List<*>?)?.let { sizes ->
            assertEquals(sizes.map { num(it).toInt() }, batches.map { (it.body["events"] as List<*>).size }, "batch_sizes")
        }
        (expect["envelope"] as Map<String, Any?>?)?.let { env ->
            batches.forEachIndexed { i, b -> partialMatch(b.body, env, "batch[$i]") }
        }
        for (b in batches) {
            val errors = schema.validate(mapper.readTree(b.json))
            assertTrue(errors.isEmpty(), "batch violates JSON schema: $errors\n${b.json}")
        }
    }

    private fun partialMatch(actual: Any?, expected: Any?, path: String) {
        if (expected is Map<*, *>) {
            assertTrue(actual is Map<*, *>, "$path should be an object, was $actual")
            val a = actual as Map<*, *>
            for ((k, v) in expected) {
                val key = k as String
                if (key.startsWith("$")) continue
                if (v == "\$absent") {
                    assertFalse(a.containsKey(key), "$path.$key should be absent, was ${a[key]}")
                } else {
                    assertTrue(a.containsKey(key), "$path.$key missing")
                    partialMatch(a[key], v, "$path.$key")
                }
            }
        } else {
            assertTrue(deepEqual(actual, expected), "$path: expected $expected, got $actual")
        }
    }

    private fun deepEqual(a: Any?, b: Any?): Boolean = when {
        a is Number && b is Number -> a.toDouble() == b.toDouble()
        a is Map<*, *> && b is Map<*, *> -> a.keys == b.keys && a.keys.all { deepEqual(a[it], b[it]) }
        a is List<*> && b is List<*> -> a.size == b.size && a.indices.all { deepEqual(a[it], b[it]) }
        else -> a == b
    }

    private fun checkLabels(values: List<String>, labels: List<String?>, what: String) {
        val byLabel = LinkedHashMap<String, String>()
        labels.forEachIndexed { i, label ->
            if (label == null) return@forEachIndexed
            val v = values[i]
            val seen = byLabel[label]
            if (seen != null) {
                assertEquals(seen, v, "$what label $label (event $i)")
            } else {
                for ((other, ov) in byLabel) assertNotEquals(ov, v, "$what label $label must differ from $other")
                byLabel[label] = v
            }
        }
    }

    private fun num(v: Any?): Double = (v as Number).toDouble()
}
