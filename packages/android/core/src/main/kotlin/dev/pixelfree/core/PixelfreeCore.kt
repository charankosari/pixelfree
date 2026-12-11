package dev.pixelfree.core

import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Platform-independent SDK engine: consent, sessions, validation, queue, persistence and
 * delivery. Platform bindings only translate platform signals into calls on this class.
 * Behaviour is specified by protocol/README.md and verified by protocol/fixtures/conformance;
 * it mirrors the reference implementation in packages/js-core/src/core.ts.
 *
 * Threading: every public method is thread-safe and cheap (in-memory work under one internal
 * lock). Network sends run on a single `pixelfree-net` worker thread, storage writes on a
 * single `pixelfree-io` thread (ordered). [init] performs blocking storage reads on the
 * calling thread, so call it off the UI thread. No public method throws.
 */
public class PixelfreeCore @JvmOverloads constructor(
    config: PixelfreeConfig,
    private val transport: Transport,
    private val storage: KeyValueStorage,
    private val device: DeviceInfo,
    clock: Clock? = null,
    ids: IdGenerator? = null,
    timers: Timers? = null,
    sdk: SdkInfo? = null,
    random: RandomSource? = null,
) {
    private class QueueEntry(val event: MutableMap<String, Any?>, val anonId: String)
    private class PendingBatch(val batchId: String, val anonId: String, val ids: MutableSet<String>)
    private class Session(val id: String, var seq: Long)

    private val cfg = config
    private val sensitive: Set<String> = config.sensitiveScreens
    private val networkHosts: List<String> = config.networkHosts
    private val clock: Clock = clock ?: Clock.SYSTEM
    private val ids: IdGenerator = ids ?: IdGenerator.RANDOM
    private val ownTimers: DefaultTimers? = if (timers == null) DefaultTimers() else null
    private val timers: Timers = timers ?: ownTimers!!
    private val sdk: SdkInfo = sdk ?: SdkInfo.DEFAULT
    private val random: RandomSource = random ?: RandomSource.DEFAULT
    private val logger: Logger? = config.logger ?: if (config.debug) Logger.STDERR else null

    private val lock = Any()
    private val net: ExecutorService = singleThread("pixelfree-net")
    private val io: ExecutorService = singleThread("pixelfree-io")
    private val taskMonitor = Object()
    private var tasksInFlight = 0

    // ── state (guarded by lock) ──
    private var initStarted = false
    private var initialized = false
    private var pendingConsent: Consent? = null
    private var consent: Consent = Consent.NONE
    private var anonId: String? = null
    private var session: Session? = null
    private var screenId: String? = null
    private var layoutId: String? = null
    private var lastEmittedScreen: String? = null
    private val lastKeyframe = HashMap<String, String>()
    private var layoutSession: String? = null
    private val lastTree = HashMap<String, String>()
    private var treeSession: String? = null
    private var fgAnchor: Long = this.clock.nowMs()
    private var backgroundAt: Long? = null

    private var queue = ArrayDeque<QueueEntry>()
    private var pending: PendingBatch? = null
    private var drainsPending = 0
    private var paused = false
    private var disposed = false
    private var batchLimit: Int = config.maxBatchSize
    private var backoffAttempt = 0
    private var backoffUntil = 0L
    private var notBefore = 0L
    private var retryTimer: Cancellable? = null
    private var intervalTimer: Cancellable? = null
    private var persistTimer: Cancellable? = null

    private var droppedInvalid = 0L
    private var droppedOverflow = 0L
    private var droppedRejected = 0L
    private var sentBatches = 0L

    // ───────────────────────── lifecycle ─────────────────────────

    /**
     * Loads persisted consent, identity and the unsent queue (blocking storage reads; call it
     * on a background thread). Consent set before this completes is buffered and wins; events
     * captured before it completes are dropped (the current screen is remembered).
     */
    public fun init() {
        synchronized(lock) {
            if (initStarted || disposed) return
            initStarted = true
        }
        var stored: Consent? = null
        var storedQueue: Map<*, *>? = null
        var rawAnon: String? = null
        try {
            val rawConsent = storage.getItem(KEY_CONSENT)
            rawAnon = storage.getItem(KEY_ANON)
            val rawQueue = storage.getItem(KEY_QUEUE)
            // Parsed independently: a corrupted queue must never cost the user's consent decision.
            try {
                storedQueue = rawQueue?.let { Json.parse(it) as? Map<*, *> }
            } catch (e: Exception) {
                log("stored queue unreadable; discarded", e)
            }
            if (rawConsent != null) {
                val c = Json.parse(rawConsent) as Map<*, *>
                stored = Consent(c["analytics"] == true, c["diagnostics"] == true, c["replay"] == true)
            }
        } catch (e: Exception) {
            log("storage read failed", e)
        }
        safe {
            synchronized(lock) {
                if (!rawAnon.isNullOrEmpty()) anonId = rawAnon
                initialized = true
                val next = pendingConsent ?: stored
                pendingConsent = null
                // Restore unsent events first so they stay ahead of anything captured now.
                storedQueue?.let { restoreQueue(it, next ?: Consent.NONE) }
                val restored = queue.isNotEmpty()
                if (next != null) applyConsent(next, next !== stored)
                // Left over from the last time the app was used: send now, together with this start.
                if (restored) kick(lifecycle = true)
            }
        }
    }

    private fun restoreQueue(stored: Map<*, *>, c: Consent) {
        val entries = stored["entries"]
        if (stored["v"] != QUEUE_FORMAT.toLong() || entries !is List<*>) return
        val replay = c.analytics && c.replay
        var dropped = 0
        for (item in entries) {
            val e = (item as? Map<*, *>)?.get("e") as? Map<*, *>
            val a = (item as? Map<*, *>)?.get("a")
            if (e == null || a !is String || e["id"] !is String) {
                dropped++
                continue
            }
            val allowed = when (e["purpose"]) {
                "diagnostics" -> c.diagnostics
                "replay" -> replay
                else -> c.analytics
            }
            if (!allowed) {
                dropped++
                continue
            }
            val event = LinkedHashMap<String, Any?>()
            for ((k, v) in e) if (k is String) event[k] = v
            if (!replay) {
                stripPosition(event)
            }
            queue.addLast(QueueEntry(event, a))
        }
        while (queue.size > cfg.maxQueueSize) {
            queue.removeFirst()
            droppedOverflow++
        }
        val p = stored["pending"] as? Map<*, *>
        val b = p?.get("b")
        val pIds = p?.get("ids")
        val pa = p?.get("a")
        if (b is String && pa is String && pIds is List<*>) {
            val present = queue.mapTo(HashSet()) { it.event["id"] }
            val keep = pIds.filterIsInstance<String>().filterTo(LinkedHashSet()) { it in present }
            if (keep.isNotEmpty()) pending = PendingBatch(b, pa, keep)
        }
        if (dropped > 0) persistQueue(true)
    }

    /** Stops timers and worker threads. Does not flush or persist (a process kill does neither). */
    public fun dispose() {
        synchronized(lock) {
            if (disposed) return
            disposed = true
            clearRetry()
            clearInterval()
            clearPersist()
        }
        net.shutdown()
        io.shutdown()
        ownTimers?.shutdown()
    }

    // ───────────────────────── public API ─────────────────────────

    /** Sets the user's consent decision (persisted). Revoking a purpose purges its queued events. */
    public fun setConsent(consent: Consent?) {
        safe {
            val c = Consent(consent?.analytics == true, consent?.diagnostics == true, consent?.replay == true)
            synchronized(lock) {
                if (!initialized) {
                    pendingConsent = c
                    return@safe
                }
                applyConsent(c, true)
            }
        }
    }

    public fun setConsent(analytics: Boolean, diagnostics: Boolean, replay: Boolean) {
        setConsent(Consent(analytics, diagnostics, replay))
    }

    public fun getConsent(): Consent = synchronized(lock) { consent }

    public fun getAnonId(): String? = synchronized(lock) { anonId }

    public fun getSessionId(): String? = synchronized(lock) { session?.id }

    /** Current screen id (in memory only; set by [screen]). */
    public val currentScreen: String?
        get() = synchronized(lock) { screenId }

    public fun queueSize(): Int = synchronized(lock) { queue.size }

    public fun stats(): SdkStats = synchronized(lock) { SdkStats(droppedInvalid, droppedOverflow, droppedRejected, sentBatches) }

    /** Records a screen view (stable route name, never a URL with params). */
    @JvmOverloads
    public fun screen(screenId: String?, layoutId: String? = null) {
        safe {
            synchronized(lock) {
                if (!Validation.isIdent(screenId) || (layoutId != null && !Validation.isIdent(layoutId))) {
                    dropInvalid("screen", screenId.toString())
                    return@safe
                }
                this.screenId = screenId
                this.layoutId = layoutId
                if (consent.analytics) emitScreenView()
            }
        }
    }

    /**
     * Tap on a target. Coordinates (normalized 0..1) and the position on the screen tree ([hit])
     * are kept only with replay consent.
     */
    @JvmOverloads
    public fun tap(targetId: String?, x: Double? = null, y: Double? = null, hit: TreeHit? = null) {
        safe {
            synchronized(lock) {
                if (!consent.analytics || onSensitiveScreen()) return@safe
                emit(
                    fields(
                        "type" to "tap", "target_id" to targetId, "x" to x, "y" to y,
                        "node" to hit?.node, "nx" to hit?.nx, "ny" to hit?.ny, "tree_hash" to hit?.treeHash,
                    ),
                    PURPOSE_ANALYTICS,
                )
            }
        }
    }

    public fun scroll(targetId: String?, maxOffsetY: Double, durationMs: Double) {
        safe {
            synchronized(lock) {
                if (!consent.analytics || onSensitiveScreen()) return@safe
                emit(
                    fields(
                        "type" to "scroll_summary",
                        "target_id" to targetId,
                        "max_offset_y" to maxOffsetY,
                        "duration_ms" to roundMs(durationMs, clampZero = false),
                    ),
                    PURPOSE_ANALYTICS,
                )
            }
        }
    }

    /** Custom event. Props: ≤ 20 flat keys; values String (≤ 128), Number, Boolean or null. */
    @JvmOverloads
    public fun track(name: String?, props: Map<String, Any?>? = null) {
        safe {
            synchronized(lock) {
                if (!consent.analytics) return@safe
                if (props != null && !Validation.validateProps(props)) {
                    dropInvalid("custom", "props")
                    return@safe
                }
                emit(fields("type" to "custom", "name" to name, "props" to props?.let(::copyProps)), PURPOSE_ANALYTICS)
            }
        }
    }

    /**
     * Wireframe snapshot of developer-registered components on the current screen
     * (protocol §4b). Needs analytics + replay consent; never on sensitive screens.
     */
    public fun layout(viewport: Viewport?, nodes: List<LayoutNode?>?) {
        safe {
            synchronized(lock) {
                if (!(consent.analytics && consent.replay) || onSensitiveScreen()) return@safe
                val screen = screenId ?: return@safe
                if (viewport == null || nodes == null) {
                    dropInvalid("layout_keyframe", "shape")
                    return@safe
                }
                val vp = linkedMapOf<String, Any?>("w" to round(viewport.w, 1), "h" to round(viewport.h, 1))
                val ns = nodes.map { n ->
                    if (n == null) null else linkedMapOf<String, Any?>(
                        "id" to n.id,
                        "kind" to n.kind,
                        "x" to round(n.x, 4),
                        "y" to round(n.y, 4),
                        "w" to round(n.w, 4),
                        "h" to round(n.h, 4),
                    )
                }
                val sig = Json.write(listOf(vp, ns))
                val sid = session?.id
                if (sid != null && sid == layoutSession && lastKeyframe[screen] == sig) return@safe
                val ok = emit(
                    fields("type" to "layout_keyframe", "screen_id" to screen, "viewport" to vp, "nodes" to ns),
                    PURPOSE_REPLAY,
                )
                if (ok) {
                    if (layoutSession != session?.id) {
                        lastKeyframe.clear()
                        layoutSession = session?.id
                    }
                    lastKeyframe[screen] = sig
                }
            }
        }
    }

    /** Whether a screen tree would be accepted right now; check before reading the UI. */
    public fun wantsTree(): Boolean = synchronized(lock) { wantsTreeLocked() }

    private fun wantsTreeLocked(): Boolean =
        initialized && !disposed && consent.analytics && consent.replay && screenId != null && !onSensitiveScreen()

    /**
     * The whole current screen (protocol §4e), as built by [ScreenTree.build]. Returns null if it
     * was refused; an unchanged screen is not sent twice in a session.
     */
    public fun screenTree(viewport: Viewport, nodes: List<Map<String, Any?>>): TreeResult? {
        var result: TreeResult? = null
        safe {
            synchronized(lock) {
                val screen = screenId
                if (screen == null || !wantsTreeLocked()) return@safe
                val vp = linkedMapOf<String, Any?>("w" to viewport.w, "h" to viewport.h)
                if (!Validation.validateViewport(vp) || !Validation.validateTreeNodes(nodes)) {
                    dropInvalid("screen_tree", "shape")
                    return@safe
                }
                val hash = ScreenTree.hash(vp, nodes)
                val sid = session?.id
                if (sid != null && sid == treeSession && lastTree[screen] == hash) {
                    result = TreeResult(hash, false)
                    return@safe
                }
                val ok = emit(
                    fields("type" to "screen_tree", "screen_id" to screen, "tree_hash" to hash, "viewport" to vp, "nodes" to nodes),
                    PURPOSE_REPLAY,
                )
                if (!ok) return@safe
                if (treeSession != session?.id) {
                    lastTree.clear()
                    treeSession = session?.id
                }
                lastTree[screen] = hash
                result = TreeResult(hash, true)
            }
        }
        return result
    }

    /** Offsets of one scroll container: `[ms since startedAt, y, x]`, 1–50 samples (protocol §4e). */
    public fun scrollSample(screenId: String?, node: String?, startedAt: Long, samples: List<DoubleArray>) {
        safe {
            synchronized(lock) {
                if (!(consent.analytics && consent.replay) || screenId in sensitive) return@safe
                val rounded = samples.map { (dt, y, x) -> listOf(round(dt, 0), round(y, 1), round(x, 1)) }
                emit(
                    fields("type" to "scroll_sample", "screen_id" to screenId, "node" to node, "samples" to rounded, "ts" to startedAt),
                    PURPOSE_REPLAY,
                )
            }
        }
    }

    /** Whether a request to [url] would be summarized (cheap check for interceptors). */
    public fun wantsRequest(url: String?): Boolean = try {
        synchronized(lock) { wantsRequestLocked(url) }
    } catch (e: Exception) {
        false
    }

    private fun wantsRequestLocked(url: String?): Boolean {
        if (!consent.diagnostics || networkHosts.isEmpty()) return false
        val host = NetworkRules.hostOf(url) ?: return false
        return NetworkRules.hostAllowed(host, networkHosts)
    }

    /**
     * HTTP request summary (protocol §4d): only for allowlisted hosts; the URL is reduced to
     * host + route template here. [status] 0 = network error / no response.
     */
    public fun request(method: String?, url: String?, status: Int, durationMs: Double) {
        safe {
            synchronized(lock) {
                if (!wantsRequestLocked(url)) return@safe
                val st = if (status >= 0) status / 100 else -1 // floor(status / 100); negatives map to 0 below
                emit(
                    fields(
                        "type" to "request_summary",
                        "method" to NetworkRules.normalizeMethod(method),
                        "host" to NetworkRules.hostOf(url),
                        "route" to NetworkRules.templateRoute(url),
                        "status_class" to (if (st in 1..5) st.toLong() else 0L),
                        "duration_ms" to roundMs(durationMs, clampZero = true),
                    ),
                    PURPOSE_DIAGNOSTICS,
                )
            }
        }
    }

    /** Time to first screen (once per process, or `warm` after a session-timeout resume). */
    public fun startup(durationMs: Double, kind: StartKind?) {
        safe {
            synchronized(lock) {
                emit(
                    fields("type" to "startup_summary", "duration_ms" to roundMs(durationMs, clampZero = true), "start_kind" to kind?.wire),
                    PURPOSE_DIAGNOSTICS,
                )
            }
        }
    }

    /** Frame statistics for the current screen visit (needs analytics + diagnostics). */
    public fun frames(frames: Int, slowFrames: Int, frozenFrames: Int, durationMs: Double) {
        safe {
            synchronized(lock) {
                emit(
                    fields(
                        "type" to "frame_summary",
                        "frames" to frames.toLong(),
                        "slow_frames" to slowFrames.toLong(),
                        "frozen_frames" to frozenFrames.toLong(),
                        "duration_ms" to roundMs(durationMs, clampZero = true),
                    ),
                    PURPOSE_DIAGNOSTICS,
                )
            }
        }
    }

    /** Diagnostics: only the error kind (e.g. `IllegalStateException`), never messages or stacks. */
    public fun captureError(errorType: String?, handled: Boolean) {
        safe {
            synchronized(lock) {
                if (!consent.diagnostics) return@safe
                emit(fields("type" to "error_summary", "error_type" to errorType, "handled" to handled), PURPOSE_DIAGNOSTICS)
            }
        }
    }

    /**
     * For an uncaught exception about to kill the process: records an unhandled
     * `error_summary`, persists the queue immediately and tries to deliver it, waiting at most
     * [timeoutMs]. Returns whether everything settled in time.
     */
    @JvmOverloads
    public fun captureFatal(errorType: String?, timeoutMs: Long = 2000): Boolean {
        captureError(errorType, false)
        safe { synchronized(lock) { persistQueue(true) } }
        flush()
        return idle(timeoutMs)
    }

    public fun onBackground() {
        safe {
            synchronized(lock) {
                if (backgroundAt != null) return@safe
                val t = clock.nowMs()
                backgroundAt = t
                if (consent.analytics) {
                    emit(fields("type" to "app_background", "foreground_ms" to maxOf(0L, t - fgAnchor)), PURPOSE_ANALYTICS)
                }
                // App opened/backgrounded: send now, skipping retry backoff (429 still honoured),
                // so events queued while offline don't wait minutes once the network is back.
                if (cfg.sendOnBackground) kick(lifecycle = true)
                persistQueue(true)
            }
        }
    }

    public fun onForeground() {
        safe {
            synchronized(lock) {
                val bg = backgroundAt ?: return@safe
                val t = clock.nowMs()
                backgroundAt = null
                fgAnchor = t
                val expired = t - bg >= cfg.sessionTimeoutMs
                if (consent.analytics) {
                    if (expired) startSession(true) else emit(fields("type" to "app_foreground"), PURPOSE_ANALYTICS)
                } else if (expired) {
                    session = null
                }
                // Back from a failed upload (e.g. offline spell): retry now instead of waiting out backoff.
                // Also sends what was only saved when the app was closed.
                if (backoffAttempt > 0 || !cfg.sendOnBackground) kick(lifecycle = true)
            }
        }
    }

    /** True while the app is considered backgrounded (between [onBackground] and [onForeground]). */
    public val isBackground: Boolean
        get() = synchronized(lock) { backgroundAt != null }

    /** New anonymous identity and session (e.g. on logout). Queued events keep their old identity. */
    public fun reset() {
        safe {
            synchronized(lock) {
                val any = consent.analytics || consent.diagnostics
                anonId = if (any) ids.uuid() else null
                persist(KEY_ANON, anonId ?: "")
                session = null
                lastEmittedScreen = null
                if (consent.analytics) startSession(false)
                persistQueue(true)
            }
        }
    }

    /**
     * Sends everything queued, on the worker thread. Explicit flushes skip backoff but honour a
     * 429 Retry-After window. The returned future completes when this flush has finished.
     */
    public fun flush(): Future<*> {
        try {
            synchronized(lock) {
                if (disposed) return DONE
                drainsPending++
            }
            return submit(net) { drainTask(explicit = true) } ?: run {
                synchronized(lock) { drainsPending-- }
                DONE
            }
        } catch (e: Exception) {
            log("flush failed", e)
            return DONE
        }
    }

    /** Blocks until no delivery and no storage write is in flight. Returns false on timeout. */
    public fun idle(timeoutMs: Long): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(maxOf(0L, timeoutMs))
        synchronized(taskMonitor) {
            while (tasksInFlight > 0) {
                val left = deadline - System.nanoTime()
                if (left <= 0) return false
                try {
                    TimeUnit.NANOSECONDS.timedWait(taskMonitor, left)
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                    return false
                }
            }
            return true
        }
    }

    // ───────────────────────── consent & sessions (lock held) ─────────────────────────

    private fun applyConsent(next: Consent, persistIt: Boolean) {
        val prev = consent
        consent = next
        if (persistIt) persist(KEY_CONSENT, Json.write(mapOf("analytics" to next.analytics, "diagnostics" to next.diagnostics, "replay" to next.replay)))

        val anyNow = next.analytics || next.diagnostics
        if (anyNow && anonId == null) {
            anonId = ids.uuid()
            persist(KEY_ANON, anonId!!)
        }

        if (prev.analytics && !next.analytics) {
            purge(setOf(PURPOSE_ANALYTICS, PURPOSE_REPLAY))
            session = null
            lastEmittedScreen = null
        }
        if (prev.diagnostics && !next.diagnostics) purge(setOf(PURPOSE_DIAGNOSTICS))
        if (!anyNow) session = null

        val prevReplay = prev.analytics && prev.replay
        val nowReplay = next.analytics && next.replay
        if (prevReplay && !nowReplay) {
            purge(setOf(PURPOSE_REPLAY))
            for (q in queue) {
                stripPosition(q.event)
            }
        }

        if (!prev.analytics && next.analytics) startSession(false)

        if (anyNow) {
            ensureIntervalTimer()
        } else {
            clearInterval()
            clearRetry()
        }
        persistQueue(true)
    }

    private fun startSession(fromForeground: Boolean) {
        session = Session(ids.uuid(), 0)
        lastEmittedScreen = null
        fgAnchor = clock.nowMs()
        emit(fields("type" to "session_start"), PURPOSE_ANALYTICS, noScreen = true)
        if (fromForeground) emit(fields("type" to "app_foreground"), PURPOSE_ANALYTICS)
        if (screenId != null) emitScreenView()
    }

    private fun emitScreenView() {
        val sid = screenId ?: return
        val ok = emit(
            fields(
                "type" to "screen_view",
                "screen_id" to sid,
                "prev_screen_id" to lastEmittedScreen,
                "layout_id" to layoutId,
                "sensitive" to (if (sid in sensitive) true else null),
            ),
            PURPOSE_ANALYTICS,
        )
        if (ok) lastEmittedScreen = sid
    }

    private fun onSensitiveScreen(): Boolean = screenId?.let { it in sensitive } == true

    private fun purge(purposes: Set<String>) {
        queue.removeAll { it.event["purpose"] in purposes }
    }

    // ───────────────────────── capture (lock held) ─────────────────────────

    private fun emit(input: Map<String, Any?>, purpose: String, noScreen: Boolean = false): Boolean {
        if (disposed || !initialized) return false
        val allowed = when (purpose) {
            PURPOSE_DIAGNOSTICS -> consent.diagnostics
            PURPOSE_REPLAY -> consent.analytics && consent.replay
            else -> consent.analytics
        }
        if (!allowed) return false
        val anon = anonId ?: return false
        val s = session ?: Session(ids.uuid(), 0).also { session = it }

        val event = LinkedHashMap<String, Any?>()
        event["id"] = ids.uuid()
        event["type"] = input["type"]
        event["session_id"] = s.id
        event["seq"] = s.seq + 1
        event["ts"] = clock.nowMs()
        event["purpose"] = purpose
        // Diagnostics events carry the screen only when analytics (navigation) consent exists too.
        val screenAllowed = purpose != PURPOSE_DIAGNOSTICS || consent.analytics
        if (!noScreen && screenAllowed && !input.containsKey("screen_id") && screenId != null) {
            event["screen_id"] = screenId
        }
        for ((k, v) in input) if (k != "type") event[k] = v

        val reason = Validation.validateEvent(event)
        if (reason != null) {
            dropInvalid(input["type"].toString(), reason)
            return false
        }
        // Coordinates are validated above, then kept only with replay consent.
        if (event["type"] == "tap" && !(consent.analytics && consent.replay)) {
            stripPosition(event)
        }

        s.seq = event["seq"] as Long
        queue.addLast(QueueEntry(event, anon))
        while (queue.size > cfg.maxQueueSize) {
            queue.removeFirst()
            droppedOverflow++
        }
        if (queue.size >= cfg.flushAt) kick()
        persistQueue(false)
        return true
    }

    // ───────────────────────── delivery ─────────────────────────

    /** Starts a background drain if none is queued or running (lock held). */
    private fun kick(lifecycle: Boolean = false) {
        if (disposed || queue.isEmpty()) return
        if (!lifecycle && backgroundAt != null && !cfg.sendOnBackground) return
        // A lifecycle send must not be swallowed by a drain that is already running (it may be
        // stuck on a slow request or about to stop for backoff): queue an explicit drain behind
        // it, like flush(). The single net thread keeps them in order.
        if (drainsPending > 0 && !lifecycle) return
        drainsPending++
        if (submit(net) { drainTask(explicit = lifecycle) } == null) drainsPending--
    }

    /** Runs on the net thread. `drainsPending` is decremented in the same critical section that decides to stop. */
    private fun drainTask(explicit: Boolean) {
        var exited = false
        // Events captured while this is uploading wait for the next round instead of following one by one.
        val last = synchronized(lock) { queue.lastOrNull() }
        try {
            while (true) {
                val body: String
                val ids: Set<String>
                synchronized(lock) {
                    val next = prepareSend(explicit)
                    if (next == null) {
                        drainsPending--
                        exited = true
                        return
                    }
                    body = next.first
                    ids = next.second
                    log("sending ${ids.size} events (explicit=$explicit, ${queue.size} queued)", null)
                }
                val res = try {
                    transport.send(body)
                } catch (e: Exception) {
                    log("transport error", e)
                    TransportResult(0)
                }
                synchronized(lock) {
                    if (!handleResult(res, ids) || (queue.size < cfg.flushAt && queue.none { it === last })) {
                        drainsPending--
                        exited = true
                        return
                    }
                }
            }
        } catch (e: Throwable) {
            log("drain failed", e)
        } finally {
            if (!exited) synchronized(lock) { drainsPending-- }
        }
    }

    private fun prepareSend(explicit: Boolean): Pair<String, Set<String>>? {
        if (paused || disposed) return null
        val t = clock.nowMs()
        if (t < notBefore) {
            scheduleRetry(notBefore - t)
            return null
        }
        if (!explicit && t < backoffUntil) return null
        return nextBatch()
    }

    /** Returns true to keep draining. */
    private fun handleResult(res: TransportResult, ids: Set<String>): Boolean {
        val s = res.status
        when {
            s in 200..299 -> {
                pending = null
                remove(ids)
                backoffAttempt = 0
                backoffUntil = 0
                batchLimit = cfg.maxBatchSize
                sentBatches++
                return true
            }
            s == 401 -> {
                pending = null
                remove(ids)
                droppedRejected += ids.size
                paused = true
                log("project key rejected (401); sending paused", null)
                return false
            }
            s == 413 -> {
                pending = null
                if (ids.size <= 1) {
                    remove(ids)
                    droppedRejected += ids.size
                } else {
                    batchLimit = maxOf(1, ids.size / 2)
                }
                return true
            }
            s == 429 -> {
                notBefore = clock.nowMs() + (res.retryAfterMs ?: DEFAULT_RETRY_AFTER_MS)
                scheduleRetry(notBefore - clock.nowMs())
                persistQueue(true) // keep the pending batch_id across a process death
                return false
            }
            s in 400..499 && s != 408 -> {
                pending = null
                remove(ids)
                droppedRejected += ids.size
                log("batch rejected ($s); dropped", null)
                return true
            }
            else -> {
                // Network error, 408 or 5xx → keep the batch (same batch_id) and back off.
                backoffAttempt++
                val base = minOf(MAX_BACKOFF_MS.toDouble(), 1000.0 * Math.pow(2.0, (backoffAttempt - 1).toDouble()))
                val delay = Math.round(base * (0.5 + random.nextDouble() * 0.5))
                backoffUntil = clock.nowMs() + delay
                log("upload failed (status $s); retry #$backoffAttempt in ${delay}ms, ${queue.size} queued", null)
                scheduleRetry(delay)
                persistQueue(true)
                return false
            }
        }
    }

    private fun nextBatch(): Pair<String, Set<String>>? {
        if (queue.isEmpty()) {
            pending = null
            return null
        }
        var entries = ArrayList<QueueEntry>()
        pending?.let { p ->
            queue.filterTo(entries) { it.event["id"] in p.ids }
            if (entries.isEmpty()) pending = null
        }
        if (pending == null) {
            val anon = queue.first().anonId
            for (e in queue) {
                if (e.anonId != anon || entries.size >= batchLimit) break
                entries.add(e)
            }
            pending = PendingBatch(ids.uuid(), anon, entries.mapTo(LinkedHashSet()) { it.event["id"] as String })
        }
        val p = pending!!
        val app = linkedMapOf<String, Any?>("version" to cfg.appVersion)
        cfg.appBuild?.takeIf { it.isNotEmpty() }?.let { app["build"] = it }
        val dev = linkedMapOf<String, Any?>("platform" to device.platform, "ui_toolkit" to device.uiToolkit)
        device.osVersion?.takeIf { it.isNotEmpty() }?.let { dev["os_version"] = it }
        device.formFactor?.takeIf { it.isNotEmpty() }?.let { dev["form_factor"] = it }
        val batch = linkedMapOf<String, Any?>(
            "protocol_version" to 1L,
            "project_key" to cfg.projectKey,
            "batch_id" to p.batchId,
            "sent_at" to clock.nowMs(),
            "sdk" to linkedMapOf("name" to sdk.name, "version" to sdk.version),
            "app" to app,
            "device" to dev,
            "anon_id" to p.anonId,
            "events" to entries.map { it.event },
        )
        return Json.write(batch) to HashSet(p.ids)
    }

    private fun remove(ids: Set<String>) {
        queue.removeAll { it.event["id"] in ids }
        // Immediate: a kill right after an acknowledged send must not resend it.
        persistQueue(true)
    }

    // ───────────────────────── persistence (lock held) ─────────────────────────

    /** Saves the unsent queue. `immediate` for lifecycle/consent changes, otherwise debounced (≤ 1 s). */
    private fun persistQueue(immediate: Boolean) {
        if (disposed || !initialized) return
        if (!immediate) {
            if (persistTimer == null) {
                persistTimer = schedule(PERSIST_DEBOUNCE_MS) {
                    synchronized(lock) {
                        persistTimer = null
                        persistQueue(true)
                    }
                }
            }
            return
        }
        clearPersist()
        val p = pending
        val snapshot = linkedMapOf<String, Any?>(
            "v" to QUEUE_FORMAT.toLong(),
            "entries" to queue.map { linkedMapOf("e" to it.event, "a" to it.anonId) },
            "pending" to p?.let { linkedMapOf("b" to it.batchId, "a" to it.anonId, "ids" to it.ids.toList()) },
        )
        val json = try {
            Json.write(snapshot)
        } catch (e: Exception) {
            log("queue serialize failed", e)
            return
        }
        persist(KEY_QUEUE, json)
    }

    private fun persist(key: String, value: String) {
        submit(io) {
            try {
                storage.setItem(key, value)
            } catch (e: Exception) {
                log("storage write failed ($key)", e)
            }
        }
    }

    // ───────────────────────── timers & utils ─────────────────────────

    private fun scheduleRetry(ms: Long) {
        clearRetry()
        if (disposed) return
        retryTimer = schedule(maxOf(0L, ms)) {
            synchronized(lock) {
                retryTimer = null
                kick()
            }
        }
    }

    private fun ensureIntervalTimer() {
        if (intervalTimer != null || cfg.flushIntervalMs <= 0 || disposed) return
        intervalTimer = schedule(cfg.flushIntervalMs, ::onIntervalTick)
    }

    private fun onIntervalTick() {
        synchronized(lock) {
            intervalTimer = null
            if (disposed || !(consent.analytics || consent.diagnostics)) return
            kick()
            intervalTimer = schedule(cfg.flushIntervalMs, ::onIntervalTick)
        }
    }

    private fun schedule(ms: Long, task: () -> Unit): Cancellable? = try {
        timers.schedule(ms) { safe(task) }
    } catch (e: Exception) {
        log("timer schedule failed", e)
        null
    }

    private fun clearRetry() {
        retryTimer?.let { safe { it.cancel() } }
        retryTimer = null
    }

    private fun clearInterval() {
        intervalTimer?.let { safe { it.cancel() } }
        intervalTimer = null
    }

    private fun clearPersist() {
        persistTimer?.let { safe { it.cancel() } }
        persistTimer = null
    }

    /** Submits a task counted by [idle]; returns null if the executor refused it. */
    private fun submit(exec: ExecutorService, task: () -> Unit): Future<*>? {
        synchronized(taskMonitor) { tasksInFlight++ }
        return try {
            exec.submit(
                Runnable {
                    try {
                        task()
                    } catch (e: Throwable) {
                        log("worker task failed", e)
                    } finally {
                        taskDone()
                    }
                },
            )
        } catch (e: Exception) {
            taskDone()
            null
        }
    }

    private fun taskDone() {
        synchronized(taskMonitor) {
            tasksInFlight--
            taskMonitor.notifyAll()
        }
    }

    private fun dropInvalid(what: String, reason: String) {
        droppedInvalid++
        log("dropped invalid $what: $reason", null)
    }

    private inline fun safe(fn: () -> Unit) {
        try {
            fn()
        } catch (e: Exception) {
            log("internal error", e)
        }
    }

    private fun log(msg: String, err: Throwable?) {
        val l = logger ?: return
        try {
            l.log(msg, err)
        } catch (_: Exception) {
        }
    }

    internal companion object {
        const val KEY_CONSENT = "pixelfree.consent"
        const val KEY_ANON = "pixelfree.anon_id"
        const val KEY_QUEUE = "pixelfree.queue"
        const val QUEUE_FORMAT = 1
        const val PERSIST_DEBOUNCE_MS = 1000L
        const val MAX_BACKOFF_MS = 5 * 60 * 1000L
        const val DEFAULT_RETRY_AFTER_MS = 60 * 1000L
        const val PURPOSE_ANALYTICS = "analytics"
        const val PURPOSE_DIAGNOSTICS = "diagnostics"
        const val PURPOSE_REPLAY = "replay"

        val DONE: Future<*> = FutureTask<Unit>({}, Unit).also { it.run() }

        fun singleThread(name: String): ExecutorService =
            ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, LinkedBlockingQueue(), daemonThreads(name))

        /** Builds an input map, skipping null values (null = absent on the wire). */
        fun fields(vararg pairs: Pair<String, Any?>): Map<String, Any?> {
            val m = LinkedHashMap<String, Any?>()
            for ((k, v) in pairs) if (v != null) m[k] = v
            return m
        }

        /** `round(v · 10ⁿ) / 10ⁿ` like JS `Math.round` (half up); non-finite values pass through. */
        fun round(v: Double, n: Int): Double {
            if (v.isNaN() || v.isInfinite()) return v
            val f = Math.pow(10.0, n.toDouble())
            return jsRound(v * f) / f
        }

        /** JS `Math.round`: nearest integer, ties toward +∞; exact for |x| < 2⁵³. */
        fun jsRound(x: Double): Double =
            if (Math.abs(x) >= 4.503599627370496E15) x else Math.round(x).toDouble()

        /** Durations are whole ms; non-finite values pass through so validation drops them. */
        fun roundMs(v: Double, clampZero: Boolean): Any {
            if (v.isNaN() || v.isInfinite()) return v
            val r = jsRound(v).toLong()
            return if (clampZero) maxOf(0L, r) else r
        }

        fun stripPosition(event: MutableMap<String, Any?>) {
            for (k in arrayOf("x", "y", "node", "nx", "ny", "tree_hash")) event.remove(k)
        }

        fun copyProps(props: Map<String, Any?>): Map<String, Any?> {
            val m = LinkedHashMap<String, Any?>()
            for ((k, v) in props) {
                m[k] = when (v) {
                    is Long, is Int, is Short, is Byte -> (v as Number).toLong()
                    is Number -> v.toDouble()
                    else -> v
                }
            }
            return m
        }
    }
}
