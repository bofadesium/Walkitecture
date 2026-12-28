package com.walkitecture.pico.content

import android.content.Context
import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.pico.spatial.ui.design.Button
import com.pico.spatial.ui.design.PicoTheme
import com.pico.spatial.ui.design.Text
import com.walkitecture.pico.BuildConfig
import com.walkitecture.pico.R
import com.walkitecture.pico.web.SiteLinks
import com.walkitecture.pico.web.SiteServerService
import com.walkitecture.pico.web.WalkitectureWebView
import com.walkitecture.pico.web.openInPicoBrowser

/**
 * The app's only window: a SpatialUI toolbar above the Walkitecture web app.
 *
 * The web app (upload a floor plan or draw one, walk it in 3D) runs in a WebView inside the panel.
 * Android's WebView has no WebXR, so "Walk in VR / MR" hands the current page to PICO Browser,
 * where the site's own Enter VR and Enter MR buttons work.
 */
@Composable
fun HomePage() {
    val context = LocalContext.current
    var webView by remember { mutableStateOf<WebView?>(null) }
    var title by remember { mutableStateOf("") }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Button(onClick = { webView?.let { if (it.canGoBack()) it.goBack() } }) {
                Text(stringResource(R.string.action_back))
            }
            Button(onClick = { webView?.loadUrl(SiteLinks.play) }) {
                Text(stringResource(R.string.action_play))
            }
            Button(onClick = { webView?.loadUrl(SiteLinks.plans) }) {
                Text(stringResource(R.string.action_my_plans))
            }
            Button(onClick = { webView?.loadUrl(SiteLinks.sample) }) {
                Text(stringResource(R.string.action_sample))
            }
            Button(onClick = { webView?.reload() }) {
                Text(stringResource(R.string.action_reload))
            }
            Text(
                text = title,
                style = PicoTheme.typography.titleSmall,
                color = PicoTheme.colorScheme.labelPrimary,
                maxLines = 1,
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
            )
            Button(onClick = { walkInHeadset(context, webView) }) {
                Text(stringResource(R.string.action_walk_vr))
            }
        }
        WalkitectureWebView(
            startUrl = SiteLinks.start,
            modifier = Modifier.fillMaxWidth().weight(1f),
            onCreated = { webView = it },
            onTitle = { title = it },
        )
        Spacer(modifier = Modifier.padding(bottom = 4.dp))
    }
}

private fun walkInHeadset(context: Context, webView: WebView?) {
    if (BuildConfig.BUNDLED_WEB) SiteServerService.start(context)
    if (webView == null) return openInPicoBrowser(context, SiteLinks.sample)
    webView.evaluateJavascript(SiteLinks.ADDRESS_FOR_HEADSET) { answer ->
        openInPicoBrowser(context, SiteLinks.forHeadset(answer, webView.url))
    }
}
