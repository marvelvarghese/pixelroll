import java.time.Duration

plugins {
    alias(libs.plugins.android)
    alias(libs.plugins.kotlin.compose)
}

val stage = "https://pixelroll-api-edge-stage.cookpool.workers.dev"
/** Stage gives everybody's code to everybody, and only a debug build says so. So a release names its server, and never that one. */
val releaseServer = providers.gradleProperty("releaseServer").orNull
val releaseServerNamed = tasks.register("releaseServerNamed") {
    val server = releaseServer
    val never = stage
    doLast {
        if (server == null || !server.startsWith("https://") || server.trimEnd('/') == never) throw GradleException("A release needs -PreleaseServer=https://…, and not stage")
    }
}
tasks.matching { it.name == "packageRelease" || it.name == "packageReleaseBundle" }.configureEach { dependsOn(releaseServerNamed) }

android {
    namespace = "app.pixelroll.android"
    compileSdk { version = release(37) { minorApiLevel = 1 } }

    defaultConfig {
        // For debug builds only so far. The permanent one is the owner's to decide: it can never change once the app is on Play.
        applicationId = "app.pixelroll.android"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        // Of debug builds. A release has no server until one is named (docs/runbook.md).
        buildConfigField("String", "SERVER", "\"$stage\"")
        // The web page of SERVER. Another server's is not known to the app.
        buildConfigField("String", "WEB", "\"https://pixelroll-web-console-next-stage.cookpool.workers.dev\"")
        buildConfigField("String", "SOURCE_URL", "\"https://github.com/marvelvarghese/pixelroll\"")
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // It talks to stage, where anybody who knows an address can sign in with it.
            buildConfigField("boolean", "TEST_VERSION", "true")
        }
        // Not signed here: the key is the owner's (docs/runbook.md).
        release {
            buildConfigField("boolean", "TEST_VERSION", "false")
            buildConfigField("String", "SERVER", "\"${releaseServer.orEmpty()}\"")
            buildConfigField("String", "WEB", "\"${providers.gradleProperty("releaseWeb").orNull.orEmpty()}\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        // Shrunk as a release is, and driven as a debug build is: for measuring only (scripts/device.mjs wall), never handed out.
        create("bench") {
            initWith(getByName("release"))
            applicationIdSuffix = ".debug"
            signingConfig = signingConfigs.getByName("debug")
            buildConfigField("boolean", "TEST_VERSION", "true")
            buildConfigField("String", "SERVER", "\"$stage\"")
            // For a trace one can read: -PreadableNames.
            if (providers.gradleProperty("readableNames").isPresent) proguardFile("readable-names.pro")
        }
    }
    sourceSets.getByName("bench") {
        manifest.srcFile("src/debug/AndroidManifest.xml")
        kotlin.directories += "src/debug/kotlin"
        res.directories += "src/debug/res"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        // A test that never ends is stopped, and is the last one that the log names.
        unitTests.all { it.testLogging.events("started", "failed"); it.testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL; it.timeout.set(Duration.ofMinutes(15)) }
    }
    androidResources { generateLocaleConfig = false }
    lint {
        warningsAsErrors = true
        // New versions are taken on purpose, not because a check found one.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }
    dependenciesInfo { includeInApk = false }
}

dependencies {
    implementation(project(":engine"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.foundation)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.work)
    implementation(libs.coil)
    implementation(libs.coil.okhttp)
    implementation(libs.exif)
    testImplementation(libs.junit)
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.test)
    testImplementation(libs.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.work.testing)
}
