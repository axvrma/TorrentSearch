package com.prajwalch.torrentsearch.network

import io.ktor.client.statement.HttpResponse
import kotlinx.serialization.json.JsonElement

interface ProviderHttpClient {
    suspend fun get(url: String, headers: Map<String, String> = emptyMap()): HttpResponse
    suspend fun getText(url: String, headers: Map<String, String> = emptyMap()): String
    suspend fun getJson(url: String, headers: Map<String, String> = emptyMap()): JsonElement?
    suspend fun postJson(url: String, headers: Map<String, String> = emptyMap()): JsonElement?
    suspend fun postJson(url: String, payload: JsonElement): JsonElement?
    suspend fun submitForm(url: String, formData: Map<String, String>): String
}
