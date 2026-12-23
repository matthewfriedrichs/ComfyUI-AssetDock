// Model cover images: storage, thumbnails, assignment picker, drag bridge.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { modelBadge } from "./cards.js";
import { DOCK_Z } from "./constants.js";
import { isResult } from "./data.js";
import { getDragAsset } from "./drag-out.js";
import { fetchAssetMeta } from "./inspector.js";
import { dom, state } from "./state.js";
import { applyAria, isModelAsset, toast } from "./utils.js";
import { api } from "../../../scripts/api.js";

//
// A model asset (LoRA, checkpoint, VAE, …) can carry a reference image: the
// cover is stored in the asset's official user_metadata (PUT /api/assets/{id}),
// so it is server-persisted, frontend-only, and survives reloads, browsers and
// dock reinstalls. Covers render as the model card's thumbnail in the Models
// and All views. Assignment starts from the image side (right-click -> Set as
// cover image…): the picker pre-fills with the model loaders the image's own
// workflow used and adds a name search over every indexed model.
export const COVER_KEY = "dockCover";

export function coverOf(asset) {
  const md = asset.user_metadata;
  return md && md[COVER_KEY] && md[COVER_KEY].id ? md[COVER_KEY] : null;
}

export function coverSrc(cover) {
  return "/api/assets/" + cover.id + "/content";
}

// Model thumbnail: the assigned cover image when present, else the generic
// glyph. Shared by buildCard and refreshCardCover so both stay in sync.
export function buildModelThumb(thumb, asset) {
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

export function modelGlyph() {
  const glyph = document.createElement("div");
  glyph.textContent = "◈";
  glyph.style.cssText =
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;" +
    "font-size:40px;color:#3f3f46;";
  return glyph;
}

// Swap a model card's thumbnail in place (no full grid rebuild).
export function refreshCardCover(asset) {
  const card = dom.cardsById[asset.id];
  if (!card) return;
  const thumb = card.querySelector("[data-thumb]");
  if (thumb) buildModelThumb(thumb, asset);
}

export async function writeCoverMeta(modelAsset, cover) {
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

export async function setCover(modelAsset, imageAsset) {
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

export async function clearCover(modelAsset) {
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
export function modelLoadersFromMeta(meta) {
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
// kinds are on screen, so no bridge is needed there.) The flip is
// self-limiting: once the view switches, state.mode is no longer "media" and
// further dragover events no-op. The source card leaves the DOM when the view
// switches — per spec the drop still lands, but dragend may not fire, so drag
// state is reset on dragstart/drop instead of relying on dragend.
export function attachCoverBridge(btn, switchMode) {
  btn.addEventListener("dragover", (e) => {
    const dragged = getDragAsset();
    if (!dragged || isModelAsset(dragged) || state.mode !== "media") return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    btn.style.borderColor = "#818cf8";
    switchMode("models"); // renderTabs re-attaches the bridge to the new chip
  });
  btn.addEventListener("dragleave", () => {
    btn.style.borderColor = "";
  });
}

//
// Modal opened from an image card's context menu. Suggests the model loaders
// the image's own workflow used (parsed from its embedded workflow chunk),
// plus a debounced name search over every indexed model. Picking a row writes
// the cover via user_metadata and closes the picker.
let coverPickerEl = null;

let coverPickerGen = 0;

export function closeCoverPicker() {
  if (!coverPickerEl) return;
  coverPickerEl.remove();
  coverPickerEl = null;
  document.removeEventListener("keydown", onCoverPickerKey);
}

export function onCoverPickerKey(e) {
  if (e.key === "Escape") closeCoverPicker();
}

export async function openCoverPicker(imageAsset) {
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

  let pickerTimer = 0;
  search.oninput = () => {
    clearTimeout(pickerTimer);
    pickerTimer = setTimeout(async () => {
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
