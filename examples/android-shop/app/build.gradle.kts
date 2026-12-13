plugins {
    id("com.android.application")
}

// Android emulator reaches the host via 10.0.2.2. Override: ./gradlew installDebug -PpixelfreeEndpoint=http://192.168.1.5:8090
val endpoint = (findProperty("pixelfreeEndpoint") as String?) ?: "http://10.0.2.2:8090"

android {
    namespace = "dev.pixelfree.example.shop"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.pixelfree.example.shop"
        minSdk = 23
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("String", "PIXELFREE_ENDPOINT", "\"$endpoint\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {
    implementation("io.github.charankosari:pixelfree-android:0.1.0")
}
