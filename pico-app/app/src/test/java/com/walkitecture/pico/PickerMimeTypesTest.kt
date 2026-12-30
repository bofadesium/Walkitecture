package com.walkitecture.pico

import com.walkitecture.pico.web.pickerMimeTypes
import org.junit.Assert.assertEquals
import org.junit.Test

class PickerMimeTypesTest {
    private val everyFile = emptyList<String>()

    @Test
    fun everyFileShowsWhenThePageAsksForFileExtensions() {
        // The upload page's own list (frontend/src/plans/PlanListPage.tsx).
        val accept = arrayOf(".dwg", ".dxf", ".pdf", ".png", ".jpg", ".jpeg", ".webp")
        assertEquals(everyFile, pickerMimeTypes(accept))
        assertEquals(everyFile, pickerMimeTypes(arrayOf(accept.joinToString(","))))
        assertEquals(everyFile, pickerMimeTypes(arrayOf("image/*", ".dwg")))
    }

    @Test
    fun mimeTypesAreFilteredBy() {
        assertEquals(listOf("image/*", "application/pdf"), pickerMimeTypes(arrayOf("image/*", " application/pdf")))
    }

    @Test
    fun everyFileShowsWhenThePageDoesNotSay() {
        assertEquals(everyFile, pickerMimeTypes(null))
        assertEquals(everyFile, pickerMimeTypes(emptyArray()))
        assertEquals(everyFile, pickerMimeTypes(arrayOf("")))
    }
}
