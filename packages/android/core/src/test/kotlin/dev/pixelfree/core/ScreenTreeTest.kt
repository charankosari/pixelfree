package dev.pixelfree.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Same cases as packages/js-core/test/tree.test.ts. */
class ScreenTreeTest {
    private val vp = Viewport(400.0, 800.0)
    private val white = "#ffffffff"

    private fun node(k: String, x: Int, y: Int, w: Int, h: Int, init: SourceNode.() -> Unit = {}) =
        SourceNode(k, x.toDouble(), y.toDouble(), w.toDouble(), h.toDouble()).apply(init)

    private fun page(scrolled: Int = 300, color: String = white, name: String? = null) = node("view", 0, 0, 400, 800) {
        id = name
        bg = color
        children = listOf(
            node("scroll", 0, 50, 400, 700) {
                scroll = ScrollInfo(400.0, 2000.0, 0.0, scrolled.toDouble())
                children = listOf(
                    node("button", 20, 1550 - scrolled, 360, 48) {
                        id = "buy"
                        bg = "#ff0000ff"
                        r = 99.0
                        handle = "buy"
                        children = listOf(node("text", 30, 1560 - scrolled, 100, 20) { fg = "#000000ff"; fs = 16.0; handle = "label" })
                    },
                )
            },
        )
    }

    private fun hash(t: BuiltTree) = ScreenTree.hash(mapOf("w" to t.viewport.w, "h" to t.viewport.h), t.nodes)

    @Test
    fun `FNV-1a matches the published vectors`() {
        assertEquals("bf9cf968", ScreenTree.fnv1a32("foobar"))
        assertEquals("cbf29ce484222325", ScreenTree.fnv1a64(""))
        assertEquals("85944171f73967e8", ScreenTree.fnv1a64("foobar"))
    }

    @Test
    fun `positions are relative to the scroll content`() {
        val t = ScreenTree.build(page(), vp)
        assertTrue(Validation.validateTreeNodes(t.nodes))
        val buy = t.nodes.first { it["id"] == "buy" }
        assertEquals(1500.0, buy["y"])
        assertEquals(24.0, buy["r"])
        assertEquals(1, buy["p"])
    }

    @Test
    fun `hash ignores the scroll offset and nothing else`() {
        val a = hash(ScreenTree.build(page(), vp))
        assertEquals(a, hash(ScreenTree.build(page(scrolled = 0), vp)))
        assertNotEquals(a, hash(ScreenTree.build(page(color = "#000000ff"), vp)))
    }

    @Test
    fun `same tree and hash as the JS core`() {
        val t = ScreenTree.build(page(), vp)
        assertEquals(JS_IDS, t.nodes.map { it["id"] })
        assertEquals(JS_HASH, hash(t))
    }

    @Test
    fun `covered screens, private content and invisible nodes are left out`() {
        val covered = ScreenTree.build(node("view", 0, 0, 400, 800) { children = listOf(page(name = "below"), page(name = "top")) }, vp)
        assertFalse(covered.nodes.any { it["id"] == "below" })
        val t = ScreenTree.build(
            node("view", 0, 0, 400, 800) {
                children = listOf(
                    node("input", 0, 0, 100, 40) { m = true; children = listOf(node("text", 0, 0, 50, 20)) },
                    node("view", 0, 100, 100, 40) { bg = white; o = 0.0 },
                    node("view", 0, 900, 100, 40) { bg = white },
                )
            },
            vp,
        )
        assertEquals(listOf("view", "input"), t.nodes.map { it["k"] })
        assertEquals(true, t.nodes[1]["m"])
    }

    @Test
    fun `taps land on the deepest live view`() {
        val t = ScreenTree.build(page(), vp)
        val live = mapOf("buy" to Box(20.0, 500.0, 360.0, 48.0), "label" to Box(30.0, 510.0, 100.0, 20.0))
        val measure = { h: Any? -> if (h == null) Box(0.0, 0.0, 400.0, 800.0) else live[h] }
        val hit = t.hit(200.0, 524.0, "h", measure)!!
        assertEquals("buy", hit.node)
        assertEquals(0.5, hit.nx)
        assertEquals(0.5, hit.ny)
        assertNull(t.hit(500.0, 10.0, "h", measure))
    }

    @Test
    fun `rows scrolled away stay in the picture until the content changes`() {
        val memory = RowMemory()
        val list = Any()
        fun row(i: Int, y: Int) = node("view", 0, y, 400, 100).apply { key = i }
        memory.merge(list, 50, 0.0, 0.0, listOf(row(0, 0), row(1, 100)))
        // Scrolled by 100: row 0 is recycled, row 2 appeared.
        val rows = memory.merge(list, 50, 0.0, -100.0, listOf(row(1, 0), row(2, 100)))
        assertEquals(listOf<Int?>(0, 1, 2), rows.map { it.key })
        assertEquals(-100.0, rows[0].y)
        val other = memory.merge(list, 3, 0.0, 0.0, listOf(row(1, 0)))
        assertEquals(listOf<Int?>(1), other.map { it.key })
    }

    private companion object {
        // Printed by packages/js-core for the same input: ids and hashes must agree across SDKs.
        val JS_IDS = listOf("a:4f0f1763", "a:4c6d6c6e", "buy", "a:31ffe9d5")
        const val JS_HASH = "f6dbcc6ca7a4f64a"
    }
}
