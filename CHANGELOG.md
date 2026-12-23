# Changelog

## 1.0.0

Initial public release.

- Bottom-docked gallery (Media / Models / All) over the official ComfyUI
  assets API: wrapping grid, Cols control, infinite scroll, Fit (contain) toggle,
  zoom lightbox with keyboard navigation.
- Tab separation: Media shows only generated images/videos (model files
  excluded server-side via the umbrella `models` tag); Models shows only
  indexed model files (type chips unchanged); All shows both at once.
- Geometry: self-insets around ComfyUI's side panels (known selectors plus a
  generic two-pass edge scan), top-edge drag resize, minimize-to-header,
  close-to-corner-tab; height/minimized state persist.
- Search: server-side model-name search (Models); client-side prompt-content
  search via embedded PNG `prompt`/`workflow` chunk parsing (Media); the All
  view searches both (models match by name).
- Favorites via the official `favorite` tag (shared with the Assets panel).
- Drag-out: models → loader nodes with file pre-selected; images/videos →
  copied into `input/` + `LoadImage`/`LoadVideo`.
- Workflow reuse (♻) opens an image's embedded graph in a new tab; metadata
  inspector (ℹ) shows prompt/seeds/workflow.
- Batch multi-select (ctrl/shift-click, Ctrl+A, Esc) with favorite / unfavorite /
  download / remove actions.
- Cover images: assign a generated image as a model's visual reference
  (stored in asset `user_metadata` via `PUT /api/assets/{id}`); picker
  pre-filled with the model loaders the image's workflow used, plus name search;
  covers render as model-card thumbnails in the Models tab.
- Live updates while open (queue-drain refresh + periodic total probe).
- Accessibility: aria-labels mirrored from tooltips on icon-only controls.
- Diagnostics opt-in via `assetdock.debug` localStorage flag.
- Frontend split into small ES modules under `web/dock/` (one file per
  concern, no build step) — see the Code structure section of the README.