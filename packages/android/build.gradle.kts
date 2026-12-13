// AGP 9.2 requires Gradle >= 9.4.1 and ships built-in Kotlin support for Android modules,
// so only the pure-JVM :core module applies the Kotlin JVM plugin explicitly.
plugins {
    id("com.android.library") version "9.2.1" apply false
    id("org.jetbrains.kotlin.jvm") version "2.3.20" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.3.20" apply false
    // Maven Central publishing (POM, sources/javadoc jars, signing, Central Portal upload).
    id("com.vanniktech.maven.publish") version "0.37.0" apply false
}

// Maven coordinates live in gradle.properties: GROUP + VERSION_NAME.
allprojects {
    group = providers.gradleProperty("GROUP").get()
    version = providers.gradleProperty("VERSION_NAME").get()
}

// Shared Maven Central setup for every module that applies com.vanniktech.maven.publish.
// Credentials and the signing key come from the environment in CI:
//   ORG_GRADLE_PROJECT_mavenCentralUsername / ORG_GRADLE_PROJECT_mavenCentralPassword
//   ORG_GRADLE_PROJECT_signingInMemoryKey   / ORG_GRADLE_PROJECT_signingInMemoryKeyPassword
subprojects {
    plugins.withId("com.vanniktech.maven.publish") {
        extensions.configure<com.vanniktech.maven.publish.MavenPublishBaseExtension> {
            publishToMavenCentral(automaticRelease = true)
            // Sign only when a key is present, so publishToMavenLocal works without one.
            if (providers.gradleProperty("signingInMemoryKey").isPresent) signAllPublications()
            pom {
                url.set("https://github.com/charankosari/pixelfree")
                inceptionYear.set("2026")
                licenses {
                    license {
                        name.set("Apache-2.0")
                        url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
                        distribution.set("repo")
                    }
                }
                developers {
                    developer {
                        id.set("charankosari")
                        name.set("Charan Kosari")
                        url.set("https://github.com/charankosari")
                    }
                }
                scm {
                    url.set("https://github.com/charankosari/pixelfree")
                    connection.set("scm:git:https://github.com/charankosari/pixelfree.git")
                    developerConnection.set("scm:git:ssh://git@github.com/charankosari/pixelfree.git")
                }
            }
        }
    }
}
