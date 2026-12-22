package com.prajwalch.torrentsearch.web

import com.prajwalch.torrentsearch.domain.model.Category
import com.prajwalch.torrentsearch.domain.model.MagnetUri
import com.prajwalch.torrentsearch.domain.model.Torrent
import com.prajwalch.torrentsearch.provider.LatestTorrentsProvider
import com.prajwalch.torrentsearch.provider.MagnetUriProvider
import com.prajwalch.torrentsearch.provider.SearchProvider
import com.prajwalch.torrentsearch.provider.TopTorrentsProvider
import com.prajwalch.torrentsearch.util.FileSizeUtils

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.UUID
import kotlin.time.Duration.Companion.minutes

internal class WebSearch(private val providers: List<SearchProvider>) {
    private val upstreamRequests = Semaphore(12)
    val searchSlots = Semaphore(8)
    private val magnetTargets = LinkedHashMap<String, MagnetTarget>()

    val providerInfo = providers.map { provider ->
        ProviderInfo(
            id = provider.id,
            name = provider.name,
            accessUrl = (provider.cloudflareSolverUrl ?: provider.url).safeUrl(),
            homepage = provider.url.safeUrl(),
            browseModes = BrowseMode.entries.filter { it.supports(provider) }.map { it.name.lowercase() },
            categories = provider.supportedCategories.map(Category::name).sorted(),
            restricted = provider.isRestricted,
            browserChallenge = provider.isCloudflareProtected,
            selected = provider.enabledByDefault && !provider.isCloudflareProtected ||
                provider.id == "internetarchive",
        )
    }.sortedBy { it.name.lowercase() }

    fun select(
        ids: Set<String>?,
        category: Category,
        safeMode: Boolean,
        browse: BrowseMode? = null,
    ): List<SearchProvider> =
        providers.filter { provider ->
            val selected = ids?.contains(provider.id)
                ?: providerInfo.any { it.id == provider.id && it.selected }
            selected && (!safeMode || !provider.isRestricted) &&
                (category == Category.All || category in provider.supportedCategories) &&
                (browse == null || browse.supports(provider))
        }

    fun search(
        selected: List<SearchProvider>,
        query: String,
        category: Category,
        safeMode: Boolean,
        browse: BrowseMode? = null,
    ): Flow<SearchBatch> = channelFlow {
        selected.forEach { provider ->
            launch {
                val batch = try {
                    val results = withTimeout(18_000) {
                        upstreamRequests.withPermit {
                            when (browse) {
                                BrowseMode.Latest -> (provider as LatestTorrentsProvider).getLastestTorrents(category)
                                BrowseMode.Top -> (provider as TopTorrentsProvider).getTopTorrents(category)
                                null -> provider.search(query, category)
                            }
                        }
                    }
                    val visible = results.asSequence()
                        .filter { !safeMode || !it.isNSFW }
                        .distinctBy { it.id }
                        .take(150)
                        .map { toResult(it, provider) }
                        .toList()
                    SearchBatch(provider.id, visible)
                } catch (e: TimeoutCancellationException) {
                    SearchBatch(provider.id, error = "Provider timed out.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ProviderUnavailable) {
                    SearchBatch(provider.id, error = e.message, accessRequired = e.accessRequired)
                } catch (_: Exception) {
                    SearchBatch(provider.id, error = "Provider could not complete the search.")
                }
                send(batch)
            }
        }
    }

    suspend fun resolveMagnet(token: String): String? {
        val target = synchronized(magnetTargets) {
            magnetTargets[token]?.takeIf { System.nanoTime() < it.expiresAt }
        } ?: return null

        return withTimeout(15_000) {
            upstreamRequests.withPermit { target.provider.getMagnetUri(target.url) }
        }.safeMagnet() ?: throw ProviderUnavailable("Provider did not return a magnet link.")
    }

    private fun toResult(torrent: Torrent, provider: SearchProvider): WebTorrent {
        val magnetUri = torrent.magnetUri
        val target = if (magnetUri is MagnetUri.RequiresFetch && provider is MagnetUriProvider) {
            magnetUri.url.safeUrl()?.let { rememberMagnet(provider, it) }
        } else null

        return WebTorrent(
            id = torrent.id,
            name = torrent.name.trim().take(500),
            size = torrent.size?.take(40),
            sizeBytes = torrent.size?.let(FileSizeUtils::getBytes)?.toLong()?.takeIf { it > 0 },
            seeders = torrent.seeders?.toLong(),
            peers = torrent.peers?.toLong(),
            uploaded = torrent.uploadDate?.toString(),
            category = torrent.category?.name,
            providerId = provider.id,
            detailsUrl = torrent.detailsPageUrl?.safeUrl(),
            downloadUrl = torrent.fileDownloadLink?.safeUrl(),
            magnet = (magnetUri as? MagnetUri.Available)?.value?.safeMagnet(),
            magnetToken = target,
            restricted = provider.isRestricted || torrent.isNSFW,
        )
    }

    private fun rememberMagnet(provider: MagnetUriProvider, url: String): String =
        synchronized(magnetTargets) {
            val now = System.nanoTime()
            val token = UUID.randomUUID().toString()
            while (magnetTargets.size >= 4096 || magnetTargets.values.firstOrNull()?.let {
                    it.expiresAt <= now
                } == true
            ) {
                magnetTargets.remove(magnetTargets.keys.first())
            }
            magnetTargets[token] = MagnetTarget(provider, url, now + 15.minutes.inWholeNanoseconds)
            token
        }

    private data class MagnetTarget(
        val provider: MagnetUriProvider,
        val url: String,
        val expiresAt: Long,
    )
}

internal enum class BrowseMode {
    Latest,
    Top;

    fun supports(provider: SearchProvider): Boolean = when (this) {
        Latest -> provider is LatestTorrentsProvider
        Top -> provider is TopTorrentsProvider
    }
}

private val SearchProvider.isRestricted: Boolean
    get() = isUnsafe || supportedCategories.any(Category::isNSFW)

private fun String.safeUrl(): String? =
    takeIf { it.length <= 4096 }?.toHttpUrlOrNull()
        ?.takeIf { it.username.isEmpty() && it.password.isEmpty() }
        ?.toString()

private fun String.safeMagnet(): String? =
    takeIf { it.length <= 8192 && it.startsWith("magnet:?") &&
        it.none(Char::isISOControl) &&
        it.substringAfter('?').split('&').any { part ->
            part.startsWith("xt=urn:btih:", ignoreCase = true) ||
                part.startsWith("xt=urn:btmh:", ignoreCase = true)
        } }

@Serializable
internal data class ProviderInfo(
    val id: String,
    val name: String,
    val accessUrl: String?,
    val homepage: String?,
    val browseModes: List<String>,
    val categories: List<String>,
    val restricted: Boolean,
    val browserChallenge: Boolean,
    val selected: Boolean,
)

@Serializable
internal data class SearchBatch(
    val provider: String,
    val results: List<WebTorrent> = emptyList(),
    val error: String? = null,
    val accessRequired: Boolean = false,
)

@Serializable
internal data class WebTorrent(
    val id: String,
    val name: String,
    val size: String?,
    val sizeBytes: Long?,
    val seeders: Long?,
    val peers: Long?,
    val uploaded: String?,
    val category: String?,
    val providerId: String,
    val detailsUrl: String?,
    val downloadUrl: String?,
    val magnet: String?,
    val magnetToken: String?,
    val restricted: Boolean,
)
