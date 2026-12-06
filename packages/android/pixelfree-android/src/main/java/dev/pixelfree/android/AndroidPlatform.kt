package dev.pixelfree.android

import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import android.os.Build
import android.util.Log
import dev.pixelfree.core.DeviceInfo
import dev.pixelfree.core.KeyValueStorage
import dev.pixelfree.core.Logger
import dev.pixelfree.core.RetryAfter
import dev.pixelfree.core.Transport
import dev.pixelfree.core.TransportResult
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.GZIPOutputStream

/** `SharedPreferences` (private mode) storage; writes are committed on the SDK's I/O thread. */
public class SharedPreferencesStorage(private val prefs: SharedPreferences) : KeyValueStorage {
    @JvmOverloads
    public constructor(context: Context, name: String = DEFAULT_NAME) :
        this(context.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE))

    override fun getItem(key: String): String? = prefs.getString(key, null)

    override fun setItem(key: String, value: String) {
        if (!prefs.edit().putString(key, value).commit()) throw IOException("SharedPreferences commit failed")
    }

    public companion object {
        public const val DEFAULT_NAME: String = "dev.pixelfree"
    }
}

/**
 * `HttpURLConnection` transport: `POST {endpoint}/v1/events/batch` with `X-Project-Key`, gzip
 * for bodies ≥ [gzipMinBytes], and connect/read timeouts. Runs on the SDK worker thread.
 */
public class HttpTransport @JvmOverloads constructor(
    endpoint: String,
    private val projectKey: String,
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 15_000,
    private val gzipMinBytes: Int = 1024,
) : Transport {
    private val url: String = endpoint.trimEnd('/') + "/v1/events/batch"

    override fun send(batchJson: String): TransportResult {
        var conn: HttpURLConnection? = null
        return try {
            val raw = batchJson.toByteArray(Charsets.UTF_8)
            var body = raw
            var gzip = false
            if (raw.size >= gzipMinBytes) {
                try {
                    body = gzip(raw)
                    gzip = true
                } catch (e: IOException) {
                    body = raw // never lose a batch because compression failed
                }
            }
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                doOutput = true
                useCaches = false
                instanceFollowRedirects = false
                setRequestProperty("Content-Type", "application/json")
                // No connection reuse: a pooled socket can die silently on a network change
                // (Wi-Fi ↔ mobile, offline spell) and a POST on it hangs until the read timeout.
                setRequestProperty("Connection", "close")
                setRequestProperty("X-Project-Key", projectKey)
                if (gzip) setRequestProperty("Content-Encoding", "gzip")
                setFixedLengthStreamingMode(body.size)
            }
            conn.outputStream.use { it.write(body) }
            val status = conn.responseCode
            val retryAfter = RetryAfter.parse(conn.getHeaderField("Retry-After"))
            drain(if (status >= 400) conn.errorStream else conn.inputStream)
            TransportResult(status, retryAfter)
        } catch (e: Exception) {
            TransportResult(0)
        } finally {
            conn?.disconnect()
        }
    }

    private fun drain(stream: InputStream?) {
        try {
            stream?.use { s ->
                val buf = ByteArray(1024)
                while (s.read(buf) >= 0) { /* discard */ }
            }
        } catch (_: IOException) {
        }
    }

    internal companion object {
        fun gzip(data: ByteArray): ByteArray {
            val out = ByteArrayOutputStream(data.size / 4 + 64)
            GZIPOutputStream(out).use { it.write(data) }
            return out.toByteArray()
        }
    }
}

/** Builds the envelope `device` block: no model, major OS version only. */
public object AndroidDevice {
    @JvmStatic
    public fun info(context: Context, uiToolkit: String): DeviceInfo =
        DeviceInfo("android", uiToolkit, majorVersion(Build.VERSION.RELEASE), formFactor(context))

    @JvmStatic
    public fun majorVersion(release: String?): String? {
        val major = (release ?: return null).substringBefore('.').trim()
        return if (major.isNotEmpty() && major.all { it in '0'..'9' }) major else null
    }

    private fun formFactor(context: Context): String {
        val cfg = context.resources.configuration
        if (cfg.uiMode and Configuration.UI_MODE_TYPE_MASK == Configuration.UI_MODE_TYPE_TELEVISION) return "tv"
        return if (cfg.smallestScreenWidthDp >= 600) "tablet" else "phone"
    }
}

internal object LogcatLogger : Logger {
    override fun log(message: String, error: Throwable?) {
        if (error != null) Log.w("pixelfree", message, error) else Log.w("pixelfree", message)
    }
}
