package dev.pixelfree.android

/** Android-binding options (what to instrument automatically). */
public class AndroidOptions private constructor(b: Builder) {
    /** Emit a `screen_view` per resumed Activity (screen id = Activity simple class name). Default off. */
    public val trackActivities: Boolean = b.trackActivities

    /** Observe taps at the window root (protocol §4c). Default on (still needs analytics consent). */
    public val autoTaps: Boolean = b.autoTaps

    /** Capture layout keyframes of registered views (protocol §4b). Default on (still needs replay consent). */
    public val layoutKeyframes: Boolean = b.layoutKeyframes

    /**
     * Send the layout and style of each screen (protocol §4e: boxes, colours, font sizes; never
     * text or pixels) so the dashboard can redraw it. Default on (still needs replay consent).
     */
    public val screenTrees: Boolean = b.screenTrees

    /** Report uncaught exceptions as unhandled `error_summary` (type name only). Default on. */
    public val captureCrashes: Boolean = b.captureCrashes

    /** Per-screen `frame_summary` via FrameMetrics on API 24+. Default on. */
    public val frameMetrics: Boolean = b.frameMetrics

    /** `ui_toolkit` reported in the envelope. */
    public val uiToolkit: String = b.uiToolkit

    /** Process start mark (`SystemClock.elapsedRealtime()`) for `startup_summary`; null = time of setup. */
    public val appStartElapsedRealtimeMs: Long? = b.appStartElapsedRealtimeMs

    public class Builder {
        internal var trackActivities = false
        internal var autoTaps = true
        internal var layoutKeyframes = true
        internal var screenTrees = true
        internal var captureCrashes = true
        internal var frameMetrics = true
        internal var uiToolkit = UI_TOOLKIT_VIEWS
        internal var appStartElapsedRealtimeMs: Long? = null

        public fun trackActivities(value: Boolean): Builder = apply { trackActivities = value }
        public fun autoTaps(value: Boolean): Builder = apply { autoTaps = value }
        public fun layoutKeyframes(value: Boolean): Builder = apply { layoutKeyframes = value }
        public fun screenTrees(value: Boolean): Builder = apply { screenTrees = value }
        public fun captureCrashes(value: Boolean): Builder = apply { captureCrashes = value }
        public fun frameMetrics(value: Boolean): Builder = apply { frameMetrics = value }

        /** [UI_TOOLKIT_VIEWS] (default) or [UI_TOOLKIT_COMPOSE]. */
        public fun uiToolkit(value: String): Builder = apply { uiToolkit = value }

        /** Pass `SystemClock.elapsedRealtime()` captured at the very start of `Application.onCreate`. */
        public fun appStartElapsedRealtimeMs(value: Long): Builder = apply { appStartElapsedRealtimeMs = value }

        public fun build(): AndroidOptions = AndroidOptions(this)
    }

    public companion object {
        public const val UI_TOOLKIT_VIEWS: String = "android_views"
        public const val UI_TOOLKIT_COMPOSE: String = "jetpack_compose"

        @JvmField public val DEFAULT: AndroidOptions = Builder().build()

        @JvmStatic public fun builder(): Builder = Builder()
    }
}
