package dev.pixelfree.example.shop

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import dev.pixelfree.android.Pixelfree
import dev.pixelfree.android.pixelfreeTrack
import dev.pixelfree.core.Consent
import dev.pixelfree.core.LayoutKind

/**
 * One Activity per screen, built in code (no AndroidX, no XML layouts) so the example only
 * depends on the SDK. Every screen gets the consent banner/footer and the replay indicator.
 */
abstract class ShopActivity : Activity() {
    /** Stable route name reported to pixelfree (never a URL or an id with params). */
    abstract val screenId: String
    abstract val screenTitle: String
    /** Scroll target id, or null for a non-scrolling page. */
    open val scrollId: String? = null
    /** Onboarding screens have no consent footer. */
    open val onboarding: Boolean = false

    abstract fun buildPage(page: LinearLayout)

    private lateinit var footer: FrameLayout
    private lateinit var indicator: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = screenTitle

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        buildPage(page)

        val body: View = scrollId?.let { id ->
            ScrollView(this).apply {
                addView(page)
                trackScroll(this, id)
            }
        } ?: page

        footer = FrameLayout(this)
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(body, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            addView(footer, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }

        indicator = TextView(this).apply {
            text = "● Replay on"
            setTextColor(Color.WHITE)
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(10), dp(4), dp(10), dp(4))
            background = rounded(0xFFE0569B.toInt(), 99f)
            elevation = dp(10).toFloat()
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(0xFFF9FAFB.toInt())
            addView(column, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(indicator, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.TOP or Gravity.END).apply {
                topMargin = dp(8); rightMargin = dp(12)
            })
            // targetSdk 35+ is edge-to-edge: keep content below the action bar and the footer
            // above the navigation bar.
            @Suppress("DEPRECATION")
            setOnApplyWindowInsetsListener { v, insets ->
                v.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
                insets
            }
        }
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        Pixelfree.screen(screenId)
        renderConsent()
    }

    // ───────────────────────── consent UI ─────────────────────────

    /** Nothing is collected until the user chooses. */
    private fun renderConsent() {
        val consent = Pixelfree.getConsent()
        indicator.visibility = if (consent.analytics && consent.replay) View.VISIBLE else View.GONE
        footer.removeAllViews()
        if (onboarding) return
        if (consent.analytics || consent.diagnostics) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(0xFFF3F4F6.toInt())
                setPadding(dp(16), dp(4), dp(8), dp(4))
            }
            row.addView(TextView(this).apply {
                text = "analytics ${on(consent.analytics)} · diagnostics ${on(consent.diagnostics)} · replay ${on(consent.replay)}"
                textSize = 12f
                setTextColor(0xFF374151.toInt())
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            row.addView(button("consent_revoke", "Turn off", subtle = true) { decide(Consent.NONE) })
            footer.addView(row)
            return
        }
        // Not decided / declined: nothing here. The choice is made once, during onboarding
        // (PrivacyActivity), like in a regular app.
    }

    fun decide(consent: Consent) {
        Pixelfree.setConsent(consent)
        renderConsent()
    }

    private fun on(b: Boolean) = if (b) "on" else "off"

    fun weighted(last: Boolean = false) = LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
        if (!last) rightMargin = dp(8)
    }

    // ───────────────────────── building blocks ─────────────────────────

    fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    fun rounded(color: Int, radiusDp: Float, stroke: Int? = null) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radiusDp * resources.displayMetrics.density
        if (stroke != null) setStroke(dp(1), stroke)
    }

    /** A registered button: shows up as a tap target and in wireframe replay (never its label). */
    fun button(id: String, label: String, subtle: Boolean = false, onClick: () -> Unit): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            stateListAnimator = null
            setTextColor(if (subtle) 0xFF2F5FD0.toInt() else Color.WHITE)
            background = rounded(if (subtle) 0xFFEEF2FF.toInt() else 0xFF2F5FD0.toInt(), 10f)
            setOnClickListener { onClick() }
        }.pixelfreeTrack(id, LayoutKind.BUTTON)

    /** A grey block that appears in replay as [kind]. */
    fun block(id: String, kind: String = LayoutKind.CONTAINER, heightDp: Int = 80): View =
        View(this).apply {
            background = rounded(0xFFE5E7EB.toInt(), 8f)
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(heightDp))
        }.pixelfreeTrack(id, kind)

    fun title(id: String, text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 22f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(0xFF111827.toInt())
    }.pixelfreeTrack(id, LayoutKind.TEXT)

    fun muted(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(0xFF6B7280.toInt())
    }

    /** Adds [child] to [page] with the standard 12dp gap. */
    fun LinearLayout.add(child: View) {
        val lp = (child.layoutParams as? LinearLayout.LayoutParams)
            ?: LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)
        if (childCount > 0) lp.topMargin = dp(12)
        addView(child, lp)
    }

    /** Reports the deepest scroll offset (dp) of a scroll gesture once the view settles. */
    private fun trackScroll(view: ScrollView, id: String) {
        var startedAt = 0L
        var maxPx = 0
        val settle = Runnable {
            Pixelfree.scroll(id, (maxPx / resources.displayMetrics.density).toDouble(), (SystemClock.uptimeMillis() - startedAt).toDouble())
            startedAt = 0L
        }
        view.setOnScrollChangeListener { _, _, y, _, _ ->
            if (startedAt == 0L) startedAt = SystemClock.uptimeMillis()
            if (y > maxPx) maxPx = y
            view.removeCallbacks(settle)
            view.postDelayed(settle, 400)
        }
    }
}
