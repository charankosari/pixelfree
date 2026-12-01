package dev.pixelfree.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ValidationTest {
    private fun event(vararg extra: Pair<String, Any?>): Map<String, Any?> = linkedMapOf<String, Any?>(
        "id" to "0b8a4a6e-0000-4000-8000-000000000001",
        "type" to "custom",
        "session_id" to "0b8a4a6e-0000-4000-8000-000000000002",
        "seq" to 1L,
        "ts" to START_MS,
        "purpose" to "analytics",
        "name" to "ok",
    ).apply { putAll(extra) }

    @Test
    fun identifiers() {
        assertTrue(Validation.isIdent("checkout/payment:v2_a-b.c"))
        assertFalse(Validation.isIdent("has space"))
        assertFalse(Validation.isIdent(""))
        assertFalse(Validation.isIdent("a".repeat(129)))
        assertFalse(Validation.isIdent("ok\n"))
        assertTrue(Validation.isEventName("add_to_cart"))
        assertFalse(Validation.isEventName("Bad Name"))
        assertFalse(Validation.isEventName("1abc"))
    }

    @Test
    fun props() {
        assertTrue(Validation.validateProps(mapOf("a" to 1, "b" to "x", "c" to true, "d" to null, "e" to 1.5)))
        assertFalse(Validation.validateProps(mapOf("a" to mapOf("b" to 1))))
        assertFalse(Validation.validateProps(mapOf("a" to listOf(1))))
        assertFalse(Validation.validateProps(mapOf("Bad-Key" to 1)))
        assertFalse(Validation.validateProps(mapOf("a" to "x".repeat(129))))
        assertTrue(Validation.validateProps(mapOf("a" to "x".repeat(128))))
        assertFalse(Validation.validateProps(mapOf("a" to Double.NaN)))
        assertFalse(Validation.validateProps((1..21).associate { "p$it" to it }))
        assertTrue(Validation.validateProps((1..20).associate { "p$it" to it }))
    }

    @Test
    fun events() {
        assertNull(Validation.validateEvent(event()))
        assertEquals("type", Validation.validateEvent(event("type" to "mystery")))
        assertEquals("x_y_pair", Validation.validateEvent(event("type" to "tap", "target_id" to "a", "x" to 0.5)))
        assertEquals("x_y_range", Validation.validateEvent(event("type" to "tap", "target_id" to "a", "x" to 1.5, "y" to 0.5)))
        assertEquals("duration_ms", Validation.validateEvent(event("duration_ms" to 1.5)))
        assertEquals("ts", Validation.validateEvent(event("ts" to 1L)))
        assertEquals("seq", Validation.validateEvent(event("seq" to 0L)))
        assertEquals("error_type", Validation.validateEvent(event("type" to "error_summary", "purpose" to "diagnostics", "handled" to true, "error_type" to "E".repeat(129))))
        assertEquals("purpose", Validation.validateEvent(event("type" to "error_summary", "purpose" to "analytics", "handled" to true, "error_type" to "E")))
        assertEquals("frame_fields_required", Validation.validateEvent(event("type" to "frame_summary", "purpose" to "diagnostics", "frames" to 1L, "slow_frames" to 0L, "frozen_frames" to 0L, "duration_ms" to 5L)))
    }

    @Test
    fun layout() {
        val node = mapOf("id" to "a", "kind" to "button", "x" to 0.0, "y" to 0.0, "w" to 0.5, "h" to 0.5)
        assertTrue(Validation.validateNodes(listOf(node)))
        assertFalse(Validation.validateNodes(emptyList<Any>()))
        assertFalse(Validation.validateNodes(List(201) { node }))
        assertTrue(Validation.validateNodes(List(200) { node }))
        assertFalse(Validation.validateNodes(listOf(node + ("kind" to "sparkle"))))
        assertFalse(Validation.validateNodes(listOf(node + ("x" to -10.5))))
        assertFalse(Validation.validateNodes(listOf(node + ("label" to "Buy"))))
        assertTrue(Validation.validateViewport(mapOf("w" to 400, "h" to 800)))
        assertFalse(Validation.validateViewport(mapOf("w" to 0, "h" to 800)))
        assertFalse(Validation.validateViewport(mapOf("w" to 10001, "h" to 800)))
    }

    @Test
    fun rounding() {
        assertEquals(0.1235, PixelfreeCore.round(0.123456, 4))
        assertEquals(0.1, PixelfreeCore.round(0.0999999, 4))
        assertEquals(411.4, PixelfreeCore.round(411.44, 1))
        assertEquals(13L, PixelfreeCore.roundMs(12.7, true))
        assertEquals(3L, PixelfreeCore.roundMs(2.5, true))
        assertEquals(-2L, PixelfreeCore.roundMs(-2.5, false))
        assertEquals(0L, PixelfreeCore.roundMs(-2.5, true))
    }
}

class NetworkRulesTest {
    @Test
    fun templating() {
        assertEquals("/", NetworkRules.templateRoute("https://api.shop.com"))
        assertEquals("/a/:id/b/cafe/decade", NetworkRules.templateRoute("https://API.Shop.com:8443/a/deadbeef12/b/cafe/decade"))
        assertEquals("/v2/users/:id/orders", NetworkRules.templateRoute("https://api.shop.com/v2/users/12345/orders?token=abc&email=a@b.c"))
        assertEquals("/product/:id/reviews", NetworkRules.templateRoute("https://api.shop.com/product/550e8400-e29b-41d4-a716-446655440000/reviews"))
        assertEquals("/u/:id/:id/:id/:id", NetworkRules.templateRoute("https://api.shop.com/u/john@x.com/a=b/x+y/c:d"))
        assertEquals("/:id/:id/:id/:id/:id/:id/:id/:id/:rest", NetworkRules.templateRoute("https://api.shop.com/1/2/3/4/5/6/7/8/9/10"))
        assertEquals("/v1/items", NetworkRules.templateRoute("/v1/items?x=1#f"))
        val long = "https://h.com/" + (1..8).joinToString("/") { "abcdefghijklmnopqrstuvwxyz_" + it }
        val route = NetworkRules.templateRoute(long)
        assertTrue(route.length <= 128, route)
        assertTrue(route.endsWith("/:rest"), route)
    }

    @Test
    fun hosts() {
        assertEquals("api.shop.com", NetworkRules.hostOf("https://user:pw@API.shop.com:8443/x"))
        assertNull(NetworkRules.hostOf("/relative/path"))
        assertNull(NetworkRules.hostOf("https://[::1]/x"))
        assertTrue(NetworkRules.hostAllowed("img.cdn.shop.com", listOf("*.cdn.shop.com")))
        assertFalse(NetworkRules.hostAllowed("cdn.shop.com", listOf("*.cdn.shop.com")))
        assertFalse(NetworkRules.hostAllowed("api.shop.com.evil.com", listOf("api.shop.com")))
        assertEquals("OTHER", NetworkRules.normalizeMethod("TRACE"))
        assertEquals("GET", NetworkRules.normalizeMethod("get"))
    }

    @Test
    fun retryAfter() {
        assertEquals(30_000L, RetryAfter.parse("30"))
        assertEquals(1_500L, RetryAfter.parse(" 1.5 "))
        assertNull(RetryAfter.parse(null))
        assertNull(RetryAfter.parse("soon"))
        assertNull(RetryAfter.parse("-5"))
        val now = 784111777000L - 10_000 // Sun, 06 Nov 1994 08:49:37 GMT minus 10 s
        assertEquals(10_000L, RetryAfter.parse("Sun, 06 Nov 1994 08:49:37 GMT", now))
    }
}

class JsonTest {
    @Test
    fun roundTrip() {
        val v = linkedMapOf(
            "s" to "a\"b\\c\n\u0001é",
            "i" to 400L,
            "d" to 0.1235,
            "whole" to 400.0,
            "neg" to -1.5e-7,
            "b" to true,
            "n" to null,
            "l" to listOf(1L, "x", mapOf("k" to false)),
        )
        val text = Json.write(v)
        assertTrue(text.contains("\"whole\":400"), text)
        assertTrue(text.contains("\\u0001"), text)
        val back = Json.parse(text) as Map<*, *>
        assertEquals(v["s"], back["s"])
        assertEquals(400L, back["i"])
        assertEquals(0.1235, back["d"])
        assertEquals(400L, back["whole"])
        assertEquals(-1.5e-7, back["neg"])
        assertEquals(listOf(1L, "x", mapOf("k" to false)), back["l"])
        assertTrue(back.containsKey("n"))
    }

    @Test
    fun rejectsMalformed() {
        assertThrows(IllegalArgumentException::class.java) { Json.parse("{not json") }
        assertThrows(IllegalArgumentException::class.java) { Json.parse("[1,]") }
        assertThrows(IllegalArgumentException::class.java) { Json.parse("{} x") }
        assertEquals("\u00e9", Json.parse("\"\\u00e9\""))
    }
}
