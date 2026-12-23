// Full-screen lightbox with keyboard navigation.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { toggleFavorite } from "./cards.js";
import { DOCK_Z, MONO } from "./constants.js";
import { openInspector } from "./inspector.js";
import { reuseWorkflow } from "./reuse.js";
import { selectAsset } from "./selection.js";
import { state, visibleAssets } from "./state.js";
import { applyAria, fmtSize, fmtTime, mediaKind } from "./utils.js";

let lightboxEl = null;

let lightboxAssetId = null;

export function isLightboxOpen() {
  return !!lightboxEl;
}

// Live-sync the lightbox star when a favorite toggles from the card grid or
// the batch bar while the lightbox is open on this asset.
export function syncLightboxStar(assetId, isFav, label) {
  if (!lightboxEl || lightboxAssetId !== assetId) return;
  const lbStar = lightboxEl.querySelector("[data-lbstar]");
  if (!lbStar) return;
  lbStar.textContent = isFav ? "★" : "☆";
  lbStar.style.color = isFav ? "#fbbf24" : "#a1a1aa";
  lbStar.title = label;
  lbStar.setAttribute("aria-label", label);
}

export function closeLightbox() {
  if (!lightboxEl) return;
  const video = lightboxEl.querySelector("video");
  if (video) video.pause();
  lightboxEl.remove();
  lightboxEl = null;
  lightboxAssetId = null;
  document.removeEventListener("keydown", onLightboxKey);
}

export function onLightboxKey(e) {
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

export function lightboxNavigate(delta) {
  // The lightbox only shows media; in the All view model files are mixed into
  // the list, so navigation skips anything that isn't an image or video.
  let list = visibleAssets().filter((a) => mediaKind(a) !== "other");
  let idx = list.findIndex((a) => a.id === lightboxAssetId);
  if (idx < 0) {
    // The open asset fell out of the current view's list (a live refresh
    // reshaped it, or it was opened under a since-changed filter): navigate
    // the full media list instead of stranding the user with dead arrow keys.
    list = state.assets.filter((a) => mediaKind(a) !== "other");
    idx = list.findIndex((a) => a.id === lightboxAssetId);
  }
  if (idx < 0) return; // not loaded at all: nothing sane to navigate to
  const next = list[(idx + delta + list.length) % list.length];
  if (next) openLightbox(next);
}

export function openLightbox(asset) {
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
