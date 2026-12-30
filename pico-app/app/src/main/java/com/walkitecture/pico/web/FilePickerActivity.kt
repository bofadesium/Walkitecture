package com.walkitecture.pico.web

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.ValueCallback

/**
 * Which MIME types the system file picker filters by; none means that it shows every file.
 *
 * A page may ask for MIME types or for file extensions, and the WebView passes both on as they are. The picker only knows MIME
 * types: with ".dwg" in its list it would grey out every file there is. So one extension is enough to show them all. Android has
 * no reliable MIME type for CAD drawings, and the page checks the chosen file anyway.
 */
fun pickerMimeTypes(accept: Array<String>?): List<String> {
    val types = accept.orEmpty().flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
    return if (types.all { '/' in it }) types else emptyList()
}

/**
 * Invisible activity that shows the system file picker for the web app's "upload a floor plan"
 * input and hands the chosen file back to the WebView.
 */
class FilePickerActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        val mimeTypes = pickerMimeTypes(intent.getStringArrayExtra(EXTRA_ACCEPT))
        val pick = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            if (mimeTypes.isNotEmpty()) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, intent.getBooleanExtra(EXTRA_MULTIPLE, false))
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(pick, REQUEST_PICK)
        } catch (e: Exception) {
            deliver(null)
            finish()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        val uris = if (resultCode == RESULT_OK && data != null) {
            data.clipData?.let { clip -> Array(clip.itemCount) { clip.getItemAt(it).uri } }
                ?: data.data?.let { arrayOf(it) }
        } else {
            null
        }
        deliver(uris)
        finish()
    }

    override fun onDestroy() {
        // Never leave the page's file input waiting.
        if (isFinishing) deliver(null)
        super.onDestroy()
    }

    companion object {
        /** The page's `accept` list, as the WebView gives it. */
        const val EXTRA_ACCEPT = "accept"
        const val EXTRA_MULTIPLE = "multiple"
        private const val REQUEST_PICK = 1

        @Volatile
        var pending: ValueCallback<Array<Uri>>? = null

        private fun deliver(uris: Array<Uri>?) {
            pending?.onReceiveValue(uris)
            pending = null
        }
    }
}
