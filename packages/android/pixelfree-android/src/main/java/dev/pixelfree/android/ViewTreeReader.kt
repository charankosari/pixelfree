package dev.pixelfree.android

import android.annotation.TargetApi
import android.content.res.ColorStateList
import android.graphics.Outline
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.ColorStateListDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.DrawableContainer
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.ShapeDrawable
import android.os.Build
import android.text.Layout
import android.view.SurfaceView
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.ViewStub
import android.webkit.WebView
import android.widget.AbsListView
import android.widget.Button
import android.widget.CompoundButton
import android.widget.EditText
import android.widget.GridView
import android.widget.HorizontalScrollView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView
import dev.pixelfree.core.Box
import dev.pixelfree.core.LayoutKind
import dev.pixelfree.core.RowMemory
import dev.pixelfree.core.ScrollInfo
import dev.pixelfree.core.SourceNode
import dev.pixelfree.core.TreeKind
import java.lang.reflect.Method

/**
 * Reads live Android views into protocol §4e source nodes: boxes, colours, radii and font
 * metrics. Characters, hints, content descriptions and image contents are never read.
 * Main thread only.
 */
internal class ViewTreeReader(private val registry: ViewRegistry) {
    /** The text inside a [TextView]: drawn as its own node when the view has a background. */
    private class TextPart(val view: TextView)

    private val rows = RowMemory()
    private val loc = IntArray(2)

    fun read(root: View): SourceNode? = readView(root)

    /** Current box of a node's handle, or null when it is gone. */
    fun box(handle: Any?): Box? = when (handle) {
        is View -> if (handle.isAttachedToWindow && handle.isShown) boxOf(handle) else null
        is TextPart -> if (handle.view.isAttachedToWindow && handle.view.isShown) textBox(handle.view) else null
        null -> null
        else -> if (ComposeSupport.available) ComposeTreeReader.box(handle) else null
    }

    /** Current scroll offset (x, y) of a scroll container in dp, or null. */
    fun offset(handle: Any?): Pair<Double, Double>? = when (handle) {
        is View -> if (handle.isAttachedToWindow) scrollOf(handle)?.let { it.sx to it.sy } else null
        null -> null
        else -> if (ComposeSupport.available) ComposeTreeReader.offset(handle) else null
    }

    private fun dp(v: View, px: Number) = px.toDouble() / v.resources.displayMetrics.density

    private fun boxOf(v: View): Box {
        v.getLocationInWindow(loc)
        return Box(dp(v, loc[0]), dp(v, loc[1]), dp(v, v.width * v.scaleX), dp(v, v.height * v.scaleY))
    }

    private fun readView(v: View): SourceNode? {
        if (v.visibility != View.VISIBLE || v.alpha <= 0f || v is ViewStub) return null
        val b = boxOf(v)
        val info = registry.info(v)
        val n = SourceNode(TreeKind.VIEW, b.x, b.y, b.w, b.h)
        n.id = info?.id
        n.handle = v
        n.o = v.alpha.toDouble()
        paintBackground(v, n)

        if (v is EditText || info?.kind == LayoutKind.INPUT) {
            n.k = TreeKind.INPUT
            n.m = true
            return n
        }
        if (registry.isHidden(v) || v is WebView) {
            n.k = TreeKind.OTHER
            n.m = true
            return n
        }
        if (v is ViewGroup && ComposeSupport.isComposeView(v)) {
            n.children = ComposeTreeReader.read(v, rows) + childrenOf(v).filterNot(::isEffect)
            return n
        }
        when (v) {
            is SurfaceView, is TextureView -> n.k = TreeKind.IMAGE
            is ImageButton -> {
                n.k = TreeKind.BUTTON
                if (v.drawable != null) n.children = listOf(SourceNode(TreeKind.ICON, b.x + b.w / 4, b.y + b.h / 4, b.w / 2, b.h / 2))
            }
            is ImageView -> if (v.drawable != null) {
                n.k = if (minOf(b.w, b.h) <= ICON_MAX_DP || v.imageTintList != null) TreeKind.ICON else TreeKind.IMAGE
            }
            is TextView -> return readText(v, n, info?.kind)
            is ViewGroup -> {
                val s = scrollOf(v)
                n.scroll = s
                n.k = when {
                    s == null -> if (clicks(v)) TreeKind.BUTTON else TreeKind.VIEW
                    isRecycler(v) || v is AbsListView -> TreeKind.LIST
                    else -> TreeKind.SCROLL
                }
                n.children = if (s == null) childrenOf(v) else listRows(v, n, s)
            }
            // A custom-drawn view: what it paints is unknown, so only its place is shown.
            else -> n.k = if (clicks(v)) TreeKind.BUTTON else if (v.willNotDraw() || v.javaClass == View::class.java) TreeKind.VIEW else TreeKind.OTHER
        }
        if (n.scroll == null) {
            when (info?.kind) {
                LayoutKind.BUTTON -> n.k = TreeKind.BUTTON
                LayoutKind.IMAGE -> if (n.children.isEmpty()) n.k = TreeKind.IMAGE
                LayoutKind.LIST -> n.k = TreeKind.LIST
            }
        }
        return n
    }

    private fun childrenOf(g: ViewGroup): List<SourceNode> {
        val kids = (0 until g.childCount).map { g.getChildAt(it) }
        // Higher elevation is drawn later (floating buttons, app bars).
        return kids.sortedBy { it.elevation }.mapNotNull(::readView)
    }

    /** Compose draws press ripples with helper views of its own: one group of bare custom views. */
    private fun isEffect(n: SourceNode) = n.children.all { it.k == TreeKind.OTHER && it.children.isEmpty() && !it.m }

    private fun clicks(v: View) = v is Button || v.hasOnClickListeners()

    // ── text ──

    private fun readText(v: TextView, n: SourceNode, registered: String?): SourceNode {
        val toggle = v is CompoundButton
        val button = !toggle && (clicks(v) || registered == LayoutKind.BUTTON)
        n.k = if (toggle) TreeKind.SWITCH else if (button) TreeKind.BUTTON else TreeKind.VIEW
        if (v.length() == 0) return n
        val b = textBox(v)
        val t = SourceNode(TreeKind.TEXT, b.x, b.y, b.w, b.h)
        t.handle = TextPart(v)
        t.fg = hex(v.currentTextColor)
        t.fs = dp(v, v.textSize)
        t.fw = when {
            Build.VERSION.SDK_INT >= 28 -> v.typeface?.weight ?: 400
            v.typeface?.isBold == true -> 700
            else -> 400
        }
        v.layout?.let { l ->
            val count = lineCount(v, l)
            val rtl = l.getParagraphDirection(0) == Layout.DIR_RIGHT_TO_LEFT
            t.ta = when (l.getParagraphAlignment(0)) {
                Layout.Alignment.ALIGN_CENTER -> "c"
                Layout.Alignment.ALIGN_OPPOSITE -> if (rtl) "l" else "r"
                else -> if (rtl) "r" else "l"
            }
            t.ln = count
            if (count > 0 && l.width > 0) t.lw = l.getLineWidth(count - 1).toDouble() / l.width
            if (count <= 1 && t.lw == 0.0) return n // only spaces
        }
        if (n.k == TreeKind.VIEW && n.bg == null && n.bw == 0.0) {
            t.id = n.id
            t.o = n.o
            return t
        }
        n.children = listOf(t)
        return n
    }

    private fun lineCount(v: TextView, l: Layout) = if (v.maxLines > 0) minOf(l.lineCount, v.maxLines) else l.lineCount

    /** Where the characters are inside the view (padding and vertical gravity applied). */
    private fun textBox(v: TextView): Box {
        val whole = boxOf(v)
        val l = v.layout ?: return whole
        val count = lineCount(v, l)
        if (count == 0) return whole
        val top = v.baseline - l.getLineBaseline(0)
        val left = v.compoundPaddingLeft
        val w = minOf(l.width, v.width - left - v.compoundPaddingRight)
        val h = minOf(l.getLineBottom(count - 1), v.height - maxOf(0, top))
        if (w <= 0 || h <= 0) return whole
        return Box(whole.x + dp(v, left), whole.y + dp(v, top), dp(v, w), dp(v, h))
    }

    // ── scrolling ──

    private fun isRecycler(v: View) = superclasses(v).any { it.name == RECYCLER }

    private fun scrollOf(v: View): ScrollInfo? {
        if (v !is ViewGroup || v.childCount == 0) return null
        val content = v.getChildAt(0)
        if (v is HorizontalScrollView) {
            return ScrollInfo(dp(v, maxOf(v.width, content.width + v.paddingLeft + v.paddingRight)), dp(v, v.height), dp(v, v.scrollX), 0.0)
        }
        if (v is ScrollView || superclasses(v).any { it.name == NESTED_SCROLL }) {
            return ScrollInfo(dp(v, v.width), dp(v, maxOf(v.height, content.height + v.paddingTop + v.paddingBottom)), 0.0, dp(v, v.scrollY))
        }
        if (v is AbsListView) {
            // ListView reports rows, not pixels: estimate from the rows on screen.
            val columns = maxOf(1, (v as? GridView)?.numColumns ?: 1)
            val total = v.adapter?.count ?: return null
            val gap = (v as? ListView)?.dividerHeight ?: (v as? GridView)?.verticalSpacing ?: 0
            val row = (0 until v.childCount).sumOf { v.getChildAt(it).height }.toDouble() / v.childCount + gap
            val height = row * ((total + columns - 1) / columns) + v.paddingTop + v.paddingBottom
            if (height <= v.height) return null
            val offset = v.firstVisiblePosition / columns * row - (content.top - v.paddingTop)
            return ScrollInfo(dp(v, v.width), dp(v, height), 0.0, dp(v, maxOf(0.0, offset)))
        }
        val vertical = v.canScrollVertically(1) || v.canScrollVertically(-1)
        val horizontal = v.canScrollHorizontally(1) || v.canScrollHorizontally(-1)
        if (!vertical && !horizontal) return null
        return ScrollInfo(
            dp(v, if (horizontal) maxOf(v.width, ask(H_RANGE, v)) else v.width),
            dp(v, if (vertical) maxOf(v.height, ask(V_RANGE, v)) else v.height),
            dp(v, if (horizontal) ask(H_OFFSET, v) else 0),
            dp(v, if (vertical) ask(V_OFFSET, v) else 0),
        )
    }

    /** Rows of a recycling list, including ones that were on screen earlier. */
    private fun listRows(v: ViewGroup, n: SourceNode, s: ScrollInfo): List<SourceNode> {
        val position: (Int) -> Int?
        val count: Int?
        if (v is AbsListView) {
            position = { v.firstVisiblePosition + it }
            count = v.adapter?.count
        } else if (isRecycler(v)) {
            position = { i -> (call(v, "getChildAdapterPosition", View::class.java, v.getChildAt(i)) as? Int)?.takeIf { it >= 0 } }
            count = call(v, "getAdapter")?.let { call(it, "getItemCount") } as? Int
        } else {
            return childrenOf(v)
        }
        val attached = (0 until v.childCount).mapNotNull { i -> readView(v.getChildAt(i))?.also { it.key = position(i) } }
        return rows.merge(v, count, n.x - s.sx, n.y - s.sy, attached)
    }

    // ── colours ──

    private class Paint(val color: Int?, val stroke: Int? = null, val strokeWidth: Float = 0f, val radius: Float? = null)

    private fun paintBackground(v: View, n: SourceNode) {
        val d = v.background ?: return
        val p = paintOf(d)
        val card = call(v, "getCardBackgroundColor") as? ColorStateList
        val drawn = card?.getColorForState(v.drawableState, card.defaultColor) ?: p.color
        val tint = v.backgroundTintList?.let { it.getColorForState(v.drawableState, it.defaultColor) }
        n.bg = (if (tint != null && (drawn == null || drawn ushr 24 != 0)) tint else drawn)?.let(::hex)
        if (p.stroke != null && p.strokeWidth > 0) {
            n.bc = hex(p.stroke)
            n.bw = dp(v, p.strokeWidth)
        }
        if (Build.VERSION.SDK_INT >= 24) n.r = dp(v, p.radius ?: radiusOf(v, d))
    }

    @TargetApi(24)
    private fun radiusOf(v: View, d: Drawable): Float {
        val o = Outline()
        try {
            v.outlineProvider?.getOutline(v, o)
            if (o.isEmpty) d.getOutline(o)
        } catch (_: RuntimeException) {
        }
        return if (o.isEmpty || !o.getRect(Rect())) 0f else maxOf(0f, o.radius)
    }

    private fun paintOf(d: Drawable?): Paint = when {
        d == null -> Paint(null)
        d is ColorDrawable -> Paint(d.color)
        d is GradientDrawable && Build.VERSION.SDK_INT >= 24 ->
            Paint(
                d.color?.let { it.getColorForState(d.state, it.defaultColor) } ?: d.colors?.firstOrNull(),
                radius = d.cornerRadii?.firstOrNull() ?: d.cornerRadius.takeIf { d.shape == GradientDrawable.RECTANGLE },
            )
        // The topmost painted layer; a ripple's mask is never painted.
        d is LayerDrawable -> (d.numberOfLayers - 1 downTo 0)
            .filter { d.getId(it) != android.R.id.mask }
            .map { paintOf(d.getDrawable(it)) }
            .firstOrNull { it.color != null } ?: Paint(null)
        d is InsetDrawable -> paintOf(d.drawable)
        d is DrawableContainer -> paintOf(d.current.takeIf { it !== d })
        d is ShapeDrawable -> Paint(d.paint.color)
        Build.VERSION.SDK_INT >= 29 && d is ColorStateListDrawable -> Paint(d.colorStateList.defaultColor)
        superclasses(d).any { it.name == MATERIAL_SHAPE } -> {
            val fill = call(d, "getFillColor") as? ColorStateList
            val stroke = call(d, "getStrokeColor") as? ColorStateList
            Paint(fill?.getColorForState(d.state, fill.defaultColor), stroke?.defaultColor, call(d, "getStrokeWidth") as? Float ?: 0f)
        }
        else -> Paint(null)
    }

    internal companion object {
        const val ICON_MAX_DP = 32.0
        private const val RECYCLER = "androidx.recyclerview.widget.RecyclerView"
        private const val NESTED_SCROLL = "androidx.core.widget.NestedScrollView"
        private const val MATERIAL_SHAPE = "com.google.android.material.shape.MaterialShapeDrawable"

        /** Public SDK methods that are `protected` on [View]. */
        private fun metric(name: String): Method? = try {
            View::class.java.getDeclaredMethod(name).apply { isAccessible = true }
        } catch (_: Exception) {
            null
        }

        private val V_RANGE = metric("computeVerticalScrollRange")
        private val V_OFFSET = metric("computeVerticalScrollOffset")
        private val H_RANGE = metric("computeHorizontalScrollRange")
        private val H_OFFSET = metric("computeHorizontalScrollOffset")

        private fun ask(m: Method?, v: View): Int = try {
            m?.invoke(v) as? Int ?: 0
        } catch (_: Exception) {
            0
        }

        private fun superclasses(o: Any) = generateSequence<Class<*>>(o.javaClass) { it.superclass }

        /** androidx and material are optional: their few public getters are looked up by name (see consumer-rules.pro). */
        private fun call(o: Any, name: String): Any? = try {
            o.javaClass.getMethod(name).apply { isAccessible = true }.invoke(o)
        } catch (_: Exception) {
            null
        }

        private fun call(o: Any, name: String, type: Class<*>, arg: Any): Any? = try {
            o.javaClass.getMethod(name, type).apply { isAccessible = true }.invoke(o, arg)
        } catch (_: Exception) {
            null
        }

        /** ARGB int → `#rrggbbaa`. */
        fun hex(argb: Int): String = "#%06x%02x".format(java.util.Locale.ROOT, argb and 0xffffff, argb ushr 24)
    }
}
