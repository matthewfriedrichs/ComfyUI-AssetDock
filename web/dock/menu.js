// Card context menu.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { DOCK_Z } from "./constants.js";
import { clearCover, coverOf, openCoverPicker } from "./covers.js";
import { applyAria, copyText, isModelAsset } from "./utils.js";

let menuEl = null;

export function isMenuOpen() {
  return !!menuEl;
}

export function showAssetMenu(asset, x, y) {
  closeAssetMenu();
  menuEl = document.createElement("div");
  menuEl.style.cssText =
    "position:fixed;z-index:" + (DOCK_Z + 500) + ";background:#18181b;border:1px solid #3f3f46;" +
    "border-radius:6px;box-shadow:0 6px 20px rgba(0,0,0,.5);padding:4px;min-width:160px;";
  const item = (label, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "display:block;width:100%;text-align:left;border:none;background:transparent;color:#d4d4d8;" +
      "font-size:11px;padding:5px 10px;cursor:pointer;border-radius:4px;";
    b.onmouseenter = () => (b.style.background = "#27272a");
    b.onmouseleave = () => (b.style.background = "transparent");
    b.onclick = () => {
      closeAssetMenu();
      fn();
    };
    menuEl.appendChild(b);
  };
  item("Copy path", () => copyText(asset.loader_path || asset.name, "path"));
  const fullPath = (asset.metadata || {}).file_path;
  if (fullPath) item("Copy full path", () => copyText(fullPath, "full path"));
  if (isModelAsset(asset)) {
    if (coverOf(asset)) item("Clear cover image", () => clearCover(asset));
  } else {
    item("Set as cover image…", () => openCoverPicker(asset));
  }
  menuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - 180)) + "px";
  menuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - 90)) + "px";
  document.body.appendChild(menuEl);
  applyAria(menuEl);
  document.addEventListener("mousedown", onMenuOutside, true);
}

export function closeAssetMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  document.removeEventListener("mousedown", onMenuOutside, true);
}

export function onMenuOutside(e) {
  if (menuEl && !menuEl.contains(e.target)) closeAssetMenu();
}
