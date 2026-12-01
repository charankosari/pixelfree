package dev.pixelfree.android

/**
 * Pure (framework-free) rules for auto-captured taps, protocol §4c. Kept free of Android
 * classes so they are unit-tested on the JVM.
 */
public object AutoTapRules {
    /** Movement beyond this many dp (logical px) means "not a tap". */
    public const val MAX_MOVE_DP: Float = 10f

    /** A press longer than this is not a tap. */
    public const val MAX_PRESS_MS: Long = 600L

    /** An explicit tap within this window suppresses the auto-captured one. */
    public const val EXPLICIT_DEDUPE_MS: Long = 300L

    public const val GRID_COLS: Int = 8
    public const val GRID_ROWS: Int = 16

    /** `auto:c<col>r<row>` cell of the 8 × 16 grid for normalized coordinates (clamped to 0..1). */
    @JvmStatic
    public fun gridId(nx: Double, ny: Double): String {
        val x = clampUnit(nx)
        val y = clampUnit(ny)
        val col = minOf(GRID_COLS - 1, Math.floor(x * GRID_COLS).toInt())
        val row = minOf(GRID_ROWS - 1, Math.floor(y * GRID_ROWS).toInt())
        return "auto:c${col}r$row"
    }

    @JvmStatic
    public fun clampUnit(v: Double): Double = if (v.isNaN()) 0.0 else v.coerceIn(0.0, 1.0)

    /** Id of the smallest box containing (x, y), or null. Boxes are in the same unit as the point. */
    @JvmStatic
    public fun smallestContaining(boxes: List<Box>, x: Double, y: Double): String? {
        var best: Box? = null
        for (b in boxes) {
            if (x < b.left || x > b.left + b.width || y < b.top || y > b.top + b.height) continue
            if (best == null || b.width * b.height < best.width * best.height) best = b
        }
        return best?.id
    }

    /** Resolves the tap target: smallest registered node containing the point, else the grid cell. */
    @JvmStatic
    public fun resolveTarget(boxes: List<Box>, x: Double, y: Double, viewportW: Double, viewportH: Double): String =
        smallestContaining(boxes, x, y)
            ?: gridId(if (viewportW > 0) x / viewportW else 0.0, if (viewportH > 0) y / viewportH else 0.0)

    /** Screen id derived from an Activity class name: identifier-safe, ≤ 128 chars. */
    @JvmStatic
    public fun screenIdFor(simpleName: String?, fallback: String = "activity"): String {
        val cleaned = (simpleName ?: "").map { c ->
            if (c.isLetterOrDigit() && c.code < 128 || c in "_.:/-") c else '_'
        }.joinToString("").take(128)
        return cleaned.ifEmpty { fallback }
    }

    public data class Box(val id: String, val left: Double, val top: Double, val width: Double, val height: Double)
}

/**
 * Single-pointer tap detector (down → up within [AutoTapRules.MAX_MOVE_DP] and
 * [AutoTapRules.MAX_PRESS_MS]). Fed raw pixel coordinates; [slopPx] is 10 dp in px.
 */
public class TapTracker(private val slopPx: Float) {
    private var active = false
    private var downX = 0f
    private var downY = 0f
    private var downTime = 0L

    public fun onDown(x: Float, y: Float, timeMs: Long) {
        active = true
        downX = x
        downY = y
        downTime = timeMs
    }

    /** A second pointer means a gesture, not a tap. */
    public fun onPointerDown() {
        active = false
    }

    public fun onMove(x: Float, y: Float) {
        if (active && moved(x, y)) active = false
    }

    public fun onCancel() {
        active = false
    }

    /** Returns true when the gesture that just ended is a tap. */
    public fun onUp(x: Float, y: Float, timeMs: Long): Boolean {
        val ok = active && !moved(x, y) && timeMs - downTime <= AutoTapRules.MAX_PRESS_MS
        active = false
        return ok
    }

    private fun moved(x: Float, y: Float): Boolean {
        val dx = (x - downX).toDouble()
        val dy = (y - downY).toDouble()
        return Math.sqrt(dx * dx + dy * dy) > slopPx
    }
}
