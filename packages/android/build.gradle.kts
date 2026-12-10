// AGP 9.2 requires Gradle >= 9.4.1 and ships built-in Kotlin support for Android modules,
// so only the pure-JVM :core module applies the Kotlin JVM plugin explicitly.
plugins {
    id("com.android.library") version "9.2.1" apply false
    id("org.jetbrains.kotlin.jvm") version "2.3.20" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.3.20" apply false
}

allprojects {
    group = "dev.pixelfree"
    version = "0.1.0"
}
