plugins {
    id("com.android.library")
    id("com.vanniktech.maven.publish")
}

mavenPublishing {
    coordinates(artifactId = "pixelfree-android")
    pom {
        name.set("pixelfree for Android")
        description.set("Privacy-first, screenshot-free analytics for Android apps (Views and Jetpack Compose, Kotlin and Java).")
    }
}

android {
    namespace = "dev.pixelfree.android"
    compileSdk = 36

    defaultConfig {
        minSdk = 23
        consumerProguardFiles("consumer-rules.pro")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    testOptions {
        unitTests.all { it.useJUnitPlatform() }
    }
}

dependencies {
    api(project(":core"))

    // Optional at runtime: only used to read Compose screens in apps that have Compose.
    compileOnly("androidx.compose.ui:ui:1.7.8")

    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
