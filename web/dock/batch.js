// Multi-select batch actions: favorite, download, remove.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { renderCards, updateStarUI } from "./cards.js";
import { DOCK_Z, MONO } from "./constants.js";
import { applySelection } from "./selection.js";
import { dom, state, visibleAssets } from "./state.js";
import { applyAria, toast } from "./utils.js";
import { api } from "../../../scripts/api.js";

//
// Ctrl/Cmd-click toggles a card into the batch selection, Shift-click selects
// the range from the current anchor, Ctrl+A selects everything loaded, and
// Esc clears. While anything is selected a floating bar offers batch actions
// over the official assets API: favorite / unfavorite (tag endpoints),
// download (content endpoint), and remove (delete endpoint — removes the dock
// record; files stay on disk). All actions run sequentially and report a
// success count; per-item failures are skipped, not fatal.
let batchBarEl = null;

export function selectedAssets() {
  return state.assets.filter((a) => state.multiSel.has(a.id));
}

export function toggleMultiSelect(id) {
  if (state.multiSel.has(id)) state.multiSel.delete(id);
  else state.multiSel.add(id);
  state.selectedId = id; // new anchor for the next range select
  applySelection();
  updateBatchBar();
}

export function rangeSelect(id) {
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

export function clearMultiSelect() {
  if (!state.multiSel.size) return;
  state.multiSel.clear();
  applySelection();
  updateBatchBar();
}

export function selectAllVisible() {
  for (const a of visibleAssets()) state.multiSel.add(a.id);
  updateBatchBar();
}

export function updateBatchBar() {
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

export async function batchFavorite(on) {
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

export async function batchDownload() {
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

export async function batchRemove() {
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
