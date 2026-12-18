package com.walkitecture.pico

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.walkitecture.pico.platform.LaunchActivity
import com.walkitecture.pico.web.SiteLinks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Launch / liveness checks on a PICO emulator or headset (`./gradlew connectedAndroidTest`). */
@RunWith(AndroidJUnit4::class)
class ExampleInstrumentedTest {
    @Test
    fun packageAndSiteAreConfigured() {
        val appContext = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.walkitecture.pico", appContext.packageName)
        assertTrue(SiteLinks.start.startsWith(SiteLinks.origin))
        assertTrue(SiteLinks.sample.contains("/viewer?fixture="))
    }

    @Test
    fun mainActivityLaunches() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val intent = Intent(instrumentation.targetContext, LaunchActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(intent)
        instrumentation.waitForIdleSync()
        assertTrue(!activity.isFinishing)
    }
}
