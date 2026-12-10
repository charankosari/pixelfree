package dev.pixelfree.android

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.View
import dev.pixelfree.core.Consent
import dev.pixelfree.core.LayoutKind
import dev.pixelfree.core.PixelfreeConfig
import dev.pixelfree.core.PixelfreeCore
import dev.pixelfree.core.SdkInfo
import dev.pixelfree.core.StartKind
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import kotlin.system.exitProcess

/**
 * Process-wide entry point of the pixelfree Android SDK.
 *
 * Kotlin: `Pixelfree.setup(this, config)`; Java: `Pixelfree.setup(this, config)` (all members are
 * `@JvmStatic`; `Pixelfree.INSTANCE` also works). Every call is a safe no-op before [setup].
 * Nothing is collected until [setConsent] grants a purpose.
 */
public object Pixelfree {
    public const val SDK_NAME: String = "pixelfree-android"
    public const val SDK_VERSION: String = "0.1.0"

    @Volatile private var state: State? = null
    private val main = Handler(Looper.getMainLooper())
    private val DONE: Future<*> = FutureTask<Unit>({}, Unit).also { it.run() }

    private class State(
        val app: Application,
        val core: PixelfreeCore,
        val config: PixelfreeConfig,
        val options: AndroidOptions,
    ) {
        val registry = ViewRegistry()
        val layout: LayoutCapturer? = if (options.layoutKeyframes) LayoutCapturer(core, registry, config.sensitiveScreens) else null
        val trees: TreeCapturer? = if (options.screenTrees) TreeCapturer(core, registry) else null
        val frames: FrameTracker? = if (options.frameMetrics && Build.VERSION.SDK_INT >= 24) FrameTracker(core) else null

        // Startup (guarded by `this`).
        var startMark: Long = options.appStartElapsedRealtimeMs ?: SystemClock.elapsedRealtime()
        var startKind = StartKind.COLD
        var startupPending = true
        var firstScreenAt: Long? = null
        var coreReady = false

        @Volatile var lastExplicitTap = Long.MIN_VALUE / 2

        /** The gesture being handled, so an explicit tap() from its click listener gets its position. */
        @Volatile var lastGesture: AutoTapObserver.Gesture? = null
    }

    // ───────────────────────── setup ─────────────────────────

    /**
     * Initializes the SDK. Call once from `Application.onCreate`. Storage is loaded on a background
     * thread; the stored consent decision applies as soon as it is read.
     */
    @JvmStatic
    @JvmOverloads
    public fun setup(application: Application, config: PixelfreeConfig, options: AndroidOptions = AndroidOptions.DEFAULT) {
        try {
            if (state != null) {
                if (config.debug) Log.w("pixelfree", "setup() called twice; ignored")
                return
            }
            val cfg = if (config.logger == null && config.debug) config.toBuilder().logger(LogcatLogger).build() else config
            val core = PixelfreeCore(
                cfg,
                HttpTransport(cfg.endpoint, cfg.projectKey),
                SharedPreferencesStorage(application),
                AndroidDevice.info(application, options.uiToolkit),
                sdk = SdkInfo(SDK_NAME, SDK_VERSION),
            )
            val s = State(application, core, cfg, options)
            state = s
            if (options.screenTrees) ComposeSupport.prepare()
            application.registerActivityLifecycleCallbacks(Lifecycle(s))
            if (options.captureCrashes) installCrashHandler(s)
            Thread({
                core.init()
                synchronized(s) { s.coreReady = true }
                maybeReportStartup(s)
            }, "pixelfree-init").apply { isDaemon = true }.start()
        } catch (e: Exception) {
            Log.w("pixelfree", "setup failed; SDK disabled", e)
        }
    }

    @JvmStatic public fun isSetUp(): Boolean = state != null

    /** The underlying engine (advanced use / custom bindings), or null before [setup]. */
    @JvmStatic public fun core(): PixelfreeCore? = state?.core

    // ───────────────────────── consent & identity ─────────────────────────

    @JvmStatic
    public fun setConsent(consent: Consent?) {
        val s = state ?: return
        s.core.setConsent(consent)
        main.post {
            s.layout?.schedule()
            s.trees?.onScreen()
        }
    }

    @JvmStatic
    public fun setConsent(analytics: Boolean, diagnostics: Boolean, replay: Boolean) {
        setConsent(Consent(analytics, diagnostics, replay))
    }

    @JvmStatic public fun getConsent(): Consent = state?.core?.getConsent() ?: Consent.NONE

    @JvmStatic public fun getAnonId(): String? = state?.core?.getAnonId()

    /** New anonymous id and session (e.g. on logout). */
    @JvmStatic public fun reset() {
        state?.core?.reset()
    }

    // ───────────────────────── capture ─────────────────────────

    /** Records a screen view. Use stable route names (`product_detail`), never URLs with params. */
    @JvmStatic
    @JvmOverloads
    public fun screen(screenId: String?, layoutId: String? = null) {
        val s = state ?: return
        if (screenId != s.core.currentScreen) s.frames?.endVisit()
        s.core.screen(screenId, layoutId)
        onScreenShown(s)
        runOnMain {
            s.layout?.schedule()
            s.trees?.onScreen()
        }
    }

    @JvmStatic public fun getCurrentScreen(): String? = state?.core?.currentScreen

    /** Explicit tap. Suppresses the auto-captured tap for the same gesture. */
    @JvmStatic
    @JvmOverloads
    public fun tap(targetId: String?, x: Double? = null, y: Double? = null) {
        val s = state ?: return
        val now = SystemClock.uptimeMillis()
        s.lastExplicitTap = now
        val g = s.lastGesture?.takeIf { x == null && y == null && now - it.time <= AutoTapRules.EXPLICIT_DEDUPE_MS }
        s.core.tap(targetId, x ?: g?.nx, y ?: g?.ny, g?.hit)
    }

    @JvmStatic
    public fun scroll(targetId: String?, maxOffsetY: Double, durationMs: Double) {
        val s = state ?: return
        s.core.scroll(targetId, maxOffsetY, durationMs)
        runOnMain { s.layout?.schedule() }
    }

    @JvmStatic
    @JvmOverloads
    public fun track(name: String?, props: Map<String, Any?>? = null) {
        state?.core?.track(name, props)
    }

    /** Diagnostics: records only the error kind, never messages or stack traces. */
    @JvmStatic
    public fun captureError(errorType: String?, handled: Boolean) {
        state?.core?.captureError(errorType, handled)
    }

    /** Records `throwable`'s class name (only) as a handled error. */
    @JvmStatic
    @JvmOverloads
    public fun captureException(throwable: Throwable?, handled: Boolean = true) {
        if (throwable == null) return
        captureError(errorTypeOf(throwable), handled)
    }

    /** Sends queued events now (on the SDK worker thread). */
    @JvmStatic public fun flush(): Future<*> = state?.core?.flush() ?: DONE

    // ───────────────────────── registered views ─────────────────────────

    /**
     * Registers a view as a layout node / tap target. [id] is a stable identifier (never derived
     * from text); [kind] is one of [LayoutKind]. Views are held weakly.
     */
    @JvmStatic
    @JvmOverloads
    public fun trackView(view: View?, id: String?, kind: String? = LayoutKind.OTHER) {
        if (view == null || id == null) return
        val s = state ?: return
        runOnMain {
            s.registry.register(view, id, kind ?: LayoutKind.OTHER)
            s.layout?.schedule()
        }
    }

    /** Never look inside this view: screen previews show a hatched block. Text inputs always are. */
    @JvmStatic
    public fun hideView(view: View?) {
        if (view == null) return
        val s = state ?: return
        runOnMain { s.registry.hide(view) }
    }

    @JvmStatic
    public fun untrackView(view: View?) {
        if (view == null) return
        val s = state ?: return
        runOnMain {
            s.registry.unregister(view)
            s.layout?.schedule()
        }
    }

    // ───────────────────────── internals ─────────────────────────

    internal fun recordNetwork(method: String?, url: String?, status: Int, durationMs: Double) {
        state?.core?.request(method, url, status, durationMs)
    }

    internal fun wantsNetwork(url: String?): Boolean = state?.core?.wantsRequest(url) == true

    private fun onScreenShown(s: State) {
        synchronized(s) {
            if (s.startupPending && s.firstScreenAt == null) s.firstScreenAt = SystemClock.elapsedRealtime()
        }
        maybeReportStartup(s)
    }

    private fun maybeReportStartup(s: State) {
        val duration: Long
        val kind: StartKind
        synchronized(s) {
            val at = s.firstScreenAt
            if (!s.coreReady || !s.startupPending || at == null) return
            s.startupPending = false
            s.firstScreenAt = null
            duration = at - s.startMark
            kind = s.startKind
        }
        s.core.startup(duration.toDouble(), kind)
    }

    private fun errorTypeOf(t: Throwable): String {
        val c = t.javaClass
        return c.simpleName.ifEmpty { c.name.substringAfterLast('.') }.ifEmpty { "Throwable" }.take(128)
    }

    private fun installCrashHandler(s: State) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                s.core.captureFatal(errorTypeOf(error), CRASH_FLUSH_TIMEOUT_MS)
            } catch (_: Throwable) {
            }
            if (previous != null) {
                previous.uncaughtException(thread, error)
            } else {
                Process.killProcess(Process.myPid())
                exitProcess(10)
            }
        }
    }

    private inline fun runOnMain(crossinline block: () -> Unit) {
        val r = Runnable {
            try {
                block()
            } catch (_: Exception) {
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) r.run() else main.post(r)
    }

    private const val CRASH_FLUSH_TIMEOUT_MS = 2000L

    /** Activity lifecycle → foreground/background, activity screens, taps, layout and frames. */
    private class Lifecycle(private val s: State) : Application.ActivityLifecycleCallbacks {
        private var started = 0
        private var background = false
        private var backgroundAt = 0L

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
            installTouchObserver(activity)
        }

        override fun onActivityStarted(activity: Activity) {
            if (started++ == 0 && background) {
                background = false
                val now = SystemClock.elapsedRealtime()
                if (now - backgroundAt >= s.config.sessionTimeoutMs) {
                    synchronized(s) {
                        s.startMark = now
                        s.startKind = StartKind.WARM
                        s.startupPending = true
                        s.firstScreenAt = null
                    }
                }
                s.core.onForeground()
            }
        }

        override fun onActivityResumed(activity: Activity) {
            installTouchObserver(activity)
            s.frames?.endVisit()
            s.frames?.attach(activity)
            if (s.options.trackActivities) {
                screen(AutoTapRules.screenIdFor(activity.javaClass.simpleName))
            } else {
                onScreenShown(s)
            }
            s.layout?.attach(activity)
            s.trees?.attach(activity)
        }

        override fun onActivityPaused(activity: Activity) {
            s.layout?.detach()
            s.trees?.detach()
            s.frames?.endVisit()
            s.frames?.detach()
        }

        override fun onActivityStopped(activity: Activity) {
            started = maxOf(0, started - 1)
            if (started == 0 && !activity.isChangingConfigurations) {
                background = true
                backgroundAt = SystemClock.elapsedRealtime()
                s.core.onBackground()
            }
        }

        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

        override fun onActivityDestroyed(activity: Activity) {}

        private fun installTouchObserver(activity: Activity) {
            if (!s.options.autoTaps && s.trees == null) return
            try {
                val window = activity.window ?: return
                val current = window.callback ?: return
                if (current is TouchObservingCallback) return
                val observer = AutoTapObserver(window, s.registry, s.trees, onGesture = { s.lastGesture = it }) { g ->
                    // An explicit Pixelfree.tap() for the same gesture wins (protocol §4c).
                    if (s.options.autoTaps && Math.abs(g.time - s.lastExplicitTap) > AutoTapRules.EXPLICIT_DEDUPE_MS) s.core.tap(g.id, g.nx, g.ny, g.hit)
                    s.trees?.schedule(TreeCapturer.AFTER_TAP_MS) // the tap may change the screen
                }
                window.callback = TouchObservingCallback(current, observer)
            } catch (_: Exception) {
            }
        }
    }
}

/**
 * Network summaries (protocol §4d). Only requests to hosts in `networkHosts` are recorded, and
 * only as method + host + route template + status class + duration. See README for an OkHttp
 * interceptor.
 */
public object PixelfreeHttp {
    /** Cheap pre-check: whether a request to [url] would be recorded right now. */
    @JvmStatic public fun wants(url: String?): Boolean = Pixelfree.wantsNetwork(url)

    /** Records a completed request. [status] = HTTP status, or 0 for a network error. */
    @JvmStatic
    public fun record(method: String?, url: String?, status: Int, durationMs: Double) {
        Pixelfree.recordNetwork(method, url, status, durationMs)
    }
}
