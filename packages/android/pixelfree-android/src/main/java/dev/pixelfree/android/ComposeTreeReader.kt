package dev.pixelfree.android

import android.view.View
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.LayoutInfo
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.InspectableValue
import androidx.compose.ui.platform.isDebugInspectorInfoEnabled
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.toSize
import dev.pixelfree.core.Box
import dev.pixelfree.core.RowMemory
import dev.pixelfree.core.ScrollInfo
import dev.pixelfree.core.SourceNode
import dev.pixelfree.core.TreeKind
import java.lang.reflect.Method

/** Compose is an optional dependency: [ComposeTreeReader] is only touched when it is present. */
internal object ComposeSupport {
    val available: Boolean by lazy {
        try {
            Class.forName("androidx.compose.ui.node.RootForTest")
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun isComposeView(v: View): Boolean = available && ComposeTreeReader.isRoot(v)

    /** Must run before the first composition, or background colours are unknown. */
    fun prepare() {
        if (available) ComposeTreeReader.prepare()
    }
}

/**
 * Reads Jetpack Compose screens: layout boxes, `background`/`border`/`alpha` modifiers and text
 * metrics. From semantics only roles and scroll ranges are used, never text or descriptions.
 */
internal object ComposeTreeReader {
    private class Handle(val info: LayoutInfo, val at: LayoutCoordinates, val density: Double, val config: SemanticsConfiguration?) {
        var lazyOffset: (() -> Pair<Double, Double>)? = null
    }

    fun prepare() {
        isDebugInspectorInfoEnabled = true
    }

    fun isRoot(v: View): Boolean = v is RootForTest

    fun box(handle: Any): Box? {
        val h = handle as? Handle ?: return null
        return if (h.info.isPlaced && h.at.isAttached) boxOf(h.at, h.density) else null
    }

    fun offset(handle: Any): Pair<Double, Double>? {
        val h = handle as? Handle ?: return null
        if (!h.info.isAttached) return null
        h.lazyOffset?.let { return it() }
        val c = h.config ?: return null
        val x = c.getOrNull(SemanticsProperties.HorizontalScrollAxisRange)?.value?.invoke() ?: 0f
        val y = c.getOrNull(SemanticsProperties.VerticalScrollAxisRange)?.value?.invoke() ?: 0f
        return x / h.density to y / h.density
    }

    private fun boxOf(c: LayoutCoordinates, density: Double): Box {
        val p = c.positionInWindow()
        return Box(p.x / density, p.y / density, c.size.width / density, c.size.height / density)
    }

    fun read(view: View, rows: RowMemory): List<SourceNode> {
        val root = (view as RootForTest).semanticsOwner.unmergedRootSemanticsNode
        return Pass(view.resources.displayMetrics.density.toDouble(), rows).run {
            index(root)
            childrenOf(root.layoutInfo).mapNotNull(::node)
        }
    }

    private class Pass(val density: Double, val rows: RowMemory) {
        private val semantics = HashMap<LayoutInfo, SemanticsConfiguration>()

        /** Only used if the layout tree itself cannot be listed: children known from semantics. */
        private val links = HashMap<LayoutInfo, LinkedHashSet<LayoutInfo>>()

        fun index(n: SemanticsNode) {
            semantics[n.layoutInfo] = n.config
            for (c in n.children) {
                var at: LayoutInfo = c.layoutInfo
                while (at !== n.layoutInfo) {
                    val parent = at.parentInfo ?: break
                    links.getOrPut(parent) { LinkedHashSet() }.add(at)
                    at = parent
                }
                index(c)
            }
        }

        fun childrenOf(i: LayoutInfo): List<LayoutInfo> {
            val all = try {
                (childrenMethod(i.javaClass)?.invoke(i) as? List<*>)?.filterIsInstance<LayoutInfo>()
            } catch (_: Exception) {
                null
            }
            return (all ?: links[i]?.toList().orEmpty()).filter { it.isPlaced && it.isAttached }
        }

        fun node(i: LayoutInfo): SourceNode? {
            val c = semantics[i]
            val modifiers = i.getModifierInfo()
            val input = c != null && (SemanticsProperties.EditableText in c || SemanticsProperties.Password in c)
            val scrolls = c != null && (SemanticsProperties.VerticalScrollAxisRange in c || SemanticsProperties.HorizontalScrollAxisRange in c)
            // Padding sits between modifiers: use the box of the one that paints, else the content's.
            val painted = modifiers.firstOrNull { (it.modifier as? InspectableValue)?.nameFallback.let { m -> m == "background" || m == "border" } }
            val at = painted?.coordinates ?: (if (scrolls || input) modifiers.firstOrNull()?.coordinates else null) ?: i.coordinates
            if (!at.isAttached) return null
            val b = boxOf(at, density)
            val n = SourceNode(TreeKind.VIEW, b.x, b.y, b.w, b.h)
            val handle = Handle(i, at, density, c)
            n.handle = handle
            var image = false
            for (m in modifiers) image = style(m.modifier, i, at.size.toSize(), n) || image

            if (input) {
                n.k = TreeKind.INPUT
                n.m = true
                return n
            }
            val role = c?.getOrNull(SemanticsProperties.Role)
            val layout = c?.let(::textLayout)
            if (layout != null) {
                val inner = boxOf(i.coordinates, density)
                val bare = n.bg == null && n.bw == 0.0
                val t = if (bare) n else SourceNode(TreeKind.TEXT, inner.x, inner.y, inner.w, inner.h)
                t.k = TreeKind.TEXT
                text(t, layout)
                if (bare) return n
                t.handle = Handle(i, i.coordinates, density, c)
                n.k = if (SemanticsActions.OnClick in c) TreeKind.BUTTON else TreeKind.VIEW
                n.children = listOf(t)
                return n
            }
            val kids = childrenOf(i)
            n.k = when {
                role == Role.Switch || role == Role.Checkbox || role == Role.RadioButton -> TreeKind.SWITCH
                // A picture behind other content (a banner) keeps its children.
                (image || role == Role.Image) && kids.isEmpty() ->
                    if (minOf(b.w, b.h) <= ViewTreeReader.ICON_MAX_DP) TreeKind.ICON else TreeKind.IMAGE
                c != null && SemanticsActions.OnClick in c -> TreeKind.BUTTON
                else -> TreeKind.VIEW
            }
            n.children = kids.mapNotNull(::node)
            if (c != null) scroll(i, c, n, handle)
            return n
        }

        private fun scroll(i: LayoutInfo, c: SemanticsConfiguration, n: SourceNode, handle: Handle) {
            val v = c.getOrNull(SemanticsProperties.VerticalScrollAxisRange)
            val h = c.getOrNull(SemanticsProperties.HorizontalScrollAxisRange)
            if (v == null && h == null) return
            if (SemanticsActions.ScrollToIndex in c) return lazyList(i, c, n, handle, vertical = v != null)
            val mx = h?.maxValue?.invoke() ?: 0f
            val my = v?.maxValue?.invoke() ?: 0f
            if (!mx.isFinite() || !my.isFinite() || (mx <= 0 && my <= 0)) return
            n.k = TreeKind.SCROLL
            n.scroll = ScrollInfo(
                n.w + mx / density,
                n.h + my / density,
                (h?.value?.invoke() ?: 0f) / density,
                (v?.value?.invoke() ?: 0f) / density,
            )
        }

        /**
         * Lazy lists report `index · 500 + offset`, from which the first row's index follows; pixels
         * are estimated from the rows on screen.
         */
        private fun lazyList(i: LayoutInfo, c: SemanticsConfiguration, n: SourceNode, handle: Handle, vertical: Boolean) {
            // Whole rows, including their own padding.
            val boxes = n.children.associateWith { s ->
                val row = (s.handle as Handle).info
                boxOf(row.getModifierInfo().firstOrNull()?.coordinates ?: row.coordinates, density)
            }
            fun start(s: SourceNode) = boxes.getValue(s).let { if (vertical) it.y - n.y else it.x - n.x }
            fun size(s: SourceNode) = boxes.getValue(s).let { if (vertical) it.h else it.w }
            val range = c.getOrNull(if (vertical) SemanticsProperties.VerticalScrollAxisRange else SemanticsProperties.HorizontalScrollAxisRange) ?: return
            val attached = n.children.filter { size(it) > 0 }.sortedBy(::start)
            val shown = attached.indexOfFirst { start(it) + size(it) > 0.5 }
            if (shown < 0) return
            val info = c.getOrNull(SemanticsProperties.CollectionInfo)
            val count = (if (vertical) info?.rowCount else info?.columnCount)?.takeIf { it > 0 }
            val step = if (attached.size > 1) (start(attached.last()) - start(attached[0])) / (attached.size - 1) else size(attached[0])
            if (step <= 0) return
            val index = maxOf(0, Math.round((range.value() + start(attached[shown]) * density) / LAZY_UNIT).toInt())
            val offset = maxOf(0.0, index * step - start(attached[shown]))
            val view = if (vertical) n.h else n.w
            attached.forEachIndexed { at, s -> s.key = index - shown + at }
            val originX = if (vertical) n.x else n.x - offset
            val originY = if (vertical) n.y - offset else n.y
            val all = rows.merge(i, count, originX, originY, attached)
            // Usually the number of rows is not known: then the list is as long as what was seen of it.
            val more = range.maxValue() > range.value()
            val known = count ?: (all.maxOf { it.key ?: 0 } + (if (more) 2 else 1))
            val length = maxOf(view, known * step)
            if (length <= view + 1 && offset < 1) return
            n.k = TreeKind.LIST
            n.scroll = if (vertical) ScrollInfo(n.w, length, 0.0, offset) else ScrollInfo(length, n.h, offset, 0.0)
            n.children = all
            handle.lazyOffset = {
                // While scrolling: index · 500 + pixels → rows · step + pixels.
                val raw = range.value().toDouble()
                val row = Math.floor(raw / LAZY_UNIT)
                val at = row * step + minOf(step, (raw - row * LAZY_UNIT) / density)
                if (vertical) 0.0 to at else at to 0.0
            }
        }

        private fun textLayout(c: SemanticsConfiguration): TextLayoutResult? {
            val action = c.getOrNull(SemanticsActions.GetTextLayoutResult)?.action ?: return null
            val out = ArrayList<TextLayoutResult>(1)
            return if (action(out)) out.firstOrNull() else null
        }

        private fun text(n: SourceNode, l: TextLayoutResult) {
            val s = l.layoutInput.style
            n.fg = if (s.color == Color.Unspecified) "#000000ff" else hex(s.color)
            n.fs = (if (s.fontSize.isSp) s.fontSize.value.toDouble() else DEFAULT_FONT_SP) * l.layoutInput.density.fontScale
            n.fw = s.fontWeight?.weight ?: 400
            n.ta = when (s.textAlign) {
                TextAlign.Center -> "c"
                TextAlign.End, TextAlign.Right -> "r"
                else -> "l"
            }
            n.ln = l.lineCount
            if (l.lineCount > 0 && l.size.width > 0) {
                val last = l.lineCount - 1
                n.lw = Math.abs(l.getLineRight(last) - l.getLineLeft(last)).toDouble() / l.size.width
            }
        }

        /** Copies what a modifier paints; returns true for pictures and icons. */
        private fun style(m: Any, i: LayoutInfo, size: Size, n: SourceNode): Boolean {
            val v = m as? InspectableValue ?: return false
            val name = v.nameFallback
            if (name == "paint") return true
            if (name != "background" && name != "border" && name != "alpha" && name != "graphicsLayer") return false
            val p = v.inspectableElements.associate { it.name to it.value }
            when (name) {
                "background" -> {
                    n.bg = colorOf(p["color"]) ?: colorOf(v.valueOverride) ?: colorOf(p["brush"]) ?: n.bg
                    radius(p["shape"], i, size)?.let { n.r = it }
                }
                "border" -> {
                    n.bc = colorOf(p["color"]) ?: colorOf(p["brush"])
                    val width = (p["width"] as? Dp)?.value?.toDouble()
                    if (width != null) n.bw = if (width > 0) width else 1 / density // Dp.Hairline
                    radius(p["shape"], i, size)?.let { n.r = it }
                }
                else -> ((p["alpha"] ?: v.valueOverride) as? Float)?.let { n.o *= it.toDouble().coerceIn(0.0, 1.0) }
            }
            return false
        }

        private fun colorOf(v: Any?): String? = when (v) {
            is Color -> if (v == Color.Unspecified) null else hex(v)
            is SolidColor -> hex(v.value)
            else -> null
        }

        private fun hex(c: Color) = ViewTreeReader.hex(c.toArgb())

        private fun radius(shape: Any?, i: LayoutInfo, size: Size): Double? {
            if (shape !is Shape) return null
            val o = shape.createOutline(size, i.layoutDirection, i.density)
            return (o as? Outline.Rounded)?.roundRect?.topLeftCornerRadius?.x?.div(density)
        }
    }

    private const val LAZY_UNIT = 500.0
    private const val DEFAULT_FONT_SP = 14.0

    @Volatile private var children: Method? = null

    /** `LayoutNode.children` is internal; without it only parts with semantics are drawn. */
    private fun childrenMethod(c: Class<*>): Method? = children ?: c.methods
        .firstOrNull { it.name.startsWith("getChildren\$ui") && it.parameterTypes.isEmpty() && List::class.java.isAssignableFrom(it.returnType) }
        ?.also { children = it }
}
