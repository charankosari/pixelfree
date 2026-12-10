package dev.pixelfree.uitest

import android.app.Activity
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import com.sun.net.httpserver.HttpServer
import dev.pixelfree.android.AndroidOptions
import dev.pixelfree.android.Pixelfree
import dev.pixelfree.core.Consent
import dev.pixelfree.core.Json
import dev.pixelfree.core.PixelfreeConfig
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.URL
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/** Receives what the SDK sends over real HTTP, and drives the app like a finger would. */
class Server(uiToolkit: String) {
    val events = CopyOnWriteArrayList<Map<String, Any?>>()
    val raw = StringBuffer()
    private val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    init {
        // Robolectric's clock starts in 1970; events need a real date.
        SystemClock.setCurrentTimeMillis(1_796_900_000_000)
        http.createContext("/") { x ->
            val body = (if (x.requestHeaders.getFirst("Content-Encoding") == "gzip") GZIPInputStream(x.requestBody) else x.requestBody).readBytes()
            raw.append(String(body))
            @Suppress("UNCHECKED_CAST")
            events.addAll((Json.parse(String(body)) as Map<String, Any?>)["events"] as List<Map<String, Any?>>)
            forward(body)
            x.sendResponseHeaders(202, -1)
            x.close()
        }
        http.start()
        // One SDK per process: forget the previous test's.
        Pixelfree::class.java.getDeclaredField("state").apply { isAccessible = true }.set(Pixelfree, null)
        val config = PixelfreeConfig.builder(System.getProperty("pixelfree.liveProjectKey") ?: "pk_test", "http://127.0.0.1:${http.address.port}", "1.0.0")
            .sensitiveScreens(listOf("payment")).build()
        Pixelfree.setup(RuntimeEnvironment.getApplication(), config, AndroidOptions.builder().uiToolkit(uiToolkit).build())
        Pixelfree.setConsent(Consent.ALL)
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (Pixelfree.getSessionIdForTest() == null && System.nanoTime() < end) Thread.sleep(10)
    }

    private fun forward(body: ByteArray) {
        val live = System.getProperty("pixelfree.liveEndpoint") ?: return
        val c = URL("$live/v1/events/batch").openConnection() as HttpURLConnection
        c.requestMethod = "POST"
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.setRequestProperty("X-Project-Key", System.getProperty("pixelfree.liveProjectKey"))
        c.outputStream.use { it.write(body) }
        check(c.responseCode == 202) { "live server said ${c.responseCode}: ${c.errorStream?.readBytes()?.let(::String)}" }
    }

    fun idle(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    fun tap(a: Activity, x: Float, y: Float) {
        val t = SystemClock.uptimeMillis()
        a.window.decorView.dispatchTouchEvent(MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, x, y, 0))
        idle(60)
        a.window.decorView.dispatchTouchEvent(MotionEvent.obtain(t, t + 60, MotionEvent.ACTION_UP, x, y, 0))
        idle(20)
    }

    fun drag(a: Activity, x: Float, from: Float, to: Float) {
        val t = SystemClock.uptimeMillis()
        fun send(action: Int, at: Long, y: Float) = a.window.decorView.dispatchTouchEvent(MotionEvent.obtain(t, t + at, action, x, y, 0))
        send(MotionEvent.ACTION_DOWN, 0, from)
        for (i in 1..20) {
            idle(30)
            send(MotionEvent.ACTION_MOVE, i * 30L, from + (to - from) * i / 20)
        }
        idle(200) // resting finger: no fling
        send(MotionEvent.ACTION_MOVE, 800, to)
        send(MotionEvent.ACTION_UP, 810, to)
        idle(1500)
    }

    /** Top left corner of a node in px, as the dashboard would compute it. */
    fun topOf(tree: List<Map<String, Any?>>, node: Map<String, Any?>): Pair<Float, Float> {
        var x = 0.0
        var y = 0.0
        var at: Map<String, Any?>? = node
        while (at != null) {
            x += (at["x"] as Number).toDouble()
            y += (at["y"] as Number).toDouble()
            at = tree.getOrNull((at["p"] as Number).toInt())
            x -= (at?.get("sx") as Number?)?.toDouble() ?: 0.0
            y -= (at?.get("sy") as Number?)?.toDouble() ?: 0.0
        }
        return (x * 2).toFloat() to (y * 2).toFloat()
    }

    fun of(type: String): List<Map<String, Any?>> {
        Pixelfree.flush().get(10, TimeUnit.SECONDS)
        return events.filter { it["type"] == type }
    }

    @Suppress("UNCHECKED_CAST")
    fun lastTree(): List<Map<String, Any?>> = of("screen_tree").last()["nodes"] as List<Map<String, Any?>>

    fun stop() = http.stop(0)
}

private fun Pixelfree.getSessionIdForTest(): String? = core()?.getSessionId()
