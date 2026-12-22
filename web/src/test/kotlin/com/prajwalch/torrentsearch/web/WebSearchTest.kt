package com.prajwalch.torrentsearch.web

import com.prajwalch.torrentsearch.domain.model.Category
import com.prajwalch.torrentsearch.domain.model.MagnetUri
import com.prajwalch.torrentsearch.domain.model.Torrent
import com.prajwalch.torrentsearch.provider.LatestTorrentsProvider
import com.prajwalch.torrentsearch.provider.MagnetUriProvider

import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.testing.testApplication

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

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

    @Test
    fun `browses latest torrents from providers that support that feed`() = testApplication {
        val feed = object : LatestTorrentsProvider {
            override val id = "feed"
            override val name = "Feed"
            override val url = "https://example.org"
            override val enabledByDefault = true
            override val supportedCategories = setOf(Category.Apps)

            override suspend fun search(query: String, category: Category): List<Torrent> =
                error("A browse request must not call the text search.")

            override suspend fun getLastestTorrents(category: Category) = listOf(
                Torrent(
                    id = "example",
                    name = "Latest ${category.name}",
                    providerName = name,
                    magnetUri = MagnetUri.Available(MAGNET),
                ),
            )
        }
        application { torrentSearchWeb(WebSearch(listOf(feed, Index("text")))) }

        val response = client.get("/api/browse?mode=latest&category=Apps")
        assertEquals(HttpStatusCode.OK, response.status)
        val batch = Json.decodeFromString<SearchBatch>(response.bodyAsText().trim())
        assertEquals("feed", batch.provider)
        assertEquals("Latest Apps", batch.results.single().name)
        assertEquals(HttpStatusCode.BadRequest, client.get("/api/browse?mode=top").status)
        assertEquals(HttpStatusCode.BadRequest, client.get("/api/browse?mode=invalid").status)
    }

    @Test
    fun `reports restricted providers and their direct access URL`() = testApplication {
        application { torrentSearchWeb(WebSearch(listOf(Index("restricted", accessRequired = true)))) }

        val response = client.get("/api/search?q=ubuntu&providers=restricted")
        val batch = Json.decodeFromString<SearchBatch>(response.bodyAsText().trim())
        assertTrue(batch.accessRequired)
        assertTrue(batch.results.isEmpty())

        val providers = Json.decodeFromString<List<ProviderInfo>>(client.get("/api/providers").bodyAsText())
        assertEquals("https://example.org/search", providers.single().accessUrl)
    }

    @Test
    fun `serves an installable shell with a versioned service worker`() = testApplication {
        application { torrentSearchWeb(WebSearch(emptyList())) }

        val manifest = client.get("/manifest.webmanifest")
        assertEquals(HttpStatusCode.OK, manifest.status)
        assertTrue(manifest.headers[HttpHeaders.ContentType].orEmpty().startsWith("application/manifest+json"))
        val data = Json.parseToJsonElement(manifest.bodyAsText()).jsonObject
        assertEquals("standalone", data["display"]?.jsonPrimitive?.content)
        assertEquals(HttpStatusCode.OK, client.get("/icons/maskable-512.png").status)

        val worker = client.get("/sw.js")
        assertEquals(HttpStatusCode.OK, worker.status)
        assertTrue(worker.headers[HttpHeaders.CacheControl].orEmpty().contains("no-cache"))
        val script = worker.bodyAsText()
        assertTrue(Regex("torrentsearch-shell-").containsMatchIn(script))
        assertFalse(script.contains("__SHELL_REVISION__"))
    }

    private class Index(
        override val id: String,
        private val fails: Boolean = false,
        private val accessRequired: Boolean = false,
        private val categories: Set<Category> = setOf(Category.Apps),
    ) : MagnetUriProvider {
        override val name = id
        override val url = "https://example.org"
        override val cloudflareSolverUrl = "$url/search".takeIf { accessRequired }
        override val supportedCategories = categories
        override val enabledByDefault = true

        override suspend fun search(query: String, category: Category): List<Torrent> {
            if (fails) throw ProviderUnavailable("Offline")
            if (accessRequired) throw ProviderUnavailable("Forbidden", accessRequired = true)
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
