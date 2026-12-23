// Assets API access: list queries, paging, incremental merge, error state.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { appendCard, renderCards, updateCount } from "./cards.js";
import { CARD_H_TOTAL, FETCH_DEBOUNCE_MS, LIB_TYPES, MONO, PAGE_SIZE } from "./constants.js";
import { startPromptScan } from "./search.js";
import { dom, matchesView, state } from "./state.js";
import { api } from "../../../scripts/api.js";

// Query builder for the current view: media = newest-first with temp previews
// and model files excluded; models = name-sorted model files filtered by type
// tag; all = newest-first with temp previews excluded, everything else kept.
// The "favorite" tag (when ★ is on) is applied server-side in every view.
export function buildListUrl(afterCursor, limit = PAGE_SIZE) {
  const isModels = state.mode === "models";
  let url =
    "/api/assets?limit=" + limit +
    "&sort=" + (isModels ? "name" : "created_at") +
    "&order=" + (isModels ? "asc" : "desc");
  // Every model file carries the umbrella "models" tag (no model_type:* asset
  // lacks it), so excluding it separates models from media server-side;
  // "temp" keeps preview frames out.
  if (!isModels) url += "&tags_none=" + (state.mode === "media" ? "models,temp" : "temp");
  const tags = [];
  if (isModels) tags.push(LIB_TYPES[state.libType].tag);
  if (state.favOnly) tags.push("favorite");
  if (tags.length) url += "&tags_all=" + encodeURIComponent(tags.join(","));
  if (isModels && state.query) {
    url += "&name_contains=" + encodeURIComponent(state.query);
  }
  if (afterCursor) url += "&after=" + encodeURIComponent(afterCursor);
  return url;
}

export function isResult(a) {
  return !(a.tags || []).includes("temp");
}

export async function fetchJson(url) {
  const res = await api.fetchApi(url);
  if (!res.ok) {
    let code = "";
    try {
      const body = await res.json();
      code = (body && body.error && body.error.code) || "";
    } catch {
      /* non-JSON error body: fall back to the status line */
    }
    renderError(res.status, code);
    return null;
  }
  return res.json();
}

// Next page of the keyset cursor chain; appends cards incrementally.
export async function loadMore() {
  if (state.inflight || !state.hasMore) return;
  state.inflight = true;
  const gen = state.queryGen;
  showSentinel();
  try {
    const data = await fetchJson(buildListUrl(state.afterCursor));
    if (!data || gen !== state.queryGen) return; // mode/filter changed mid-flight
    state.total = typeof data.total === "number" ? data.total : state.total;
    state.hasMore = !!data.has_more;
    state.afterCursor = data.next_cursor || null;
    addAssets((data.assets || []).filter(isResult), { prepend: false });
  } catch {
    renderError(0);
  } finally {
    hideSentinel();
    state.inflight = false;
    state.loadedOnce = true;
    // If the page didn't fill the viewport, pull the next one (bounded: each
    // page adds far more height than the viewport can show).
    if (
      state.open && state.hasMore && !state.inflight &&
      dom.cardsEl && dom.cardsEl.scrollHeight <= dom.cardsEl.clientHeight + 4
    ) {
      loadMore();
    }
  }
}

// Re-fetch page 1 and prepend anything unseen (new generations), keeping the
// user's scroll position stable. Leaves the older cursor chain untouched.
export async function refreshTop(force = false) {
  const now = Date.now();
  if (!force && now - state.lastFetch < FETCH_DEBOUNCE_MS) return;
  if (state.inflight) return;
  if (!state.loadedOnce) return loadMore();
  state.inflight = true;
  const gen = state.queryGen;
  try {
    const data = await fetchJson(buildListUrl(null));
    if (!data || gen !== state.queryGen) return;
    state.total = typeof data.total === "number" ? data.total : state.total;
    const prevTop = dom.cardsEl ? dom.cardsEl.scrollTop : 0;
    const added = addAssets((data.assets || []).filter(isResult), { prepend: true });
    if (added > 0 && prevTop > 4 && dom.cardsEl) {
      dom.cardsEl.scrollTop = prevTop + Math.ceil(added / state.cols) * CARD_H_TOTAL;
    }
    state.lastFetch = Date.now();
  } catch {
    renderError(0);
  } finally {
    state.inflight = false;
  }
}

// Wipe the loaded window and refetch from page 1 (mode/type/favorite changes).
// Bumping queryGen makes any in-flight response for the old query harmless.
export function resetAndLoad() {
  state.queryGen++;
  state.assets = [];
  state.seenIds = new Set();
  state.selectedId = null;
  state.multiSel.clear();
  state.afterCursor = null;
  state.hasMore = true;
  state.total = 0;
  renderCards();
  loadMore();
}

export function addAssets(items, { prepend }) {
  const fresh = items.filter((a) => !state.seenIds.has(a.id));
  if (!fresh.length) {
    updateCount();
    return 0;
  }
  for (const a of fresh) state.seenIds.add(a.id);
  state.assets = prepend ? fresh.concat(state.assets) : state.assets.concat(fresh);
  if (prepend) {
    renderCards(); // rare path: new arrivals at the top, full rebuild
  } else if (dom.cardsEl) {
    const emptyMsg = dom.cardsEl.querySelector("[data-empty-msg]");
    if (emptyMsg) emptyMsg.remove();
    // Hot path: incremental — but only cards the current view shows. The kind
    // and search filters are client-side, so a page can contain assets the
    // view would exclude; appending those would show invalid media for the
    // filter (and break lightbox navigation for them).
    for (const asset of fresh) {
      if (matchesView(asset)) appendCard(asset);
    }
  }
  updateCount();
  if (state.mode !== "models" && state.query) startPromptScan();
  return fresh.length;
}

export function renderError(status, code) {
  if (!dom.cardsEl) return;
  hideSentinel();
  dom.cardsEl.innerHTML = "";
  dom.cardsById = {};
  const msg = document.createElement("div");
  msg.style.cssText =
    "padding:24px;color:#a1a1aa;font-size:13px;font-family:" + MONO + ";grid-column:1/-1;";
  // 503 SERVICE_DISABLED is the assets feature gate: say exactly what to do,
  // since the dock cannot enable it itself (core startup owns that decision).
  msg.textContent =
    status === 503 && (!code || code === "SERVICE_DISABLED")
      ? "Assets system is disabled — the dock needs it. Relaunch ComfyUI with " +
        "--enable-assets (without --disable-assets), then refresh this page."
      : status === 404 || status === 403
        ? "Assets API unavailable — start ComfyUI with --enable-assets to use the dock."
        : `Could not load assets (HTTP ${status || "network"}). Retry with ↻.`;
  dom.cardsEl.appendChild(msg);
}

export function showSentinel() {
  if (dom.sentinelEl || !dom.cardsEl) return;
  dom.sentinelEl = document.createElement("div");
  dom.sentinelEl.textContent = "Loading more…";
  dom.sentinelEl.style.cssText =
    "grid-column:1/-1;padding:6px;color:#71717a;font-size:11px;text-align:center;font-family:" +
    MONO + ";";
  dom.cardsEl.appendChild(dom.sentinelEl);
}

export function hideSentinel() {
  if (dom.sentinelEl) {
    dom.sentinelEl.remove();
    dom.sentinelEl = null;
  }
}
