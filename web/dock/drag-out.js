// Drag-out to canvas: loader nodes for models, upload+load for media.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { LOADER_NODES } from "./constants.js";
import { isModelAsset, mediaKind, toast } from "./utils.js";
import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

// Model cards are draggable. Dropping one on the graph canvas creates the
// matching loader node with the file pre-selected — mirroring the frontend's
// own addNodeAt (addNodeMenu.ts): LiteGraph.createNode with targetGraph,
// position, attach, change-tracked. The drag also carries the loader path as
// text, so it can be dropped into any text/path widget.
let dockDragAsset = null;

// Single entry point for starting a card drag: records the dragged asset —
// cover-assignment drop targets and the canvas drop handlers read it back via
// getDragAsset — and carries the file path as text/plain for widget drops.
export function startCardDrag(asset, e) {
  dockDragAsset = asset;
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData("text/plain", asset.loader_path || asset.name);
}

export function getDragAsset() {
  return dockDragAsset;
}

export function loaderMappingFor(asset) {
  for (const t of asset.tags || []) {
    if (LOADER_NODES[t]) return LOADER_NODES[t];
  }
  return null;
}

// Prefer a value that exists in the widget's own option list — separators and
// folder prefixes can differ between the asset record and the server list.
export function pickLoaderValue(widget, asset) {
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

export function onDockDragEnd() {
  dockDragAsset = null;
}

// Internal drags carry the text/plain payload set on dragstart. External file
// drags (Explorer) carry "Files" and must never be treated as ours: dragend
// may not fire when the source card left the DOM mid-drag, so a stale
// dockDragAsset would otherwise misread an external drop.
export function dragIsInternal(e) {
  const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
  return types.includes("text/plain");
}

// Only the graph canvas needs preventDefault on dragover (so the drop fires);
// textareas keep the browser's native text-insert behavior untouched.
export function onDockDragOver(e) {
  if (!dockDragAsset) return;
  if (!dragIsInternal(e)) return;
  if (e.target && e.target.id === "graph-canvas") {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  }
}

export function onDockDrop(e) {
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

export function createLoaderNodeFor(asset, clientX, clientY) {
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

export function viewportCenterPos() {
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
export async function copyAssetToInput(asset) {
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

export async function copyAndLoadMedia(asset, clientX, clientY) {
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

export function createMediaLoaderNode(type, widgetName, value, clientX, clientY) {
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
