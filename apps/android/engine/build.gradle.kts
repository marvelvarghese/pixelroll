import java.util.Base64

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(21)
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

/** The towns that photos are named by, as the server has them: out of its own file, so that there is one list and not two. */
abstract class Towns : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val list: RegularFileProperty
    @get:OutputDirectory abstract val into: DirectoryProperty
    @TaskAction fun write() {
        val text = list.get().asFile.readText()
        val dir = into.get().asFile
        dir.resolve("places.bin").writeBytes(Base64.getDecoder().decode(Regex("\"([A-Za-z0-9+/=]{1000,})\"").find(text)!!.groupValues[1]))
        dir.resolve("places.count").writeText(Regex("TOWNS = (\\d+)").find(text)!!.groupValues[1])
    }
}
val towns = tasks.register<Towns>("towns") {
    list = layout.projectDirectory.file("../../../packages/places/src/data.ts")
    into = layout.buildDirectory.dir("towns")
}
sourceSets.main { resources.srcDir(towns) }

dependencies {
    api(libs.okhttp)
    api(libs.serialization)
    api(libs.coroutines)
    testImplementation(libs.junit)
    testImplementation(libs.mockwebserver)
}
