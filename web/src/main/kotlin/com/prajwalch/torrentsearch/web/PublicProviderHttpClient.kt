package com.prajwalch.torrentsearch.web

import com.prajwalch.torrentsearch.network.ProviderHttpClient

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.UserAgent
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.forms.submitForm
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.parameters

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

import okhttp3.Dns
import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException

internal class PublicProviderHttpClient : ProviderHttpClient, Closeable {
    private val http = HttpClient(OkHttp) {
        engine {
            config {
                proxy(Proxy.NO_PROXY)
                // Ktor follows redirects, so each hop goes through the address checks.
                followRedirects(false)
                followSslRedirects(false)
                addInterceptor { chain ->
                    val request = chain.request()
                    val host = request.url.host
                    // OkHttp can connect to IP literals without invoking its DNS resolver.
                    if ((':' in host || host.all { it in '0'..'9' || it == '.' }) &&
                        !InetAddress.getByName(host).isPublicAddress()
                    ) {
                        throw UnknownHostException("Provider must use a public address")
                    }
                    chain.proceed(request)
                }
                dns(Dns { host ->
                    Dns.SYSTEM.lookup(host).filter(InetAddress::isPublicAddress)
                        .ifEmpty { throw UnknownHostException("Provider must resolve to a public address") }
                })
            }
        }
        install(UserAgent) {
            agent = "TorrentSearch-Web/1.0 (+https://github.com/axvrma/TorrentSearch)"
        }
        install(HttpCookies)
        install(HttpTimeout) {
            connectTimeoutMillis = 5_000
            requestTimeoutMillis = 12_000
            socketTimeoutMillis = 8_000
        }
    }

    override suspend fun get(url: String, headers: Map<String, String>): HttpResponse =
        http.get(url) {
            headers.forEach { (name, value) -> header(name, value) }
        }.checkProviderResponse()

    override suspend fun getText(url: String, headers: Map<String, String>): String =
        get(url, headers).bodyAsText()

    override suspend fun getJson(url: String, headers: Map<String, String>): JsonElement? =
        get(url, headers).jsonBody()

    override suspend fun postJson(url: String, headers: Map<String, String>): JsonElement? =
        http.post(url) {
            headers.forEach { (name, value) -> header(name, value) }
        }.checkProviderResponse().jsonBody()

    override suspend fun postJson(url: String, payload: JsonElement): JsonElement? =
        http.post(url) {
            contentType(ContentType.Application.Json)
            setBody(payload.toString())
        }.checkProviderResponse().jsonBody()

    override suspend fun submitForm(url: String, formData: Map<String, String>): String =
        http.submitForm(url, parameters {
            formData.forEach { (name, value) -> append(name, value) }
        }).checkProviderResponse().bodyAsText()

    override fun close() = http.close()

    private suspend fun HttpResponse.jsonBody(): JsonElement? =
        bodyAsText().takeUnless(String::isBlank)?.let(Json::parseToJsonElement)

    private fun HttpResponse.checkProviderResponse(): HttpResponse = apply {
        if (headers["cf-mitigated"] == "challenge") {
            throw ProviderUnavailable("Provider requested a browser challenge.", accessRequired = true)
        }
        if (status.value >= 400) {
            throw ProviderUnavailable("Provider returned HTTP ${status.value}.", accessRequired = status.value == 403)
        }
    }
}

internal class ProviderUnavailable(
    message: String,
    val accessRequired: Boolean = false,
) : IOException(message)

internal fun InetAddress.isPublicAddress(): Boolean {
    if (isAnyLocalAddress || isLoopbackAddress || isLinkLocalAddress || isSiteLocalAddress ||
        isMulticastAddress
    ) return false

    val first = address[0].toInt() and 255
    val second = address[1].toInt() and 255

    if (address.size == 16) {
        // Global unicast space. Exclude the Teredo and 6to4 transition ranges.
        return first in 0x20..0x3f && !(first == 0x20 && second == 0x02) &&
            !(first == 0x20 && second == 0x01 && address[2] == 0.toByte())
    }

    return first != 0 && first < 224 &&
        !(first == 100 && second in 64..127) &&
        !(first == 198 && second in 18..19)
}
