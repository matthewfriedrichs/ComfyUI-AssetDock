// Card grid: rendering, per-card UI (star, drag, cover-drop targets), favorites.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { clearMultiSelect, rangeSelect, toggleMultiSelect } from "./batch.js";
import { CAPTION_H, CARD_H, CARD_H_TOTAL, LIB_TYPES, MONO } from "./constants.js";
import { buildModelThumb, setCover } from "./covers.js";
import { hideSentinel } from "./data.js";
import { getDragAsset, startCardDrag } from "./drag-out.js";
import { openInspector } from "./inspector.js";
import { openLightbox, syncLightboxStar } from "./lightbox.js";
import { showAssetMenu } from "./menu.js";
import { reuseWorkflow } from "./reuse.js";
import { applySelection, selectAsset } from "./selection.js";
import { dom, promptCandidates, state, visibleAssets } from "./state.js";
import { applyAria, fmtSize, fmtTime, isModelAsset, mediaKind } from "./utils.js";
import { api } from "../../../scripts/api.js";

export function updateCount(list) {
  const n = list ? list.length : visibleAssets().length;
  if (dom.countEl) {
    dom.countEl.textContent = state.total ? `${n}/${state.total}` : String(n);
    dom.countEl.title = `${n} shown · ${state.total} total`;
  }
  if (dom.tabEl) dom.tabEl.title = `${n} asset(s)`;
}

export function showEmpty() {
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

export function renderCards() {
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

export function appendCard(asset) {
  const card = buildCard(asset);
  dom.cardsById[asset.id] = card;
  if (dom.sentinelEl) dom.cardsEl.insertBefore(card, dom.sentinelEl);
  else dom.cardsEl.appendChild(card);
}

export function buildCard(asset) {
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
  card.addEventListener("dragstart", (e) => startCardDrag(asset, e));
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
      const dragged = getDragAsset();
      if (dragged && !isModelAsset(dragged)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        coverHighlight(true);
      }
    });
    card.addEventListener("dragleave", () => coverHighlight(false));
    card.addEventListener("drop", (e) => {
      coverHighlight(false);
      const src = getDragAsset();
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

export function modelBadge(asset) {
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
export async function toggleFavorite(asset) {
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

export function updateStarUI(asset) {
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
  syncLightboxStar(asset.id, isFav, label);
}
