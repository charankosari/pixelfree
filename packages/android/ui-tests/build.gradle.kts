plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.pixelfree.uitest"
    compileSdk = 36
    defaultConfig { minSdk = 23 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all { t ->
            t.maxHeapSize = "768m"
            // -Dpixelfree.liveEndpoint=http://127.0.0.1:4100 -Dpixelfree.liveProjectKey=… also sends to a real server.
            listOf("pixelfree.liveEndpoint", "pixelfree.liveProjectKey").forEach { k -> System.getProperty(k)?.let { t.systemProperty(k, it) } }
            t.testLogging {
                events("failed")
                exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
            }
        }
    }
}

dependencies {
    implementation("androidx.compose.runtime:runtime:1.7.8")
    testImplementation(project(":pixelfree-android"))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
    testImplementation("androidx.recyclerview:recyclerview:1.2.1")
    testImplementation("androidx.activity:activity-compose:1.9.3")
    testImplementation("androidx.compose.foundation:foundation:1.7.8")
    testImplementation("androidx.compose.material3:material3:1.3.1")
}
