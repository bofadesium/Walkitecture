package com.walkitecture.pico.web

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

/**
 * The Walkitecture web app in an Android WebView, embedded in the SpatialUI panel.
 * Links to the site stay in the panel; links elsewhere open in PICO Browser.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WalkitectureWebView(
    startUrl: String,
    modifier: Modifier = Modifier,
    onCreated: (WebView) -> Unit = {},
    onTitle: (String) -> Unit = {},
) {
    AndroidView(
        modifier = modifier,
        factory = { context ->
            WebView(context).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.mediaPlaybackRequiresUserGesture = false
                settings.loadWithOverviewMode = true
                settings.useWideViewPort = true
                settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                settings.userAgentString = settings.userAgentString + " WalkitecturePICO/1.0"

                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url.toString()
                        if (SiteLinks.isOwnSite(url) || url.startsWith("about:")) return false
                        openInPicoBrowser(view.context, url)
                        return true
                    }

                    override fun onPageFinished(view: WebView, url: String?) {
                        onTitle(view.title.orEmpty())
                    }
                }

                webChromeClient = object : WebChromeClient() {
                    override fun onReceivedTitle(view: WebView, title: String?) {
                        onTitle(title.orEmpty())
                    }

                    override fun onShowFileChooser(
                        webView: WebView,
                        filePathCallback: ValueCallback<Array<Uri>>,
                        fileChooserParams: FileChooserParams,
                    ): Boolean {
                        FilePickerActivity.pending?.onReceiveValue(null)
                        FilePickerActivity.pending = filePathCallback
                        val intent = Intent(webView.context, FilePickerActivity::class.java)
                            .putExtra(FilePickerActivity.EXTRA_MIME_TYPES, fileChooserParams.acceptTypes)
                            .putExtra(
                                FilePickerActivity.EXTRA_MULTIPLE,
                                fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE,
                            )
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        webView.context.startActivity(intent)
                        return true
                    }
                }

                loadUrl(startUrl)
                onCreated(this)
            }
        },
    )
}
