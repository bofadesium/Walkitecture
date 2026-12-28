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

    /** Your uploaded plans, after signing in. */
    val plans: String = "$origin/plans"

    /** Story, creative and demo mode. */
    val play: String = "$origin/play"

    /** A ready-made office that opens without signing in. */
    val sample: String = "$origin/viewer?fixture=call-center-offices"

    /** What the app opens on first launch. */
    val start: String = sample

    fun isOwnSite(url: String): Boolean = url.startsWith(origin)

    /**
     * Asks the page in the panel for the address that shows the same in PICO Browser. The two keep their own data, so a plan
     * that is being drawn has to travel in the address (frontend/src/play/creative/useSaved.ts).
     */
    const val ADDRESS_FOR_HEADSET = "window.addressForHeadset ? window.addressForHeadset() : location.href"

    /** What to open in PICO Browser. [answer]: what the page said, as JSON. [url]: the page itself, in case it said nothing. */
    fun forHeadset(answer: String?, url: String?): String =
        listOfNotNull(answer?.removeSurrounding("\""), url).firstOrNull { it.startsWith("http") } ?: sample
}
