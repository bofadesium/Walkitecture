package com.walkitecture.pico.web

import com.walkitecture.pico.BuildConfig

/**
 * Where the web app is served from.
 *
 * By default the APK loads the deployed site over HTTPS (WebXR in PICO Browser needs a secure origin,
 * and the site needs its backend for uploads and the AI features). Build with `-PbundledWeb=<dist folder>`
 * to pack a built frontend into the APK ([BundledSiteServer]), or with
 * `-PwalkitectureUrl=http://localhost:5173` to point it at a dev server forwarded with `adb reverse`.
 */
object SiteLinks {
    val origin: String = BuildConfig.SITE_URL.trimEnd('/')

    /** Home page: sign in, upload a floor plan, list your plans. */
    val home: String = "$origin/"

    /** A ready-made office that opens without signing in. */
    val sample: String = "$origin/viewer?fixture=call-center-offices"

    /** What the app opens on first launch. */
    val start: String = sample

    fun isOwnSite(url: String): Boolean = url.startsWith(origin)
}
