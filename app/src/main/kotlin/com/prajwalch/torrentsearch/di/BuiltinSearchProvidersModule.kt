package com.prajwalch.torrentsearch.di

import com.prajwalch.torrentsearch.network.NetworkClient
import com.prajwalch.torrentsearch.provider.SearchProvider
import com.prajwalch.torrentsearch.providers.builtinSearchProviders

import org.koin.dsl.module

val builtinSearchProvidersModule = module {
    single<List<SearchProvider>> { builtinSearchProviders(networkClient = get<NetworkClient>()) }
}
