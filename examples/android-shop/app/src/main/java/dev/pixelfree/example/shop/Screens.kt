package dev.pixelfree.example.shop

import android.content.Intent
import android.os.SystemClock
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.LinearLayout
import android.widget.TextView
import dev.pixelfree.android.Pixelfree
import dev.pixelfree.android.PixelfreeHttp
import dev.pixelfree.android.pixelfreeTrack
import dev.pixelfree.core.LayoutKind
import java.net.HttpURLConnection
import java.net.URL

class HomeActivity : ShopActivity() {
    override val screenId = "home"
    override val screenTitle = "Pixelfree Shop"
    override val scrollId = "home_feed"

    override fun buildPage(page: LinearLayout) {
        page.add(title("featured_title", "Featured"))
        for (i in 1..6) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(12), dp(12), dp(12))
                background = rounded(0xFFFFFFFF.toInt(), 12f, stroke = 0xFFE5E7EB.toInt())
                isClickable = true
                setOnClickListener { startActivity(Intent(this@HomeActivity, ProductActivity::class.java)) }
                addView(android.view.View(context).apply { background = rounded(0xFFE5E7EB.toInt(), 8f) },
                    LinearLayout.LayoutParams(MATCH_PARENT, dp(120)))
                addView(TextView(context).apply {
                    text = "Product $i"
                    setPadding(0, dp(8), 0, 0)
                    typeface = android.graphics.Typeface.DEFAULT_BOLD
                })
            }.pixelfreeTrack("product_card_$i", LayoutKind.CARD)
            page.add(card)
        }
    }
}

class ProductActivity : ShopActivity() {
    override val screenId = "product"
    override val screenTitle = "Product"
    override val scrollId = "product_scroll"

    override fun buildPage(page: LinearLayout) {
        page.add(block("product_image", LayoutKind.IMAGE, 260))
        page.add(title("product_title", "Product"))
        page.add(block("product_description", LayoutKind.TEXT, 60))
        page.add(block("product_reviews", LayoutKind.LIST, 60))
        // Deliberately does nothing: auto-capture records the tap as "wishlist" and the server
        // flags repeated taps on it as a dead tap.
        page.add(button("wishlist", "♡ Save for later", subtle = true) {})
        page.add(button("add_to_cart", "Add to cart") {
            Pixelfree.track("add_to_cart", mapOf("item_count" to 1, "currency" to "INR"))
            startActivity(Intent(this, CartActivity::class.java))
        })
    }

    private var reviewsLoaded = false

    override fun onResume() {
        super.onResume() // reports the "product" screen first, so the request is attributed to it
        if (!reviewsLoaded) {
            reviewsLoaded = true
            loadReviews()
        }
    }

    /** A real request to an allowlisted host, recorded as a request summary (route template only). */
    private fun loadReviews() {
        val url = BuildConfig.PIXELFREE_ENDPOINT.trimEnd('/') + "/healthz"
        Thread {
            val start = SystemClock.elapsedRealtime()
            val status = try {
                (URL(url).openConnection() as HttpURLConnection).run {
                    connectTimeout = 5_000; readTimeout = 5_000
                    responseCode.also { disconnect() }
                }
            } catch (e: Exception) {
                0
            }
            PixelfreeHttp.record("GET", url, status, (SystemClock.elapsedRealtime() - start).toDouble())
        }.start()
    }
}

class CartActivity : ShopActivity() {
    override val screenId = "cart"
    override val screenTitle = "Cart"

    override fun buildPage(page: LinearLayout) {
        page.add(title("cart_title", "Your cart"))
        page.add(block("cart_item", LayoutKind.CARD))
        page.add(button("checkout", "Checkout") { startActivity(Intent(this, CheckoutActivity::class.java)) })
    }
}

class CheckoutActivity : ShopActivity() {
    override val screenId = "checkout"
    override val screenTitle = "Checkout"

    override fun buildPage(page: LinearLayout) {
        page.add(title("checkout_title", "Checkout"))
        page.add(block("order_summary", LayoutKind.CARD))
        page.add(button("go_to_payment", "Continue to payment") { startActivity(Intent(this, PaymentActivity::class.java)) })
        page.add(button("simulate_error", "Simulate handled error", subtle = true) {
            // Only the class name ("IllegalStateException") is recorded, never the message.
            Pixelfree.captureException(IllegalStateException("demo — message is never sent"))
        })
    }
}

/** Sensitive: the SDK never records taps or layout here, even for registered views. */
class PaymentActivity : ShopActivity() {
    override val screenId = "payment"
    override val screenTitle = "Payment (sensitive)"

    override fun buildPage(page: LinearLayout) {
        // Deliberately not registered: nothing on this screen should end up in replay anyway.
        page.add(TextView(this).apply {
            text = "Payment"; textSize = 22f; typeface = android.graphics.Typeface.DEFAULT_BOLD
            setTextColor(0xFF111827.toInt())
        })
        page.add(muted("Sensitive screen: taps and layout here are never recorded."))
        // Real inputs: the testbed types canary values here and checks they never leave the device.
        for ((hint, type) in listOf(
            "Card number" to android.text.InputType.TYPE_CLASS_NUMBER,
            "Email" to (android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS),
            "Name on card" to android.text.InputType.TYPE_CLASS_TEXT,
        )) {
            page.add(android.widget.EditText(this).apply { this.hint = hint; inputType = type })
        }
        page.add(button("pay_now", "Pay now") {
            Pixelfree.track("purchase_completed", mapOf("item_count" to 1, "currency" to "INR"))
            val home = Intent(this, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            startActivities(arrayOf(home, Intent(this, ConfirmedActivity::class.java)))
        })
    }
}

class ConfirmedActivity : ShopActivity() {
    override val screenId = "order_confirmed"
    override val screenTitle = "Done"

    override fun buildPage(page: LinearLayout) {
        page.add(title("confirmed_title", "Order confirmed"))
        page.add(button("back_home", "Back to shop") { finish() })
    }
}
