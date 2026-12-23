// Dock state, shared DOM refs, prompt cache, derived view selectors.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { LIB_TYPES, PANEL_HEIGHT, PROMPT_SCAN_MAX } from "./constants.js";
import { clampCols, clampPanelHeight, isModelAsset, mediaKind, normalizeMode } from "./utils.js";

export const state = {
  open: localStorage.getItem("assetdock.open") === "1",
  filter: localStorage.getItem("assetdock.filter") || "all", // all | image | video
  cols: clampCols(parseInt(localStorage.getItem("assetdock.cols") || "8", 10)),
  fit: localStorage.getItem("assetdock.fit") === "1", // fit frames to cell (no crop)
  panelHeight: clampPanelHeight(
    parseInt(localStorage.getItem("assetdock.height") || String(PANEL_HEIGHT), 10)
  ),
  collapsed: localStorage.getItem("assetdock.collapsed") === "1", // minimized to header
  mode: normalizeMode(localStorage.getItem("assetdock.mode")),
  libType: Object.hasOwn(LIB_TYPES, localStorage.getItem("assetdock.libType"))
    ? localStorage.getItem("assetdock.libType")
    : "loras",
  favOnly: localStorage.getItem("assetdock.fav") === "1",
  query: "", // search text (not persisted)
  assets: [],
  seenIds: new Set(),
  selectedId: null,
  multiSel: new Set(), // batch selection (ctrl/shift-click)
  afterCursor: null,
  hasMore: true,
  total: 0,
  queryGen: 0, // bumped on mode/filter change to discard in-flight responses
  loadedOnce: false,
  inflight: false,
  lastFetch: 0,
  lastBusy: false,
};

export const dom = {
  panelEl: null,
  tabEl: null,
  cardsEl: null,
  countEl: null,
  colsEl: null,
  fitEl: null,
  chipsEl: null,
  tabsEl: null,
  searchEl: null,
  searchStatusEl: null,
  cardsById: {},
  collapseBtnEl: null,
  sentinelEl: null,
};

// Query match per asset kind: images match their prompt content (client-side
// PNG-chunk search), models match by file name. In Media view the list is
// media-only, so this reduces to the prompt search; in All view both apply.
export function queryMatches(asset, q) {
  if (isModelAsset(asset)) {
    const hay = [asset.name, asset.display_name, asset.loader_path]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }
  return (promptCache.get(asset.id) || "").toLowerCase().includes(q);
}

export function visibleAssets() {
  if (state.mode === "models") return state.assets; // already server-filtered
  let list = state.assets;
  if (state.query) {
    const q = state.query.toLowerCase();
    list = list.filter((a) => queryMatches(a, q));
  }
  if (state.filter === "all") return list;
  return list.filter((a) => mediaKind(a) === state.filter);
}

// Per-asset mirror of visibleAssets(). The incremental card-append path
// (data.js addAssets) must skip assets the current view would filter out —
// paging fetches whatever the server returns, and the kind/search filters are
// client-side, so without this check a Videos/Images filter or an active
// search shows cards that don't match it (and the lightbox then navigates a
// list the open asset isn't in, stranding the arrow keys).
export function matchesView(asset) {
  if (state.mode === "models") return true;
  if (state.query && !queryMatches(asset, state.query.toLowerCase())) return false;
  if (state.filter === "all") return true;
  return mediaKind(asset) === state.filter;
}

// Models view: the official API filters names server-side via name_contains
// (see buildListUrl). Media and All views: prompt content search — the assets
// API doesn't index prompt text, so we parse the PNG tEXt chunks ourselves.
// Only the newest PROMPT_SCAN_MAX images are scanned; parsed blobs are cached
// in memory for the session. In All view models match by name instead
// (queryMatches). Everything stays client-side.
export const promptCache = new Map(); // asset id -> searchable blob ("" = no metadata)

export function promptCandidates() {
  return state.assets
    .filter((a) => mediaKind(a) === "image")
    .slice(0, PROMPT_SCAN_MAX);
}
