package dev.pixelfree.android

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewTreeObserver
import dev.pixelfree.core.BuiltTree
import dev.pixelfree.core.PixelfreeCore
import dev.pixelfree.core.ScreenTree
import dev.pixelfree.core.TreeHit
import dev.pixelfree.core.Viewport
import java.lang.ref.WeakReference

/**
 * Sends the layout and style of each settled screen (protocol §4e), places taps on it and
 * follows scrolling. Main thread only.
 */
internal class TreeCapturer(private val core: PixelfreeCore, registry: ViewRegistry) {
    private class Shown(val screen: String, val hash: String, val built: BuiltTree, val at: Long)

    private class Track(val node: String, val handle: Any?, var x: Double, var y: Double) {
        var startedAt = 0L
        val samples = ArrayList<DoubleArray>()
    }

    private val reader = ViewTreeReader(registry)
    private val handler = Handler(Looper.getMainLooper())
    private var activity: WeakReference<Activity>? = null

    /** The view, not its observer: that one is replaced when the window is attached. */
    private var observed: WeakReference<View>? = null
    private var shown: Shown? = null

    private var tracks: List<Track> = emptyList()
    private var trackedScreen: String? = null
    private var moved = false
    private var still = 0
    private var touching = false

    private val capture = Runnable { captureNow() }
    private val poll = Runnable { pollScroll() }
    private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { schedule(SETTLE_MS) }
    private val scrollListener = ViewTreeObserver.OnScrollChangedListener { watchScroll() }

    fun attach(a: Activity) {
        detach()
        activity = WeakReference(a)
        val decor = a.window?.decorView ?: return
        decor.viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
        decor.viewTreeObserver.addOnScrollChangedListener(scrollListener)
        observed = WeakReference(decor)
        schedule(SETTLE_MS)
    }

    fun detach() {
        endScroll()
        handler.removeCallbacks(capture)
        observed?.get()?.viewTreeObserver?.let {
            it.removeOnGlobalLayoutListener(layoutListener)
            it.removeOnScrollChangedListener(scrollListener)
        }
        observed = null
        touching = false
        activity = null
        shown = null
    }

    /** Another screen (or consent): what was captured no longer describes what is visible. */
    fun onScreen() {
        endScroll()
        shown = null
        schedule(SETTLE_MS)
    }

    fun schedule(delayMs: Long) {
        if (activity?.get() == null || !core.wantsTree()) return
        handler.removeCallbacks(capture)
        handler.postDelayed(capture, delayMs)
    }

    private fun decor(): View? = activity?.get()?.window?.peekDecorView()?.takeIf { it.width > 0 && it.height > 0 }

    private fun captureNow() {
        try {
            if (!core.wantsTree()) return
            val screen = core.currentScreen ?: return
            val root = decor() ?: return
            val last = shown?.takeIf { it.screen == screen }
            val wait = if (last == null) 0 else last.at + MIN_INTERVAL_MS - SystemClock.uptimeMillis()
            if (wait > 0) return schedule(wait)
            val density = root.resources.displayMetrics.density.toDouble()
            val source = reader.read(root) ?: return
            val built = ScreenTree.build(source, Viewport(root.width / density, root.height / density))
            val r = core.screenTree(built.viewport, built.nodes) ?: return
            shown = Shown(screen, r.hash, built, if (r.sent) SystemClock.uptimeMillis() else last?.at ?: 0)
        } catch (_: Throwable) {
            // A UI toolkit version we cannot read must never affect the app.
        }
    }

    private fun current(): Shown? {
        if (!core.wantsTree()) return null
        val screen = core.currentScreen
        // Touched before the screen settled: read it now, while it is still showing.
        if (shown?.screen != screen) captureNow()
        return shown?.takeIf { it.screen == screen }
    }

    /** Where a point of the window ([x], [y] in px) lies on the captured screen. */
    fun hit(x: Float, y: Float): TreeHit? = try {
        val density = decor()?.resources?.displayMetrics?.density
        if (density == null) null else current()?.let { it.built.hit((x / density).toDouble(), (y / density).toDouble(), it.hash, reader::box) }
    } catch (_: Throwable) {
        null
    }

    // ── scrolling ──

    /** Finger down or up. Compose lists may scroll without telling the view system, so follow every touch. */
    fun onTouch(down: Boolean) {
        touching = down
        if (down) watchScroll()
    }

    private fun watchScroll() {
        try {
            still = 0
            if (trackedScreen != null) return
            val s = current() ?: return
            tracks = s.built.nodes.mapIndexedNotNull { i, n ->
                if (n["sy"] == null) null else Track(n["id"] as String, s.built.handles[i], (n["sx"] as Number).toDouble(), (n["sy"] as Number).toDouble())
            }
            if (tracks.isEmpty()) return
            trackedScreen = s.screen
            moved = false
            pollScroll()
        } catch (_: Throwable) {
            endScroll()
        }
    }

    private fun pollScroll() {
        val screen = trackedScreen ?: return
        try {
            var moving = false
            val now = System.currentTimeMillis()
            for (t in tracks) {
                val (x, y) = reader.offset(t.handle) ?: continue
                if (Math.abs(x - t.x) < 1 && Math.abs(y - t.y) < 1) continue
                moving = true
                moved = true
                if (t.samples.isEmpty()) {
                    t.startedAt = now - POLL_MS
                    t.samples.add(doubleArrayOf(0.0, t.y, t.x))
                }
                t.samples.add(doubleArrayOf((now - t.startedAt).toDouble(), y, x))
                t.x = x
                t.y = y
                if (t.samples.size >= MAX_SAMPLES) flush(screen, t)
            }
            still = if (moving) 0 else still + 1
            if (still >= STILL_POLLS && !touching) endScroll() else handler.postDelayed(poll, POLL_MS)
        } catch (_: Throwable) {
            endScroll()
        }
    }

    private fun flush(screen: String, t: Track) {
        if (t.samples.isNotEmpty()) core.scrollSample(screen, t.node, t.startedAt, ArrayList(t.samples))
        t.samples.clear()
    }

    private fun endScroll() {
        val screen = trackedScreen ?: return
        trackedScreen = null
        handler.removeCallbacks(poll)
        tracks.forEach { flush(screen, it) }
        tracks = emptyList()
        if (moved) schedule(SETTLE_MS) // scrolling brings new rows
    }

    companion object {
        const val SETTLE_MS = 350L
        const val AFTER_TAP_MS = 450L
        private const val MIN_INTERVAL_MS = 1000L
        private const val POLL_MS = 100L
        private const val STILL_POLLS = 5
        private const val MAX_SAMPLES = 50
    }
}
