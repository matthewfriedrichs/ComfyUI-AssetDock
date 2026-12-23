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
// Three views: Media (generated images/videos only), Models (indexed model
// files — LoRAs, checkpoints, VAEs, ControlNets — only), and All (everything
// at once). Media excludes model files server-side via the umbrella "models"
// tag. Any asset can be starred; favorites are stored server-side as the
// "favorite" tag via POST/DELETE /api/assets/{id}/tags, so they also show in
// the official Assets panel.
//
// Search: Models searches file names server-side (name_contains). Media and
// All search prompt content — the API doesn't index prompt text, so the dock
// parses the embedded PNG tEXt chunks client-side (newest images first,
// capped, cached in memory); in All view models additionally match by name.
// No server or custom-node changes needed.
//
// Geometry: the dock insets itself around ComfyUI's side panels (the assets/
// nodes/models/console sidebar and the docked agent panel, measured per frame
// by edgeChromeInsets), resizes by dragging the strip along its top edge, and
// minimizes to just its header; height and minimized state persist. Models can
// carry a cover image (stored in the asset's official user_metadata) rendered
// as the model card's thumbnail in the Models and All views — see the cover
// section below.
//
// Drag-out: every card is draggable. Dropping a model on the canvas creates
// the matching loader node (LoraLoader/CLIPLoader/UpscaleModelLoader/…) with
// the file pre-selected; dropping an image/video copies it into input/ (via
// /upload/image, hash-deduped) and creates a LoadImage/LoadVideo with it, so
// outputs can feed img2img chains. Assets without a known loader still drag
// their path. Right-click → Copy path / Copy full path for specialized
// loaders. Fresh outputs: the assets DB indexes files asynchronously, so after
// the queue drains the dock retries its refresh until the asset total grows —
// and a lightweight 8s probe (one-asset count check, only while the dock is
// open and the tab visible) catches anything else: indexing lag, files copied
// in or deleted outside ComfyUI. The dock updates itself, hands-off.
//
// Metadata inspector: the ℹ button on a card (or in the lightbox) opens an
// overlay showing how the image was made — seed, text content, and the raw
// workflow — read generically from the standard PNG `prompt` chunk. No
// node-type knowledge and no coupling to any custom node.
//
// Workflow reuse: the ♻ button (card or lightbox) reopens the image's
// embedded `workflow` chunk in a new ComfyUI tab via the frontend's own
// workflow-tab store (located at runtime; falls back to loading in the
// current tab if unavailable). The current graph is never disturbed.
//
// Batch selection: ctrl/cmd-click toggles cards into a selection, shift-click
// selects a range, ctrl+A selects all loaded, Esc clears. A floating bar then
// offers favorite / unfavorite / download / remove over the official assets
// API (remove deletes the dock record; files stay on disk).
//
// Dock geometry: the dock insets itself around ComfyUI's side panels (the
// assets/nodes/models/console sidebar, docked agent panel) so they're never
// covered, its height is resizable by dragging the strip along its top edge,
// and it minimizes to just its header (– button, or double-click the top
// edge). Height and minimized state persist across reloads.
//
// Keyboard (dock open, lightbox closed): left/right move one card, up/down one
// row, PageUp/PageDown jump a viewport page, Home/End jump to the ends, Enter
// opens the lightbox. In the lightbox, left/right step through the list.
//
// Pure overlay DOM: the LiteGraph canvas is never resized or reparented.
// ---------------------------------------------------------------------------

const DOCK_Z = 9500; // above canvas widgets, below ComfyUI modal layers
const PANEL_HEIGHT = 262; // default dock height (px)
const PANEL_MIN_H = 120; // minimum dock height (px)
const PANEL_MAX_VH = 0.75; // maximum dock height, fraction of the viewport
const HANDLE_H = 6; // resize-handle strip along the dock's top edge (px)
const DOCK_VERSION = "1.0.0"; // surfaced in tooltips; bump on each release
const FETCH_DEBOUNCE_MS = 4000;
const PAGE_SIZE = 100; // assets per API page (server max is 500)
const CARD_H = 150; // thumbnail height
const CAPTION_H = 24; // caption strip under each thumbnail
const CARD_BORDER = 2; // 1px border top + bottom
const CARD_H_TOTAL = CARD_H + CAPTION_H + CARD_BORDER;
const GAP = 8; // grid gap, matches dom.cardsEl gap
const SCROLL_MARGIN = 320; // px from the bottom that triggers the next page
const PROMPT_SCAN_MAX = 300; // newest images scanned for prompt search
const PROMPT_CONCURRENCY = 8; // parallel PNG fetches while scanning
const SEARCH_DEBOUNCE_MS = 350;
const LIVE_POLL_MS = 8000; // lightweight "did anything change?" probe interval
const COLS_MIN = 2;
const COLS_MAX = 24;
const SEL_OUTLINE = "2px solid #818cf8";

const LIB_TYPES = {
  all: { tag: "models", label: "All models" },
  loras: { tag: "model_type:loras", label: "LoRAs" },
  checkpoints: { tag: "model_type:checkpoints", label: "Checkpoints" },
  diffusion: { tag: "model_type:diffusion_models", label: "Diffusion" },
  vae: { tag: "model_type:vae", label: "VAE" },
  controlnet: { tag: "model_type:controlnet", label: "ControlNet" },
};

// Dock views: media (generated images/videos only), models (indexed model
// files only), all (everything at once). "library" is the pre-rename value of
// assetdock.mode and migrates to "models".
const DOCK_MODES = ["media", "models", "all"];
function normalizeMode(m) {
  if (m === "library") return "models";
  return DOCK_MODES.includes(m) ? m : "media";
}

// Dragging a model card onto the canvas creates the matching loader node.
const LOADER_NODES = {
  "model_type:loras": { type: "LoraLoader", widget: "lora_name" },
  "model_type:checkpoints": { type: "CheckpointLoaderSimple", widget: "ckpt_name" },
  "model_type:vae": { type: "VAELoader", widget: "vae_name" },
  "model_type:controlnet": { type: "ControlNetLoader", widget: "control_net_name" },
  "model_type:diffusion_models": { type: "UNETLoader", widget: "unet_name" },
  "model_type:text_encoders": { type: "CLIPLoader", widget: "clip_name" },
  "model_type:clip_vision": { type: "CLIPVisionLoader", widget: "clip_name" },
  "model_type:upscale_models": { type: "UpscaleModelLoader", widget: "model_name" },
};

const state = {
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

function clampCols(n) {
  if (isNaN(n)) return 8;
  return Math.min(COLS_MAX, Math.max(COLS_MIN, n));
}

const dom = {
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

let lightboxEl = null;
let lightboxAssetId = null;
let headerEl = null;
let panelRO = null; // tracks ComfyUI side-panel size changes
let panelMO = null; // re-attaches the RO if panels are re-created
let panelAttachTimer = null;
let resizeDrag = null;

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

// Query builder for the current view: media = newest-first with temp previews
// and model files excluded; models = name-sorted model files filtered by type
// tag; all = newest-first with temp previews excluded, everything else kept.
// The "favorite" tag (when ★ is on) is applied server-side in every view.
function buildListUrl(afterCursor, limit = PAGE_SIZE) {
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

function isResult(a) {
  return !(a.tags || []).includes("temp");
}

async function fetchJson(url) {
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
      dom.cardsEl && dom.cardsEl.scrollHeight <= dom.cardsEl.clientHeight + 4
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
function resetAndLoad() {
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
  } else if (dom.cardsEl) {
    const emptyMsg = dom.cardsEl.querySelector("[data-empty-msg]");
    if (emptyMsg) emptyMsg.remove();
    for (const asset of fresh) appendCard(asset); // hot path: incremental
  }
  updateCount();
  if (state.mode !== "models" && state.query) startPromptScan();
  return fresh.length;
}

function renderError(status, code) {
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

function showSentinel() {
  if (dom.sentinelEl || !dom.cardsEl) return;
  dom.sentinelEl = document.createElement("div");
  dom.sentinelEl.textContent = "Loading more…";
  dom.sentinelEl.style.cssText =
    "grid-column:1/-1;padding:6px;color:#71717a;font-size:11px;text-align:center;font-family:" +
    MONO + ";";
  dom.cardsEl.appendChild(dom.sentinelEl);
}

function hideSentinel() {
  if (dom.sentinelEl) {
    dom.sentinelEl.remove();
    dom.sentinelEl = null;
  }
}

// --- cards ------------------------------------------------------------------

// Query match per asset kind: images match their prompt content (client-side
// PNG-chunk search), models match by file name. In Media view the list is
// media-only, so this reduces to the prompt search; in All view both apply.
function queryMatches(asset, q) {
  if (isModelAsset(asset)) {
    const hay = [asset.name, asset.display_name, asset.loader_path]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }
  return (promptCache.get(asset.id) || "").toLowerCase().includes(q);
}

function visibleAssets() {
  if (state.mode === "models") return state.assets; // already server-filtered
  let list = state.assets;
  if (state.query) {
    const q = state.query.toLowerCase();
    list = list.filter((a) => queryMatches(a, q));
  }
  if (state.filter === "all") return list;
  return list.filter((a) => mediaKind(a) === state.filter);
}

function updateCount(list) {
  const n = list ? list.length : visibleAssets().length;
  if (dom.countEl) {
    dom.countEl.textContent = state.total ? `${n}/${state.total}` : String(n);
    dom.countEl.title = `${n} shown · ${state.total} total`;
  }
  if (dom.tabEl) dom.tabEl.title = `${n} asset(s)`;
}

function showEmpty() {
  if (!dom.cardsEl) return;
  const empty = document.createElement("div");
  empty.dataset.emptyMsg = "1";
  empty.style.cssText = "padding:24px;color:#71717a;font-size:13px;grid-column:1/-1;";
  if (state.favOnly && !state.assets.length) {
    empty.textContent = "No favorites yet — star something with ☆ (or press f).";
  } else if (state.mode === "models") {
    empty.textContent = `No ${LIB_TYPES[state.libType].label.toLowerCase()} found.`;
  } else if (state.query) {
    const scanned = promptCandidates().length;
    empty.textContent =
      state.mode === "media"
        ? `No images match "${state.query}" (searched latest ${scanned}).`
        : `No matches for "${state.query}" (searched latest ${scanned} images and model names).`;
  } else {
    empty.textContent = state.assets.length
      ? "No assets match this filter yet."
      : "No assets yet — run a workflow, or start ComfyUI with --enable-assets.";
  }
  dom.cardsEl.appendChild(empty);
}

function renderCards() {
  if (!dom.cardsEl) return;
  hideSentinel();
  dom.cardsEl.innerHTML = "";
  dom.cardsById = {};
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
  dom.cardsById[asset.id] = card;
  if (dom.sentinelEl) dom.cardsEl.insertBefore(card, dom.sentinelEl);
  else dom.cardsEl.appendChild(card);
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
    `${asset.display_name || asset.name}\n${fmtTime(asset.created_at)}\n${fmtSize(asset.size)}` +
    (model ? "\nDrag out · right-click to copy path" : "");
  card.onclick = (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleMultiSelect(asset.id);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      rangeSelect(asset.id);
      return;
    }
    if (state.multiSel.size) clearMultiSelect();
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

  // Media cards get a metadata inspector and a workflow-reuse button
  // (top-right).
  let infoBtn = null;
  let reuseBtn = null;
  if (!model) {
    infoBtn = document.createElement("button");
    infoBtn.textContent = "ℹ";
    infoBtn.title = "Inspect metadata (prompt, seed, workflow)";
    infoBtn.style.cssText =
      "position:absolute;top:4px;right:4px;z-index:2;border:none;background:rgba(0,0,0,.55);" +
      "color:#a1a1aa;border-radius:4px;padding:1px 6px;font-size:12px;line-height:1.4;cursor:pointer;";
    infoBtn.onclick = (e) => {
      e.stopPropagation();
      openInspector(asset);
    };
    reuseBtn = document.createElement("button");
    reuseBtn.textContent = "♻";
    reuseBtn.title = "Reuse workflow (opens it in a new tab)";
    reuseBtn.style.cssText =
      "position:absolute;top:4px;right:30px;z-index:2;border:none;background:rgba(0,0,0,.55);" +
      "color:#a1a1aa;border-radius:4px;padding:1px 6px;font-size:12px;line-height:1.4;cursor:pointer;";
    reuseBtn.onclick = (e) => {
      e.stopPropagation();
      reuseWorkflow(asset);
    };
  }

  // All cards are draggable, carrying their filename/path as text (droppable
  // into any text/path widget). Models also get a right-click copy-path menu;
  // media drops are intercepted on the canvas and become image/video loads.
  card.draggable = true;
  card.addEventListener("dragstart", (e) => {
    dockDragAsset = asset;
    coverBridgeDone = false;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("text/plain", asset.loader_path || asset.name);
  });
  card.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    showAssetMenu(asset, e.clientX, e.clientY);
  });
  if (model) {
    // Dropping a media card here assigns it as this model's cover image.
    const coverHighlight = (on) => {
      card.style.borderColor = on ? "#818cf8" : "";
      card.style.boxShadow = on ? "0 0 0 2px rgba(129,140,248,.45)" : "";
    };
    card.addEventListener("dragover", (e) => {
      if (dockDragAsset && !isModelAsset(dockDragAsset)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        coverHighlight(true);
      }
    });
    card.addEventListener("dragleave", () => coverHighlight(false));
    card.addEventListener("drop", (e) => {
      coverHighlight(false);
      const src = dockDragAsset;
      if (src && !isModelAsset(src) && src.id !== asset.id) {
        e.preventDefault();
        e.stopPropagation();
        setCover(asset, src);
      }
    });
  }

  const thumb = document.createElement("div");
  thumb.dataset.thumb = "1";
  thumb.style.cssText = `flex:0 0 ${CARD_H}px;position:relative;background:#000;overflow:hidden;`;

  if (model) {
    // Model files show their assigned cover image, else glyph + type badge.
    buildModelThumb(thumb, asset);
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
  if (reuseBtn) card.appendChild(reuseBtn);
  if (infoBtn) card.appendChild(infoBtn);
  applyAria(card);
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
  const card = dom.cardsById[asset.id];
  if (card) {
    const star = card.querySelector("[data-star]");
    if (star) {
      star.textContent = isFav ? "★" : "☆";
      star.style.color = isFav ? "#fbbf24" : "#a1a1aa";
      star.title = label;
      star.setAttribute("aria-label", label);
    }
  }
  if (lightboxEl && lightboxAssetId === asset.id) {
    const lbStar = lightboxEl.querySelector("[data-lbstar]");
    if (lbStar) {
      lbStar.textContent = isFav ? "★" : "☆";
      lbStar.style.color = isFav ? "#fbbf24" : "#a1a1aa";
      lbStar.title = label;
      lbStar.setAttribute("aria-label", label);
    }
  }
}

// --- cover images for models -------------------------------------------------
//
// A model asset (LoRA, checkpoint, VAE, …) can carry a reference image: the
// cover is stored in the asset's official user_metadata (PUT /api/assets/{id}),
// so it is server-persisted, frontend-only, and survives reloads, browsers and
// dock reinstalls. Covers render as the model card's thumbnail in the Models
// and All views. Assignment starts from the image side (right-click -> Set as
// cover image…): the picker pre-fills with the model loaders the image's own
// workflow used and adds a name search over every indexed model.

const COVER_KEY = "dockCover";
let coverBridgeDone = false; // one mid-drag view switch per drag

function coverOf(asset) {
  const md = asset.user_metadata;
  return md && md[COVER_KEY] && md[COVER_KEY].id ? md[COVER_KEY] : null;
}

function coverSrc(cover) {
  return "/api/assets/" + cover.id + "/content";
}

// Model thumbnail: the assigned cover image when present, else the generic
// glyph. Shared by buildCard and refreshCardCover so both stay in sync.
function buildModelThumb(thumb, asset) {
  thumb.textContent = "";
  const badge = document.createElement("div");
  badge.textContent = modelBadge(asset);
  badge.style.cssText =
    "position:absolute;top:6px;right:6px;background:rgba(0,0,0,.65);color:#a1a1aa;" +
    "border-radius:4px;padding:1px 6px;font-size:10px;pointer-events:none;z-index:2;";
  const cover = coverOf(asset);
  if (cover) {
    const img = document.createElement("img");
    img.className = "assetdock-media";
    img.loading = "lazy";
    img.src = coverSrc(cover);
    img.style.cssText = "width:100%;height:100%;display:block;";
    img.onerror = () => {
      img.remove();
      thumb.insertBefore(modelGlyph(), badge);
    };
    thumb.appendChild(img);
  } else {
    thumb.appendChild(modelGlyph());
  }
  thumb.appendChild(badge);
}

function modelGlyph() {
  const glyph = document.createElement("div");
  glyph.textContent = "◈";
  glyph.style.cssText =
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" +
    "font-size:40px;color:#3f3f46;";
  return glyph;
}

// Swap a model card's thumbnail in place (no full grid rebuild).
function refreshCardCover(asset) {
  const card = dom.cardsById[asset.id];
  if (!card) return;
  const thumb = card.querySelector("[data-thumb]");
  if (thumb) buildModelThumb(thumb, asset);
}

async function writeCoverMeta(modelAsset, cover) {
  const md = Object.assign({}, modelAsset.user_metadata || {});
  if (cover) md[COVER_KEY] = cover;
  else delete md[COVER_KEY];
  const res = await api.fetchApi(`/api/assets/${modelAsset.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_metadata: md }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  modelAsset.user_metadata = md;
}

async function setCover(modelAsset, imageAsset) {
  const name = modelAsset.display_name || modelAsset.name;
  try {
    await writeCoverMeta(modelAsset, {
      id: imageAsset.id,
      name: imageAsset.display_name || imageAsset.name || "",
    });
    toast(`Cover set for ${name}`);
    refreshCardCover(modelAsset);
  } catch {
    toast(`Could not set cover for ${name}`);
  }
}

async function clearCover(modelAsset) {
  const name = modelAsset.display_name || modelAsset.name;
  try {
    await writeCoverMeta(modelAsset, null);
    toast(`Cover cleared for ${name}`);
    refreshCardCover(modelAsset);
  } catch {
    toast(`Could not clear cover for ${name}`);
  }
}

// Model file names loaded by a UI workflow (LoraLoader, CheckpointLoader,
// UNETLoader, …), in order of appearance; text-encoder loaders are skipped.
function modelLoadersFromMeta(meta) {
  const names = [];
  const nodes = (meta && meta.workflow && meta.workflow.nodes) || [];
  for (const n of nodes) {
    const t = String(n.type || n.class_type || "");
    if (!/loader/i.test(t) || /clip|text.?encoder/i.test(t)) continue;
    for (const v of n.widgets_values || []) {
      if (typeof v === "string" && /\.(safetensors|ckpt|pt|bin|pth)$/i.test(v)) names.push(v);
    }
  }
  return [...new Set(names)];
}

// Drag-bridge: Media and Models are exclusive views, so from Media mode a
// media card can never be dragged onto a model card directly. Dragging a media
// card over the Models tab flips the view mid-drag instead; the model cards
// then appear and the image drops onto one of them. (In the All view both card
// kinds are on screen, so no bridge is needed there.) The source card leaves
// the DOM when the view switches — per spec the drop still lands, but dragend
// may not fire, so drag state is reset on dragstart/drop instead of relying on
// dragend.
function attachCoverBridge(btn) {
  btn.addEventListener("dragover", (e) => {
    if (!dockDragAsset || isModelAsset(dockDragAsset) || state.mode !== "media") return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    btn.style.borderColor = "#818cf8";
    if (!coverBridgeDone) {
      coverBridgeDone = true;
      setMode("models"); // renderTabs re-attaches the bridge to the new chip
    }
  });
  btn.addEventListener("dragleave", () => {
    btn.style.borderColor = "";
  });
}

// --- cover picker ------------------------------------------------------------
//
// Modal opened from an image card's context menu. Suggests the model loaders
// the image's own workflow used (parsed from its embedded workflow chunk),
// plus a debounced name search over every indexed model. Picking a row writes
// the cover via user_metadata and closes the picker.

let coverPickerEl = null;
let coverPickerGen = 0;

function closeCoverPicker() {
  if (!coverPickerEl) return;
  coverPickerEl.remove();
  coverPickerEl = null;
  document.removeEventListener("keydown", onCoverPickerKey);
}

function onCoverPickerKey(e) {
  if (e.key === "Escape") closeCoverPicker();
}

async function openCoverPicker(imageAsset) {
  closeCoverPicker();
  const gen = ++coverPickerGen;
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:" + (DOCK_Z + 450) + ";background:rgba(0,0,0,.55);" +
    "display:flex;align-items:center;justify-content:center;";
  const panel = document.createElement("div");
  panel.style.cssText =
    "width:430px;max-width:92vw;max-height:70vh;display:flex;flex-direction:column;" +
    "background:#18181b;border:1px solid #3f3f46;border-radius:8px;overflow:hidden;" +
    "box-shadow:0 10px 34px rgba(0,0,0,.55);";
  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid #27272a;";
  const hTitle = document.createElement("span");
  hTitle.textContent = "Cover for " + (imageAsset.display_name || imageAsset.name || "image");
  hTitle.style.cssText =
    "flex:1;font-size:12px;font-weight:600;color:#e4e4e7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
  const hClose = document.createElement("button");
  hClose.textContent = "✕";
  hClose.title = "Close (Esc)";
  hClose.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 8px;cursor:pointer;";
  hClose.onclick = closeCoverPicker;
  head.append(hTitle, hClose);
  const search = document.createElement("input");
  search.type = "text";
  search.placeholder = "Search model names…";
  search.style.cssText =
    "margin:8px 10px 0;background:#101012;border:1px solid #3f3f46;border-radius:4px;" +
    "color:#e4e4e7;font-size:12px;padding:5px 8px;outline:none;";
  const list = document.createElement("div");
  list.style.cssText =
    "flex:1;overflow-y:auto;padding:6px 10px 10px;display:flex;flex-direction:column;gap:2px;";
  overlay.appendChild(panel);
  panel.append(head, search, list);
  document.body.appendChild(overlay);
  applyAria(overlay);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) closeCoverPicker();
  });
  document.addEventListener("keydown", onCoverPickerKey);
  coverPickerEl = overlay;
  search.focus();

  const note = (text) => {
    const d = document.createElement("div");
    d.style.cssText = "font-size:11px;color:#71717a;padding:6px 2px;";
    d.textContent = text;
    return d;
  };
  const row = (asset) => {
    const b = document.createElement("button");
    b.style.cssText =
      "display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:none;" +
      "background:transparent;color:#d4d4d8;font-size:11px;padding:6px 8px;cursor:pointer;border-radius:4px;";
    b.onmouseenter = () => (b.style.background = "#27272a");
    b.onmouseleave = () => (b.style.background = "transparent");
    const label = document.createElement("span");
    label.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    label.textContent = asset.display_name || asset.name;
    const badge = document.createElement("span");
    badge.textContent = modelBadge(asset);
    badge.style.cssText = "color:#71717a;font-size:10px;white-space:nowrap;";
    b.append(label, badge);
    b.onclick = () => {
      closeCoverPicker();
      setCover(asset, imageAsset);
    };
    return b;
  };
  const queryModels = async (q) => {
    // NB: no include_tags param — combining it with name_contains makes the
    // assets API return zero results; tags ride along in the default payload.
    let url = "/api/assets?limit=12&sort=name&order=asc";
    if (q) url += "&name_contains=" + encodeURIComponent(q);
    const res = await api.fetchApi(url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    return (data.assets || []).filter(isResult);
  };

  list.appendChild(note("Looking for model loaders used in this image…"));
  (async () => {
    let names = [];
    try {
      names = modelLoadersFromMeta(await fetchAssetMeta(imageAsset));
    } catch {
      names = []; // no embedded metadata: suggestions stay empty, search works
    }
    if (gen !== coverPickerGen) return;
    list.textContent = "";
    if (!names.length) {
      list.appendChild(note("No model loaders found in this image — search above."));
      return;
    }
    const head2 = document.createElement("div");
    head2.style.cssText = "font-size:10px;color:#71717a;padding:4px 0 2px;";
    head2.textContent = "USED IN THIS IMAGE";
    list.appendChild(head2);
    for (const nm of names) {
      if (gen !== coverPickerGen) return;
      const stem = nm.replace(/\.safetensors$/i, "");
      try {
        const hits = await queryModels(stem);
        const exact =
          hits.find((a) => (a.display_name || a.name) === nm) ||
          hits.find((a) => (a.display_name || a.name).includes(stem));
        if (exact) list.appendChild(row(exact));
      } catch {
        /* unresolvable suggestion: skip */
      }
    }
  })();

  let searchTimer = 0;
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const gen2 = ++coverPickerGen;
      const q = search.value.trim();
      list.textContent = "";
      list.appendChild(note("Searching…"));
      try {
        const hits = await queryModels(q);
        if (gen2 !== coverPickerGen) return;
        list.textContent = "";
        if (!hits.length) list.appendChild(note("No models match."));
        hits.forEach((a) => list.appendChild(row(a)));
      } catch {
        if (gen2 !== coverPickerGen) return;
        list.textContent = "";
        list.appendChild(note("Search failed."));
      }
    }, 300);
  };
}

// --- search ------------------------------------------------------------------

// Models view: the official API filters names server-side via name_contains
// (see buildListUrl). Media and All views: prompt content search — the assets
// API doesn't index prompt text, so we parse the PNG tEXt chunks ourselves.
// Only the newest PROMPT_SCAN_MAX images are scanned; parsed blobs are cached
// in memory for the session. In All view models match by name instead
// (queryMatches). Everything stays client-side.

const promptCache = new Map(); // asset id -> searchable blob ("" = no metadata)
const promptInflight = new Set();
let promptGen = 0; // bumped to cancel in-flight scans (query/mode change)
let scanTicks = 0;
let searchTimer = null;

function promptCandidates() {
  return state.assets
    .filter((a) => mediaKind(a) === "image")
    .slice(0, PROMPT_SCAN_MAX);
}

function startPromptScan() {
  const gen = ++promptGen;
  const scanLoop = async () => {
    for (;;) {
      if (gen !== promptGen) return;
      const asset = promptCandidates().find(
        (a) => !promptCache.has(a.id) && !promptInflight.has(a.id)
      );
      if (!asset) return;
      promptInflight.add(asset.id);
      try {
        promptCache.set(asset.id, await fetchPromptBlob(asset));
      } catch {
        promptCache.set(asset.id, ""); // unreachable file: treated as no match
      } finally {
        promptInflight.delete(asset.id);
      }
      if (++scanTicks % 10 === 0) {
        updateSearchStatus();
        renderCards(); // show matches progressively
      }
    }
  };
  const workers = [];
  const n = Math.min(PROMPT_CONCURRENCY, promptCandidates().length);
  for (let i = 0; i < n; i++) workers.push(scanLoop());
  Promise.all(workers).then(() => {
    if (gen !== promptGen) return;
    updateSearchStatus();
    renderCards();
  });
}

async function fetchPromptBlob(asset) {
  const res = await api.fetchApi(asset.preview_url);
  if (!res.ok) return "";
  const bytes = new Uint8Array(await res.arrayBuffer());
  const parts = [];
  for (const chunk of pngTextChunks(bytes)) {
    if (chunk.keyword === "prompt") {
      try {
        collectPromptStrings(JSON.parse(chunk.value), parts, 0);
      } catch {
        collectPromptStrings(chunk.value, parts, 0); // not JSON: search raw
      }
    }
  }
  return parts.join("\n");
}

// Walk PNG chunks and collect tEXt keyword/value pairs. Text is UTF-8 when
// that decodes cleanly, latin1 otherwise (what most encoders emit).
function pngTextChunks(bytes) {
  const out = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8; // skip PNG signature
  while (off + 8 <= bytes.byteLength) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(
      bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]
    );
    const dataStart = off + 8;
    if (dataStart + len > bytes.byteLength) break; // truncated file
    if (type === "tEXt") {
      const chunk = bytes.subarray(dataStart, dataStart + len);
      let z = 0;
      while (z < chunk.length && chunk[z] !== 0) z++;
      const keyword = new TextDecoder("latin1").decode(chunk.subarray(0, z));
      const raw = chunk.subarray(z + 1);
      let value;
      try {
        value = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch {
        value = new TextDecoder("latin1").decode(raw);
      }
      out.push({ keyword, value });
    } else if (type === "iEND") {
      break;
    }
    off = dataStart + len + 4; // skip CRC
  }
  return out;
}

// Recursively collect every meaningful string from the embedded API prompt
// (widget texts, directives, filenames…) so searches match prompt content
// without any knowledge of specific node types.
function collectPromptStrings(value, out, depth) {
  if (depth > 12 || out.length > 400) return;
  if (typeof value === "string") {
    if (value.length >= 2) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectPromptStrings(v, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const k of Object.keys(value)) {
      if (k === "class_type" || k === "_meta") continue; // structural noise
      collectPromptStrings(value[k], out, depth + 1);
    }
  }
}

function updateSearchStatus() {
  if (!dom.searchStatusEl) return;
  if (!state.query || state.mode === "models") {
    dom.searchStatusEl.textContent = "";
    return;
  }
  const candidates = promptCandidates();
  const scanned = candidates.filter((a) => promptCache.has(a.id)).length;
  if (scanned < candidates.length) {
    dom.searchStatusEl.textContent = `scanning ${scanned}/${candidates.length}…`;
    return;
  }
  const q = state.query.toLowerCase();
  let matches = candidates.filter((a) => queryMatches(a, q)).length;
  if (state.mode === "all") {
    matches += state.assets.filter((a) => isModelAsset(a) && queryMatches(a, q)).length;
  }
  const scope =
    state.mode === "all"
      ? ` in latest ${candidates.length} images + ${state.assets.filter(isModelAsset).length} models`
      : ` in latest ${candidates.length}`;
  dom.searchStatusEl.textContent = matches
    ? `${matches} match${matches === 1 ? "" : "es"}${scope}`
    : `no matches${scope}`;
}

function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(
    () => applySearch(dom.searchEl.value.trim()),
    SEARCH_DEBOUNCE_MS
  );
}

function applySearch(q) {
  if (state.query === q) return;
  state.query = q;
  if (state.mode === "models") {
    resetAndLoad(); // server-side name_contains
    return;
  }
  if (q) {
    startPromptScan();
  } else {
    promptGen++; // cancel any in-flight scan
  }
  updateSearchStatus();
  renderCards();
}

function updateSearchPlaceholder() {
  if (!dom.searchEl) return;
  dom.searchEl.placeholder =
    state.mode === "models"
      ? "Search model names…"
      : state.mode === "all"
        ? "Search prompts and model names…"
        : "Search prompts in images…";
}

// --- drag out to canvas ------------------------------------------------------

// Model cards are draggable. Dropping one on the graph canvas creates the
// matching loader node with the file pre-selected — mirroring the frontend's
// own addNodeAt (addNodeMenu.ts): LiteGraph.createNode with targetGraph,
// position, attach, change-tracked. The drag also carries the loader path as
// text, so it can be dropped into any text/path widget.

let dockDragAsset = null;

function loaderMappingFor(asset) {
  for (const t of asset.tags || []) {
    if (LOADER_NODES[t]) return LOADER_NODES[t];
  }
  return null;
}

// Prefer a value that exists in the widget's own option list — separators and
// folder prefixes can differ between the asset record and the server list.
function pickLoaderValue(widget, asset) {
  const candidates = [asset.loader_path, asset.name, asset.display_name].filter(Boolean);
  const values = (widget && widget.options && widget.options.values) || [];
  for (const c of candidates) {
    if (values.includes(c)) return c;
  }
  const base = String(asset.name || "").toLowerCase();
  if (base) {
    for (const v of values) {
      const lv = String(v).toLowerCase();
      if (lv.endsWith(base)) return v;
    }
  }
  return candidates[0] || "";
}

function onDockDragEnd() {
  dockDragAsset = null;
  coverBridgeDone = false;
}

// Internal drags carry the text/plain payload set on dragstart. External file
// drags (Explorer) carry "Files" and must never be treated as ours: dragend
// may not fire when the source card left the DOM mid-drag, so a stale
// dockDragAsset would otherwise misread an external drop.
function dragIsInternal(e) {
  const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
  return types.includes("text/plain");
}

// Only the graph canvas needs preventDefault on dragover (so the drop fires);
// textareas keep the browser's native text-insert behavior untouched.
function onDockDragOver(e) {
  if (!dockDragAsset) return;
  if (!dragIsInternal(e)) return;
  if (e.target && e.target.id === "graph-canvas") {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  }
}

function onDockDrop(e) {
  if (!dockDragAsset) return;
  if (!dragIsInternal(e)) return;
  // NB: dockDragAsset is cleared on dragend (which always follows a drag), not
  // here — drops on dock cards (cover assignment) read it from their own
  // handlers, which run after this capture-phase listener returns.
  const asset = dockDragAsset;
  if (!e.target || e.target.id !== "graph-canvas") return; // native text / card drop
  e.preventDefault();
  e.stopPropagation();
  if (isModelAsset(asset)) {
    createLoaderNodeFor(asset, e.clientX, e.clientY);
  } else {
    copyAndLoadMedia(asset, e.clientX, e.clientY);
  }
}

function createLoaderNodeFor(asset, clientX, clientY) {
  const mapping = loaderMappingFor(asset);
  if (!mapping) {
    toast("No loader node for this asset — right-click → Copy path");
    return;
  }
  if (!app.graph || !app.canvas || !window.LiteGraph) return;
  const graph = app.graph;
  const canvas = app.canvas;

  let pos = null;
  if (typeof canvas.convertEventToCanvasOffset === "function") {
    try {
      pos = canvas.convertEventToCanvasOffset({ clientX, clientY });
    } catch {
      pos = null;
    }
  }
  if (!pos || pos.length < 2) pos = viewportCenterPos();

  graph.beforeChange?.();
  let node = null;
  try {
    node = window.LiteGraph.createNode(mapping.type, undefined, {
      targetGraph: graph,
    });
    if (node) {
      node.pos = pos;
      graph.add(node);
      const w = (node.widgets || []).find((x) => x.name === mapping.widget);
      if (w) {
        const value = pickLoaderValue(w, asset);
        w.value = value;
        w.callback?.(value);
      }
    }
  } finally {
    graph.afterChange?.();
  }

  if (node) {
    try {
      canvas.selectItems?.([node]);
    } catch {
      /* selection is best-effort */
    }
  }
}

function viewportCenterPos() {
  const ds = app.canvas.ds;
  const el = app.canvas.canvas;
  if (!ds || !el) return [0, 0];
  return [
    (-ds.offset[0] + el.width / 2) / ds.scale,
    (-ds.offset[1] + el.height / 2) / ds.scale,
  ];
}

// Dragging a media card onto the canvas copies the file into input/ via the
// official /upload/image endpoint and creates a LoadImage/LoadVideo node with
// it selected, so generated outputs can feed img2img / upscale chains. The
// upload is hash-deduped server-side: re-dragging the same image is a no-op.
// The copy is required because LoadImage/LoadVideo only read input/, while
// outputs live in output/ and temp/.

async function copyAssetToInput(asset) {
  try {
    const res = await api.fetchApi(asset.preview_url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const fd = new FormData();
    fd.append("image", blob, asset.name);
    fd.append("type", "input");
    // No `overwrite` field: the endpoint dedupes by content hash, so dragging
    // the same image again returns the existing name instead of duplicating.
    const up = await api.fetchApi("/upload/image", {
      method: "POST",
      body: fd,
    });
    if (!up.ok) return null;
    return await up.json();
  } catch {
    return null;
  }
}

async function copyAndLoadMedia(asset, clientX, clientY) {
  const kind = mediaKind(asset);
  if (kind !== "image" && kind !== "video") {
    toast("No loader node for this media type");
    return;
  }
  const type = kind === "video" ? "LoadVideo" : "LoadImage";
  const widget = kind === "video" ? "file" : "image";
  toast(`Copying ${asset.name} to input/…`);
  const uploaded = await copyAssetToInput(asset);
  if (!uploaded || !uploaded.name) {
    toast("Copy to input/ failed");
    return;
  }
  const value = uploaded.subfolder
    ? `${uploaded.subfolder}/${uploaded.name}`
    : uploaded.name;
  createMediaLoaderNode(type, widget, value, clientX, clientY);
  toast(`Copied to input/ · created ${type}`);
}

function createMediaLoaderNode(type, widgetName, value, clientX, clientY) {
  if (!app.graph || !app.canvas || !window.LiteGraph) return;
  const graph = app.graph;
  const canvas = app.canvas;
  let pos = null;
  if (typeof canvas.convertEventToCanvasOffset === "function") {
    try {
      pos = canvas.convertEventToCanvasOffset({ clientX, clientY });
    } catch {
      pos = null;
    }
  }
  if (!pos || pos.length < 2) pos = viewportCenterPos();
  graph.beforeChange?.();
  let node = null;
  try {
    node = window.LiteGraph.createNode(type, undefined, { targetGraph: graph });
    if (node) {
      node.pos = pos;
      graph.add(node);
      const w = (node.widgets || []).find((x) => x.name === widgetName);
      if (w) {
        w.value = value;
        if (w.inputEl) w.inputEl.value = String(value);
        w.callback?.(value);
      }
    }
  } finally {
    graph.afterChange?.();
  }
  if (node) {
    try {
      canvas.selectItems?.([node]);
    } catch {
      /* selection is best-effort */
    }
  }
}

// --- context menu, clipboard, toast -----------------------------------------

let menuEl = null;
let toastTimer = null;

function showAssetMenu(asset, x, y) {
  closeAssetMenu();
  menuEl = document.createElement("div");
  menuEl.style.cssText =
    "position:fixed;z-index:" + (DOCK_Z + 500) + ";background:#18181b;border:1px solid #3f3f46;" +
    "border-radius:6px;box-shadow:0 6px 20px rgba(0,0,0,.5);padding:4px;min-width:160px;";
  const item = (label, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "display:block;width:100%;text-align:left;border:none;background:transparent;color:#d4d4d8;" +
      "font-size:11px;padding:5px 10px;cursor:pointer;border-radius:4px;";
    b.onmouseenter = () => (b.style.background = "#27272a");
    b.onmouseleave = () => (b.style.background = "transparent");
    b.onclick = () => {
      closeAssetMenu();
      fn();
    };
    menuEl.appendChild(b);
  };
  item("Copy path", () => copyText(asset.loader_path || asset.name, "path"));
  const fullPath = (asset.metadata || {}).file_path;
  if (fullPath) item("Copy full path", () => copyText(fullPath, "full path"));
  if (isModelAsset(asset)) {
    if (coverOf(asset)) item("Clear cover image", () => clearCover(asset));
  } else {
    item("Set as cover image…", () => openCoverPicker(asset));
  }
  menuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - 180)) + "px";
  menuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - 90)) + "px";
  document.body.appendChild(menuEl);
  applyAria(menuEl);
  document.addEventListener("mousedown", onMenuOutside, true);
}

function closeAssetMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  document.removeEventListener("mousedown", onMenuOutside, true);
}

function onMenuOutside(e) {
  if (menuEl && !menuEl.contains(e.target)) closeAssetMenu();
}

async function copyText(text, what) {
  if (!text) {
    toast("Nothing to copy");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${what}: ${text}`);
  } catch {
    // Fallback for contexts where the async clipboard API is unavailable.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    toast(ok ? `Copied ${what}: ${text}` : "Copy failed — clipboard unavailable");
  }
}

function toast(msg) {
  let el = document.getElementById("assetdock-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "assetdock-toast";
    el.style.cssText =
      "position:fixed;left:50%;transform:translateX(-50%);z-index:" + (DOCK_Z + 600) + ";" +
      "background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:6px;" +
      "padding:6px 14px;font-size:11px;font-family:" + MONO + ";" +
      "box-shadow:0 4px 14px rgba(0,0,0,.45);pointer-events:none;white-space:nowrap;" +
      "max-width:80vw;overflow:hidden;text-overflow:ellipsis;transition:opacity .3s;";
    document.body.appendChild(el);
  }
  const dockH =
    state.open && dom.panelEl ? Math.ceil(dom.panelEl.getBoundingClientRect().height) : 0;
  el.style.bottom = (dockH > 0 ? dockH + 14 : 14) + "px";
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.opacity = "0";
  }, 1800);
}

// Icon-only controls carry a title tooltip; mirror it into aria-label so
// assistive tech announces them too. Called for every root that adds controls.
function applyAria(root) {
  root.querySelectorAll("[title]:not([aria-label])").forEach((el) => {
    el.setAttribute("aria-label", el.getAttribute("title"));
  });
}

// --- metadata inspector ------------------------------------------------------
//
// Surfaces the standard ComfyUI PNG metadata embedded in every output — the
// `prompt` chunk (API-format workflow) — so the dock can show how any image
// was made: its seed, text content, and raw workflow. Generic by design: it
// only reads standard metadata and never special-cases a node type.

const metaCache = new Map(); // asset id -> {seeds:number[], strings:string[], raw:object|null} | null

async function fetchAssetMeta(asset) {
  if (metaCache.has(asset.id)) return metaCache.get(asset.id);
  let meta = null;
  try {
    const res = await api.fetchApi(asset.preview_url);
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const seeds = [];
      const strings = [];
      let raw = null;
      let workflow = null;
      for (const chunk of pngTextChunks(bytes)) {
        if (chunk.keyword === "prompt" && !raw) {
          try {
            const apiPrompt = JSON.parse(chunk.value);
            raw = apiPrompt;
            for (const node of Object.values(apiPrompt)) {
              if (node && node.inputs) collectMetaInputs(node.inputs, seeds, strings);
            }
          } catch {
            /* not JSON: nothing structured to extract */
          }
        } else if (chunk.keyword === "workflow" && !workflow) {
          try {
            workflow = JSON.parse(chunk.value);
          } catch {
            /* not JSON: no reusable graph */
          }
        }
        if (raw && workflow) break; // both chunks found
      }
      meta = { seeds, strings, raw, workflow };
    }
  } catch {
    meta = null; // unreachable file
  }
  metaCache.set(asset.id, meta);
  return meta;
}

// Walk a node's inputs generically: numeric `seed` values become seeds, every
// string value becomes text. No knowledge of any specific node type.
function collectMetaInputs(inputs, seeds, strings) {
  for (const key of Object.keys(inputs)) {
    const v = inputs[key];
    if (key === "seed" && typeof v === "number") {
      seeds.push(v);
    } else if (typeof v === "string") {
      if (v.length >= 2) strings.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "string" && item.length >= 2) strings.push(item);
      }
    } else if (v && typeof v === "object") {
      collectMetaInputs(v, seeds, strings);
    }
  }
}

let inspectorEl = null;
let inspectorAssetId = null;

function closeInspector() {
  if (!inspectorEl) return;
  inspectorEl.remove();
  inspectorEl = null;
  inspectorAssetId = null;
  document.removeEventListener("keydown", onInspectorKey, true);
}

function onInspectorKey(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    closeInspector();
  }
}

async function openInspector(asset) {
  closeInspector();
  inspectorAssetId = asset.id;
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:" + (DOCK_Z + 450) + ";" +
    "background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;padding:24px;";
  overlay.onclick = (e) => {
    if (e.target === overlay) closeInspector();
  };
  const panel = document.createElement("div");
  panel.style.cssText =
    "background:#101012;border:1px solid #3f3f46;border-radius:8px;max-width:760px;width:100%;" +
    "max-height:84vh;display:flex;flex-direction:column;overflow:hidden;" +
    "font-family:" + MONO + ";box-shadow:0 12px 40px rgba(0,0,0,.6);";
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  inspectorEl = overlay;
  document.addEventListener("keydown", onInspectorKey, true);

  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #27272a;";
  const title = document.createElement("span");
  title.textContent = "Metadata";
  title.style.cssText = "font-size:12px;font-weight:600;color:#e4e4e7;";
  const fname = document.createElement("span");
  fname.textContent = asset.display_name || asset.name;
  fname.style.cssText =
    "flex:1;min-width:0;font-size:11px;color:#71717a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
  const closeBtn = document.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.title = "Close (Esc)";
  closeBtn.style.cssText =
    "border:none;background:transparent;color:#a1a1aa;font-size:13px;cursor:pointer;padding:2px 6px;";
  closeBtn.onclick = closeInspector;
  head.append(title, fname, closeBtn);

  const body = document.createElement("div");
  body.style.cssText = "padding:12px 14px;overflow-y:auto;font-size:11px;color:#a1a1aa;";
  body.textContent = "Loading metadata…";
  panel.append(head, body);

  const meta = await fetchAssetMeta(asset);
  if (inspectorAssetId !== asset.id) return; // closed or replaced while loading
  renderInspectorBody(body, asset, meta);
  applyAria(body);
}

function renderInspectorBody(body, asset, meta) {
  body.textContent = "";
  if (!meta) {
    body.textContent = "No readable metadata (file unreachable or no prompt chunk).";
    return;
  }
  const md = asset.metadata || {};
  const dim = md.width && md.height ? `${md.width}×${md.height}` : "?";
  const seedTxt = meta.seeds.length ? meta.seeds.join(", ") : "—";
  const info = document.createElement("div");
  info.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 16px;margin-bottom:12px;color:#d4d4d8;";
  for (const [label, val] of [
    ["size", dim],
    ["bytes", fmtSize(asset.size)],
    ["created", fmtTime(asset.created_at)],
    ["seed", seedTxt],
  ]) {
    const s = document.createElement("span");
    const lab = document.createElement("span");
    lab.style.color = "#71717a";
    lab.textContent = `${label}: `;
    s.append(lab, document.createTextNode(String(val)));
    info.appendChild(s);
  }
  body.appendChild(info);

  // Text content: unique strings, longest first (the prompt rises to the top).
  const seen = new Set();
  const uniq = [];
  for (const s of meta.strings) {
    const k = s.trim();
    if (k.length >= 2 && !seen.has(k)) {
      seen.add(k);
      uniq.push(s);
    }
  }
  uniq.sort((a, b) => b.length - a.length);
  const textHead = document.createElement("div");
  textHead.textContent = "Text content";
  textHead.style.cssText = "font-size:11px;font-weight:600;color:#e4e4e7;margin:6px 0;";
  body.appendChild(textHead);
  const textBlock = document.createElement("div");
  textBlock.style.cssText =
    "white-space:pre-wrap;word-break:break-word;background:#0c0c0e;border:1px solid #27272a;" +
    "border-radius:6px;padding:8px 10px;color:#a1a1aa;max-height:220px;overflow-y:auto;";
  textBlock.textContent = uniq.length ? uniq.join("\n") : "(no text found)";
  body.appendChild(textBlock);

  if (meta.raw) {
    const details = document.createElement("details");
    details.style.cssText = "margin-top:10px;";
    const summary = document.createElement("summary");
    summary.textContent = "Raw workflow JSON";
    summary.style.cssText = "cursor:pointer;color:#818cf8;font-size:11px;";
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(meta.raw, null, 2);
    pre.style.cssText =
      "white-space:pre-wrap;word-break:break-word;background:#0c0c0e;border:1px solid #27272a;" +
      "border-radius:6px;padding:8px 10px;color:#71717a;max-height:300px;overflow-y:auto;margin:6px 0 0;";
    details.append(summary, pre);
    body.appendChild(details);
  }
}

// --- reuse workflow -----------------------------------------------------------
//
// The "workflow" tEXt chunk of a generated image holds the full UI-format
// graph. The ♻ button reopens it without disturbing the current graph, using
// the frontend's own workflow-tab machinery: the workflow store's
// createTemporary() + openWorkflow() — the same pair the queue's "open job in
// a new tab" uses. That store lives in an ES-module chunk that isn't on the
// public API surface, so it's located at runtime: the loaded workflowStore
// chunk is found via the resource timeline, its export map is parsed to find
// the store composable (the store factory call keyed `workflow`), and the
// chunk is imported dynamically (already in the module registry, so this is
// free). If anything is unavailable — a frontend that restructures this — we
// fall back to app.loadGraphData() in the current tab, which is official and
// stable. Nothing here is coupled to any custom node.

let tabStorePromise = null;

function findWorkflowStoreChunkUrl() {
  try {
    const entries = performance.getEntriesByType("resource");
    for (let i = entries.length - 1; i >= 0; i--) {
      if (/\/assets\/workflowStore-[^/]+\.js$/.test(entries[i].name)) {
        return entries[i].name;
      }
    }
  } catch {
    /* performance API unavailable */
  }
  return null;
}

// Candidate store-composable locals: <name> = <factory>(`workflow`, ...).
// The `workflow` key distinguishes the main store from e.g. `workflowDraftV2`.
function parseStoreCandidateLocals(src) {
  const locals = [];
  const re = /([A-Za-z0-9_$]+)\s*=\s*[A-Za-z0-9_$]+\(\s*`workflow`\s*,/g;
  let m;
  while ((m = re.exec(src)) && locals.length < 5) locals.push(m[1]);
  return locals;
}

// Resolve a local binding to its exported name via the module's export map
// (`export{local as exported, ...}`); returns the local itself when exported
// unaliased, or null when the local isn't exported.
function resolveExportName(src, local) {
  const expIdx = src.lastIndexOf("export{");
  if (expIdx < 0) return null;
  const expEnd = src.indexOf("}", expIdx);
  if (expEnd < 0) return null;
  for (const entry of src.slice(expIdx + "export{".length, expEnd).split(",")) {
    const t = entry.trim();
    if (t === local) return local;
    const m = /^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/.exec(t);
    if (m && m[1] === local) return m[2];
  }
  return null;
}

async function getWorkflowTabStore() {
  if (!tabStorePromise) {
    tabStorePromise = (async () => {
      const url = findWorkflowStoreChunkUrl();
      if (!url) return null;
      let src = null;
      try {
        const res = await fetch(url);
        if (res.ok) src = await res.text();
      } catch {
        /* chunk unreachable */
      }
      if (!src) return null;
      const mod = await import(url);
      for (const local of parseStoreCandidateLocals(src)) {
        const exportName = resolveExportName(src, local);
        if (!exportName) continue;
        const factory = mod[exportName];
        if (typeof factory !== "function") continue;
        let store = null;
        try {
          store = factory();
        } catch {
          continue;
        }
        if (
          store &&
          typeof store.createTemporary === "function" &&
          typeof store.openWorkflow === "function"
        ) {
          return store;
        }
      }
      return null;
    })();
    // Don't cache failures — a later click may succeed once the chunk loads.
    tabStorePromise.then((s) => {
      if (!s) tabStorePromise = null;
    });
  }
  return tabStorePromise;
}

async function reuseWorkflow(asset) {
  const meta = await fetchAssetMeta(asset);
  if (!meta || !meta.workflow || typeof meta.workflow !== "object") {
    toast("No workflow metadata in this image");
    return;
  }
  const graph = meta.workflow;
  const store = await getWorkflowTabStore();
  if (store) {
    try {
      const base = (asset.name || "reused").replace(/\.[^.]+$/, "");
      const wf = store.createTemporary(`${base}.json`, graph);
      if (wf) {
        await store.openWorkflow(wf);
        toast("Workflow opened in a new tab");
        return;
      }
    } catch (err) {
      console.warn("[AssetDock] tab-store open failed, falling back", err);
    }
  }
  // Fallback: official app API, current tab.
  try {
    await app.loadGraphData(graph, true, true, null, { initiator: "user" });
    toast("Workflow loaded in the current tab (new-tab API unavailable)");
  } catch (err) {
    console.warn("[AssetDock] loadGraphData failed", err);
    toast("Could not load this image's workflow");
  }
}

// --- selection & keyboard ----------------------------------------------------

function applySelection() {
  for (const id in dom.cardsById) {
    const on = id === state.selectedId || state.multiSel.has(id);
    dom.cardsById[id].style.outline = on ? SEL_OUTLINE : "";
  }
}

function selectAsset(id, scroll) {
  state.selectedId = id;
  applySelection();
  if (scroll && dom.cardsById[id]) dom.cardsById[id].scrollIntoView({ block: "nearest" });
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
  const vh = dom.cardsEl ? dom.cardsEl.clientHeight : CARD_H_TOTAL * 2;
  return state.cols * Math.max(1, Math.floor(vh / CARD_H_TOTAL));
}

function onKeyDown(e) {
  if (menuEl) {
    if (e.key === "Escape") {
      closeAssetMenu();
      e.preventDefault();
    }
    return;
  }
  if (inspectorEl) return; // the inspector has its own key handler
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
  if (e.key === "Escape" && state.multiSel.size) {
    clearMultiSelect();
    e.preventDefault();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
    selectAllVisible();
    e.preventDefault();
    return;
  }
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

// --- batch selection ----------------------------------------------------------
//
// Ctrl/Cmd-click toggles a card into the batch selection, Shift-click selects
// the range from the current anchor, Ctrl+A selects everything loaded, and
// Esc clears. While anything is selected a floating bar offers batch actions
// over the official assets API: favorite / unfavorite (tag endpoints),
// download (content endpoint), and remove (delete endpoint — removes the dock
// record; files stay on disk). All actions run sequentially and report a
// success count; per-item failures are skipped, not fatal.

let batchBarEl = null;

function selectedAssets() {
  return state.assets.filter((a) => state.multiSel.has(a.id));
}

function toggleMultiSelect(id) {
  if (state.multiSel.has(id)) state.multiSel.delete(id);
  else state.multiSel.add(id);
  state.selectedId = id; // new anchor for the next range select
  applySelection();
  updateBatchBar();
}

function rangeSelect(id) {
  const list = visibleAssets();
  if (!list.length) return;
  let anchor = list.findIndex((a) => a.id === state.selectedId);
  if (anchor < 0) anchor = 0;
  let end = list.findIndex((a) => a.id === id);
  if (end < 0) end = 0;
  const lo = Math.min(anchor, end);
  const hi = Math.max(anchor, end);
  for (let i = lo; i <= hi; i++) state.multiSel.add(list[i].id);
  state.selectedId = id;
  applySelection();
  updateBatchBar();
}

function clearMultiSelect() {
  if (!state.multiSel.size) return;
  state.multiSel.clear();
  applySelection();
  updateBatchBar();
}

function selectAllVisible() {
  for (const a of visibleAssets()) state.multiSel.add(a.id);
  updateBatchBar();
}

function updateBatchBar() {
  const n = state.multiSel.size;
  if (!n || state.collapsed) {
    // While minimized the bar would sit on the header; hide it (the selection
    // itself persists and returns with the dock).
    if (batchBarEl) {
      batchBarEl.remove();
      batchBarEl = null;
    }
    return;
  }
  if (!batchBarEl) {
    batchBarEl = document.createElement("div");
    batchBarEl.style.cssText =
      "position:absolute;left:50%;transform:translateX(-50%);bottom:10px;" +
      "z-index:" + (DOCK_Z + 100) + ";" +
      "display:flex;align-items:center;gap:6px;background:#18181bee;" +
      "border:1px solid #3f3f46;border-radius:8px;padding:6px 10px;" +
      "box-shadow:0 6px 24px rgba(0,0,0,.5);font-family:" + MONO + ";";
    dom.panelEl.appendChild(batchBarEl);
  }
  batchBarEl.textContent = "";
  const count = document.createElement("span");
  count.textContent = `${n} selected`;
  count.style.cssText = "font-size:11px;color:#e4e4e7;margin-right:4px;white-space:nowrap;";
  batchBarEl.appendChild(count);
  const btn = (label, title, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:#101012;color:#a1a1aa;" +
      "font-size:11px;padding:3px 8px;cursor:pointer;white-space:nowrap;";
    b.onclick = fn;
    batchBarEl.appendChild(b);
  };
  btn("★ Fav", "Add all selected to favorites", () => batchFavorite(true));
  btn("☆ Unfav", "Remove all selected from favorites", () => batchFavorite(false));
  btn("↓ Download", "Download all selected files", batchDownload);
  btn("✕ Remove", "Remove selected from the dock (files stay on disk)", batchRemove);
  btn("Clear", "Clear selection (Esc)", clearMultiSelect);
  applyAria(batchBarEl);
}

async function batchFavorite(on) {
  const assets = selectedAssets();
  let done = 0;
  for (const asset of assets) {
    const tags = asset.tags || (asset.tags = []);
    const had = tags.includes("favorite");
    if (had === on) {
      done++;
      continue; // already in the desired state
    }
    const apply = (v) => {
      const i = tags.indexOf("favorite");
      if (v && i < 0) tags.push("favorite");
      if (!v && i >= 0) tags.splice(i, 1);
    };
    apply(on);
    updateStarUI(asset);
    try {
      const res = await api.fetchApi(`/api/assets/${asset.id}/tags`, {
        method: on ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["favorite"] }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      done++;
    } catch {
      apply(had);
      updateStarUI(asset);
    }
  }
  if (state.favOnly) renderCards(); // re-filter: unfavorited items leave the view
  toast(`Favorites updated (${done}/${assets.length})`);
}

async function batchDownload() {
  const assets = selectedAssets();
  let ok = 0;
  for (const asset of assets) {
    try {
      const res = await api.fetchApi(`/api/assets/${asset.id}/content`);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = asset.name || "asset";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      ok++;
    } catch {
      /* skip this one; counted in the summary */
    }
  }
  toast(`Downloaded ${ok}/${assets.length}`);
}

async function batchRemove() {
  const assets = selectedAssets();
  const n = assets.length;
  if (!n) return;
  if (!confirm(`Remove ${n} asset${n === 1 ? "" : "s"} from the dock?\n(The files stay on disk.)`)) {
    return;
  }
  let ok = 0;
  for (const asset of assets) {
    try {
      const res = await api.fetchApi(`/api/assets/${asset.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      ok++;
      state.seenIds.delete(asset.id);
      const i = state.assets.indexOf(asset);
      if (i >= 0) state.assets.splice(i, 1);
      state.multiSel.delete(asset.id);
      if (state.selectedId === asset.id) state.selectedId = null;
    } catch {
      /* keep on failure */
    }
  }
  renderCards();
  updateBatchBar();
  toast(`Removed ${ok}/${n} from the dock`);
}

function setCols(n) {
  state.cols = clampCols(n);
  localStorage.setItem("assetdock.cols", String(state.cols));
  if (dom.cardsEl) {
    dom.cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  }
  if (dom.colsEl) dom.colsEl.textContent = String(state.cols);
}

function setFit(on) {
  state.fit = !!on;
  localStorage.setItem("assetdock.fit", state.fit ? "1" : "0");
  if (dom.cardsEl) dom.cardsEl.classList.toggle("assetdock-fit", state.fit);
  if (dom.fitEl) {
    dom.fitEl.style.background = state.fit ? "#312e81" : "transparent";
    dom.fitEl.style.color = state.fit ? "#f4f4f5" : "#a1a1aa";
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
  updateSearchPlaceholder();
  resetAndLoad();
  // Keep an active query meaningful across the switch: media/all search prompts.
  if (state.mode !== "models" && state.query) startPromptScan();
  updateSearchStatus();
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
  if (!dom.tabsEl) return;
  dom.tabsEl.innerHTML = "";
  const tabBtn = (label, active, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;" +
      "background:" + (active ? "#312e81" : "transparent") + ";color:" + (active ? "#f4f4f5" : "#d4d4d8") + ";" +
      "font-size:11px;font-weight:600;padding:2px 10px;cursor:pointer;";
    b.onclick = fn;
    dom.tabsEl.appendChild(b);
    return b;
  };
  tabBtn("Media", state.mode === "media", () => setMode("media"));
  const modelsBtn = tabBtn("Models", state.mode === "models", () => setMode("models"));
  tabBtn("All", state.mode === "all", () => setMode("all"));
  attachCoverBridge(modelsBtn); // re-attach the drag-over bridge to the fresh chip
}

function renderChips() {
  if (!dom.chipsEl) return;
  dom.chipsEl.innerHTML = "";
  const chip = (label, active, title, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (title) b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:" + (active ? "#312e81" : "transparent") +
      ";color:" + (active ? "#f4f4f5" : "#a1a1aa") + ";font-size:11px;padding:2px 8px;cursor:pointer;";
    b.onclick = fn;
    dom.chipsEl.appendChild(b);
  };
  if (state.mode === "models") {
    for (const id of Object.keys(LIB_TYPES)) {
      chip(LIB_TYPES[id].label, state.libType === id, null, () => setLibType(id));
    }
  } else {
    // Media and All share the kind chips; in All, "All" also keeps models
    // visible (Images/Videos filter them out — they have no image/video mime).
    for (const [id, label] of [["all", "All"], ["image", "Images"], ["video", "Videos"]]) {
      chip(label, state.filter === id, null, () => setFilter(id));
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
  title.title = "Asset Dock v" + DOCK_VERSION;

  dom.countEl = document.createElement("span");
  dom.countEl.style.cssText = "font-size:11px;color:#71717a;font-family:" + MONO + ";";

  dom.tabsEl = document.createElement("div");
  dom.tabsEl.style.cssText = "display:flex;gap:4px;margin-left:4px;";

  dom.chipsEl = document.createElement("div");
  dom.chipsEl.style.cssText = "display:flex;gap:4px;margin-left:8px;";

  dom.searchEl = document.createElement("input");
  dom.searchEl.type = "text";
  updateSearchPlaceholder(); // per-view placeholder; single source of truth
  dom.searchEl.style.cssText =
    "width:190px;background:#101012;border:1px solid #3f3f46;border-radius:4px;" +
    "color:#e4e4e7;font-size:11px;padding:3px 8px;outline:none;";
  dom.searchEl.addEventListener("input", onSearchInput);
  dom.searchEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(searchTimer);
      applySearch(dom.searchEl.value.trim());
    } else if (e.key === "Escape") {
      dom.searchEl.value = "";
      clearTimeout(searchTimer);
      applySearch("");
      dom.searchEl.blur();
    }
  });

  const searchClear = document.createElement("button");
  searchClear.textContent = "✕";
  searchClear.title = "Clear search";
  searchClear.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 7px;cursor:pointer;";
  searchClear.onclick = () => {
    dom.searchEl.value = "";
    clearTimeout(searchTimer);
    applySearch("");
  };

  const searchWrap = document.createElement("div");
  searchWrap.style.cssText = "display:flex;align-items:center;gap:4px;margin-left:8px;";
  searchWrap.append(dom.searchEl, searchClear);

  dom.searchStatusEl = document.createElement("span");
  dom.searchStatusEl.style.cssText =
    "font-size:11px;color:#71717a;font-family:" + MONO + ";white-space:nowrap;";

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
  dom.colsEl = document.createElement("span");
  dom.colsEl.textContent = String(state.cols);
  dom.colsEl.style.cssText =
    "font-size:11px;color:#e4e4e7;font-family:" + MONO + ";min-width:18px;text-align:center;";
  colsWrap.append(
    colsLabel,
    stepBtn("−", "Fewer columns", () => setCols(state.cols - 1)),
    dom.colsEl,
    stepBtn("+", "More columns", () => setCols(state.cols + 1))
  );

  // Fit toggle: letterbox frames into the available space instead of cropping.
  dom.fitEl = document.createElement("button");
  dom.fitEl.textContent = "Fit";
  dom.fitEl.title = "Fit image/video frames to the available space (no cropping)";
  dom.fitEl.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 8px;cursor:pointer;margin-left:4px;";
  dom.fitEl.onclick = () => setFit(!state.fit);

  const spacer = document.createElement("div");
  spacer.style.flex = "1";

  const refresh = document.createElement("button");
  refresh.textContent = "↻";
  refresh.title = "Refresh";
  refresh.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:13px;padding:2px 10px;cursor:pointer;";
  refresh.onclick = () => refreshTop(true);

  // Minimize toggle: shrink the dock to just its header (the ▾ button still
  // closes it completely). Double-clicking the dock's top edge does the same.
  dom.collapseBtnEl = document.createElement("button");
  dom.collapseBtnEl.textContent = state.collapsed ? "▴" : "–";
  dom.collapseBtnEl.title = "Minimize dock to its header (or double-click the dock's top edge)";
  dom.collapseBtnEl.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  dom.collapseBtnEl.onclick = () => toggleCollapsed();

  const close = document.createElement("button");
  close.textContent = "▾";
  close.title = "Close dock (hide until reopened from the corner tab)";
  close.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  close.onclick = () => setOpen(false);

  head.append(
    title, dom.countEl, dom.tabsEl, dom.chipsEl, searchWrap, dom.searchStatusEl,
    colsWrap, dom.fitEl, spacer, refresh, dom.collapseBtnEl, close
  );
  renderTabs();
  renderChips();
  return head;
}

function buildUI() {
  // Collapsed tab
  dom.tabEl = document.createElement("button");
  dom.tabEl.textContent = "▤ Asset Dock";
  dom.tabEl.title = "Asset Dock v" + DOCK_VERSION + " — click to open";
  dom.tabEl.style.cssText =
    "position:fixed;left:12px;bottom:12px;z-index:" + DOCK_Z + ";" +
    "background:#18181b;color:#d4d4d8;border:1px solid #3f3f46;border-radius:6px;" +
    "padding:6px 12px;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4);";
  dom.tabEl.onclick = () => setOpen(true);
  document.body.appendChild(dom.tabEl);

  // Expanded panel
  dom.panelEl = document.createElement("div");
  dom.panelEl.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;z-index:" + DOCK_Z + ";" +
    `height:${state.panelHeight}px;background:#18181b;border-top:1px solid #3f3f46;` +
    "display:flex;flex-direction:column;box-shadow:0 -6px 24px rgba(0,0,0,.45);";
  // Resize handle along the top edge: drag to resize the dock, double-click
  // to minimize/expand it.
  const handle = document.createElement("div");
  handle.style.cssText =
    "flex:0 0 auto;height:" + HANDLE_H + "px;cursor:ns-resize;background:transparent;";
  handle.title = "Drag to resize · double-click to minimize/expand";
  handle.addEventListener("mousedown", onHandleMouseDown);
  handle.addEventListener("dblclick", toggleCollapsed);
  handle.addEventListener("mouseenter", () => {
    if (!resizeDrag) handle.style.background = "#27272a";
  });
  handle.addEventListener("mouseleave", () => {
    if (!resizeDrag) handle.style.background = "transparent";
  });
  headerEl = buildHeader();
  dom.cardsEl = document.createElement("div");
  dom.cardsEl.className = "assetdock-grid";
  dom.cardsEl.style.cssText =
    `flex:1;gap:${GAP}px;padding:8px 10px;` +
    `grid-auto-rows:${CARD_H_TOTAL}px;align-content:start;` +
    "overflow-y:auto;overflow-x:hidden;";
  dom.cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  dom.cardsEl.addEventListener("scroll", onDockScroll);
  dom.panelEl.append(handle, headerEl, dom.cardsEl);
  document.body.appendChild(dom.panelEl);

  // Thumbnail fit mode is a class on the grid: cover (crop to fill, default)
  // or contain (letterbox the whole frame). One stylesheet, zero rebuilds.
  const style = document.createElement("style");
  style.textContent =
    ".assetdock-grid{display:grid}" +
    ".assetdock-media{object-fit:cover}" +
    ".assetdock-fit .assetdock-media{object-fit:contain}";
  document.head.appendChild(style);

  initPanelObservers();
  applyDockInsets();
  applyDockLayout();
  window.addEventListener("resize", onWindowResize);
  setFilter(state.filter); // sync chip styling without clobbering state
  setFit(state.fit);
  applyOpen();
  applyAria(dom.panelEl);
  applyAria(dom.tabEl);
}

// --- dock geometry: sidebar insets, resize, collapse -------------------------
//
// The dock sits at the bottom of the viewport, but ComfyUI's own side panels
// (the assets/nodes/models/console sidebar, the docked agent panel) occupy the
// screen edges and can cover it. The dock insets itself (and its collapsed tab)
// so nothing is hidden, whichever side a panel is on. Insets come from two
// sources: the known panel selectors the frontend's own canvas-viewport
// observer uses, plus a generic two-pass edge scan (narrow edge-hugging
// chrome at any CSS position, plus the frontend's own inset workspace area —
// see edgeChromeInsets). A ResizeObserver tracks collapse/resize smoothly; a debounced
// MutationObserver re-attaches it if the panels are re-created; each applied
// inset change logs one console line naming what it measured. A 6px strip
// along the dock's top edge resizes its height (drag; double-click minimizes),
// and the header's – button minimizes the dock to just its header. Height and
// collapsed state persist.

const SIDE_PANEL_SELECTORS = [
  "#first-side-panel",
  "#last-side-panel",
  '[data-testid="docked-agent-panel"]',
];

function clampPanelHeight(h) {
  const max = Math.floor(window.innerHeight * PANEL_MAX_VH);
  return Math.min(max, Math.max(PANEL_MIN_H, Math.round(h)));
}

function applyPanelRect(rect, insets, matched, label) {
  if (!rect || rect.width <= 0) return;
  const vw = window.innerWidth;
  const centerX = rect.left + rect.width / 2;
  if (centerX < vw / 2) {
    // left-side panel: the dock starts after it
    if (rect.right > insets.left) {
      insets.left = Math.ceil(rect.right);
      matched.push(label);
    }
  } else {
    // right-side panel: the dock ends before it
    if (vw - rect.left > insets.right) {
      insets.right = Math.ceil(vw - rect.left);
      matched.push(label);
    }
  }
}

// Generic fallback, two passes over the DOM:
// 1. Narrow chrome: any element hugging a viewport edge that is tall (>=60vh)
//    and narrow (<=50vw) is a side rail/panel. No CSS-position requirement:
//    the minimized icon rail is an in-flow flex child, not a fixed overlay,
//    so position would filter out exactly the case we need to catch.
// 2. Workspace area: the frontend sizes the canvas/workspace to the space
//    left over after its chrome (rail, open side panel). Such an element is
//    wide but not full-width, tall, and starts near the top-left; its edges
//    are ground truth for the insets in every state — panel expanded, panel
//    minimized to the rail, or focus mode with no chrome at all.
// Catches side panels whose ids/classes we don't know — e.g. a sidebar
// rendered under a different frontend version or layout mode.
function edgeChromeInsets(insets, matched) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = vw * 0.5; // narrow chrome is at most half the viewport wide
  const minH = vh * 0.6; // chrome spans most of the viewport height
  const all = document.body.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (
      el === dom.panelEl || el === dom.tabEl ||
      (dom.panelEl && dom.panelEl.contains(el)) ||
      (dom.tabEl && dom.tabEl.contains(el)) ||
      el.id === "assetdock-toast"
    ) {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.height < minH) continue;
    const label =
      (el.id && "#" + el.id) ||
      (el.getAttribute("data-testid") && "[data-testid=" + el.getAttribute("data-testid") + "]") ||
      (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : el.tagName);
    if (r.width <= maxW) {
      // pass 1: narrow edge-hugging chrome
      if (r.left < vw * 0.2 && r.right > 0 && r.right < vw * 0.5) {
        if (r.right > insets.left) {
          insets.left = Math.ceil(r.right);
          matched.push(label);
        }
      } else if (r.right > vw * 0.8 && r.left > vw * 0.5 && r.left < vw) {
        const inset = vw - r.left;
        if (inset > insets.right) {
          insets.right = Math.ceil(inset);
          matched.push(label);
        }
      }
      continue;
    }
    // pass 2: wide workspace/canvas area inset by the surrounding chrome
    if (r.width >= vw * 0.99) continue; // body-level wrapper: spans everything
    if (r.top >= vh * 0.2 || r.left >= vw * 0.2) continue;
    if (r.left > insets.left) {
      insets.left = Math.ceil(r.left);
      matched.push(label);
    }
    const rightInset = vw - r.right;
    if (rightInset > 0 && rightInset < maxW && rightInset > insets.right) {
      insets.right = Math.ceil(rightInset);
      matched.push(label);
    }
  }
}

function sidePanelInsets() {
  const insets = { left: 0, right: 0 };
  const matched = [];
  for (const sel of SIDE_PANEL_SELECTORS) {
    let rect = null;
    try {
      rect = document.querySelector(sel)?.getBoundingClientRect();
    } catch {
      /* selector engine hiccup: ignore this panel */
    }
    applyPanelRect(rect, insets, matched, sel);
  }
  edgeChromeInsets(insets, matched);
  return { insets, matched };
}

let insetRaf = 0;
let lastInsetKey = "";
// Diagnostics are opt-in: set assetdock.debug=1 in localStorage to get the
// one-line-per-change inset log (useful when the dock ever mis-measures).
function dockDebug(...args) {
  try {
    if (localStorage.getItem("assetdock.debug") === "1") console.info("[AssetDock]", ...args);
  } catch {
    /* storage unavailable (private mode): diagnostics off */
  }
}
function applyDockInsets() {
  // Coalesce bursts (ResizeObserver fires per animation frame while a panel
  // slides) into one measurement per frame.
  if (insetRaf) return;
  insetRaf = requestAnimationFrame(() => {
    insetRaf = 0;
    if (!dom.panelEl || !dom.tabEl) return;
    const { insets, matched } = sidePanelInsets();
    dom.panelEl.style.left = insets.left + "px";
    dom.panelEl.style.right = insets.right + "px";
    dom.tabEl.style.left = 12 + insets.left + "px";
    const key = insets.left + "/" + insets.right;
    if (key !== lastInsetKey) {
      lastInsetKey = key;
      // One line per change: shows what the dock considers edge chrome, so a
      // misplaced dock can be diagnosed from the browser console.
      dockDebug("side insets", key, "via", matched.join(", ") || "(none)");
    }
  });
}

function observeSidePanels() {
  if (!panelRO) return;
  for (const sel of SIDE_PANEL_SELECTORS) {
    const el = document.querySelector(sel);
    if (el) panelRO.observe(el);
  }
}

function initPanelObservers() {
  if (panelRO) return;
  panelRO = new ResizeObserver(() => applyDockInsets());
  // Panels can be re-created when the layout mode changes; re-attach whenever
  // the DOM changes (debounced — the RO's initial callback for a newly
  // observed element re-applies the insets, so the dock follows along).
  panelMO = new MutationObserver(() => {
    clearTimeout(panelAttachTimer);
    panelAttachTimer = setTimeout(observeSidePanels, 300);
  });
  panelMO.observe(document.body, { childList: true, subtree: true });
  observeSidePanels();
}

function onWindowResize() {
  applyDockInsets();
  const h = clampPanelHeight(state.panelHeight);
  if (h !== state.panelHeight) {
    state.panelHeight = h;
    applyDockLayout();
  }
}

function applyDockLayout() {
  if (!dom.panelEl) return;
  // display:grid lives in the .assetdock-grid stylesheet rule, so clearing the
  // inline property on expand restores the grid. (Clearing an inline
  // display:grid declaration instead would collapse the grid to block and
  // make the Cols control a no-op.)
  dom.cardsEl.style.display = state.collapsed ? "none" : "";
  dom.panelEl.style.height = state.collapsed ? "auto" : state.panelHeight + "px";
  if (dom.collapseBtnEl) {
    dom.collapseBtnEl.textContent = state.collapsed ? "▴" : "–";
    dom.collapseBtnEl.title = state.collapsed
      ? "Expand dock"
      : "Minimize dock to its header (or double-click the dock's top edge)";
  }
}

function setCollapsed(collapsed) {
  state.collapsed = !!collapsed;
  localStorage.setItem("assetdock.collapsed", state.collapsed ? "1" : "0");
  applyDockLayout();
  updateBatchBar(); // the floating bar would sit on the header while minimized
}

function toggleCollapsed() {
  setCollapsed(!state.collapsed);
}

function onHandleMouseDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  if (state.collapsed) setCollapsed(false); // dragging from minimized expands
  resizeDrag = { startY: e.clientY, startH: dom.panelEl.getBoundingClientRect().height };
  document.addEventListener("mousemove", onResizeMove);
  document.addEventListener("mouseup", onResizeUp);
  document.body.style.userSelect = "none";
  document.body.style.cursor = "ns-resize";
}

function onResizeMove(e) {
  if (!resizeDrag) return;
  state.panelHeight = clampPanelHeight(
    resizeDrag.startH + (resizeDrag.startY - e.clientY)
  );
  dom.panelEl.style.height = state.panelHeight + "px";
}

function onResizeUp() {
  resizeDrag = null;
  document.removeEventListener("mousemove", onResizeMove);
  document.removeEventListener("mouseup", onResizeUp);
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
  localStorage.setItem("assetdock.height", String(state.panelHeight));
}

function onDockScroll() {
  if (!dom.cardsEl) return;
  if (
    dom.cardsEl.scrollTop + dom.cardsEl.clientHeight >=
    dom.cardsEl.scrollHeight - SCROLL_MARGIN
  ) {
    loadMore();
  }
}

function applyOpen() {
  const show = state.open;
  dom.panelEl.style.display = show ? "flex" : "none";
  dom.tabEl.style.display = show ? "none" : "block";
  localStorage.setItem("assetdock.open", show ? "1" : "0");
  if (show) {
    applyDockInsets(); // sidebar state may have changed while the dock was closed
    if (state.loadedOnce) refreshTop();
    else loadMore();
    startLivePoll();
  } else {
    stopLivePoll();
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
  // The lightbox only shows media; in the All view model files are mixed into
  // the list, so navigation skips anything that isn't an image or video.
  const list = visibleAssets().filter((a) => mediaKind(a) !== "other");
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
  const lbInfo = document.createElement("button");
  lbInfo.textContent = "ℹ Info";
  lbInfo.title = "Inspect metadata (prompt, seed, workflow)";
  lbInfo.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:#18181b;color:#a1a1aa;" +
    "font-size:11px;padding:3px 10px;cursor:pointer;white-space:nowrap;";
  lbInfo.onclick = () => openInspector(asset);
  const lbReuse = document.createElement("button");
  lbReuse.textContent = "♻ Reuse";
  lbReuse.title = "Open this image's workflow in a new tab";
  lbReuse.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:#18181b;color:#a1a1aa;" +
    "font-size:11px;padding:3px 10px;cursor:pointer;white-space:nowrap;";
  lbReuse.onclick = () => reuseWorkflow(asset);
  bar.append(
    navBtn("‹", "Previous (←)", () => lightboxNavigate(-1)),
    name,
    meta,
    openTab,
    lbStar,
    lbReuse,
    lbInfo,
    navBtn("›", "Next (→)", () => lightboxNavigate(1))
  );

  overlay.append(media, bar);
  document.body.appendChild(overlay);
  lightboxEl = overlay;
  applyAria(overlay);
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
  if (drained && state.open) schedulePostDrainRefresh();
}

// The assets DB indexes new files asynchronously — the seeder queues an output
// scan after execution, so a single refresh at queue-drain can run before the
// new file is indexed and miss it. Retry until the total grows (or give up).
function schedulePostDrainRefresh() {
  const startTotal = state.total;
  refreshTop(true);
  let attempt = 0;
  const retry = () => {
    if (!state.open || attempt >= 4) return;
    if (state.total > startTotal) return; // indexed and picked up
    attempt++;
    refreshTop(true).then(() => setTimeout(retry, 2500));
  };
  setTimeout(retry, 2000);
}

// Live updates: a lightweight probe every LIVE_POLL_MS while the dock is open
// and the page is visible. It fetches one asset (limit=1) with the current
// query and compares the reported total — ~1 KB, no thumbnails. If the total
// grew, the first page is refreshed (new items prepend, scroll preserved); if
// it shrank, the view is rebuilt from scratch (removals disappear). This is
// the safety net that makes the dock fully hands-off: it catches generations
// the queue-drain refresh missed (indexing lag), files copied in or deleted
// outside ComfyUI, and anything else that changes the asset set. The
// drain-triggered refresh above stays as the fast path.
let livePollTimer = null;

function startLivePoll() {
  if (livePollTimer) return;
  livePollTimer = setInterval(livePollTick, LIVE_POLL_MS);
}

function stopLivePoll() {
  if (livePollTimer) {
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
}

async function livePollTick() {
  if (!state.open || document.hidden) return;
  if (state.inflight) return; // don't overlap a user-triggered fetch
  try {
    const res = await api.fetchApi(buildListUrl(null, 1));
    if (!res.ok) return;
    const data = await res.json();
    const total = typeof data.total === "number" ? data.total : null;
    if (total === null || total === state.total) return;
    if (total > state.total) refreshTop(true);
    else resetAndLoad(); // removals: rebuild so stale cards disappear
  } catch {
    /* transient network error: try again next tick */
  }
}

function onVisibilityChange() {
  // Catch up immediately when the tab becomes visible again.
  if (!document.hidden && state.open) livePollTick();
}

app.registerExtension({
  name: "ComfyUI.AssetDock",
  setup() {
    buildUI();
    loadMore();
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("dragover", onDockDragOver, true);
    document.addEventListener("drop", onDockDrop, true);
    document.addEventListener("dragend", onDockDragEnd, true);
    document.addEventListener("visibilitychange", onVisibilityChange);
    api.addEventListener("status", onStatus);
  },
});