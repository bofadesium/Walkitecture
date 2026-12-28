package com.walkitecture.pico

import com.walkitecture.pico.web.BundledSiteServer
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.CompletableFuture
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BundledSiteServerTest {
    private val site =
        mapOf("index.html" to "<app>", "assets/a-1.js" to "js", "furniture/bed 1.glb" to "glb", "landing/built.webp" to "webp")
    private var server: BundledSiteServer? = null

    @After
    fun stop() {
        server?.stop()
    }

    private fun start(connectToApi: () -> Socket = { throw ConnectException() }): Int =
        BundledSiteServer(0, "api.example", { site[it]?.byteInputStream() }, connectToApi).also { server = it }.start()

    private fun open(port: Int, path: String) =
        URL("http://127.0.0.1:$port$path").openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection

    @Test
    fun servesFilesWithTheirType() {
        val port = start()
        val js = open(port, "/assets/a-1.js")
        assertEquals("js", js.inputStream.reader().readText())
        assertEquals("text/javascript; charset=utf-8", js.contentType)
        assertEquals("model/gltf-binary", open(port, "/furniture/bed%201.glb").contentType)
        assertEquals("image/webp", open(port, "/landing/built.webp").contentType)
    }

    @Test
    fun routesOpenTheAppAndMissingFilesAre404() {
        val port = start()
        assertEquals("<app>", open(port, "/").inputStream.reader().readText())
        assertEquals("<app>", open(port, "/viewer?fixture=call-center-offices").inputStream.reader().readText())
        assertEquals(404, open(port, "/assets/gone.js").responseCode)
        assertEquals(404, open(port, "/../secret.txt").responseCode)
    }

    @Test
    fun passesApiCallsOnWithTheirBody() {
        val api = ServerSocket(0)
        val received = CompletableFuture<String>()
        Thread {
            api.accept().use { socket ->
                val input = socket.getInputStream()
                val text = StringBuilder()
                while (!text.endsWith("hello")) text.append(input.read().toChar())
                received.complete(text.toString())
                socket.getOutputStream().write("HTTP/1.1 201 Created\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".toByteArray())
            }
        }.start()
        val call = open(start { Socket("127.0.0.1", api.localPort) }, "/api/plans?parse=true")
        call.doOutput = true
        call.setRequestProperty("Authorization", "Bearer t")
        call.outputStream.write("hello".toByteArray())
        assertEquals(201, call.responseCode)
        assertEquals("ok", call.inputStream.reader().readText())
        val request = received.get()
        assertTrue(request.startsWith("POST /api/plans?parse=true HTTP/1.1\r\nHost: api.example\r\n"))
        assertTrue(request.contains("Authorization: Bearer t"))
        assertFalse(request.contains("127.0.0.1"))
        api.close()
    }

    @Test
    fun saysSoWhenTheApiCannotBeReached() {
        val call = open(start(), "/api/plans")
        assertEquals(502, call.responseCode)
        assertTrue(call.errorStream.reader().readText().contains("network_error"))
    }
}
