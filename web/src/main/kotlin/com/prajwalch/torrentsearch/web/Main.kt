package com.prajwalch.torrentsearch.web

import com.prajwalch.torrentsearch.domain.model.Category
import com.prajwalch.torrentsearch.providers.builtinSearchProviders

import io.ktor.http.CacheControl
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.call
import io.ktor.server.application.createApplicationPlugin
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.http.content.staticResources
import io.ktor.server.request.path
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.response.respondTextWriter
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import io.ktor.server.routing.routing

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.serialization.json.Json

fun main() {
    val host = System.getenv("HOST") ?: "127.0.0.1"
    val port = System.getenv("PORT")?.toInt() ?: 8080
    PublicProviderHttpClient().use { client ->
        val search = WebSearch(builtinSearchProviders(client))
        embeddedServer(CIO, host = host, port = port) { torrentSearchWeb(search) }
            .start(wait = true)
    }
}

private val BrowserHeaders = createApplicationPlugin("BrowserHeaders") {
    onCall { call ->
        call.response.header("X-Content-Type-Options", "nosniff")
        call.response.header("Referrer-Policy", "no-referrer")
        call.response.header(
            "Content-Security-Policy",
            // Material Web positions menus and animates controls with style attributes.
            "default-src 'self'; style-src-attr 'unsafe-inline'; object-src 'none'; " +
                "base-uri 'none'; frame-ancestors 'none'",
        )
        if (call.request.path().startsWith("/api/")) {
            call.response.header(HttpHeaders.CacheControl, "no-store")
        }
    }
}

internal fun Application.torrentSearchWeb(search: WebSearch) {
    install(BrowserHeaders)

    routing {
        route("/api") {
            get("/health") { call.json(mapOf("status" to "ok")) }
            get("/providers") { call.json(search.providerInfo) }
            get("/search") { call.streamTorrents(search) }
            get("/browse") {
                val mode = call.request.queryParameters["mode"] ?: "latest"
                val browse = BrowseMode.entries.firstOrNull { it.name.equals(mode, ignoreCase = true) }
                    ?: return@get call.error(HttpStatusCode.BadRequest, "Unknown browse mode.")
                call.streamTorrents(search, browse)
            }
            post("/magnet/{token}") {
                val token = call.parameters["token"].orEmpty()
                val magnet = try {
                    search.resolveMagnet(token)
                } catch (_: TimeoutCancellationException) {
                    return@post call.error(HttpStatusCode.GatewayTimeout, "Provider timed out.")
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    return@post call.error(HttpStatusCode.BadGateway, "Provider could not supply the magnet link.")
                }
                if (magnet == null) {
                    return@post call.error(HttpStatusCode.NotFound, "Search again to refresh this magnet link.")
                }
                call.json(mapOf("magnet" to magnet))
            }
        }

        staticResources("/", "site", index = "index.html") {
            contentType { resource ->
                if (resource.path.endsWith("/manifest.webmanifest")) {
                    ContentType.parse("application/manifest+json")
                } else null
            }
            cacheControl { resource ->
                if (resource.path.endsWith("/sw.js")) {
                    listOf(CacheControl.NoCache(null))
                } else emptyList()
            }
        }
    }
}

private suspend fun ApplicationCall.streamTorrents(search: WebSearch, browse: BrowseMode? = null) {
    val params = request.queryParameters
    val query = params["q"].orEmpty().trim()
    if (browse == null && (query.length !in 1..200 || query.any(Char::isISOControl))) {
        return error(HttpStatusCode.BadRequest, "Enter a search of 1–200 characters.")
    }
    val categoryName = params["category"] ?: Category.All.name
    val category = Category.entries.firstOrNull { it.name == categoryName }
        ?: return error(HttpStatusCode.BadRequest, "Unknown category.")
    val safeMode = params["safe"] != "false"
    val ids = params["providers"]?.split(',')?.filter(String::isNotBlank)?.toSet()
    if (ids != null && ids.any { id -> search.providerInfo.none { it.id == id } }) {
        return error(HttpStatusCode.BadRequest, "Unknown provider.")
    }
    val selected = search.select(ids, category, safeMode, browse)
    if (selected.isEmpty()) {
        return error(HttpStatusCode.BadRequest, "Choose a provider for this category.")
    }
    if (request.headers["Sec-Fetch-Site"] == "cross-site") {
        return error(HttpStatusCode.Forbidden, "Search is available to this site only.")
    }
    if (!search.searchSlots.tryAcquire()) {
        return error(HttpStatusCode.ServiceUnavailable, "Search is busy. Try again shortly.")
    }
    try {
        response.header("X-Accel-Buffering", "no")
        respondTextWriter(ContentType.parse("application/x-ndjson")) {
            search.search(selected, query, category, safeMode, browse).collect { batch ->
                write(Json.encodeToString(batch))
                write("\n")
                flush()
            }
        }
    } finally {
        search.searchSlots.release()
    }
}

private suspend inline fun <reified T> ApplicationCall.json(
    value: T,
    status: HttpStatusCode = HttpStatusCode.OK,
) = respondText(Json.encodeToString(value), ContentType.Application.Json, status)

private suspend fun ApplicationCall.error(status: HttpStatusCode, message: String) =
    json(mapOf("error" to message), status)
