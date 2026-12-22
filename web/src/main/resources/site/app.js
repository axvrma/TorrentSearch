import "/vendor/material-components.js";
import "/appearance.js";
import "/pwa.js";

const element = id => document.getElementById(id);
const query = element("query");
const safeMode = element("safe-mode");
const sourceFilter = element("result-provider");
const sort = element("sort");
const providerCategory = element("provider-category");
const browseCategory = element("browse-category");
const browseMode = element("browse-mode");
const accessDialog = element("provider-access-dialog");
const actionsDialog = element("actions-dialog");
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const pageSize = 60;

const categoryIcons = {
  All: "category", Anime: "comic-bubble", Apps: "widgets", Books: "book",
  Games: "sports-esports", Movies: "movie", Music: "music-note", Series: "tv",
  Other: "pending", Porn: "18-up-rating",
};
const viewTitles = {
  home: "", search: "Search", browse: "Browse", bookmarks: "Bookmarks",
  history: "Search history", providers: "Search providers", settings: "Settings", details: "Details",
};

function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(`torrentsearch.${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(`torrentsearch.${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const preferences = stored("preferences", {});
const savedResults = stored("bookmarks", []);
const bookmarks = new Map(Array.isArray(savedResults) ? savedResults.map(result => [result.id, result]) : []);
const savedHistory = stored("history", []);
const searchHistory = Array.isArray(savedHistory) ? savedHistory : [];
const visited = stored("viewed", []);
const viewed = new Set(Array.isArray(visited) ? visited : []);
const results = new Map();
const progress = new Map();
const accessRequired = new Set();
const providerAccessButtons = new Map();
const returnViews = new Map();
let providers = [];
let selected = new Set();
let category = Object.hasOwn(categoryIcons, preferences.category) ? preferences.category : "All";
let activeSearch;
let lastRequest;
let activeTorrent;
let currentView = "";
let visibleLimit = pageSize;
let providerListUnavailable = false;
let noticeTimer;

function icon(name, label) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", `/icons/android.svg#${name}`);
  svg.classList.add("icon");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  svg.append(use);
  return svg;
}

function categoryName(value) {
  return value === "Porn" ? "Adult" : value;
}

function makeOption(label, value) {
  const option = document.createElement("md-select-option");
  option.value = value;
  const headline = document.createElement("div");
  headline.slot = "headline";
  headline.textContent = label;
  option.append(headline);
  return option;
}

function materialButton(label, variant = "outlined", glyph) {
  const button = document.createElement(`md-${variant}-button`);
  button.type = "button";
  button.append(label);
  if (glyph) {
    const image = icon(glyph);
    image.slot = "icon";
    button.append(image);
  }
  return button;
}

function iconButton(label, glyph, action) {
  const button = document.createElement("md-icon-button");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(glyph));
  button.addEventListener("click", action);
  return button;
}

function externalUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return null;
  }
  return null;
}

function alertUser(message) {
  const notice = element("notice");
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4500);
}

function go(view) {
  if (currentView && view !== currentView && !["home", "search", "browse"].includes(view)) {
    returnViews.set(view, currentView);
  }
  location.hash = view;
  showView();
}

function showView() {
  const requested = location.hash.slice(1);
  let view = Object.hasOwn(viewTitles, requested) ? requested : "home";
  if (["search", "browse"].includes(view) && lastRequest?.kind !== view) view = "home";
  if (view === "details" && !activeTorrent) view = "home";
  const changed = view !== currentView;
  currentView = view;
  const browsing = view === "browse";
  const searching = view === "search" || browsing;
  for (const name of ["home", "results", "bookmarks", "history", "providers", "settings", "details"]) {
    element(`${name}-view`).hidden = name === "results" ? !searching : name !== view;
  }
  for (const [id, show] of Object.entries({
    "back-button": view !== "home",
    "home-actions": view === "home",
    "results-actions": searching,
    "bookmark-actions": view === "bookmarks",
    "history-actions": view === "history",
    "provider-actions": view === "providers",
    "browse-filters": browsing,
    "hide-viewed": view === "search",
  })) element(id).hidden = !show;

  element("screen-title").textContent = viewTitles[view];
  element("screen-subtitle").textContent = "";
  if (view === "home") {
    element("clear-query").hidden = !query.value;
    renderHistory();
  }
  if (view === "bookmarks") renderBookmarks();
  if (view === "history") renderHistory();
  if (view === "providers") renderProviders();
  if (view === "details") renderDetails();
  if (searching) renderResults();
  if (changed) window.scrollTo(0, 0);
}

function providerName(id) {
  return providers.find(provider => provider.id === id)?.name ?? id;
}

function recommended() {
  return new Set(providers.filter(provider => provider.selected).map(provider => provider.id));
}

function eligibleProviders(category, mode) {
  return providers.filter(provider => selected.has(provider.id)
    && (!safeMode.selected || !provider.restricted)
    && (category === "All" || provider.categories.includes(category))
    && (!mode || provider.browseModes?.includes(mode)));
}

function keepPreferences() {
  save("preferences", { safe: safeMode.selected, providers: [...selected], category, sort: sort.value });
}

function updateProviderCount() {
  const total = providers.filter(provider => !safeMode.selected || !provider.restricted).length;
  const enabled = providers.filter(provider => selected.has(provider.id) && (!safeMode.selected || !provider.restricted)).length;
  if (currentView === "providers") {
    element("screen-subtitle").textContent = providerListUnavailable ? "Provider list unavailable" : `${enabled} of ${total} enabled`;
  }
  const disconnected = providerListUnavailable || !navigator.onLine;
  const canSearch = eligibleProviders(category).length > 0;
  const canBrowse = ["latest", "top"].some(mode => eligibleProviders(category, mode).length > 0);
  element("submit-search").disabled = disconnected || !canSearch;
  element("submit-browse").disabled = disconnected || !canBrowse;
  element("home-providers").hidden = disconnected || canSearch || !providers.length;
}

function updateConnectionStatus() {
  const banner = element("offline-status");
  const offline = !navigator.onLine;
  banner.textContent = offline ? "Offline. Your bookmarks are still available."
    : "TorrentSearch server is unavailable. Your bookmarks are still available.";
  banner.hidden = !offline && !providerListUnavailable;
  updateProviderCount();
}

function setCategory(value) {
  category = value;
  renderCategories();
  updateProviderCount();
  keepPreferences();
}

function renderCategories() {
  if (safeMode.selected && category === "Porn") category = "All";
  const row = element("category-chips");
  const previous = document.activeElement?.dataset.category;
  row.replaceChildren();
  for (const [name, glyph] of Object.entries(categoryIcons)) {
    if (name === "Porn" && safeMode.selected) continue;
    const chip = document.createElement("md-filter-chip");
    chip.label = categoryName(name);
    chip.dataset.category = name;
    chip.selected = category === name;
    chip.hasSelectedIcon = true;
    for (const slot of ["icon", "selected-icon"]) {
      const glyphNode = icon(glyph);
      glyphNode.slot = slot;
      chip.append(glyphNode);
    }
    chip.addEventListener("click", () => setCategory(name));
    row.append(chip);
    if (previous === name) chip.updateComplete.then(() => chip.focus({ preventScroll: true }));
  }

  for (const select of [browseCategory, providerCategory]) {
    const adult = [...select.children].find(option => option.value === "Porn");
    if (safeMode.selected) {
      if (select.value === "Porn") select.value = "All";
      adult?.remove();
    } else if (!adult) {
      select.append(makeOption("Adult", "Porn"));
    }
  }
  browseCategory.value = category;
}

function showProviderAccess(provider) {
  const url = externalUrl(provider.accessUrl);
  if (!url) return;
  element("access-heading").textContent = `${provider.name} access`;
  element("access-description").textContent = accessRequired.has(provider.id)
    ? "This provider restricted the server’s request."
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
  button.classList.toggle("access-restricted", blocked);
  button.setAttribute("aria-label", `${provider.name} access${blocked ? " restricted" : ""}`);
}

function renderProviders() {
  const list = element("providers");
  list.replaceChildren();
  providerAccessButtons.clear();
  const filter = element("provider-query").value.trim().toLowerCase();
  const protection = element("provider-protection").value || "all";
  for (const provider of providers) {
    if (safeMode.selected && provider.restricted) continue;
    if (filter && !provider.name.toLowerCase().includes(filter)) continue;
    if (!["", "All"].includes(providerCategory.value) && !provider.categories.includes(providerCategory.value)) continue;
    const blocked = provider.browserChallenge || accessRequired.has(provider.id);
    if ((protection === "protected" && !blocked) || (protection === "unprotected" && blocked)) continue;

    const row = document.createElement("div");
    row.className = "provider-row";
    const content = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = provider.name;
    content.append(name);
    const homepage = externalUrl(provider.homepage);
    if (homepage) {
      const link = document.createElement("a");
      link.href = homepage;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(new URL(homepage).host, icon("arrow-outward"));
      content.append(link);
    }
    const tags = document.createElement("span");
    tags.className = "provider-categories";
    for (const category of provider.categories) {
      const tag = document.createElement("span");
      tag.textContent = categoryName(category);
      tags.append(tag);
    }
    content.append(tags);
    row.append(content);
    if (externalUrl(provider.accessUrl)) {
      const access = iconButton("Provider access", "shield-lock", () => showProviderAccess(provider));
      providerAccessButtons.set(provider.id, access);
      updateProviderAccess(provider);
      row.append(access);
    }
    const available = document.createElement("md-switch");
    available.selected = selected.has(provider.id);
    available.setAttribute("aria-label", provider.name);
    available.addEventListener("change", () => {
      if (available.selected) selected.add(provider.id);
      else selected.delete(provider.id);
      keepPreferences();
      updateProviderCount();
    });
    row.append(available);
    list.append(row);
  }
  element("providers-empty").hidden = list.childElementCount > 0 || !providers.length;
  updateProviderCount();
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
    if (currentView === "bookmarks") renderBookmarks();
  } catch {
    providerListUnavailable = true;
    element("retry-providers").hidden = false;
  } finally {
    updateConnectionStatus();
  }
}

function renderHistory() {
  const recent = element("recent-searches");
  const full = element("search-history");
  recent.replaceChildren();
  full.replaceChildren();
  for (const [index, entry] of searchHistory.entries()) {
    const item = () => {
      const li = document.createElement("li");
      const button = materialButton(entry.query, "text", "history");
      button.addEventListener("click", () => {
        query.value = entry.query;
        if (Object.hasOwn(categoryIcons, entry.category)) setCategory(entry.category);
        startResults("search");
      });
      li.append(button);
      return li;
    };
    if (index < 4) recent.append(item());
    full.append(item());
  }
  element("recent-section").hidden = !recent.childElementCount;
  element("history-empty").hidden = full.childElementCount > 0;
  element("clear-history").disabled = !full.childElementCount;
}

function rememberSearch(term) {
  const existing = searchHistory.findIndex(item => item.query === term && item.category === category);
  if (existing >= 0) searchHistory.splice(existing, 1);
  searchHistory.unshift({ query: term, category });
  searchHistory.splice(50);
  save("history", searchHistory);
}

function displayDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(+parsed) ? null : date.format(parsed);
}

function torrentSummary(result) {
  const fragment = document.createDocumentFragment();
  const glyph = categoryIcons[result.category] ?? "pending";
  fragment.append(icon(glyph, result.category ? categoryName(result.category) : null));
  const body = document.createElement("span");
  body.className = "torrent-summary";
  const overline = document.createElement("span");
  overline.className = "torrent-overline";
  const uploaded = document.createElement("span");
  uploaded.textContent = displayDate(result.uploaded) ?? "";
  const source = document.createElement("span");
  source.textContent = result.sourceName ?? providerName(result.providerId);
  overline.append(uploaded, source);
  const title = document.createElement("span");
  title.className = "torrent-title";
  title.textContent = result.name || "Untitled torrent";
  const meta = document.createElement("span");
  meta.className = "torrent-meta";
  for (const [glyph, text, label, className] of [
    ["storage", result.size, "File size", ""],
    ["upload", result.seeders == null ? null : number.format(result.seeders), "Seeders", "seeders"],
    ["download", result.peers == null ? null : number.format(result.peers), "Peers", "peers"],
  ]) {
    if (text == null) continue;
    const stat = document.createElement("span");
    stat.className = className;
    stat.append(icon(glyph, label), text);
    meta.append(stat);
  }
  if (result.category === "Porn") {
    const tag = document.createElement("span");
    tag.textContent = "Adult";
    meta.append(tag);
  }
  body.append(overline, title, meta);
  fragment.append(body);
  return fragment;
}

function renderRows(list, entries) {
  const focused = document.activeElement?.dataset.result;
  const rows = entries.map(result => {
    const row = element("result-template").content.firstElementChild.cloneNode(true);
    const button = row.querySelector("button");
    button.dataset.result = result.id;
    button.append(torrentSummary(result));
    button.addEventListener("click", () => {
      activeTorrent = result;
      renderSheet();
      actionsDialog.show();
    });
    return row;
  });
  list.hidden = rows.length === 0;
  list.replaceChildren(...rows);
  if (focused) rows.find(row => row.firstElementChild.dataset.result === focused)?.firstElementChild.focus({ preventScroll: true });
}

function sorted(entries, order) {
  const scores = {
    seeders: torrent => torrent.seeders ?? -1,
    size: torrent => torrent.sizeBytes ?? -1,
    newest: torrent => Date.parse(torrent.uploaded) || -Infinity,
  };
  const score = scores[order];
  return entries.sort((first, second) =>
    (score ? score(second) - score(first) : 0) || first.name.localeCompare(second.name));
}

function renderBookmarks() {
  const filter = element("bookmark-query").value.trim().toLowerCase();
  const visible = sorted([...bookmarks.values()].filter(result =>
    (!safeMode.selected || !result.restricted) && result.name.toLowerCase().includes(filter)), sort.value);
  element("screen-subtitle").textContent = `${number.format(visible.length)} bookmarks`;
  element("bookmarks-empty").hidden = visible.length > 0;
  element("bookmarks-empty-heading").textContent = bookmarks.size ? "No matching bookmarks" : "No bookmarks";
  element("bookmark-caption").hidden = bookmarks.size > 0;
  renderRows(element("bookmarks"), visible);
}

function renderResults() {
  if (!lastRequest) return;
  const browsing = lastRequest.kind === "browse";
  const filter = element("result-query").value.trim().toLowerCase();
  const visible = sorted([...results.values()].filter(result =>
    (!safeMode.selected || !result.restricted)
    && (!sourceFilter.value || result.providerId === sourceFilter.value)
    && (element("dead-torrents").selected || result.seeders !== 0 || result.peers !== 0)
    && (browsing || !element("hide-viewed").selected || !viewed.has(result.id))
    && result.name.toLowerCase().includes(filter)), browsing ? "newest" : sort.value);
  renderRows(element("results"), visible.slice(0, visibleLimit));
  element("search-empty").hidden = visible.length !== 0;
  element("show-more").hidden = visible.length <= visibleLimit;
  const count = number.format(visible.length);
  element("search-status").textContent = browsing ? `Found ${count} torrents`
    : `${count} results for ‘${lastRequest.query}’${lastRequest.category === "All" ? "" : ` (${categoryName(lastRequest.category)})`}`;
  if (visible.length === 0 && results.size) {
    element("empty-heading").textContent = "No matching torrents";
    element("empty-caption").textContent = "Change your filters to see more results.";
  }
}

function renderProgress() {
  const list = element("provider-progress");
  const panel = element("search-progress");
  const toggle = element("toggle-progress");
  const completed = [...progress.values()].filter(Boolean);
  const failed = completed.filter(batch => batch.error).length;
  element("search-meter").hidden = !activeSearch;
  element("search-meter").value = progress.size ? completed.length / progress.size : 0;
  toggle.hidden = failed === 0;
  element("error-count").textContent = failed;
  toggle.setAttribute("aria-label", `${failed} unavailable providers`);
  if (!failed) panel.open = true;
  panel.hidden = !failed || !panel.open;
  toggle.setAttribute("aria-expanded", String(!panel.hidden));
  element("progress-heading").textContent = `Provider activity · ${completed.length} of ${progress.size} finished`;
  list.replaceChildren();
  for (const [id, batch] of progress) {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    const status = document.createElement("span");
    name.textContent = providerName(id);
    status.textContent = batch?.error ?? (batch ? `${batch.results?.length ?? 0} torrents` : "Waiting…");
    status.classList.toggle("error", !!batch?.error);
    item.append(name, status);
    const provider = providers.find(provider => provider.id === id);
    if (batch?.accessRequired && provider?.accessUrl) {
      const access = materialButton("Open provider", "text");
      access.addEventListener("click", () => showProviderAccess(provider));
      item.append(access);
    }
    list.append(item);
  }
}

function reportBatch(batch) {
  progress.set(batch.provider, batch);
  if (batch.accessRequired) accessRequired.add(batch.provider);
  else if (!batch.error) accessRequired.delete(batch.provider);
  const provider = providers.find(provider => provider.id === batch.provider);
  if (provider) updateProviderAccess(provider);
  const rows = batch.results ?? [];
  for (const result of rows) {
    results.set(result.id, result);
    if (bookmarks.has(result.id) && (result.magnet || result.magnetToken)) {
      bookmarks.set(result.id, { ...bookmarks.get(result.id), ...result });
    }
  }
  if (rows.length && ![...sourceFilter.children].some(option => option.value === batch.provider)) {
    sourceFilter.append(makeOption(providerName(batch.provider), batch.provider));
  }
}

async function startResults(kind) {
  const browsing = kind === "browse";
  let mode = browsing ? browseMode.value || "latest" : null;
  if (browsing && currentView !== "browse" && !eligibleProviders(category, mode).length) {
    mode = mode === "latest" ? "top" : "latest";
    browseMode.value = mode;
  }
  const term = query.value.trim();
  if (!browsing && !term) {
    query.focus();
    return;
  }
  if (!browsing && term.length > 200) {
    alertUser("Enter a search of 200 characters or fewer.");
    query.focus();
    return;
  }
  const enabled = eligibleProviders(category, mode);
  if (!enabled.length) {
    alertUser("Enable a provider for this category in Settings.");
    return;
  }

  activeSearch?.abort();
  const controller = new AbortController();
  activeSearch = controller;
  lastRequest = { kind, query: term, category };
  if (!browsing) rememberSearch(term);
  visibleLimit = pageSize;
  results.clear();
  progress.clear();
  for (const provider of enabled) progress.set(provider.id, null);
  sourceFilter.value = "";
  for (const option of [...sourceFilter.children].slice(1)) option.remove();
  element("result-query").value = "";
  element("result-query").hidden = true;
  element("empty-heading").textContent = browsing ? "Loading torrents" : "Searching torrents";
  element("empty-caption").textContent = "";
  go(kind);
  renderProgress();

  const params = new URLSearchParams({ category, safe: safeMode.selected, providers: enabled.map(provider => provider.id).join(",") });
  if (browsing) params.set("mode", mode);
  else params.set("q", term);

  let failure;
  try {
    const response = await fetch(`/api/${kind}?${params}`, { signal: controller.signal });
    if (!response.ok) throw new Error((await response.json()).error || "Request failed.");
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
    if ([...progress.values()].some(batch => !batch)) throw new Error("The request ended early. Try again.");
  } catch (error) {
    failure = navigator.onLine ? error.message : "Connect to your TorrentSearch server and try again.";
  } finally {
    if (activeSearch === controller) {
      activeSearch = undefined;
      for (const [id, batch] of progress) if (!batch) progress.set(id, { error: "Request interrupted." });
      renderProgress();
      renderResults();
      if (failure && results.size) alertUser(failure);
      if (!results.size) {
        const completed = [...progress.values()].some(batch => !batch.error);
        element("empty-heading").textContent = completed && !failure ? "No torrents found" : "Providers unavailable";
        element("empty-caption").textContent = failure ?? (completed
          ? "Try different providers or choose another category."
          : "Open provider activity for details.");
      }
    }
  }
}

function saveBookmarks() {
  if (!save("bookmarks", [...bookmarks.values()])) alertUser("Browser storage is unavailable. Changes last until you close this page.");
}

function toggleBookmark(result) {
  if (bookmarks.has(result.id)) {
    bookmarks.delete(result.id);
    alertUser("Bookmark removed.");
  } else {
    bookmarks.set(result.id, { ...result, sourceName: result.sourceName ?? providerName(result.providerId) });
    alertUser("Bookmarked.");
  }
  saveBookmarks();
  if (currentView === "bookmarks") renderBookmarks();
  if (currentView === "details") renderDetails();
  if (actionsDialog.open) renderSheet();
}

async function copyLink(value, fallback, label) {
  try {
    await navigator.clipboard.writeText(value);
    alertUser(`${label} copied.`);
  } catch {
    let field = fallback.querySelector(".manual-copy");
    if (!field) {
      field = document.createElement("input");
      field.className = "manual-copy";
      field.readOnly = true;
      field.setAttribute("aria-label", `${label} to copy`);
      fallback.append(field);
    }
    field.value = value;
    field.select();
  }
}

function shareLink(value) {
  navigator.share({ url: value }).catch(error => {
    if (error.name !== "AbortError") alertUser("Sharing is unavailable in this browser.");
  });
}

async function resolveMagnet(result, button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/magnet/${encodeURIComponent(result.magnetToken)}`, { method: "POST" });
    const data = await response.json();
    if (!response.ok || !data.magnet?.startsWith("magnet:?")) throw new Error(data.error || "Magnet link unavailable.");
    result.magnet = data.magnet;
    if (bookmarks.has(result.id)) {
      bookmarks.set(result.id, { ...bookmarks.get(result.id), magnet: result.magnet });
      saveBookmarks();
    }
    if (activeTorrent?.id === result.id) {
      if (actionsDialog.open) renderSheet();
      if (currentView === "details") renderDetails();
    }
  } catch (error) {
    button.disabled = false;
    alertUser(error.message);
  }
}

function actionRow(glyph, title, subtitle, url, onClick) {
  const row = document.createElement("div");
  row.className = "action-row";
  const action = document.createElement(url ? "a" : "button");
  action.className = "action-main";
  if (url) {
    action.href = url;
    if (url.startsWith("http")) {
      action.target = "_blank";
      action.rel = "noopener noreferrer";
    }
  } else {
    action.type = "button";
  }
  if (onClick) action.addEventListener("click", () => onClick(action));
  const label = document.createElement("span");
  const heading = document.createElement("strong");
  const sub = document.createElement("small");
  heading.textContent = title;
  sub.textContent = subtitle;
  label.append(heading, sub);
  action.append(icon(glyph), label);
  row.append(action);
  return row;
}

function updateBookmarkButton(button, result) {
  const saved = bookmarks.has(result.id);
  const label = saved ? "Remove bookmark" : "Bookmark torrent";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.replaceChildren(icon(saved ? "bookmark-check" : "bookmark"));
}

function renderSheet() {
  const result = activeTorrent;
  element("sheet-torrent").replaceChildren(torrentSummary(result));
  updateBookmarkButton(element("sheet-bookmark"), result);
  const list = element("sheet-actions");
  list.replaceChildren();
  const magnet = result.magnet?.startsWith("magnet:?") ? result.magnet : null;
  if (magnet || result.magnetToken) {
    const row = actionRow("magnet", "Magnet link", magnet ? "Open in torrent client" : "Resolve magnet link",
      magnet, magnet ? null : button => resolveMagnet(result, button));
    if (magnet) {
      row.append(iconButton("Copy magnet link", "copy", () => copyLink(magnet, list, "Magnet link")));
      if (navigator.canShare?.({ url: magnet })) row.append(iconButton("Share magnet link", "share", () => shareLink(magnet)));
    }
    list.append(row);
  }
  const file = externalUrl(result.downloadUrl);
  if (file) list.append(actionRow("download", "Torrent file", "Download torrent file", file));
  const source = externalUrl(result.detailsUrl);
  const details = actionRow("link", "Details page", "View torrent details", null, () => {
    viewed.add(result.id);
    save("viewed", [...viewed].slice(-1000));
    actionsDialog.close();
    go("details");
  });
  if (source) {
    details.append(iconButton("Copy details link", "copy", () => copyLink(source, list, "Details link")));
    if (navigator.canShare?.({ url: source })) details.append(iconButton("Share details link", "share", () => shareLink(source)));
  }
  list.append(details);
}

function renderDetails() {
  const result = activeTorrent;
  element("details-title").textContent = result.name;
  const actions = element("details-actions");
  actions.replaceChildren();
  const bookmark = iconButton("Bookmark torrent", "bookmark", () => toggleBookmark(result));
  updateBookmarkButton(bookmark, result);
  actions.append(bookmark);
  const file = externalUrl(result.downloadUrl);
  const source = externalUrl(result.detailsUrl);
  if (file) {
    const download = materialButton("Torrent file", "outlined", "download");
    download.href = file;
    download.target = "_blank";
    actions.append(download);
  }
  if (result.magnet?.startsWith("magnet:?")) {
    const magnet = materialButton("Open magnet link", "filled", "magnet");
    magnet.href = result.magnet;
    actions.append(magnet);
  } else if (result.magnetToken) {
    const magnet = materialButton("Resolve magnet", "filled", "magnet");
    magnet.addEventListener("click", () => resolveMagnet(result, magnet));
    actions.append(magnet);
  }
  if (source) {
    const page = materialButton("Source page", "outlined", "arrow-outward");
    page.href = source;
    page.target = "_blank";
    actions.append(page);
  }
  const info = element("details-metadata");
  const list = document.createElement("dl");
  list.className = "metadata-list";
  const counts = document.createElement("dl");
  counts.className = "metadata-counts";
  for (const [label, value, glyph] of [
    ["File size", result.size, "storage"],
    ["Seeders", result.seeders == null ? null : number.format(result.seeders), "upload"],
    ["Peers", result.peers == null ? null : number.format(result.peers), "download"],
    ["Upload date", displayDate(result.uploaded), "calendar-month"],
    ["Category", categoryName(result.category), "category"],
    ["Provider", result.sourceName ?? providerName(result.providerId), "hub"],
  ]) {
    if (value == null) continue;
    const row = document.createElement("div");
    const key = document.createElement("dt");
    const val = document.createElement("dd");
    key.append(icon(glyph), label);
    val.textContent = value;
    row.append(key, val);
    (["File size", "Seeders", "Peers"].includes(label) ? counts : list).append(row);
  }
  info.replaceChildren(counts, list);
}

function toggleFilter(id) {
  const field = element(id);
  field.hidden = !field.hidden;
  if (field.hidden) {
    field.value = "";
    field.dispatchEvent(new Event("input"));
  } else {
    field.focus();
  }
}

safeMode.selected = preferences.safe !== false;
safeMode.addEventListener("change", () => {
  renderCategories();
  keepPreferences();
  updateProviderCount();
});
query.addEventListener("input", () => { element("clear-query").hidden = !query.value; });
element("clear-query").addEventListener("click", () => {
  query.value = "";
  element("clear-query").hidden = true;
  query.focus();
});
const searchForm = element("search-form");
searchForm.addEventListener("submit", event => { event.preventDefault(); startResults("search"); });
query.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing || event.defaultPrevented) return;
  event.preventDefault();
  if (!element("submit-search").disabled) searchForm.requestSubmit();
});
element("submit-browse").addEventListener("click", () => startResults("browse"));
browseCategory.addEventListener("change", () => {
  setCategory(browseCategory.value);
  startResults("browse");
});
browseMode.addEventListener("change", () => startResults("browse"));

for (const id of ["sort", "result-provider", "dead-torrents", "hide-viewed"]) {
  const filter = element(id);
  filter.addEventListener(filter.localName === "md-filter-chip" ? "click" : "change", () => {
    visibleLimit = pageSize;
    if (currentView === "bookmarks") renderBookmarks();
    else renderResults();
    keepPreferences();
  });
}
element("result-query").addEventListener("input", () => { visibleLimit = pageSize; renderResults(); });
element("bookmark-query").addEventListener("input", renderBookmarks);
element("provider-query").addEventListener("input", renderProviders);
providerCategory.addEventListener("change", renderProviders);
element("provider-protection").addEventListener("change", renderProviders);

element("show-more").addEventListener("click", () => { visibleLimit += pageSize; renderResults(); });
element("toggle-progress").addEventListener("click", () => {
  const panel = element("search-progress");
  panel.open = !panel.open;
  renderProgress();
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
element("filter-results").addEventListener("click", () => toggleFilter("result-query"));
element("filter-bookmarks").addEventListener("click", () => toggleFilter("bookmark-query"));
element("filter-providers").addEventListener("click", () => toggleFilter("provider-query"));
element("sheet-bookmark").addEventListener("click", () => toggleBookmark(activeTorrent));
element("open-sort").addEventListener("click", () => element("sort-dialog").show());
element("open-bookmark-sort").addEventListener("click", () => element("sort-dialog").show());
element("open-more").addEventListener("click", () => element("more-dialog").show());
element("clear-history").addEventListener("click", () => element("clear-history-dialog").show());
element("clear-history-dialog").addEventListener("close", event => {
  if (event.target.returnValue !== "clear") return;
  searchHistory.length = 0;
  save("history", searchHistory);
  renderHistory();
});
for (const [id, view] of Object.entries({
  "open-bookmarks": "bookmarks", "open-history": "history", "open-settings": "settings",
  "settings-providers": "providers", "home-providers": "providers",
  "more-providers": "providers", "more-settings": "settings",
})) {
  element(id).addEventListener("click", () => {
    if (element("more-dialog").open) element("more-dialog").close();
    go(view);
  });
}
element("back-button").addEventListener("click", () => {
  location.hash = returnViews.get(currentView) ?? "home";
  showView();
});
element("open-provider-site").addEventListener("click", event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const url = externalUrl(event.currentTarget.href);
  if (!url) return;
  const popup = window.open("about:blank", "_blank", "popup,width=560,height=720");
  if (!popup) return;
  popup.opener = null;
  popup.location.replace(url);
  event.preventDefault();
});
window.addEventListener("offline", updateConnectionStatus);
window.addEventListener("online", () => {
  updateConnectionStatus();
  if (!providers.length || providerListUnavailable) loadProviders();
});
window.addEventListener("hashchange", showView);

if ([...sort.children].some(option => option.value === preferences.sort)) sort.value = preferences.sort;
element("clear-query").hidden = true;
renderCategories();
showView();
updateConnectionStatus();
loadProviders();
