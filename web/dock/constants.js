// Shared constants: geometry, paging, scan limits, model type tables.
// Part of the Asset Dock frontend — overview in ../assetdock.js.



export const DOCK_Z = 9500; // above canvas widgets, below ComfyUI modal layers

export const PANEL_HEIGHT = 262; // default dock height (px)

export const PANEL_MIN_H = 120; // minimum dock height (px)

export const PANEL_MAX_VH = 0.75; // maximum dock height, fraction of the viewport

export const HANDLE_H = 6; // resize-handle strip along the dock's top edge (px)

export const DOCK_VERSION = "1.0.0"; // surfaced in tooltips; bump on each release

export const FETCH_DEBOUNCE_MS = 4000;

export const PAGE_SIZE = 100; // assets per API page (server max is 500)

export const CARD_H = 150; // thumbnail height

export const CAPTION_H = 24; // caption strip under each thumbnail

export const CARD_BORDER = 2; // 1px border top + bottom

export const CARD_H_TOTAL = CARD_H + CAPTION_H + CARD_BORDER;

export const GAP = 8; // grid gap, matches dom.cardsEl gap

export const SCROLL_MARGIN = 320; // px from the bottom that triggers the next page

export const PROMPT_SCAN_MAX = 300; // newest images scanned for prompt search

export const PROMPT_CONCURRENCY = 8; // parallel PNG fetches while scanning

export const SEARCH_DEBOUNCE_MS = 350;

export const LIVE_POLL_MS = 8000; // lightweight "did anything change?" probe interval

export const COLS_MIN = 2;

export const COLS_MAX = 24;

export const SEL_OUTLINE = "2px solid #818cf8";

export const LIB_TYPES = {
  all: { tag: "models", label: "All models" },
  loras: { tag: "model_type:loras", label: "LoRAs" },
  checkpoints: { tag: "model_type:checkpoints", label: "Checkpoints" },
  diffusion: { tag: "model_type:diffusion_models", label: "Diffusion" },
  vae: { tag: "model_type:vae", label: "VAE" },
  controlnet: { tag: "model_type:controlnet", label: "ControlNet" },
};

// Dock views: media (generated images/videos only), models (indexed model
// files only), all (everything at once). "library" is the pre-rename value of
// assetdock.mode and migrates to "models".
export const DOCK_MODES = ["media", "models", "all"];

// Dragging a model card onto the canvas creates the matching loader node.
export const LOADER_NODES = {
  "model_type:loras": { type: "LoraLoader", widget: "lora_name" },
  "model_type:checkpoints": { type: "CheckpointLoaderSimple", widget: "ckpt_name" },
  "model_type:vae": { type: "VAELoader", widget: "vae_name" },
  "model_type:controlnet": { type: "ControlNetLoader", widget: "control_net_name" },
  "model_type:diffusion_models": { type: "UNETLoader", widget: "unet_name" },
  "model_type:text_encoders": { type: "CLIPLoader", widget: "clip_name" },
  "model_type:clip_vision": { type: "CLIPVisionLoader", widget: "clip_name" },
  "model_type:upscale_models": { type: "UpscaleModelLoader", widget: "model_name" },
};

export const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
