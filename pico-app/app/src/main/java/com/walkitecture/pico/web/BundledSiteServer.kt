package com.walkitecture.pico.web

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.Executors
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * Serves the web app packed into the APK on http://localhost:[port], so the panel and PICO Browser
 * (WebXR accepts localhost as a secure origin) both show exactly the version the APK was built from.
 *
 * `/api` requests are passed on to [apiHost] over HTTPS: sign-in, uploads and the AI features need
 * the backend. Only this device can connect.
 *
 * @param openAsset opens a file of the built site by its path, or returns null when there is none.
 */
class BundledSiteServer(
    private val port: Int,
    private val apiHost: String,
    private val openAsset: (String) -> InputStream?,
    private val connectToApi: () -> Socket = { connectTls(apiHost) },
) {
    private val workers = Executors.newCachedThreadPool { task -> Thread(task).apply { isDaemon = true } }
    private var listener: ServerSocket? = null

    /** Starts listening and returns the port in use. */
    fun start(): Int {
        val socket = ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))
        listener = socket
        workers.execute {
            while (!socket.isClosed) {
                val client = runCatching { socket.accept() }.getOrNull() ?: continue
                // A client that hangs up halfway is normal (the page was closed): drop the connection.
                workers.execute { client.use { runCatching { answer(it) } } }
            }
        }
        return socket.localPort
    }

    fun stop() {
        listener?.close()
    }

    private fun answer(client: Socket) {
        val input = client.getInputStream().buffered()
        val requestLine = readLine(input)
        val headers = generateSequence { readLine(input).takeIf { it.isNotEmpty() } }.toList()
        val (method, target) = requestLine.split(" ").also { if (it.size < 3) return }
        if (target == "/api" || target.startsWith("/api/")) {
            forward(requestLine, headers, input, client.getOutputStream())
        } else {
            sendFile(method, target, client.getOutputStream())
        }
    }

    private fun sendFile(method: String, target: String, output: OutputStream) {
        val path = URLDecoder.decode(target.substringBefore('?').replace("+", "%2B"), "UTF-8").trimStart('/')
        val isFile = path.substringAfterLast('/').contains('.')
        // Routes such as /viewer have no file of their own: the single-page app handles them.
        val name = if (isFile) path else "index.html"
        val body = if (".." in path) null else openAsset(name)?.use { it.readBytes() }
        val status = if (body == null) "404 Not Found" else "200 OK"
        val content = body ?: "Not found".toByteArray()
        val type = if (body == null) "text/plain" else contentType(name)
        // Asset file names carry a hash; everything else must be fresh after an app update.
        val cache = if (body != null && name.startsWith("assets/")) "public, max-age=31536000, immutable" else "no-cache"
        output.write(
            ("HTTP/1.1 $status\r\nContent-Type: $type\r\nContent-Length: ${content.size}\r\n" +
                "Cache-Control: $cache\r\nConnection: close\r\n\r\n").toByteArray(),
        )
        if (method != "HEAD") output.write(content)
        output.flush()
    }

    private fun forward(requestLine: String, headers: List<String>, body: InputStream, output: OutputStream) {
        val api = try {
            connectToApi()
        } catch (e: Exception) {
            val message = """{"error":{"code":"network_error","message":"Cannot reach the server. Check the internet connection and try again."}}"""
            output.write(
                ("HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\n" +
                    "Content-Length: ${message.length}\r\nConnection: close\r\n\r\n$message").toByteArray(),
            )
            output.flush()
            return
        }
        api.use {
            val kept = headers.filterNot { it.substringBefore(':').lowercase() in REPLACED_HEADERS }
            val toApi = it.getOutputStream()
            val head = listOf(requestLine, "Host: $apiHost", "Connection: close") + kept
            toApi.write(head.joinToString("\r\n", postfix = "\r\n\r\n").toByteArray(Charsets.ISO_8859_1))
            copyExactly(body, toApi, headerValue(headers, "content-length")?.toLongOrNull() ?: 0)
            toApi.flush()
            it.getInputStream().copyTo(output)
            output.flush()
        }
    }

    companion object {
        private val REPLACED_HEADERS = setOf("host", "connection", "origin", "referer")

        private fun connectTls(host: String): Socket {
            val socket = SSLSocketFactory.getDefault().createSocket(host, 443) as SSLSocket
            // A plain SSLSocket checks the certificate chain but not the host name unless told to.
            socket.sslParameters = socket.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            socket.startHandshake()
            return socket
        }

        private fun headerValue(headers: List<String>, name: String): String? =
            headers.firstOrNull { it.substringBefore(':').equals(name, ignoreCase = true) }?.substringAfter(':')?.trim()

        private fun readLine(input: InputStream): String {
            val line = ByteArrayOutputStream()
            while (true) {
                val byte = input.read()
                if (byte < 0 || byte == '\n'.code) break
                if (byte != '\r'.code) line.write(byte)
            }
            return line.toString("ISO-8859-1")
        }

        private fun copyExactly(from: InputStream, to: OutputStream, length: Long) {
            val buffer = ByteArray(64 * 1024)
            var left = length
            while (left > 0) {
                val read = from.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
                if (read < 0) break
                to.write(buffer, 0, read)
                left -= read
            }
        }

        private fun contentType(name: String): String = when (name.substringAfterLast('.').lowercase()) {
            "html" -> "text/html; charset=utf-8"
            "js" -> "text/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "wasm" -> "application/wasm"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "glb" -> "model/gltf-binary"
            else -> "application/octet-stream"
        }
    }
}
