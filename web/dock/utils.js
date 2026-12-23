// Pure helpers: formatting, asset classification, clipboard, toast, aria.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { COLS_MAX, COLS_MIN, DOCK_MODES, DOCK_Z, MONO, PANEL_MAX_VH, PANEL_MIN_H } from "./constants.js";
import { dom, state } from "./state.js";

export function normalizeMode(m) {
  if (m === "library") return "models";
  return DOCK_MODES.includes(m) ? m : "media";
}

export function clampCols(n) {
  if (isNaN(n)) return 8;
  return Math.min(COLS_MAX, Math.max(COLS_MIN, n));
}

export function mediaKind(asset) {
  const mime = (asset.mime_type || "").toLowerCase();
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  return "other";
}

export function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
}

export function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString();
}

export function isModelAsset(asset) {
  return (asset.tags || []).some((t) => t.startsWith("model_type:"));
}

let toastTimer = null;

export async function copyText(text, what) {
  if (!text) {
    toast("Nothing to copy");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${what}: ${text}`);
  } catch {
    // Fallback for contexts where the async clipboard API is unavailable.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    toast(ok ? `Copied ${what}: ${text}` : "Copy failed — clipboard unavailable");
  }
}

export function toast(msg) {
  let el = document.getElementById("assetdock-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "assetdock-toast";
    el.style.cssText =
      "position:fixed;left:50%;transform:translateX(-50%);z-index:" + (DOCK_Z + 600) + ";" +
      "background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:6px;" +
      "padding:6px 14px;font-size:11px;font-family:" + MONO + ";" +
      "box-shadow:0 4px 14px rgba(0,0,0,.45);pointer-events:none;white-space:nowrap;" +
      "max-width:80vw;overflow:hidden;text-overflow:ellipsis;transition:opacity .3s;";
    document.body.appendChild(el);
  }
  const dockH =
    state.open && dom.panelEl ? Math.ceil(dom.panelEl.getBoundingClientRect().height) : 0;
  el.style.bottom = (dockH > 0 ? dockH + 14 : 14) + "px";
  el.textContent = msg;
  el.style.opacity = "1";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.opacity = "0";
  }, 1800);
}

// Icon-only controls carry a title tooltip; mirror it into aria-label so
// assistive tech announces them too. Called for every root that adds controls.
export function applyAria(root) {
  root.querySelectorAll("[title]:not([aria-label])").forEach((el) => {
    el.setAttribute("aria-label", el.getAttribute("title"));
  });
}

export function clampPanelHeight(h) {
  const max = Math.floor(window.innerHeight * PANEL_MAX_VH);
  return Math.min(max, Math.max(PANEL_MIN_H, Math.round(h)));
}
