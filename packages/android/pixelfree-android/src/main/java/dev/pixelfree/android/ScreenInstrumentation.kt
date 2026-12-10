package dev.pixelfree.android

import android.annotation.TargetApi
import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.View
import android.view.ViewTreeObserver
import android.view.Window
import dev.pixelfree.core.LayoutNode
import dev.pixelfree.core.PixelfreeCore
import dev.pixelfree.core.TreeHit
import dev.pixelfree.core.Viewport
import java.lang.ref.WeakReference

/** Developer-registered views (main thread only), in registration order for stable keyframes. */
internal class ViewRegistry {
    private class Entry(val ref: WeakReference<View>, val id: String, val kind: String)

    private val entries = ArrayList<Entry>()

    class Info(val id: String, val kind: String)

    private val infos = java.util.WeakHashMap<View, Info>()
    private val hidden = java.util.WeakHashMap<View, Boolean>()

    fun info(view: View): Info? = infos[view]

    fun hide(view: View) {
        hidden[view] = true
    }

    fun isHidden(view: View): Boolean = hidden.containsKey(view)

    fun register(view: View, id: String, kind: String) {
        infos[view] = Info(id, kind)
        entries.removeAll { it.ref.get().let { v -> v == null || v === view } }
        entries.add(Entry(WeakReference(view), id, kind))
    }

    fun unregister(view: View) {
        infos.remove(view)
        entries.removeAll { it.ref.get().let { v -> v == null || v === view } }
    }

    /**
     * Boxes (px, window coordinates) of registered views shown in [root]'s window. With
     * [visibleOnly] each box is clipped to the part actually on screen (scroll containers,
     * overlapping siblings' parents), and fully clipped views are skipped — used for tap hit
     * testing, so a view scrolled under a footer can't win a tap on that footer.
     */
    fun boxes(root: View, visibleOnly: Boolean = false): List<Pair<AutoTapRules.Box, String>> {
        entries.removeAll { it.ref.get() == null }
        val out = ArrayList<Pair<AutoTapRules.Box, String>>()
        val loc = IntArray(2)
        val rect = android.graphics.Rect()
        for (e in entries) {
            val v = e.ref.get() ?: continue
            if (!v.isAttachedToWindow || v.rootView !== root || !v.isShown) continue
            if (visibleOnly) {
                // Relative to the root view, i.e. window coordinates for an Activity window.
                if (!v.getGlobalVisibleRect(rect)) continue
                out.add(AutoTapRules.Box(e.id, rect.left.toDouble(), rect.top.toDouble(), rect.width().toDouble(), rect.height().toDouble()) to e.kind)
            } else {
                v.getLocationInWindow(loc)
                out.add(AutoTapRules.Box(e.id, loc[0].toDouble(), loc[1].toDouble(), v.width.toDouble(), v.height.toDouble()) to e.kind)
            }
            if (out.size >= MAX_NODES) break
        }
        return out
    }

    companion object {
        const val MAX_NODES = 200
    }
}

/**
 * Captures layout keyframes (protocol §4b) for the resumed Activity, debounced 300 ms after a
 * screen change, a registration, a global layout pass or scrolling. Main thread only.
 */
internal class LayoutCapturer(
    private val core: PixelfreeCore,
    private val registry: ViewRegistry,
    private val sensitiveScreens: Set<String>,
) {
    private val handler = Handler(Looper.getMainLooper())
    private var activity: WeakReference<Activity>? = null

    /** The view, not its observer: that one is replaced when the window is attached. */
    private var observed: WeakReference<View>? = null
    private val capture = Runnable { captureNow() }
    private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { schedule() }
    private val scrollListener = ViewTreeObserver.OnScrollChangedListener { schedule() }

    fun attach(a: Activity) {
        detach()
        activity = WeakReference(a)
        val decor = a.window?.decorView ?: return
        decor.viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
        decor.viewTreeObserver.addOnScrollChangedListener(scrollListener)
        observed = WeakReference(decor)
        schedule()
    }

    fun detach() {
        handler.removeCallbacks(capture)
        observed?.get()?.viewTreeObserver?.let {
            it.removeOnGlobalLayoutListener(layoutListener)
            it.removeOnScrollChangedListener(scrollListener)
        }
        observed = null
        activity = null
    }

    fun schedule() {
        if (!wanted()) return
        handler.removeCallbacks(capture)
        handler.postDelayed(capture, DEBOUNCE_MS)
    }

    private fun wanted(): Boolean {
        if (activity?.get() == null) return false
        val c = core.getConsent()
        if (!(c.analytics && c.replay)) return false
        val screen = core.currentScreen ?: return false
        return screen !in sensitiveScreens
    }

    private fun captureNow() {
        try {
            if (!wanted()) return
            val decor = activity?.get()?.window?.decorView ?: return
            val w = decor.width.toDouble()
            val h = decor.height.toDouble()
            if (w <= 0 || h <= 0) return
            val density = decor.resources.displayMetrics.density.toDouble().takeIf { it > 0 } ?: 1.0
            val boxes = registry.boxes(decor)
            if (boxes.isEmpty()) return
            val nodes = boxes.map { (b, kind) -> LayoutNode(b.id, kind, b.left / w, b.top / h, b.width / w, b.height / h) }
            core.layout(Viewport(w / density, h / density), nodes)
        } catch (_: Exception) {
        }
    }

    companion object {
        const val DEBOUNCE_MS = 300L
    }
}

/**
 * Observes taps on an Activity window and records them as `tap` events targeting the smallest
 * registered view under the finger, else an `auto:c<col>r<row>` grid cell.
 */
internal class AutoTapObserver(
    private val window: Window,
    private val registry: ViewRegistry,
    private val trees: TreeCapturer?,
    private val onGesture: (Gesture) -> Unit,
    private val sink: (Gesture) -> Unit,
) : TouchObservingCallback.Observer {
    private val density = window.context.resources.displayMetrics.density
    private val tracker = TapTracker(AutoTapRules.MAX_MOVE_DP * density)
    private val handler = Handler(Looper.getMainLooper())

    class Gesture(val id: String, val nx: Double, val ny: Double, val hit: TreeHit?, val time: Long)

    override fun beforeDispatch(event: MotionEvent): Any? {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> trees?.onTouch(true)
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> trees?.onTouch(false)
        }
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> tracker.onDown(event.x, event.y, event.eventTime)
            MotionEvent.ACTION_POINTER_DOWN -> tracker.onPointerDown()
            MotionEvent.ACTION_MOVE -> tracker.onMove(event.x, event.y)
            MotionEvent.ACTION_CANCEL -> tracker.onCancel()
            MotionEvent.ACTION_UP -> if (tracker.onUp(event.x, event.y, event.eventTime)) return resolve(event)
        }
        return null
    }

    /**
     * Resolves the target *before* the UP is dispatched: the click handler may remove or replace
     * the tapped view (dismissing a banner, swapping content), and the tap belongs to what the
     * user actually saw under their finger.
     */
    private fun resolve(event: MotionEvent): Gesture? {
        val decor = window.peekDecorView() ?: return null
        val w = decor.width.toDouble()
        val h = decor.height.toDouble()
        if (w <= 0 || h <= 0) return null
        val boxes = registry.boxes(decor, visibleOnly = true).map { it.first }
        val id = AutoTapRules.resolveTarget(boxes, event.x.toDouble(), event.y.toDouble(), w, h)
        return Gesture(
            id,
            AutoTapRules.clampUnit(event.x / w),
            AutoTapRules.clampUnit(event.y / h),
            trees?.hit(event.x, event.y),
            event.eventTime,
        ).also(onGesture)
    }

    override fun afterDispatch(token: Any) {
        val t = token as Gesture
        // Emitted after dispatch so an explicit Pixelfree.tap() from a click listener runs first.
        handler.post {
            try {
                sink(t)
            } catch (_: Exception) {
            }
        }
    }
}

/** Per-screen-visit frame statistics via `FrameMetrics` (API 24+). */
@TargetApi(24)
internal class FrameTracker(private val core: PixelfreeCore) {
    private val lock = Any()
    private var frames = 0
    private var slow = 0
    private var frozen = 0
    private var visitStart = SystemClock.elapsedRealtime()
    private var window: WeakReference<Window>? = null
    private val listener = Window.OnFrameMetricsAvailableListener { _, metrics, _ ->
        val ns = metrics.getMetric(FrameMetrics.TOTAL_DURATION)
        synchronized(lock) {
            frames++
            if (ns > SLOW_NS) slow++
            if (ns > FROZEN_NS) frozen++
        }
    }

    fun attach(activity: Activity) {
        detach()
        try {
            val w = activity.window ?: return
            w.addOnFrameMetricsAvailableListener(listener, handler)
            window = WeakReference(w)
        } catch (_: Exception) {
        }
    }

    fun detach() {
        try {
            window?.get()?.removeOnFrameMetricsAvailableListener(listener)
        } catch (_: Exception) {
        }
        window = null
    }

    /** Ends the current visit: emits `frame_summary` for the current screen if frames were seen. */
    fun endVisit() {
        val now = SystemClock.elapsedRealtime()
        val f: Int
        val s: Int
        val z: Int
        val start: Long
        synchronized(lock) {
            f = frames
            s = slow
            z = frozen
            start = visitStart
            frames = 0
            slow = 0
            frozen = 0
            visitStart = now
        }
        if (f > 0) core.frames(f, s, z, (now - start).toDouble())
    }

    companion object {
        const val SLOW_NS = 16_700_000L
        const val FROZEN_NS = 700_000_000L
        private val handler: Handler by lazy {
            Handler(HandlerThread("pixelfree-frames").apply { isDaemon = true; start() }.looper)
        }
    }
}
