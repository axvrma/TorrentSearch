import java.security.MessageDigest

plugins {
    application
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

project(":search-core") {
    layout.buildDirectory.set(rootProject.layout.buildDirectory.dir("search-core"))
}

dependencies {
    implementation(project(":search-core"))
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.ktor.server.cio)
    runtimeOnly(libs.slf4j.simple)

    testImplementation(libs.junit)
    testImplementation(libs.ktor.server.test.host)
}

application {
    mainClass = "com.prajwalch.torrentsearch.web.MainKt"
}

tasks.processResources {
    val shellDirectory = layout.projectDirectory.dir("src/main/resources/site").asFile
    val shell = fileTree(shellDirectory)
    // Version the offline cache whenever any shipped app-shell file changes.
    filesMatching("site/sw.js") {
        val digest = MessageDigest.getInstance("SHA-256")
        shell.files.sortedBy { it.relativeTo(shellDirectory).invariantSeparatorsPath }.forEach { asset ->
            digest.update(asset.relativeTo(shellDirectory).invariantSeparatorsPath.toByteArray())
            digest.update(asset.readBytes())
        }
        val revision = digest.digest().toHexString().take(16)
        filter { line -> line.replace("__SHELL_REVISION__", revision) }
    }
}
