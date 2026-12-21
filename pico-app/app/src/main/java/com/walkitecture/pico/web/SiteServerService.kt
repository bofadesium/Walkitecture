package com.walkitecture.pico.web

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import com.walkitecture.pico.R

/**
 * Keeps the app awake while PICO Browser is in front: Android freezes background apps after a few
 * seconds, and the browser still loads furniture, landscapes and plans from [BundledSiteServer].
 */
class SiteServerService : Service() {
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW))
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(getString(R.string.serving_title))
            .build()
        startForeground(1, notification)
        return START_NOT_STICKY
    }

    /** Swiping the app away ends the walkthrough's server too. */
    override fun onTaskRemoved(rootIntent: Intent?) = stopSelf()

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL = "site"

        fun start(context: Context) {
            context.startForegroundService(Intent(context, SiteServerService::class.java))
        }
    }
}
