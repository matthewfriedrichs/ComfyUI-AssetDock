# Asset Dock

A bottom-docked gallery for ComfyUI-generated media — images and videos, plus the
model files (LoRAs, checkpoints, VAEs, ControlNets) already indexed by ComfyUI —
in a resizable panel that keeps out of your way.

**Pure frontend.** It reads ComfyUI's official assets API (`/api/assets`, enabled
with `--enable-assets`) and writes back only through official endpoints (the
`favorite` tag, asset `user_metadata`, and `/upload/image` when you drag media
out). No nodes, no model loading, no server-side code of its own, nothing that
touches the graph or renderer internals.

## Requirements

- ComfyUI started with `--enable-assets`
- Tested against ComfyUI 0.49 / frontend 1.62.x

## Install

1. Clone into your custom nodes folder:
   ```
   cd ComfyUI/custom_nodes
   git clone https://github.com/matthewfriedrichs/ComfyUI-AssetDock.git
   ```
   (or install from git URL via ComfyUI Manager, once listed)
2. Make sure the server runs with `--enable-assets` (add it to your launch
   command/bat).
3. Restart ComfyUI, then hard-refresh the browser (Ctrl+Shift+R).

The dock appears as a **▤ Asset Dock** tab at the bottom-left corner; click it to
open.

## Features

- **Three tabs** — Media (generated images/videos only), Models (indexed model
  files by type: LoRAs, checkpoints, diffusion models, VAEs, ControlNets), and
  All (everything at once). Wrapping grid with a Cols control, infinite scroll,
  and a Fit toggle that letterboxes frames instead of cropping.
- **Geometry that respects your layout** — the dock insets itself around
  ComfyUI's side panels (the assets/nodes/models/console sidebar, docked agent
  panel) instead of covering them; drag the strip along its top edge to resize;
  minimize to just the header with **–** (or double-click the top edge); close
  with **▾** back to the corner tab. Height and minimized state persist.
- **Search** — model file names searched server-side (Models tab); prompt
  content searched client-side by parsing embedded PNG `prompt`/`workflow`
  chunks (Media); the All tab searches both.
- **Favorites** — the official `favorite` tag, so favorites also show in
  ComfyUI's own Assets panel.
- **Drag out** — drop a model on the canvas to create its loader node
  (LoraLoader / CLIPLoader / …) with the file pre-selected; drop an image or
  video to copy it into `input/` and create a `LoadImage` / `LoadVideo`.
- **Workflow reuse (♻)** — open the image's embedded workflow in a new tab.
- **Metadata inspector (ℹ)** — prompt, seeds, and the embedded graph.
- **Batch actions** — ctrl/shift-click (or Ctrl+A) to multi-select; favorite,
  unfavorite, download, or remove-from-dock in one go (remove deletes the dock
  record; files stay on disk).
- **Cover images** — assign a generated image as the visual reference for any
  model/LoRA; the cover becomes the model's thumbnail in the Models tab. See below.
- **Lightbox** with keyboard navigation, and **live updates** — the dock follows
  new generations while it's open.

## Cover images (visual references for models)

1. Generate an image with the LoRA/model you want to reference.
2. In the dock (Media tab), right-click the image → **Set as cover image…**.
3. The picker pre-fills with the model loaders that image's workflow actually
   loaded; you can also search every indexed model by name. Click a row to
   assign.
4. In the Models tab, the model's card now shows the cover as its thumbnail.
   Right-click the model → **Clear cover image** to remove it.

You can also **drag an image/video card onto a model card** to assign the cover
in one gesture — the model card highlights while a media drag is over it. Since
Media and Models are separate views, dragging an image **over the Models tab**
flips the dock to Models mid-drag; the model cards appear and you drop onto one.
(In the All tab both card kinds are already on screen — drag straight onto a
model card.)

Covers are stored in the asset's official `user_metadata`
(`PUT /api/assets/{id}`), so they persist server-side across reloads, browsers
and dock reinstalls.

## Keyboard

| Key | Action |
| --- | --- |
| ← → ↑ ↓ | move selection |
| Ctrl/Cmd + click | toggle a card in the selection |
| Shift + click | select a range |
| Ctrl/Cmd + A | select all loaded cards |
| F | favorite / unfavorite the selected card |
| Esc | clear selection; close menu, picker, inspector or lightbox |
| ← → in lightbox | previous / next |

## Data & privacy

- Reads: the assets list/detail endpoints (including each asset's tags and
  `user_metadata`).
- Writes: the `favorite` tag, `user_metadata` (covers only), and `/upload/image`
  (only when you drag media out to the canvas).
- Dock UI state lives in your browser's localStorage under `assetdock.*`
  (open/cols/fit/mode/libType/fav/height/collapsed/debug).
- No telemetry, no external requests.

## Code structure

The frontend lives entirely under `web/` and is split into small ES modules —
no build step; ComfyUI loads every `.js` file under `web/` as a module.
`web/assetdock.js` is only the entry point (extension registration + document
listeners); the implementation is one file per concern in `web/dock/`:

| Module | Responsibility |
| --- | --- |
| `constants.js` | shared constants: geometry, paging, scan limits, model types |
| `state.js` | dock state, the shared `dom` refs, prompt cache, view selectors |
| `utils.js` | pure helpers: formatting, asset classification, clipboard, toast |
| `data.js` | assets API access: list queries, paging, incremental merge, errors |
| `cards.js` | card grid and per-card UI (star, drag source, cover-drop target) |
| `covers.js` | model cover images: storage, thumbnails, picker, drag bridge |
| `search.js` | client-side prompt search: PNG chunk parsing, scan workers |
| `drag-out.js` | drag to canvas: loader nodes, upload + load for media |
| `menu.js` | card context menu |
| `inspector.js` | metadata inspector overlay (prompt / seeds / workflow) |
| `lightbox.js` | full-screen lightbox with keyboard navigation |
| `reuse.js` | workflow reuse: reopen an embedded graph in a new tab |
| `selection.js` | selection model and dock keyboard handling |
| `batch.js` | multi-select batch actions (favorite / download / remove) |
| `controls.js` | tabs, filter chips, cols/fit/mode/lib/fav setters |
| `chrome.js` | header bar, panel and corner-tab construction |
| `geometry.js` | sidebar-aware insets, resize, minimize, open/close |
| `refresh.js` | live updates: queue-drain refresh and periodic total probe |

Shared mutable DOM refs live in one `dom` object (`state.js`); single-owner
variables stay module-private and are exposed through small predicate
functions (`isMenuOpen`, `isResizeActive`, …) where other modules need them.

## Troubleshooting

- **No dock at all** — the server must run with `--enable-assets`; then
  hard-refresh (Ctrl+Shift+R).
- **"Assets system is disabled" in the dock** — relaunch ComfyUI with
  `--enable-assets` (without `--disable-assets`) and refresh the page. The dock
  cannot enable the assets system itself: that decision is owned by ComfyUI
  core startup.
- **Dock mis-measures the sidebar** — set `localStorage.setItem("assetdock.debug", "1")`
  and reload: the console logs one line per inset change naming exactly which
  elements the dock measured at the screen edges.
- **Models search finds nothing** — the assets seeder indexes models
  asynchronously after startup; wait for the scan to finish.

## License

MIT — see [LICENSE](LICENSE).