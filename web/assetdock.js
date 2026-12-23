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

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { buildUI } from "./dock/chrome.js";
import { loadMore } from "./dock/data.js";
import { onDockDragEnd, onDockDragOver, onDockDrop } from "./dock/drag-out.js";
import { onStatus, onVisibilityChange } from "./dock/refresh.js";
import { onKeyDown } from "./dock/selection.js";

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
