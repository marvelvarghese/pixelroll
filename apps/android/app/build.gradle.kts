plugins {
    alias(libs.plugins.android)
    alias(libs.plugins.kotlin.compose)
}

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
        buildConfigField("String", "SERVER", "\"https://pixelroll-api-edge-stage.cookpool.workers.dev\"")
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
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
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
    testImplementation(libs.junit)
}
