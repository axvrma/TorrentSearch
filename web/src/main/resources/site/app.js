import "/vendor/material-components.js";
import "/appearance.js";
import "/pwa.js";

const element = id => document.getElementById(id);
const query = element("query");
const category = element("category");
const safeMode = element("safe-mode");
const sourceFilter = element("result-provider");
const sort = element("sort");
const navigation = element("navigation-tabs");
const adultCategory = makeSelectOption("Adult", "Porn");
const resultList = element("results");
const pageSize = 60;
const settingsKey = "torrentsearch.preferences";
const bookmarksKey = "torrentsearch.bookmarks";
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const preferences = stored(settingsKey, {});
const savedResults = stored(bookmarksKey, []);
const bookmarks = new Map(Array.isArray(savedResults) ? savedResults.map(result => [result.id, result]) : []);
const results = new Map();
const progress = new Map();
const accessRequired = new Set();
const providerAccessButtons = new Map();
const accessDialog = element("provider-access-dialog");
let providers = [];
let selected = new Set();
let activeSearch;
let visibleLimit = pageSize;
let providerListUnavailable = false;
let noticeTimer;

safeMode.selected = preferences.safe !== false;
updateCategories();
if ([...category.children].some(option => option.value === preferences.category)) category.value = preferences.category;
if ([...sort.children].some(option => option.value === preferences.sort)) sort.value = preferences.sort;

function keepPreferences() {
  save(settingsKey, {
    safe: safeMode.selected,
    providers: [...selected],
    category: category.value,
    sort: sort.value,
  });
}

function providerName(id) {
  return providers.find(provider => provider.id === id)?.name ?? id;
}

function recommended() {
  return new Set(providers.filter(provider => provider.selected).map(provider => provider.id));
}

function enabledProviders() {
  return providers.filter(provider => selected.has(provider.id)
    && (!safeMode.selected || !provider.restricted)
    && (category.value === "All" || provider.categories.includes(category.value)));
}

function updateProviderCount() {
  const count = providers.filter(provider => !safeMode.selected || !provider.restricted).length;
  const enabled = enabledProviders().length;
  element("provider-count").textContent = `${enabled} selected · ${count} available`;
  element("submit-search").disabled = enabled === 0 || providerListUnavailable || !navigator.onLine;
}

function showProviderAccess(provider) {
  const url = externalUrl(provider.accessUrl);
  if (!url) return;
  element("access-heading").textContent = `${provider.name} access`;
  element("access-description").textContent = accessRequired.has(provider.id)
    ? "This provider restricted the server’s search request."
    : "This provider may ask you to verify before you can use its site.";
  element("access-origin").textContent = new URL(url).host;
  element("open-provider-site").href = url;
  accessDialog.show();
}

function updateProviderAccess(provider) {
  const button = providerAccessButtons.get(provider.id);
  if (!button) return;
  const blocked = accessRequired.has(provider.id);
  button.hidden = !provider.browserChallenge && !blocked;
  button.textContent = blocked ? "Restricted" : "Access";
  button.classList.toggle("access-restricted", blocked);
  button.setAttribute("aria-label", `${provider.name} access${blocked ? " restricted" : ""}`);
}

function updateCategories() {
  if (safeMode.selected) {
    if (category.value === "Porn") category.value = "All";
    adultCategory.remove();
  } else if (!adultCategory.isConnected) {
    category.append(adultCategory);
  }
}

function renderProviders() {
  const list = element("providers");
  list.replaceChildren();
  providerAccessButtons.clear();

  for (const provider of providers) {
    if (safeMode.selected && provider.restricted) continue;

    const row = document.createElement("div");
    row.className = "provider-row";
    const label = document.createElement("label");
    const input = document.createElement("md-checkbox");
    input.checked = selected.has(provider.id);
    input.setAttribute("aria-label", provider.name);
    input.addEventListener("change", () => {
      if (input.checked) selected.add(provider.id);
      else selected.delete(provider.id);
      updateProviderCount();
      keepPreferences();
    });
    const name = document.createElement("span");
    name.textContent = provider.name;
    label.append(input, name);
    row.append(label);
    if (externalUrl(provider.accessUrl)) {
      const access = makeButton("Access", "provider-access", () => showProviderAccess(provider));
      providerAccessButtons.set(provider.id, access);
      updateProviderAccess(provider);
      row.append(access);
    }
    list.append(row);
  }

  updateProviderCount();
}

function updateConnectionStatus() {
  const banner = element("offline-status");
  const offline = !navigator.onLine;
  banner.textContent = offline ? "Offline. Your bookmarks are still available."
    : "TorrentSearch server is unavailable. Your bookmarks are still available.";
  banner.hidden = !offline && !providerListUnavailable;
  if (providers.length) updateProviderCount();
}

async function loadProviders() {
  element("retry-providers").hidden = true;
  try {
    const response = await fetch("/api/providers");
    if (!response.ok) throw new Error();
    const firstLoad = providers.length === 0;
    providers = await response.json();
    providerListUnavailable = false;
    if (firstLoad) selected = Array.isArray(preferences.providers) ? new Set(preferences.providers) : recommended();
    for (const id of selected) if (!providers.some(provider => provider.id === id)) selected.delete(id);
    for (const id of ["recommended", "clear-providers"]) element(id).disabled = false;
    renderProviders();
    renderBookmarks();
  } catch {
    providerListUnavailable = true;
    element("provider-count").textContent = navigator.onLine ? "Provider list unavailable" : "Offline";
    element("submit-search").disabled = true;
    element("retry-providers").hidden = false;
  } finally {
    updateConnectionStatus();
  }
}

function alertUser(message) {
  const notice = element("notice");
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}

function showView() {
  const saved = location.hash === "#bookmarks";
  element("search-view").hidden = saved;
  element("search-sidebar").hidden = saved;
  element("bookmark-view").hidden = !saved;
  navigation.activeTabIndex = saved ? 1 : 0;
  if (saved) renderBookmarks();
}

function renderProgress() {
  const list = element("provider-progress");
  list.replaceChildren();
  const batches = [...progress];
  const finished = batches.filter(([, batch]) => batch).length;
  const failed = batches.filter(([, batch]) => batch?.error).length;
  const searchMeter = element("search-meter");
  searchMeter.hidden = !activeSearch || batches.length === 0;
  searchMeter.value = batches.length ? finished / batches.length : 0;
  element("search-progress").hidden = batches.length === 0;
  element("progress-heading").textContent =
    `Providers · ${finished} of ${batches.length} finished${failed ? ` · ${failed} unavailable` : ""}`;
  for (const [id, batch] of batches) {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    const status = document.createElement("span");
    name.textContent = providerName(id);
    status.textContent = batch?.error ?? (batch ? `${batch.results?.length ?? 0} results` : "Searching…");
    if (batch?.error) status.className = "error";
    item.append(name, status);
    const provider = providers.find(provider => provider.id === id);
    if (batch?.accessRequired && provider?.accessUrl) {
      const access = makeButton("Open provider", "provider-access", () => showProviderAccess(provider));
      item.append(access);
    }
    list.append(item);
  }
}

function makeSelectOption(label, value) {
  const option = document.createElement("md-select-option");
  option.value = value;
  const headline = document.createElement("div");
  headline.slot = "headline";
  headline.textContent = label;
  option.append(headline);
  return option;
}

function makeButton(label, action, onClick, variant = "outlined") {
  const button = document.createElement(`md-${variant}-button`);
  button.type = "button";
  button.dataset.action = action;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function resultLink(label, destination, action, variant = "outlined") {
  const link = document.createElement(`md-${variant}-button`);
  link.dataset.action = action;
  link.textContent = label;
  link.href = destination;
  if (destination.startsWith("http")) link.target = "_blank";
  return link;
}

function externalUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed.href;
  } catch {
    return null;
  }
  return null;
}

async function copyMagnet(magnet, row) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(magnet);
      alertUser("Magnet link copied.");
      return;
    }
  } catch {
    // Keep a selectable copy available on HTTP and when the clipboard is blocked.
  }

  let field = row.querySelector(".manual-copy");
  if (!field) {
    field = document.createElement("input");
    field.className = "manual-copy";
    field.type = "text";
    field.readOnly = true;
    field.setAttribute("aria-label", "Magnet link to copy");
    row.append(field);
  }
  field.value = magnet;
  field.select();
  alertUser("Select and copy the magnet link.");
}

async function lookupMagnet(result, button, row) {
  button.disabled = true;
  button.textContent = "Resolving…";
  try {
    const response = await fetch(`/api/magnet/${encodeURIComponent(result.magnetToken)}`, { method: "POST" });
    const data = await response.json();
    if (!response.ok || !data.magnet?.startsWith("magnet:?")) {
      throw new Error(data.error || "Magnet link unavailable.");
    }
    result.magnet = data.magnet;
    if (bookmarks.has(result.id)) {
      bookmarks.set(result.id, { ...bookmarks.get(result.id), magnet: result.magnet });
      save(bookmarksKey, [...bookmarks.values()]);
    }
    const updated = torrentRow(result);
    row.replaceWith(updated);
    updated.querySelector('[data-action="open"]').focus();
  } catch (error) {
    button.disabled = false;
    button.textContent = "Resolve magnet";
    alertUser(error.message);
  }
}

function torrentRow(result) {
  const row = element("result-template").content.firstElementChild.cloneNode(true);
  row.dataset.result = result.id;
  row.querySelector(".torrent-title").textContent = result.name || "Untitled torrent";
  const tags = row.querySelector(".torrent-tags");
  for (const value of [result.sourceName ?? providerName(result.providerId), result.category === "Porn" ? "Adult" : result.category]) {
    if (!value) continue;
    const tag = document.createElement("span");
    tag.textContent = value;
    tags.append(tag);
  }

  const uploaded = result.uploaded ? new Date(result.uploaded) : null;
  const meta = row.querySelector(".torrent-meta");
  for (const value of [result.size, uploaded && !Number.isNaN(+uploaded) ? date.format(uploaded) : null]) {
    if (!value) continue;
    const item = document.createElement("span");
    item.textContent = value;
    meta.append(item);
  }

  for (const stat of ["seeders", "peers"]) {
    row.querySelector(`[data-stat="${stat}"]`).textContent = result[stat] == null ? "—" : number.format(result[stat]);
  }

  const actions = row.querySelector(".torrent-actions");
  if (result.magnet?.startsWith("magnet:?")) {
    actions.append(
      resultLink("Open magnet", result.magnet, "open", "filled-tonal"),
      makeButton("Copy", "copy", () => copyMagnet(result.magnet, row)),
    );
  } else if (result.magnetToken) {
    actions.append(makeButton("Resolve magnet", "resolve", event => lookupMagnet(result, event.currentTarget, row), "filled-tonal"));
  }
  const file = externalUrl(result.downloadUrl);
  const details = externalUrl(result.detailsUrl);
  if (file) actions.append(resultLink(".torrent", file, "download"));
  if (details) actions.append(resultLink("Source page", details, "details"));

  const booked = bookmarks.has(result.id);
  const bookmark = makeButton(booked ? "Saved" : "Save", "bookmark", () => {
    if (bookmarks.has(result.id)) {
      bookmarks.delete(result.id);
      alertUser("Bookmark removed.");
    } else {
      bookmarks.set(result.id, { ...result, sourceName: providerName(result.providerId) });
      alertUser("Bookmarked.");
    }
    if (!save(bookmarksKey, [...bookmarks.values()])) alertUser("Browser storage is unavailable. Changes last until you close this page.");
    renderBookmarks();
    renderResults();
  }, booked ? "filled-tonal" : "outlined");
  bookmark.classList.toggle("saved", booked);
  bookmark.setAttribute("aria-label", `${booked ? "Remove bookmark for" : "Bookmark"} ${result.name}`);
  actions.append(bookmark);
  return row;
}

function renderRows(list, entries) {
  const active = document.activeElement;
  const focusedId = active?.closest("[data-result]")?.dataset.result;
  const focusedAction = active?.dataset.action;
  const rows = entries.map(torrentRow);
  list.hidden = rows.length === 0;
  list.replaceChildren(...rows);
  if (focusedId && focusedAction) {
    rows.find(row => row.dataset.result === focusedId)
      ?.querySelector(`[data-action="${focusedAction}"]`)?.focus({ preventScroll: true });
  }
}

function renderBookmarks() {
  const count = element("bookmark-count");
  count.textContent = bookmarks.size;
  count.hidden = !bookmarks.size;
  const visible = [...bookmarks.values()].reverse().filter(result => !safeMode.selected || !result.restricted);
  element("bookmarks-empty").hidden = visible.length > 0 || bookmarks.size > 0;
  element("bookmark-caption").textContent = bookmarks.size > 0 && visible.length === 0
    ? "Safe mode hides your saved results."
    : "Your saved torrents in this browser.";
  renderRows(element("bookmarks"), visible);
}

function renderResults() {
  const visible = [...results.values()].filter(result =>
    (!safeMode.selected || !result.restricted)
    && (!sourceFilter.value || result.providerId === sourceFilter.value));
  const scores = {
    seeders: result => result.seeders ?? -1,
    size: result => result.sizeBytes ?? -1,
    newest: result => Date.parse(result.uploaded) || -Infinity,
  };
  const score = scores[sort.value];
  visible.sort((first, second) =>
    (score ? score(second) - score(first) : 0) || first.name.localeCompare(second.name));
  renderRows(resultList, visible.slice(0, visibleLimit));
  element("search-empty").hidden = visible.length !== 0;
  element("show-more").hidden = visible.length <= visibleLimit;
  element("result-controls").hidden = results.size === 0;
  if (results.size) {
    element("search-status").textContent = `${number.format(visible.length)} ${visible.length === 1 ? "result" : "results"}${activeSearch ? " so far" : ""}`;
    element("empty-heading").textContent = "No matching results";
    element("empty-caption").textContent = "Change the source filter or search again.";
  }
}

function reportBatch(batch) {
  progress.set(batch.provider, batch);
  if (batch.accessRequired) accessRequired.add(batch.provider);
  else if (!batch.error) accessRequired.delete(batch.provider);
  const provider = providers.find(provider => provider.id === batch.provider);
  if (provider) updateProviderAccess(provider);
  const newResults = batch.results ?? [];
  for (const result of newResults) {
    results.set(result.id, result);
    if (bookmarks.has(result.id) && (result.magnet || result.magnetToken)) {
      bookmarks.set(result.id, { ...bookmarks.get(result.id), ...result });
    }
  }
  if (newResults.length && ![...sourceFilter.children].some(option => option.value === batch.provider)) {
    sourceFilter.append(makeSelectOption(providerName(batch.provider), batch.provider));
  }
}

async function runSearch(event) {
  event.preventDefault();
  const term = query.value.trim();
  const enabled = enabledProviders();
  if (!term) {
    query.focus();
    return;
  }
  if (term.length > 200) {
    alertUser("Enter a search of 200 characters or fewer.");
    query.focus();
    return;
  }
  if (!enabled.length) {
    alertUser("Choose a provider for this category.");
    return;
  }

  activeSearch?.abort();
  const controller = new AbortController();
  activeSearch = controller;
  visibleLimit = pageSize;
  results.clear();
  progress.clear();
  for (const provider of enabled) progress.set(provider.id, null);
  sourceFilter.value = "";
  for (const option of [...sourceFilter.children].slice(1)) option.remove();
  element("search-status").textContent = "";
  element("empty-heading").textContent = "Searching providers";
  element("empty-caption").textContent = `Looking for “${term}”. Results will appear as providers finish.`;
  element("search-progress").open = false;
  renderProgress();
  renderResults();

  const params = new URLSearchParams({
    q: term,
    category: category.value,
    safe: safeMode.selected,
    providers: enabled.map(provider => provider.id).join(","),
  });

  let failure;
  try {
    if (!navigator.onLine) throw new Error("Search requires a connection to your TorrentSearch server.");
    const response = await fetch(`/api/search?${params}`, { signal: controller.signal });
    if (!response.ok) throw new Error((await response.json()).error || "Search failed.");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (activeSearch !== controller) return;
      const lines = (pending + value).split("\n");
      pending = lines.pop();
      for (const line of lines) if (line.trim()) reportBatch(JSON.parse(line));
      renderProgress();
      renderResults();
    }
    if (pending.trim()) reportBatch(JSON.parse(pending));
    if ([...progress.values()].some(batch => !batch)) throw new Error("The search ended early. Try again.");
  } catch (error) {
    failure = error.message;
  } finally {
    if (activeSearch === controller) {
      activeSearch = undefined;
      for (const [id, batch] of progress) {
        if (!batch) progress.set(id, { error: "Search interrupted." });
      }
      renderProgress();
      renderResults();
      if (failure && results.size) alertUser(failure);
      if (!results.size) {
        const completed = [...progress.values()].some(batch => !batch.error);
        element("empty-heading").textContent = completed && !failure ? "No torrents found" : "Search unavailable";
        element("empty-caption").textContent = failure ?? (completed
          ? "Try a different query, category, or selection of providers."
          : "Check provider activity or try a different source.");
      }
    }
  }
}

safeMode.addEventListener("change", () => {
  updateCategories();
  renderProviders();
  renderResults();
  renderBookmarks();
  keepPreferences();
});
category.addEventListener("change", () => {
  updateProviderCount();
  keepPreferences();
});
sort.addEventListener("change", () => {
  visibleLimit = pageSize;
  renderResults();
  if (providers.length) keepPreferences();
});
sourceFilter.addEventListener("change", () => {
  visibleLimit = pageSize;
  renderResults();
});
element("show-more").addEventListener("click", () => {
  visibleLimit += pageSize;
  renderResults();
});
element("recommended").addEventListener("click", () => {
  selected = recommended();
  renderProviders();
  keepPreferences();
});
element("clear-providers").addEventListener("click", () => {
  selected.clear();
  renderProviders();
  keepPreferences();
});
element("retry-providers").addEventListener("click", loadProviders);
const searchForm = element("search-form");
searchForm.addEventListener("submit", runSearch);
query.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing || event.defaultPrevented) return;
  event.preventDefault();
  if (!element("submit-search").disabled) searchForm.requestSubmit();
});
element("open-provider-site").addEventListener("click", event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const url = externalUrl(event.currentTarget.href);
  if (!url) return;
  const popup = window.open("about:blank", "_blank", "popup,width=560,height=720");
  if (!popup) return; // Let the browser follow the link if it blocks the popup.
  popup.opener = null;
  popup.location.replace(url);
  event.preventDefault();
});
window.addEventListener("offline", updateConnectionStatus);
window.addEventListener("online", () => {
  updateConnectionStatus();
  if (!providers.length || providerListUnavailable) loadProviders();
});
const narrow = matchMedia("(max-width: 710px)");
element("provider-panel").open = !narrow.matches;
narrow.addEventListener("change", event => { element("provider-panel").open = !event.matches; });
navigation.addEventListener("change", () => {
  location.hash = navigation.activeTabIndex === 1 ? "bookmarks" : "search";
});
window.addEventListener("hashchange", showView);
showView();
renderBookmarks();
updateConnectionStatus();
loadProviders();
