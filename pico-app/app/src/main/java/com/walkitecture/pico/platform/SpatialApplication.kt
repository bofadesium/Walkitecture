package com.walkitecture.pico.platform

import android.app.Application
import android.util.Log
import com.pico.spatial.ui.foundation.dsl.launch
import com.walkitecture.pico.BuildConfig
import com.walkitecture.pico.mainApp
import com.walkitecture.pico.web.BundledSiteServer
import java.io.IOException

class SpatialApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        if (BuildConfig.BUNDLED_WEB) startBundledSite()
        launch(::mainApp)
    }

    private fun startBundledSite() {
        val server = BundledSiteServer(
            port = BuildConfig.BUNDLED_WEB_PORT,
            apiHost = BuildConfig.API_HOST,
            openAsset = { path ->
                try {
                    assets.open("web/$path")
                } catch (e: IOException) {
                    null
                }
            },
        )
        try {
            server.start()
        } catch (e: IOException) {
            Log.e("Walkitecture", "Port ${BuildConfig.BUNDLED_WEB_PORT} is taken, the site can't be shown", e)
        }
    }
}
