import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `java-library`
    id("org.jetbrains.kotlin.jvm")
    id("com.vanniktech.maven.publish")
}

mavenPublishing {
    coordinates(artifactId = "pixelfree-core")
    pom {
        name.set("pixelfree core")
        description.set("Pure Kotlin/JVM engine of the pixelfree analytics SDK: consent, sessions, validation, queue and delivery. Usable from Java and Kotlin, no runtime dependencies besides the Kotlin stdlib.")
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_11)
    }
}

dependencies {
    // No runtime dependencies besides the Kotlin stdlib (JSON is handled in-house).
    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    // Test-only: validates every delivered batch against protocol/schema/batch.v1.schema.json.
    testImplementation("com.networknt:json-schema-validator:1.5.6")
}

tasks.test {
    useJUnitPlatform()
    maxHeapSize = "512m"
    systemProperty("pixelfree.protocolDir", rootProject.file("../../protocol").absolutePath)
    // Opt-in live server test: ./gradlew :core:test -Dpixelfree.liveEndpoint=http://localhost:8090
    listOf("pixelfree.liveEndpoint", "pixelfree.liveAdminToken", "pixelfree.liveProjectId", "pixelfree.liveProjectKey")
        .forEach { key -> System.getProperty(key)?.let { systemProperty(key, it) } }
    if (System.getProperty("pixelfree.liveEndpoint") != null) outputs.upToDateWhen { false }
    testLogging {
        events("failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
