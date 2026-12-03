package dev.pixelfree.example.shop

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.text.InputType
import android.widget.EditText
import android.widget.LinearLayout
import dev.pixelfree.android.Pixelfree
import dev.pixelfree.core.Consent

/**
 * First-run flow, like a regular app after install:
 * welcome → privacy choice (pixelfree consent) → notification permission (system dialog)
 * → create account → shop. Later launches go straight to the shop.
 */
private const val PREFS = "shop"
private const val ONBOARDED = "onboarded"

fun Context.isOnboarded() = getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(ONBOARDED, false)

/** Launcher: shows onboarding once, then always opens the shop. */
class WelcomeActivity : ShopActivity() {
    override val screenId = "welcome"
    override val screenTitle = "Pixelfree Shop"
    override val onboarding = true

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        if (isOnboarded()) {
            // finish() inside onCreate skips onResume, so no "welcome" screen_view is reported.
            super.onCreate(savedInstanceState)
            startActivity(Intent(this, HomeActivity::class.java))
            finish()
            return
        }
        super.onCreate(savedInstanceState)
    }

    override fun buildPage(page: LinearLayout) {
        page.add(title("welcome_title", "Welcome to Pixelfree Shop"))
        page.add(muted("Everyday products, delivered fast. Let's get you set up — it takes 30 seconds."))
        page.add(block("welcome_art", heightDp = 220))
        page.add(button("get_started", "Get started") { startActivity(Intent(this, PrivacyActivity::class.java)) })
    }
}

/** The pixelfree consent choice, as an onboarding step. */
class PrivacyActivity : ShopActivity() {
    override val screenId = "privacy"
    override val screenTitle = "Privacy"
    override val onboarding = true

    override fun buildPage(page: LinearLayout) {
        page.add(title("privacy_title", "Your privacy"))
        page.add(muted(
            "Help us improve the app? We record which screens you visit and what you tap — never your screen, " +
                "audio or what you type. Replay additionally records where you tap, to draw a wireframe of your visit.",
        ))
        val next = { c: Consent -> decide(c); startActivity(Intent(this, NotificationsActivity::class.java)) }
        page.add(button("consent_all", "Allow replay") { next(Consent(true, true, true)) })
        page.add(button("consent_analytics", "Analytics only", subtle = true) { next(Consent(true, true, false)) })
        page.add(button("consent_decline", "No thanks", subtle = true) { next(Consent.NONE) })
    }
}

/** Asks for the Android 13+ runtime notification permission (system dialog). */
class NotificationsActivity : ShopActivity() {
    override val screenId = "notifications"
    override val screenTitle = "Notifications"
    override val onboarding = true

    override fun buildPage(page: LinearLayout) {
        page.add(title("notifications_title", "Get order updates"))
        page.add(muted("We'll let you know when your order ships and arrives. No marketing spam."))
        page.add(button("allow_notifications", "Allow notifications") {
            if (Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            } else {
                next(granted = true)
            }
        })
        page.add(button("notifications_later", "Not now", subtle = true) { next(granted = false) })
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        next(granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
    }

    private fun next(granted: Boolean) {
        Pixelfree.track("notifications_permission", mapOf("granted" to granted))
        startActivity(Intent(this, SignUpActivity::class.java))
    }
}

class SignUpActivity : ShopActivity() {
    override val screenId = "sign_up"
    override val screenTitle = "Account"
    override val onboarding = true

    override fun buildPage(page: LinearLayout) {
        page.add(title("sign_up_title", "Create your account"))
        // Real inputs: the testbed types canary values here and checks they never leave the device.
        page.add(EditText(this).apply { hint = "Full name"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PERSON_NAME })
        page.add(EditText(this).apply { hint = "Email"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS })
        page.add(button("create_account", "Create account") {
            Pixelfree.track("sign_up_completed", mapOf("method" to "email"))
            finishOnboarding()
        })
        page.add(button("skip_sign_up", "Skip for now", subtle = true) { finishOnboarding() })
    }

    private fun finishOnboarding() {
        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ONBOARDED, true).apply()
        startActivity(Intent(this, HomeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
    }
}
