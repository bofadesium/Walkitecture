package com.walkitecture.pico

import com.walkitecture.pico.web.SiteLinks
import org.junit.Assert.assertEquals
import org.junit.Test

class SiteLinksTest {
    private val page = "http://localhost:8377/play/creative"

    @Test
    fun picoBrowserOpensTheAddressThatThePageGives() {
        assertEquals("$page#plan=eyJ2", SiteLinks.forHeadset("\"$page#plan=eyJ2\"", page))
    }

    @Test
    fun picoBrowserOpensThePageItselfWhenItGivesNone() {
        assertEquals(page, SiteLinks.forHeadset("null", page))
        assertEquals(page, SiteLinks.forHeadset("\"chrome-error://chromewebdata/\"", page))
    }

    @Test
    fun picoBrowserOpensTheSampleWhenThereIsNoPageYet() {
        assertEquals(SiteLinks.sample, SiteLinks.forHeadset(null, "about:blank"))
    }
}
