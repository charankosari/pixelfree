pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "pixelfree-android-shop"

// Builds the SDK from source: `io.github.charankosari:pixelfree-android` is substituted with the
// :pixelfree-android project of the included build (no Maven publish needed).
includeBuild("../../packages/android")

include(":app")
