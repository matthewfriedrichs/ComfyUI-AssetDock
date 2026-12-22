"""Asset Dock — bottom panel gallery for ComfyUI-generated media.

Pure frontend extension: reads the official assets API (GET /api/assets,
enabled with --enable-assets) and shows recent images/videos in a dockable
bottom panel with a zoom lightbox. No nodes, no model loading, nothing that
touches the graph or the renderer internals.
"""

WEB_DIRECTORY = "./web"

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
