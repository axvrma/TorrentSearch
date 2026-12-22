package com.prajwalch.torrentsearch.web

import com.prajwalch.torrentsearch.domain.model.Category
import com.prajwalch.torrentsearch.domain.model.MagnetUri
import com.prajwalch.torrentsearch.domain.model.Torrent
import com.prajwalch.torrentsearch.provider.MagnetUriProvider

import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication

import kotlinx.serialization.json.Json

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

import java.net.InetAddress
import java.net.UnknownHostException

class WebSearchTest {
    @Test
    fun `streams results and a failure as separate batches`() = testApplication {
        application {
            torrentSearchWeb(WebSearch(listOf(Index("linux"), Index("offline", fails = true))))
        }

        val response = client.get("/api/search?q=Ubuntu+%26+Linux&category=Apps")
        assertEquals(HttpStatusCode.OK, response.status)
        val batches = response.bodyAsText().lineSequence().filter(String::isNotBlank)
            .map { Json.decodeFromString<SearchBatch>(it) }.associateBy { it.provider }
        val result = batches.getValue("linux").results.single()
        assertEquals("Ubuntu & Linux", result.name)
        assertNull(result.downloadUrl)
        assertNotNull(batches.getValue("offline").error)

        val magnet = client.post("/api/magnet/${result.magnetToken}")
        assertEquals(HttpStatusCode.OK, magnet.status)
        assertEquals(MAGNET, Json.decodeFromString<Map<String, String>>(magnet.bodyAsText())["magnet"])
        assertEquals(HttpStatusCode.NotFound, client.post("/api/magnet/missing").status)
    }

    @Test
    fun `validates search inputs and applies category and safe mode server side`() = testApplication {
        val adult = Index("adult", categories = setOf(Category.Porn))
        val regular = Index("linux")
        application { torrentSearchWeb(WebSearch(listOf(regular, adult))) }

        for (request in listOf(
            "/api/search",
            "/api/search?q=%0A",
            "/api/search?q=ubuntu&category=bad",
            "/api/search?q=ubuntu&providers=bad",
            "/api/search?q=ubuntu&providers=adult",
            "/api/search?q=ubuntu&category=Movies",
        )) {
            assertEquals(request, HttpStatusCode.BadRequest, client.get(request).status)
        }

        assertEquals(
            HttpStatusCode.OK,
            client.get("/api/search?q=example&safe=false&category=Porn&providers=adult").status,
        )
    }

    @Test
    fun `provider HTTP transport rejects local addresses before connecting`() = testApplication {
        assertFalse(InetAddress.getByName("127.0.0.1").isPublicAddress())
        assertFalse(InetAddress.getByName("::1").isPublicAddress())
        assertFalse(InetAddress.getByName("192.168.0.1").isPublicAddress())
        assertFalse(InetAddress.getByName("fd00::1").isPublicAddress())
        assertTrue(InetAddress.getByName("8.8.8.8").isPublicAddress())

        PublicProviderHttpClient().use { http ->
            val failure = runCatching { http.getText("http://127.0.0.1/") }.exceptionOrNull()
            assertTrue("Expected public DNS guard, got $failure", failure is UnknownHostException)
        }
    }

    private class Index(
        override val id: String,
        private val fails: Boolean = false,
        private val categories: Set<Category> = setOf(Category.Apps),
    ) : MagnetUriProvider {
        override val name = id
        override val url = "https://example.org"
        override val supportedCategories = categories
        override val enabledByDefault = true

        override suspend fun search(query: String, category: Category): List<Torrent> {
            if (fails) throw ProviderUnavailable("Offline")
            return listOf(Torrent(
                id = id,
                name = query,
                providerName = name,
                magnetUri = MagnetUri.RequiresFetch("$url/torrent"),
                fileDownloadLink = "javascript:alert(0)",
            ))
        }

        override suspend fun getMagnetUri(url: String): String = MAGNET
    }

    private companion object {
        const val MAGNET = "magnet:?xt=urn:btih:6b1c4770308d3e7fa548226535f7daba853f3c68"
    }
}
