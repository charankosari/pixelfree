package dev.pixelfree.core

import kotlin.math.abs

/** Node kinds of a screen tree (protocol §4e). */
public object TreeKind {
    public const val VIEW: String = "view"
    public const val TEXT: String = "text"
    public const val IMAGE: String = "image"
    public const val ICON: String = "icon"
    public const val INPUT: String = "input"
    public const val BUTTON: String = "button"
    public const val SWITCH: String = "switch"
    public const val SCROLL: String = "scroll"
    public const val LIST: String = "list"
    public const val OTHER: String = "other"
}

/** Scroll container state: content size and current offset (logical px). */
public class ScrollInfo(
    @JvmField public val cw: Double,
    @JvmField public val ch: Double,
    @JvmField public val sx: Double,
    @JvmField public val sy: Double,
)

/** A rectangle in logical px. */
public class Box(
    @JvmField public val x: Double,
    @JvmField public val y: Double,
    @JvmField public val w: Double,
    @JvmField public val h: Double,
) {
    internal fun contains(px: Double, py: Double): Boolean = w > 0 && h > 0 && px >= x && py >= y && px <= x + w && py <= y + h
}

/**
 * One node as read from the UI toolkit. `x`/`y` are absolute window coordinates (logical px);
 * colours are `#rrggbbaa`. There is deliberately no field for characters, labels or sources.
 */
public class SourceNode(
    @JvmField public var k: String,
    @JvmField public val x: Double,
    @JvmField public val y: Double,
    @JvmField public val w: Double,
    @JvmField public val h: Double,
) {
    /** Developer id, if the component is registered. */
    @JvmField public var id: String? = null
    @JvmField public var bg: String? = null
    @JvmField public var fg: String? = null
    @JvmField public var bc: String? = null
    @JvmField public var r: Double = 0.0
    @JvmField public var bw: Double = 0.0
    @JvmField public var fs: Double? = null
    @JvmField public var fw: Int? = null

    /** Text alignment: `l`, `c` or `r`. */
    @JvmField public var ta: String? = null

    /** Number of text lines and the width of the last one (0..1). */
    @JvmField public var ln: Int? = null
    @JvmField public var lw: Double? = null

    /** Opacity 0..1. */
    @JvmField public var o: Double = 1.0
    @JvmField public var scroll: ScrollInfo? = null

    /** Private: drawn as a hatched block, nothing below it is read. */
    @JvmField public var m: Boolean = false
    @JvmField public var children: List<SourceNode> = emptyList()

    /** Row number inside a recycling list: keeps ids stable while rows come and go. */
    @JvmField public var key: Int? = null

    /** The toolkit's own object, so a tap can be measured against the live view later. */
    @JvmField public var handle: Any? = null

    /** Deep copy at another position, without live views. */
    internal fun moved(dx: Double, dy: Double): SourceNode = SourceNode(k, x + dx, y + dy, w, h).also {
        it.id = id
        it.bg = bg
        it.fg = fg
        it.bc = bc
        it.r = r
        it.bw = bw
        it.fs = fs
        it.fw = fw
        it.ta = ta
        it.ln = ln
        it.lw = lw
        it.o = o
        it.m = m
        it.key = key
        it.scroll = scroll
        it.children = children.map { c -> c.moved(dx, dy) }
    }

    internal fun overlaps(b: SourceNode): Boolean =
        minOf(x + w, b.x + b.w) - maxOf(x, b.x) > 1 && minOf(y + h, b.y + b.h) - maxOf(y, b.y) > 1

    internal fun covers(b: SourceNode): Boolean =
        x <= b.x + 0.5 && y <= b.y + 0.5 && x + w >= b.x + b.w - 0.5 && y + h >= b.y + b.h - 0.5
}

/**
 * Recycling lists only keep visible rows. This remembers how rows looked when they were on
 * screen, so a list the user has scrolled through can be drawn at its full length.
 */
public class RowMemory {
    private class Rows(val count: Int?) {
        val byKey = java.util.TreeMap<Int, SourceNode>()
    }

    private val lists = java.util.WeakHashMap<Any, Rows>()

    /**
     * Returns [attached] (rows with a [SourceNode.key]) plus earlier rows that are not on screen
     * now. [contentX]/[contentY] is where the list's content starts in window coordinates. A new
     * row [count] means other content: everything remembered is forgotten.
     */
    public fun merge(list: Any, count: Int?, contentX: Double, contentY: Double, attached: List<SourceNode>): List<SourceNode> {
        val rows = lists[list]?.takeIf { it.count == count } ?: Rows(count).also { lists[list] = it }
        val now = attached.mapNotNullTo(HashSet()) { it.key }
        val out = ArrayList(attached)
        for ((key, row) in rows.byKey) {
            if (key in now) continue
            val placed = row.moved(contentX, contentY)
            if (attached.none { it.overlaps(placed) }) out.add(placed)
        }
        for (a in attached) {
            val key = a.key ?: continue
            if (key in rows.byKey || rows.byKey.size < MAX_ROWS) rows.byKey[key] = a.moved(-contentX, -contentY)
        }
        return out.sortedBy { it.key ?: -1 }
    }

    private companion object {
        const val MAX_ROWS = 100
    }
}

/** Where a tap landed: node id plus position inside it (0..1). */
public class TreeHit(
    @JvmField public val node: String,
    @JvmField public val nx: Double,
    @JvmField public val ny: Double,
    @JvmField public val treeHash: String,
)

/** Result of [PixelfreeCore.screenTree]; `sent` is false when it equals the last tree of the screen. */
public class TreeResult(@JvmField public val hash: String, @JvmField public val sent: Boolean)

/** Wire nodes plus the live views they came from (never sent). */
public class BuiltTree internal constructor(
    @JvmField public val viewport: Viewport,
    @JvmField public val nodes: List<Map<String, Any?>>,
    @JvmField public val handles: List<Any?>,
) {
    private val children: Map<Int, List<Int>> by lazy {
        nodes.indices.drop(1).groupBy { (nodes[it]["p"] as Number).toInt() }
    }

    /**
     * The deepest node containing a window point, measured against the live views (so it is right
     * at any scroll position). [measure] returns null for views that no longer exist.
     */
    public fun hit(x: Double, y: Double, hash: String, measure: (Any?) -> Box?): TreeHit? {
        var at = 0
        var box = measure(handles[0])?.takeIf { it.contains(x, y) } ?: return null
        while (true) {
            var next = -1
            for (i in children[at].orEmpty().asReversed()) {
                val b = measure(handles[i])?.takeIf { it.contains(x, y) } ?: continue
                next = i
                box = b
                break
            }
            if (next < 0) break
            at = next
        }
        return TreeHit(
            nodes[at]["id"] as String,
            PixelfreeCore.round((x - box.x) / box.w, 4),
            PixelfreeCore.round((y - box.y) / box.h, 4),
            hash,
        )
    }
}

/**
 * Screen trees (protocol §4e): which nodes are kept, ids, coordinates and hash. Must produce the
 * same output as packages/js-core/src/tree.ts.
 */
public object ScreenTree {
    public const val MAX_NODES: Int = 3000
    private val KEYS = arrayOf(
        "id", "p", "k", "x", "y", "w", "h", "bg", "fg", "bc", "r", "bw", "fs", "fw", "ta", "ln", "lw", "o", "cw", "ch", "m",
    )

    @JvmStatic
    public fun fnv1a32(s: String): String {
        var h = 0x811c9dc5.toInt()
        for (c in s) h = (h xor c.code) * 0x01000193
        return "%08x".format(java.util.Locale.ROOT, h)
    }

    @JvmStatic
    public fun fnv1a64(s: String): String {
        var h = -0x340d631b7bdddcdbL // 0xcbf29ce484222325
        for (c in s) h = (h xor c.code.toLong()) * 0x100000001b3L
        return "%016x".format(java.util.Locale.ROOT, h)
    }

    /** Hash of viewport + nodes in a fixed key order, without scroll offsets. */
    @JvmStatic
    public fun hash(viewport: Map<String, Any?>, nodes: List<Map<String, Any?>>): String {
        val rows = nodes.map { n ->
            val row = LinkedHashMap<String, Any?>()
            for (k in KEYS) n[k]?.let { row[k] = it }
            row
        }
        return fnv1a64(Json.write(linkedMapOf("viewport" to linkedMapOf("w" to viewport["w"], "h" to viewport["h"]), "nodes" to rows)))
    }

    private fun visible(c: String?) = c != null && !c.endsWith("00")

    /** Does [n] (or a descendant) paint an opaque background over all of [area]? */
    private fun hides(n: SourceNode, area: SourceNode, depth: Int = 0): Boolean {
        if (n.o < 1 || !n.covers(area)) return false
        if (n.bg?.endsWith("ff") == true && n.r <= 0) return true
        return depth < 12 && n.scroll == null && n.children.any { hides(it, area, depth + 1) }
    }

    @JvmStatic
    public fun build(root: SourceNode, viewport: Viewport): BuiltTree = Builder(root).run {
        visit(root, -1, root.x, root.y, "${root.k}#0", false)
        BuiltTree(Viewport(PixelfreeCore.round(viewport.w, 1), PixelfreeCore.round(viewport.h, 1)), nodes, handles)
    }

    private class Builder(val root: SourceNode) {
        val nodes = ArrayList<Map<String, Any?>>()
        val handles = ArrayList<Any?>()
        private val used = HashMap<String, Int>()

        private fun unique(id: String): String {
            val n = (used[id] ?: 0) + 1
            used[id] = n
            return if (n == 1) id else "${id.take(120)}:$n"
        }

        private fun visitAll(list: List<SourceNode>, parent: Int, ox: Double, oy: Double, path: String, scrolls: Boolean) {
            val count = HashMap<String, Int>()
            val paths = list.map { c ->
                val n = count[c.k] ?: 0
                count[c.k] = n + 1
                c.key?.let { "$path/${c.k}@$it" } ?: "$path/${c.k}#$n"
            }
            list.forEachIndexed { i, c ->
                // A screen under another one (back stack, hidden tab) is still attached: skip it.
                val hidden = c.w > 0 && c.h > 0 && (i + 1 until list.size).any { hides(list[it], c) }
                if (!hidden) visit(c, parent, ox, oy, paths[i], scrolls)
            }
        }

        fun visit(s: SourceNode, parent: Int, ox: Double, oy: Double, path: String, scrolls: Boolean) {
            if (nodes.size >= MAX_NODES || s.o == 0.0) return
            val leaf = s.m || s.k == TreeKind.TEXT || s.k == TreeKind.IMAGE || s.k == TreeKind.ICON
            val kids = if (leaf) emptyList() else s.children
            val border = s.bw > 0 && visible(s.bc)
            if (parent >= 0) {
                if (!(s.w > 0 && s.h > 0)) return visitAll(kids, parent, ox, oy, path, scrolls)
                // Outside the window and not reachable by scrolling.
                if (!scrolls && (s.x >= root.x + root.w || s.y >= root.y + root.h || s.x + s.w <= root.x || s.y + s.h <= root.y)) return
                val plain = s.k == TreeKind.VIEW && s.id == null && s.scroll == null && !s.m && !visible(s.bg) && !border && s.o == 1.0
                if (plain && kids.isEmpty()) return
                // The invisible wrapper a scroll container puts around its content.
                val content = nodes[parent]["cw"] as Number?
                if (plain && content != null && abs(s.w - content.toDouble()) < 1) return visitAll(kids, parent, ox, oy, path, scrolls)
                if (plain && kids.size == 1 && kids[0].covers(s) && s.covers(kids[0])) return visitAll(kids, parent, ox, oy, path, scrolls)
            }
            val index = nodes.size
            val n = LinkedHashMap<String, Any?>()
            fun num(key: String, v: Double, digits: Int = 1) {
                n[key] = PixelfreeCore.round(v, digits)
            }
            n["id"] = unique(s.id ?: "a:${fnv1a32(path)}")
            n["p"] = parent
            n["k"] = s.k
            num("x", s.x - ox)
            num("y", s.y - oy)
            num("w", s.w)
            num("h", s.h)
            if (visible(s.bg)) n["bg"] = s.bg
            if (border) {
                n["bc"] = s.bc
                num("bw", s.bw)
            }
            if (s.r > 0) num("r", minOf(s.r, s.w / 2, s.h / 2))
            if (s.o < 1) num("o", maxOf(0.0, s.o), 2)
            if (s.m) {
                n["m"] = true
            } else if (s.k == TreeKind.TEXT) {
                if (visible(s.fg)) n["fg"] = s.fg
                s.fs?.takeIf { it > 0 }?.let { num("fs", it) }
                s.fw?.let { n["fw"] = it.coerceIn(100, 900) }
                s.ta?.let { n["ta"] = it }
                s.ln?.let { n["ln"] = maxOf(0, it) }
                s.lw?.let { num("lw", it.coerceIn(0.0, 1.0), 2) }
            }
            val sc = s.scroll
            if (sc != null && !s.m) {
                num("cw", maxOf(sc.cw, 0.0))
                num("ch", maxOf(sc.ch, 0.0))
                num("sx", sc.sx)
                num("sy", sc.sy)
            }
            nodes.add(n)
            handles.add(s.handle)
            visitAll(kids, index, s.x - (sc?.sx ?: 0.0), s.y - (sc?.sy ?: 0.0), path, scrolls || sc != null)
        }
    }
}
