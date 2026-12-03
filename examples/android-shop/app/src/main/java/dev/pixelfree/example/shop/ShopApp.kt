package dev.pixelfree.example.shop

import android.app.Application
import android.os.SystemClock
import dev.pixelfree.android.AndroidOptions
import dev.pixelfree.android.Pixelfree
import dev.pixelfree.core.PixelfreeConfig

class ShopApp : Application() {
    override fun onCreate() {
        val start = SystemClock.elapsedRealtime()
        super.onCreate()
        Pixelfree.setup(
            this,
            PixelfreeConfig.builder("pk_demo_local", BuildConfig.PIXELFREE_ENDPOINT, BuildConfig.VERSION_NAME)
                .appBuild(BuildConfig.VERSION_CODE.toString())
                .sensitiveScreens("payment")
                .networkHosts(hostOf(BuildConfig.PIXELFREE_ENDPOINT))
                .flushAt(10)
                .flushIntervalMs(5_000)
                .debug(true)
                .build(),
            AndroidOptions.builder()
                // Screens are reported explicitly (stable route names) from ShopActivity.onResume.
                .trackActivities(false)
                .appStartElapsedRealtimeMs(start)
                .build(),
        )
    }

    private fun hostOf(url: String): String = url.substringAfter("://").substringBefore('/').substringBefore(':')
}
