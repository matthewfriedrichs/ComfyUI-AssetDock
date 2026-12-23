"""Asset Dock — a bottom-docked gallery of ComfyUI-generated media.

Pure frontend extension: reads the official assets API (GET /api/assets,
enabled with --enable-assets) and shows recent images/videos plus indexed
model files (LoRAs, checkpoints, VAEs, ControlNets) in a resizable,
minimizable bottom panel that keeps clear of ComfyUI's side panels. Includes
a zoom lightbox, prompt-content search, favorites, drag-out to loader nodes,
workflow reuse in a new tab, batch actions, a metadata inspector and per-model
cover images (stored in the assets API's user_metadata).

No nodes, no model loading, nothing that touches the graph or the renderer
internals, and no server-side code of our own — only the official ComfyUI
assets API. Requires ComfyUI started with --enable-assets.
"""

WEB_DIRECTORY = "./web"

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}