package com.walkitecture.pico.web

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log

private const val PICO_BROWSER = "com.picoxr.browser"

/**
 * Opens [url] in PICO Browser, which supports WebXR (Enter VR / Enter MR) and WebSpatial.
 * Falls back to any browser when PICO Browser is not installed (for example, a phone).
 */
fun openInPicoBrowser(context: Context, url: String) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
        context.startActivity(Intent(intent).setPackage(PICO_BROWSER))
    } catch (e: ActivityNotFoundException) {
        Log.w("Walkitecture", "PICO Browser not found, using the default browser", e)
        try {
            context.startActivity(intent)
        } catch (e2: ActivityNotFoundException) {
            Log.e("Walkitecture", "No browser can open $url", e2)
        }
    }
}
