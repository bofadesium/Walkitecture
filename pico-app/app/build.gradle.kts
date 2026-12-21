plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.compose.compiler)
}

// Pack a built frontend into the APK, so it shows the version it was built from without a deployed site:
//   (cd ../frontend && npm ci && npm run build) && ./gradlew assembleDebug -PbundledWeb=../frontend/dist
val bundledWeb = (project.findProperty("bundledWeb") as String?)?.let { rootProject.file(it) }
val bundledWebPort = 8377

android {
    namespace = "com.walkitecture.pico"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.walkitecture.pico"
        minSdk = 35
        targetSdk = 35
        versionCode = 2
        versionName = "1.1"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters.add("arm64-v8a") }

        // The deployed web app the panel loads. Override for a local dev server:
        //   ./gradlew assembleDebug -PwalkitectureUrl=http://localhost:5173
        val apiHost = "walkitecture.severyn.xyz"
        val siteUrl = when {
            bundledWeb != null -> "http://localhost:$bundledWebPort"
            else -> (project.findProperty("walkitectureUrl") as String?) ?: "https://$apiHost"
        }
        buildConfigField("String", "SITE_URL", "\"$siteUrl\"")
        buildConfigField("String", "API_HOST", "\"$apiHost\"")
        buildConfigField("boolean", "BUNDLED_WEB", "${bundledWeb != null}")
        buildConfigField("int", "BUNDLED_WEB_PORT", "$bundledWebPort")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

if (bundledWeb != null) {
    val copyBundledWeb = tasks.register<Sync>("copyBundledWeb") {
        doFirst { check(bundledWeb.resolve("index.html").isFile) { "No built frontend in $bundledWeb: run `npm run build` first" } }
        from(bundledWeb)
        into(layout.buildDirectory.dir("bundledWeb/web"))
    }
    android.sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("bundledWeb"))
    tasks.named("preBuild") { dependsOn(copyBundledWeb) }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.spatial.bom))
    implementation(libs.spatial.core)
    implementation(libs.spatial.ui.platform)
    implementation(libs.spatial.ui.foundation)
    implementation(libs.spatial.ui.design)
    implementation(libs.spatial.ui.sense)
    implementation(libs.spatial.ui.tracking)
    implementation(libs.androidx.ui.tooling)
    implementation(libs.androidx.annotation)
    implementation(libs.androidx.appcompat)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    debugImplementation(libs.androidx.ui.tooling.preview)
}

configurations.all {
    resolutionStrategy {
        exclude("androidx.compose.ui", "ui")
        exclude("androidx.compose.ui", "ui-graphics")
        exclude("androidx.compose.ui", "ui-text")
        exclude("androidx.compose.foundation", "foundation")
    }
}
