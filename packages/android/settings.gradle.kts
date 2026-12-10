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

rootProject.name = "pixelfree-android-sdk"

include(":core")
include(":pixelfree-android")
// Tests only: reads real Views, RecyclerView and Compose screens on the JVM (Robolectric).
include(":ui-tests")
