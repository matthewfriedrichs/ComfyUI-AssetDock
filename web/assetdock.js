import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// ---------------------------------------------------------------------------
// Asset Dock: a bottom-docked gallery of generated media (images, videos).
// Data comes from the official assets API (GET /api/assets, --enable-assets);
// thumbnails reuse each asset's preview_url, so nothing is re-implemented.
//
// Layout: a wrapping grid — the user picks how many cards fit per row and the
// grid scrolls vertically, paging in more assets with the API's keyset cursor
// (infinite scroll). New generations are prepended on queue drain without
// disturbing the scroll position. The header's Fit toggle letterboxes frames
// into the cell (contain) instead of cropping them (cover).
//
// Two modes: Media (generated images/videos) and Library (model files —
// LoRAs, checkpoints, VAEs, ControlNets — already indexed in the assets DB).
// Any asset can be starred; favorites are stored server-side as the "favorite"
// tag via POST/DELETE /api/assets/{id}/tags, so they also show in the
// official Assets panel.
//
// Keyboard (dock open, lightbox closed): left/right move one card, up/down one
// row, PageUp/PageDown jump a viewport page, Home/End jump to the ends, Enter
// opens the lightbox. In the lightbox, left/right step through the list.
//
// Pure overlay DOM: the LiteGraph canvas is never resized or reparented.
// ---------------------------------------------------------------------------

const DOCK_Z = 9500; // above canvas widgets, below ComfyUI modal layers
const PANEL_HEIGHT = 262;
const FETCH_DEBOUNCE_MS = 4000;
const PAGE_SIZE = 100; // assets per API page (server max is 500)
const CARD_H = 150; // thumbnail height
const CAPTION_H = 24; // caption strip under each thumbnail
const CARD_BORDER = 2; // 1px border top + bottom
const CARD_H_TOTAL = CARD_H + CAPTION_H + CARD_BORDER;
const GAP = 8; // grid gap, matches cardsEl gap
const SCROLL_MARGIN = 320; // px from the bottom that triggers the next page
const COLS_MIN = 2;
const COLS_MAX = 24;
const SEL_OUTLINE = "2px solid #818cf8";

const LIB_TYPES = {
  all: { tag: "models", label: "All models" },
  loras: { tag: "model_type:loras", label: "LoRAs" },
  checkpoints: { tag: "model_type:checkpoints", label: "Checkpoints" },
  vae: { tag: "model_type:vae", label: "VAE" },
  controlnet: { tag: "model_type:controlnet", label: "ControlNet" },
};

const state = {
  open: localStorage.getItem("assetdock.open") === "1",
  filter: localStorage.getItem("assetdock.filter") || "all", // all | image | video
  cols: clampCols(parseInt(localStorage.getItem("assetdock.cols") || "8", 10)),
  fit: localStorage.getItem("assetdock.fit") === "1", // fit frames to cell (no crop)
  mode: localStorage.getItem("assetdock.mode") === "library" ? "library" : "media",
  libType: Object.hasOwn(LIB_TYPES, localStorage.getItem("assetdock.libType"))
    ? localStorage.getItem("assetdock.libType")
    : "loras",
  favOnly: localStorage.getItem("assetdock.fav") === "1",
  assets: [],
  seenIds: new Set(),
  selectedId: null,
  afterCursor: null,
  hasMore: true,
  total: 0,
  queryGen: 0, // bumped on mode/filter change to discard in-flight responses
  loadedOnce: false,
  inflight: false,
  lastFetch: 0,
  lastBusy: false,
};

function clampCols(n) {
  if (isNaN(n)) return 8;
  return Math.min(COLS_MAX, Math.max(COLS_MIN, n));
}

let panelEl = null;
let tabEl = null;
let lightboxEl = null;
let lightboxAssetId = null;
let cardsEl = null;
let headerEl = null;
let countEl = null;
let colsEl = null;
let fitEl = null;
let chipsEl = null;
let tabsEl = null;
let cardsById = {};
let sentinelEl = null;

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

function mediaKind(asset) {
  const mime = (asset.mime_type || "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  return "other";
}

function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString();
}

// --- data -------------------------------------------------------------------

// Query builder for the current mode: media = newest-first with temp previews
// excluded; library = name-sorted model files filtered by type tag. The
// "favorite" tag (when ★ is on) is applied server-side in both modes.
function buildListUrl(afterCursor) {
  const isLib = state.mode === "library";
  let url =
    "/api/assets?limit=" + PAGE_SIZE +
    "&sort=" + (isLib ? "name" : "created_at") +
    "&order=" + (isLib ? "asc" : "desc");
  if (!isLib) url += "&tags_none=temp";
  const tags = [];
  if (isLib) tags.push(LIB_TYPES[state.libType].tag);
  if (state.favOnly) tags.push("favorite");
  if (tags.length) url += "&tags_all=" + encodeURIComponent(tags.join(","));
  if (afterCursor) url += "&after=" + encodeURIComponent(afterCursor);
  return url;
}

function isResult(a) {
  return !(a.tags || []).includes("temp");
}

async function fetchJson(url) {
  const res = await api.fetchApi(url);
  if (!res.ok) {
    renderError(res.status);
    return null;
  }
  return res.json();
}

// Next page of the keyset cursor chain; appends cards incrementally.
async function loadMore() {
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
      cardsEl && cardsEl.scrollHeight <= cardsEl.clientHeight + 4
    ) {
      loadMore();
    }
  }
}

// Re-fetch page 1 and prepend anything unseen (new generations), keeping the
// user's scroll position stable. Leaves the older cursor chain untouched.
async function refreshTop(force = false) {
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
    const prevTop = cardsEl ? cardsEl.scrollTop : 0;
    const added = addAssets((data.assets || []).filter(isResult), { prepend: true });
    if (added > 0 && prevTop > 4 && cardsEl) {
      cardsEl.scrollTop = prevTop + Math.ceil(added / state.cols) * CARD_H_TOTAL;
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
function resetAndLoad() {
  state.queryGen++;
  state.assets = [];
  state.seenIds = new Set();
  state.selectedId = null;
  state.afterCursor = null;
  state.hasMore = true;
  state.total = 0;
  renderCards();
  loadMore();
}

function addAssets(items, { prepend }) {
  const fresh = items.filter((a) => !state.seenIds.has(a.id));
  if (!fresh.length) {
    updateCount();
    return 0;
  }
  for (const a of fresh) state.seenIds.add(a.id);
  state.assets = prepend ? fresh.concat(state.assets) : state.assets.concat(fresh);
  if (prepend) {
    renderCards(); // rare path: new arrivals at the top, full rebuild
  } else if (cardsEl) {
    const emptyMsg = cardsEl.querySelector("[data-empty-msg]");
    if (emptyMsg) emptyMsg.remove();
    for (const asset of fresh) appendCard(asset); // hot path: incremental
  }
  updateCount();
  return fresh.length;
}

function renderError(status) {
  if (!cardsEl) return;
  hideSentinel();
  cardsEl.innerHTML = "";
  cardsById = {};
  const msg = document.createElement("div");
  msg.style.cssText =
    "padding:24px;color:#a1a1aa;font-size:13px;font-family:" + MONO + ";grid-column:1/-1;";
  msg.textContent =
    status === 404 || status === 403
      ? "Assets API unavailable — start ComfyUI with --enable-assets to use the dock."
      : `Could not load assets (HTTP ${status || "network"}). Retry with ↻.`;
  cardsEl.appendChild(msg);
}

function showSentinel() {
  if (sentinelEl || !cardsEl) return;
  sentinelEl = document.createElement("div");
  sentinelEl.textContent = "Loading more…";
  sentinelEl.style.cssText =
    "grid-column:1/-1;padding:6px;color:#71717a;font-size:11px;text-align:center;font-family:" +
    MONO + ";";
  cardsEl.appendChild(sentinelEl);
}

function hideSentinel() {
  if (sentinelEl) {
    sentinelEl.remove();
    sentinelEl = null;
  }
}

// --- cards ------------------------------------------------------------------

function visibleAssets() {
  if (state.mode !== "media") return state.assets; // already server-filtered
  if (state.filter === "all") return state.assets;
  return state.assets.filter((a) => mediaKind(a) === state.filter);
}

function updateCount(list) {
  const n = list ? list.length : visibleAssets().length;
  if (countEl) {
    countEl.textContent = state.total ? `${n}/${state.total}` : String(n);
    countEl.title = `${n} shown · ${state.total} total`;
  }
  if (tabEl) tabEl.title = `${n} asset(s)`;
}

function showEmpty() {
  if (!cardsEl) return;
  const empty = document.createElement("div");
  empty.dataset.emptyMsg = "1";
  empty.style.cssText = "padding:24px;color:#71717a;font-size:13px;grid-column:1/-1;";
  if (state.favOnly && !state.assets.length) {
    empty.textContent = "No favorites yet — star something with ☆ (or press f).";
  } else if (state.mode === "library") {
    empty.textContent = `No ${LIB_TYPES[state.libType].label.toLowerCase()} found.`;
  } else {
    empty.textContent = state.assets.length
      ? "No assets match this filter yet."
      : "No assets yet — run a workflow, or start ComfyUI with --enable-assets.";
  }
  cardsEl.appendChild(empty);
}

function renderCards() {
  if (!cardsEl) return;
  hideSentinel();
  cardsEl.innerHTML = "";
  cardsById = {};
  const list = visibleAssets();
  updateCount(list);
  if (!list.length) {
    showEmpty();
    return;
  }
  for (const asset of list) appendCard(asset);
  applySelection();
}

function appendCard(asset) {
  const card = buildCard(asset);
  cardsById[asset.id] = card;
  if (sentinelEl) cardsEl.insertBefore(card, sentinelEl);
  else cardsEl.appendChild(card);
}

function buildCard(asset) {
  const kind = mediaKind(asset);
  const model = isModelAsset(asset);
  const card = document.createElement("div");
  card.style.cssText =
    `height:${CARD_H_TOTAL}px;box-sizing:border-box;cursor:pointer;` +
    "border:1px solid #3f3f46;border-radius:6px;overflow:hidden;background:#101012;" +
    "position:relative;display:flex;flex-direction:column;min-width:0;";
  card.title =
    `${asset.display_name || asset.name}\n${fmtTime(asset.created_at)}\n${fmtSize(asset.size)}`;
  card.onclick = () => {
    selectAsset(asset.id, false);
    if (!model) openLightbox(asset);
  };

  const star = document.createElement("button");
  star.dataset.star = "1";
  const favNow = (asset.tags || []).includes("favorite");
  star.textContent = favNow ? "★" : "☆";
  star.title = favNow ? "Remove from favorites (f)" : "Add to favorites (f)";
  star.style.cssText =
    "position:absolute;top:4px;left:4px;z-index:2;border:none;background:rgba(0,0,0,.55);" +
    "color:" + (favNow ? "#fbbf24" : "#a1a1aa") + ";border-radius:4px;padding:1px 6px;" +
    "font-size:13px;line-height:1.4;cursor:pointer;";
  star.onclick = (e) => {
    e.stopPropagation();
    toggleFavorite(asset);
  };

  const thumb = document.createElement("div");
  thumb.style.cssText = `flex:0 0 ${CARD_H}px;position:relative;background:#000;overflow:hidden;`;

  if (model) {
    // Model files have no thumbnail: glyph + type badge instead.
    const glyph = document.createElement("div");
    glyph.textContent = "◈";
    glyph.style.cssText =
      "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" +
      "font-size:40px;color:#3f3f46;";
    const badge = document.createElement("div");
    badge.textContent = modelBadge(asset);
    badge.style.cssText =
      "position:absolute;top:6px;right:6px;background:rgba(0,0,0,.65);color:#a1a1aa;" +
      "border-radius:4px;padding:1px 6px;font-size:10px;pointer-events:none;";
    thumb.append(glyph, badge);
  } else {
    let media;
    if (kind === "video") {
      media = document.createElement("video");
      media.src = asset.preview_url;
      media.muted = true;
      media.preload = "metadata";
      thumb.appendChild(media);
      const badge = document.createElement("div");
      badge.textContent = "▶";
      badge.style.cssText =
        "position:absolute;top:6px;right:6px;background:rgba(0,0,0,.65);color:#fff;" +
        "border-radius:4px;padding:1px 6px;font-size:11px;pointer-events:none;";
      thumb.appendChild(badge);
    } else {
      media = document.createElement("img");
      media.src = asset.preview_url;
      media.loading = "lazy";
      thumb.appendChild(media);
    }
    media.className = "assetdock-media";
    media.style.cssText = "width:100%;height:100%;display:block;";
    media.onerror = () => {
      media.remove();
      const ph = document.createElement("div");
      ph.style.cssText =
        "width:100%;height:100%;display:flex;align-items:center;justify-content:center;" +
        "color:#71717a;font-size:11px;padding:4px;text-align:center;overflow:hidden;";
      ph.textContent = asset.name || "?";
      thumb.appendChild(ph);
    };
  }

  const cap = document.createElement("div");
  cap.style.cssText =
    `flex:1;min-height:0;line-height:${CAPTION_H}px;padding:0 6px;box-sizing:border-box;` +
    "font-family:" + MONO + ";font-size:10px;color:#a1a1aa;" +
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
  cap.textContent = asset.display_name || asset.name;

  card.append(star, thumb, cap);
  return card;
}

function isModelAsset(asset) {
  return (asset.tags || []).some((t) => t.startsWith("model_type:"));
}

function modelBadge(asset) {
  for (const t of asset.tags || []) {
    if (t === "model_type:loras") return "LoRA";
    if (t === "model_type:checkpoints") return "CKPT";
    if (t === "model_type:vae") return "VAE";
    if (t === "model_type:controlnet") return "ControlNet";
    if (t === "model_type:diffusion_models") return "Diffusion";
    if (t === "model_type:embeddings") return "Embedding";
  }
  return "Model";
}

// Favorites are the official "favorite" tag, written server-side so they also
// appear in the official Assets panel. Optimistic UI, reverted on failure.
async function toggleFavorite(asset) {
  const tags = asset.tags || (asset.tags = []);
  const had = tags.includes("favorite");
  const apply = (on) => {
    const i = tags.indexOf("favorite");
    if (on && i < 0) tags.push("favorite");
    if (!on && i >= 0) tags.splice(i, 1);
  };
  apply(!had);
  updateStarUI(asset);
  try {
    const res = await api.fetchApi(`/api/assets/${asset.id}/tags`, {
      method: had ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags: ["favorite"] }),
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
  } catch {
    apply(had);
    updateStarUI(asset);
  }
}

function updateStarUI(asset) {
  const isFav = (asset.tags || []).includes("favorite");
  const label = isFav ? "Remove from favorites (f)" : "Add to favorites (f)";
  const card = cardsById[asset.id];
  if (card) {
    const star = card.querySelector("[data-star]");
    if (star) {
      star.textContent = isFav ? "★" : "☆";
      star.style.color = isFav ? "#fbbf24" : "#a1a1aa";
      star.title = label;
    }
  }
  if (lightboxEl && lightboxAssetId === asset.id) {
    const lbStar = lightboxEl.querySelector("[data-lbstar]");
    if (lbStar) {
      lbStar.textContent = isFav ? "★" : "☆";
      lbStar.style.color = isFav ? "#fbbf24" : "#a1a1aa";
      lbStar.title = label;
    }
  }
}

// --- selection & keyboard ----------------------------------------------------

function applySelection() {
  for (const id in cardsById) {
    cardsById[id].style.outline = id === state.selectedId ? SEL_OUTLINE : "";
  }
}

function selectAsset(id, scroll) {
  state.selectedId = id;
  applySelection();
  if (scroll && cardsById[id]) cardsById[id].scrollIntoView({ block: "nearest" });
}

function moveSelection(delta) {
  const list = visibleAssets();
  if (!list.length) return;
  let idx = list.findIndex((a) => a.id === state.selectedId);
  if (idx < 0) idx = delta > 0 ? -1 : 0; // start from the edge you're moving toward
  idx = Math.min(list.length - 1, Math.max(0, idx + delta));
  selectAsset(list[idx].id, true);
}

function selectIndex(idx) {
  const list = visibleAssets();
  if (!list.length) return;
  idx = Math.min(list.length - 1, Math.max(0, idx));
  selectAsset(list[idx].id, true);
}

function pageStep() {
  const vh = cardsEl ? cardsEl.clientHeight : CARD_H_TOTAL * 2;
  return state.cols * Math.max(1, Math.floor(vh / CARD_H_TOTAL));
}

function onKeyDown(e) {
  if (lightboxEl) return; // the lightbox has its own key handler
  if (!state.open) return;
  const t = e.target;
  if (
    t &&
    (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" ||
      t.tagName === "CANVAS" || t.isContentEditable)
  ) {
    return; // typing, or the graph canvas (arrows pan the canvas there)
  }
  let handled = true;
  switch (e.key) {
    case "ArrowRight": moveSelection(1); break;
    case "ArrowLeft": moveSelection(-1); break;
    case "ArrowDown": moveSelection(state.cols); break;
    case "ArrowUp": moveSelection(-state.cols); break;
    case "PageDown": moveSelection(pageStep()); break;
    case "PageUp": moveSelection(-pageStep()); break;
    case "Home": selectIndex(0); break;
    case "End": selectIndex(visibleAssets().length - 1); break;
    case "Enter": {
      const sel = visibleAssets().find((a) => a.id === state.selectedId);
      if (sel) openLightbox(sel);
      break;
    }
    case "f": {
      const sel = visibleAssets().find((a) => a.id === state.selectedId);
      if (sel) toggleFavorite(sel);
      break;
    }
    default: handled = false;
  }
  if (handled) e.preventDefault();
}

function setCols(n) {
  state.cols = clampCols(n);
  localStorage.setItem("assetdock.cols", String(state.cols));
  if (cardsEl) {
    cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  }
  if (colsEl) colsEl.textContent = String(state.cols);
}

function setFit(on) {
  state.fit = !!on;
  localStorage.setItem("assetdock.fit", state.fit ? "1" : "0");
  if (cardsEl) cardsEl.classList.toggle("assetdock-fit", state.fit);
  if (fitEl) {
    fitEl.style.background = state.fit ? "#312e81" : "transparent";
    fitEl.style.color = state.fit ? "#f4f4f5" : "#a1a1aa";
  }
}

function setFilter(next) {
  state.filter = next;
  localStorage.setItem("assetdock.filter", next);
  renderChips();
  renderCards();
}

function setMode(next) {
  if (state.mode === next) return;
  state.mode = next;
  localStorage.setItem("assetdock.mode", next);
  renderTabs();
  renderChips();
  resetAndLoad();
}

function setLibType(next) {
  if (!Object.hasOwn(LIB_TYPES, next) || state.libType === next) return;
  state.libType = next;
  localStorage.setItem("assetdock.libType", next);
  renderChips();
  resetAndLoad();
}

function setFavOnly(on) {
  on = !!on;
  if (state.favOnly === on) return;
  state.favOnly = on;
  localStorage.setItem("assetdock.fav", on ? "1" : "0");
  renderChips();
  resetAndLoad();
}

function renderTabs() {
  if (!tabsEl) return;
  tabsEl.innerHTML = "";
  const tabBtn = (label, active, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;" +
      "background:" + (active ? "#312e81" : "transparent") + ";color:" + (active ? "#f4f4f5" : "#d4d4d8") + ";" +
      "font-size:11px;font-weight:600;padding:2px 10px;cursor:pointer;";
    b.onclick = fn;
    tabsEl.appendChild(b);
  };
  tabBtn("Media", state.mode === "media", () => setMode("media"));
  tabBtn("Library", state.mode === "library", () => setMode("library"));
}

function renderChips() {
  if (!chipsEl) return;
  chipsEl.innerHTML = "";
  const chip = (label, active, title, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (title) b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:" + (active ? "#312e81" : "transparent") +
      ";color:" + (active ? "#f4f4f5" : "#a1a1aa") + ";font-size:11px;padding:2px 8px;cursor:pointer;";
    b.onclick = fn;
    chipsEl.appendChild(b);
  };
  if (state.mode === "media") {
    for (const [id, label] of [["all", "All"], ["image", "Images"], ["video", "Videos"]]) {
      chip(label, state.filter === id, null, () => setFilter(id));
    }
  } else {
    for (const id of Object.keys(LIB_TYPES)) {
      chip(LIB_TYPES[id].label, state.libType === id, null, () => setLibType(id));
    }
  }
  chip("★ Starred", state.favOnly, "Only favorites (server-side)", () => setFavOnly(!state.favOnly));
}

// --- chrome -----------------------------------------------------------------

function buildHeader() {
  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid #27272a;";

  const title = document.createElement("span");
  title.textContent = "Asset Dock";
  title.style.cssText = "font-size:12px;font-weight:600;color:#e4e4e7;letter-spacing:.02em;";

  countEl = document.createElement("span");
  countEl.style.cssText = "font-size:11px;color:#71717a;font-family:" + MONO + ";";

  tabsEl = document.createElement("div");
  tabsEl.style.cssText = "display:flex;gap:4px;margin-left:4px;";

  chipsEl = document.createElement("div");
  chipsEl.style.cssText = "display:flex;gap:4px;margin-left:8px;";

  // Cards-per-row stepper: how many columns the wrapping grid uses.
  const colsWrap = document.createElement("div");
  colsWrap.style.cssText = "display:flex;align-items:center;gap:4px;margin-left:8px;";
  colsWrap.title = "Cards per row — keyboard: arrows, PageUp/PageDown, Home/End, Enter";
  const colsLabel = document.createElement("span");
  colsLabel.textContent = "Cols";
  colsLabel.style.cssText = "font-size:11px;color:#71717a;";
  const stepBtn = (txt, title, fn) => {
    const b = document.createElement("button");
    b.textContent = txt;
    b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
      "font-size:12px;padding:1px 8px;cursor:pointer;";
    b.onclick = fn;
    return b;
  };
  colsEl = document.createElement("span");
  colsEl.textContent = String(state.cols);
  colsEl.style.cssText =
    "font-size:11px;color:#e4e4e7;font-family:" + MONO + ";min-width:18px;text-align:center;";
  colsWrap.append(
    colsLabel,
    stepBtn("−", "Fewer columns", () => setCols(state.cols - 1)),
    colsEl,
    stepBtn("+", "More columns", () => setCols(state.cols + 1))
  );

  // Fit toggle: letterbox frames into the available space instead of cropping.
  fitEl = document.createElement("button");
  fitEl.textContent = "Fit";
  fitEl.title = "Fit image/video frames to the available space (no cropping)";
  fitEl.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 8px;cursor:pointer;margin-left:4px;";
  fitEl.onclick = () => setFit(!state.fit);

  const spacer = document.createElement("div");
  spacer.style.flex = "1";

  const refresh = document.createElement("button");
  refresh.textContent = "↻";
  refresh.title = "Refresh";
  refresh.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:13px;padding:2px 10px;cursor:pointer;";
  refresh.onclick = () => refreshTop(true);

  const close = document.createElement("button");
  close.textContent = "▾";
  close.title = "Collapse dock";
  close.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  close.onclick = () => setOpen(false);

  head.append(title, countEl, tabsEl, chipsEl, colsWrap, fitEl, spacer, refresh, close);
  renderTabs();
  renderChips();
  return head;
}

function buildUI() {
  // Collapsed tab
  tabEl = document.createElement("button");
  tabEl.textContent = "▤ Asset Dock";
  tabEl.style.cssText =
    "position:fixed;left:12px;bottom:12px;z-index:" + DOCK_Z + ";" +
    "background:#18181b;color:#d4d4d8;border:1px solid #3f3f46;border-radius:6px;" +
    "padding:6px 12px;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4);";
  tabEl.onclick = () => setOpen(true);
  document.body.appendChild(tabEl);

  // Expanded panel
  panelEl = document.createElement("div");
  panelEl.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;z-index:" + DOCK_Z + ";" +
    `height:${PANEL_HEIGHT}px;background:#18181b;border-top:1px solid #3f3f46;` +
    "display:flex;flex-direction:column;box-shadow:0 -6px 24px rgba(0,0,0,.45);";
  headerEl = buildHeader();
  cardsEl = document.createElement("div");
  cardsEl.style.cssText =
    `flex:1;display:grid;gap:${GAP}px;padding:8px 10px;` +
    `grid-auto-rows:${CARD_H_TOTAL}px;align-content:start;` +
    "overflow-y:auto;overflow-x:hidden;";
  cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  cardsEl.addEventListener("scroll", onDockScroll);
  panelEl.append(headerEl, cardsEl);
  document.body.appendChild(panelEl);

  // Thumbnail fit mode is a class on the grid: cover (crop to fill, default)
  // or contain (letterbox the whole frame). One stylesheet, zero rebuilds.
  const style = document.createElement("style");
  style.textContent =
    ".assetdock-media{object-fit:cover}" +
    ".assetdock-fit .assetdock-media{object-fit:contain}";
  document.head.appendChild(style);

  setFilter(state.filter); // sync chip styling without clobbering state
  setFit(state.fit);
  applyOpen();
}

function onDockScroll() {
  if (!cardsEl) return;
  if (
    cardsEl.scrollTop + cardsEl.clientHeight >=
    cardsEl.scrollHeight - SCROLL_MARGIN
  ) {
    loadMore();
  }
}

function applyOpen() {
  const show = state.open;
  panelEl.style.display = show ? "flex" : "none";
  tabEl.style.display = show ? "none" : "block";
  localStorage.setItem("assetdock.open", show ? "1" : "0");
  if (show) {
    if (state.loadedOnce) refreshTop();
    else loadMore();
  }
}

function setOpen(open) {
  state.open = open;
  applyOpen();
}

// --- lightbox ---------------------------------------------------------------

function closeLightbox() {
  if (!lightboxEl) return;
  const video = lightboxEl.querySelector("video");
  if (video) video.pause();
  lightboxEl.remove();
  lightboxEl = null;
  lightboxAssetId = null;
  document.removeEventListener("keydown", onLightboxKey);
}

function onLightboxKey(e) {
  if (e.key === "Escape") {
    closeLightbox();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    lightboxNavigate(1);
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    lightboxNavigate(-1);
  }
}

function lightboxNavigate(delta) {
  const list = visibleAssets();
  if (!list.length || !lightboxAssetId) return;
  const idx = list.findIndex((a) => a.id === lightboxAssetId);
  if (idx < 0) return;
  const next = list[(idx + delta + list.length) % list.length];
  if (next) openLightbox(next);
}

function openLightbox(asset) {
  closeLightbox();
  lightboxAssetId = asset.id;
  selectAsset(asset.id, false);
  const kind = mediaKind(asset);
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:" + (DOCK_Z + 400) + ";" +
    "background:rgba(0,0,0,.82);display:flex;flex-direction:column;align-items:center;" +
    "justify-content:center;gap:10px;";
  overlay.onclick = (e) => {
    if (e.target === overlay) closeLightbox();
  };

  let media;
  if (kind === "video") {
    media = document.createElement("video");
    media.src = asset.preview_url;
    media.controls = true;
    media.autoplay = true;
    media.style.cssText = "max-width:92vw;max-height:78vh;background:#000;border-radius:6px;";
  } else {
    media = document.createElement("img");
    media.src = asset.preview_url;
    media.style.cssText = "max-width:92vw;max-height:78vh;object-fit:contain;border-radius:6px;";
  }

  const bar = document.createElement("div");
  bar.style.cssText =
    "display:flex;align-items:center;gap:12px;max-width:92vw;font-family:" + MONO + ";";
  const navBtn = (txt, title, fn) => {
    const b = document.createElement("button");
    b.textContent = txt;
    b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:#18181b;color:#a1a1aa;" +
      "font-size:14px;padding:2px 10px;cursor:pointer;";
    b.onclick = fn;
    return b;
  };
  const name = document.createElement("span");
  name.textContent = asset.display_name || asset.name;
  name.style.cssText =
    "color:#e4e4e7;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:44vw;";
  const meta = document.createElement("span");
  meta.textContent = [kind, fmtSize(asset.size), fmtTime(asset.created_at)]
    .filter(Boolean)
    .join("  ·  ");
  meta.style.cssText = "color:#71717a;font-size:11px;white-space:nowrap;";
  const openTab = document.createElement("a");
  openTab.href = asset.preview_url;
  openTab.target = "_blank";
  openTab.rel = "noopener";
  openTab.textContent = "open original ↗";
  openTab.style.cssText = "color:#818cf8;font-size:11px;text-decoration:none;white-space:nowrap;";
  const lbStar = document.createElement("button");
  lbStar.dataset.lbstar = "1";
  const lbFav = (asset.tags || []).includes("favorite");
  lbStar.textContent = lbFav ? "★" : "☆";
  lbStar.title = lbFav ? "Remove from favorites (f)" : "Add to favorites (f)";
  lbStar.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:#18181b;color:" +
    (lbFav ? "#fbbf24" : "#a1a1aa") + ";font-size:14px;padding:2px 10px;cursor:pointer;";
  lbStar.onclick = () => toggleFavorite(asset);
  bar.append(
    navBtn("‹", "Previous (←)", () => lightboxNavigate(-1)),
    name,
    meta,
    openTab,
    lbStar,
    navBtn("›", "Next (→)", () => lightboxNavigate(1))
  );

  overlay.append(media, bar);
  document.body.appendChild(overlay);
  lightboxEl = overlay;
  document.addEventListener("keydown", onLightboxKey);
}

// --- auto refresh -----------------------------------------------------------

// The server broadcasts "status" on queue changes; refresh once the queue
// drains so finished generations appear without a manual click.
function onStatus(evt) {
  const status = evt.detail && evt.detail.status;
  if (!status) return;
  const remaining = status.exec_info ? status.exec_info.queue_remaining : 0;
  const busy =
    (remaining | 0) > 0 ||
    (status.queue_running && status.queue_running.length) > 0 ||
    (status.queue_pending && status.queue_pending.length) > 0;
  const drained = state.lastBusy && !busy;
  state.lastBusy = busy;
  if (drained && state.open) refreshTop();
}

app.registerExtension({
  name: "ComfyUI.AssetDock",
  setup() {
    buildUI();
    loadMore();
    document.addEventListener("keydown", onKeyDown);
    api.addEventListener("status", onStatus);
  },
});