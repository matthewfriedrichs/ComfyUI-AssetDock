import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// ---------------------------------------------------------------------------
// Asset Dock: a bottom-docked gallery of generated media (images, videos).
// Data comes from the official assets API (GET /api/assets, --enable-assets);
// thumbnails reuse each asset's preview_url, so nothing is re-implemented.
// Pure overlay DOM: the LiteGraph canvas is never resized or reparented.
// ---------------------------------------------------------------------------

const DOCK_Z = 9500; // above canvas widgets, below ComfyUI modal layers
const PANEL_HEIGHT = 262;
const FETCH_DEBOUNCE_MS = 4000;
const CARD_H = 150;

const state = {
  open: localStorage.getItem("assetdock.open") === "1",
  filter: localStorage.getItem("assetdock.filter") || "all", // all | image | video
  assets: [],
  lastFetch: 0,
  inflight: false,
  lastBusy: false,
};

let panelEl = null;
let tabEl = null;
let lightboxEl = null;
let cardsEl = null;
let headerEl = null;
let countEl = null;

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

async function fetchAssets(force = false) {
  const now = Date.now();
  if (state.inflight) return;
  if (!force && now - state.lastFetch < FETCH_DEBOUNCE_MS) return;
  state.inflight = true;
  try {
    const res = await api.fetchApi("/api/assets?limit=120&sort=created_at&order=desc");
    if (!res.ok) {
      renderError(res.status);
      return;
    }
    const data = await res.json();
    // "temp" assets are in-flight PreviewImage dumps; the dock shows results.
    state.assets = (data.assets || []).filter((a) => !(a.tags || []).includes("temp"));
    state.lastFetch = now;
    renderCards();
  } catch {
    renderError(0);
  } finally {
    state.inflight = false;
  }
}

function renderError(status) {
  if (!cardsEl) return;
  cardsEl.innerHTML = "";
  const msg = document.createElement("div");
  msg.style.cssText =
    "padding:24px;color:#a1a1aa;font-size:13px;font-family:" + MONO + ";";
  msg.textContent =
    status === 404 || status === 403
      ? "Assets API unavailable — start ComfyUI with --enable-assets to use the dock."
      : `Could not load assets (HTTP ${status || "network"}). Retry with ↻.`;
  cardsEl.appendChild(msg);
}

// --- cards ------------------------------------------------------------------

function visibleAssets() {
  if (state.filter === "all") return state.assets;
  return state.assets.filter((a) => mediaKind(a) === state.filter);
}

function renderCards() {
  if (!cardsEl) return;
  cardsEl.innerHTML = "";
  const list = visibleAssets();
  if (countEl) countEl.textContent = String(list.length);
  if (tabEl) tabEl.title = `${list.length} asset(s)`;
  if (!list.length) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:24px;color:#71717a;font-size:13px;";
    empty.textContent = "No assets match this filter yet.";
    cardsEl.appendChild(empty);
    return;
  }
  for (const asset of list) {
    const kind = mediaKind(asset);
    const card = document.createElement("div");
    card.style.cssText =
      "flex:0 0 auto;cursor:pointer;border:1px solid #3f3f46;border-radius:6px;" +
      "overflow:hidden;background:#101012;position:relative;";
    card.title = `${asset.display_name || asset.name}\n${fmtTime(asset.created_at)}\n${fmtSize(asset.size)}`;
    card.onclick = () => openLightbox(asset);

    let media;
    if (kind === "video") {
      media = document.createElement("video");
      media.src = asset.preview_url;
      media.muted = true;
      media.preload = "metadata";
      media.style.cssText = `height:${CARD_H}px;width:auto;display:block;background:#000;`;
      const badge = document.createElement("div");
      badge.textContent = "▶";
      badge.style.cssText =
        "position:absolute;top:6px;right:6px;background:rgba(0,0,0,.65);color:#fff;" +
        "border-radius:4px;padding:1px 6px;font-size:11px;pointer-events:none;";
      card.append(media, badge);
    } else {
      media = document.createElement("img");
      media.src = asset.preview_url;
      media.loading = "lazy";
      media.style.cssText = `height:${CARD_H}px;width:auto;display:block;background:#000;`;
      card.appendChild(media);
    }
    media.onerror = () => {
      media.remove();
      const ph = document.createElement("div");
      ph.style.cssText =
        `height:${CARD_H}px;width:160px;display:flex;align-items:center;justify-content:center;` +
        "color:#71717a;font-size:11px;";
      ph.textContent = asset.name || "?";
      card.appendChild(ph);
    };

    const cap = document.createElement("div");
    cap.style.cssText =
      "padding:4px 6px;font-family:" + MONO + ";font-size:10px;color:#a1a1aa;" +
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px;";
    cap.textContent = asset.display_name || asset.name;
    card.appendChild(cap);
    cardsEl.appendChild(card);
  }
}

function setFilter(next) {
  state.filter = next;
  localStorage.setItem("assetdock.filter", next);
  for (const chip of headerEl.querySelectorAll("[data-filter]")) {
    const on = chip.dataset.filter === next;
    chip.style.background = on ? "#312e81" : "transparent";
    chip.style.color = on ? "#f4f4f5" : "#a1a1aa";
  }
  renderCards();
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

  const chips = document.createElement("div");
  chips.style.cssText = "display:flex;gap:4px;margin-left:8px;";
  for (const [id, label] of [["all", "All"], ["image", "Images"], ["video", "Videos"]]) {
    const chip = document.createElement("button");
    chip.textContent = label;
    chip.dataset.filter = id;
    chip.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
      "font-size:11px;padding:2px 8px;cursor:pointer;";
    chip.onclick = () => setFilter(id);
    chips.appendChild(chip);
  }

  const spacer = document.createElement("div");
  spacer.style.flex = "1";

  const refresh = document.createElement("button");
  refresh.textContent = "↻";
  refresh.title = "Refresh";
  refresh.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:13px;padding:2px 10px;cursor:pointer;";
  refresh.onclick = () => fetchAssets(true);

  const close = document.createElement("button");
  close.textContent = "▾";
  close.title = "Collapse dock";
  close.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  close.onclick = () => setOpen(false);

  head.append(title, countEl, chips, spacer, refresh, close);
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
    "flex:1;display:flex;gap:8px;align-items:flex-start;padding:8px 10px;" +
    "overflow-x:auto;overflow-y:hidden;";
  panelEl.append(headerEl, cardsEl);
  document.body.appendChild(panelEl);

  setFilter(state.filter); // sync chip styling without clobbering state
  applyOpen();
}

function applyOpen() {
  const show = state.open;
  panelEl.style.display = show ? "flex" : "none";
  tabEl.style.display = show ? "none" : "block";
  localStorage.setItem("assetdock.open", show ? "1" : "0");
  if (show) fetchAssets(false);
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
  document.removeEventListener("keydown", onLightboxKey);
}

function onLightboxKey(e) {
  if (e.key === "Escape") closeLightbox();
}

function openLightbox(asset) {
  closeLightbox();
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
  const name = document.createElement("span");
  name.textContent = asset.display_name || asset.name;
  name.style.cssText = "color:#e4e4e7;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:50vw;";
  const meta = document.createElement("span");
  meta.textContent = [kind, fmtSize(asset.size), fmtTime(asset.created_at)].filter(Boolean).join("  ·  ");
  meta.style.cssText = "color:#71717a;font-size:11px;white-space:nowrap;";
  const openTab = document.createElement("a");
  openTab.href = asset.preview_url;
  openTab.target = "_blank";
  openTab.rel = "noopener";
  openTab.textContent = "open original ↗";
  openTab.style.cssText = "color:#818cf8;font-size:11px;text-decoration:none;white-space:nowrap;";
  bar.append(name, meta, openTab);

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
  if (drained && state.open) fetchAssets(false);
}

app.registerExtension({
  name: "ComfyUI.AssetDock",
  setup() {
    buildUI();
    fetchAssets(true);
    api.addEventListener("status", onStatus);
  },
});
