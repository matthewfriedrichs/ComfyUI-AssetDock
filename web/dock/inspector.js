// Metadata inspector overlay (prompt/seeds/workflow of an image).
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { DOCK_Z, MONO } from "./constants.js";
import { pngTextChunks } from "./search.js";
import { applyAria, fmtSize, fmtTime } from "./utils.js";
import { api } from "../../../scripts/api.js";

//
// Surfaces the standard ComfyUI PNG metadata embedded in every output — the
// `prompt` chunk (API-format workflow) — so the dock can show how any image
// was made: its seed, text content, and raw workflow. Generic by design: it
// only reads standard metadata and never special-cases a node type.
const metaCache = new Map(); // asset id -> {seeds:number[], strings:string[], raw:object|null} | null

export async function fetchAssetMeta(asset) {
  if (metaCache.has(asset.id)) return metaCache.get(asset.id);
  let meta = null;
  try {
    const res = await api.fetchApi(asset.preview_url);
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      const seeds = [];
      const strings = [];
      let raw = null;
      let workflow = null;
      for (const chunk of pngTextChunks(bytes)) {
        if (chunk.keyword === "prompt" && !raw) {
          try {
            const apiPrompt = JSON.parse(chunk.value);
            raw = apiPrompt;
            for (const node of Object.values(apiPrompt)) {
              if (node && node.inputs) collectMetaInputs(node.inputs, seeds, strings);
            }
          } catch {
            /* not JSON: nothing structured to extract */
          }
        } else if (chunk.keyword === "workflow" && !workflow) {
          try {
            workflow = JSON.parse(chunk.value);
          } catch {
            /* not JSON: no reusable graph */
          }
        }
        if (raw && workflow) break; // both chunks found
      }
      meta = { seeds, strings, raw, workflow };
    }
  } catch {
    meta = null; // unreachable file
  }
  metaCache.set(asset.id, meta);
  return meta;
}

// Walk a node's inputs generically: numeric `seed` values become seeds, every
// string value becomes text. No knowledge of any specific node type.
export function collectMetaInputs(inputs, seeds, strings) {
  for (const key of Object.keys(inputs)) {
    const v = inputs[key];
    if (key === "seed" && typeof v === "number") {
      seeds.push(v);
    } else if (typeof v === "string") {
      if (v.length >= 2) strings.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "string" && item.length >= 2) strings.push(item);
      }
    } else if (v && typeof v === "object") {
      collectMetaInputs(v, seeds, strings);
    }
  }
}

let inspectorEl = null;

export function isInspectorOpen() {
  return !!inspectorEl;
}

let inspectorAssetId = null;

export function closeInspector() {
  if (!inspectorEl) return;
  inspectorEl.remove();
  inspectorEl = null;
  inspectorAssetId = null;
  document.removeEventListener("keydown", onInspectorKey, true);
}

export function onInspectorKey(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    closeInspector();
  }
}

export async function openInspector(asset) {
  closeInspector();
  inspectorAssetId = asset.id;
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:" + (DOCK_Z + 450) + ";" +
    "background:rgba(0,0,0,.82);display:flex;align-items:center;justify-content:center;padding:24px;";
  overlay.onclick = (e) => {
    if (e.target === overlay) closeInspector();
  };
  const panel = document.createElement("div");
  panel.style.cssText =
    "background:#101012;border:1px solid #3f3f46;border-radius:8px;max-width:760px;width:100%;" +
    "max-height:84vh;display:flex;flex-direction:column;overflow:hidden;" +
    "font-family:" + MONO + ";box-shadow:0 12px 40px rgba(0,0,0,.6);";
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  inspectorEl = overlay;
  document.addEventListener("keydown", onInspectorKey, true);

  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #27272a;";
  const title = document.createElement("span");
  title.textContent = "Metadata";
  title.style.cssText = "font-size:12px;font-weight:600;color:#e4e4e7;";
  const fname = document.createElement("span");
  fname.textContent = asset.display_name || asset.name;
  fname.style.cssText =
    "flex:1;min-width:0;font-size:11px;color:#71717a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
  const closeBtn = document.createElement("button");
  closeBtn.textContent = "✕";
  closeBtn.title = "Close (Esc)";
  closeBtn.style.cssText =
    "border:none;background:transparent;color:#a1a1aa;font-size:13px;cursor:pointer;padding:2px 6px;";
  closeBtn.onclick = closeInspector;
  head.append(title, fname, closeBtn);

  const body = document.createElement("div");
  body.style.cssText = "padding:12px 14px;overflow-y:auto;font-size:11px;color:#a1a1aa;";
  body.textContent = "Loading metadata…";
  panel.append(head, body);

  const meta = await fetchAssetMeta(asset);
  if (inspectorAssetId !== asset.id) return; // closed or replaced while loading
  renderInspectorBody(body, asset, meta);
  applyAria(body);
}

export function renderInspectorBody(body, asset, meta) {
  body.textContent = "";
  if (!meta) {
    body.textContent = "No readable metadata (file unreachable or no prompt chunk).";
    return;
  }
  const md = asset.metadata || {};
  const dim = md.width && md.height ? `${md.width}×${md.height}` : "?";
  const seedTxt = meta.seeds.length ? meta.seeds.join(", ") : "—";
  const info = document.createElement("div");
  info.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 16px;margin-bottom:12px;color:#d4d4d8;";
  for (const [label, val] of [
    ["size", dim],
    ["bytes", fmtSize(asset.size)],
    ["created", fmtTime(asset.created_at)],
    ["seed", seedTxt],
  ]) {
    const s = document.createElement("span");
    const lab = document.createElement("span");
    lab.style.color = "#71717a";
    lab.textContent = `${label}: `;
    s.append(lab, document.createTextNode(String(val)));
    info.appendChild(s);
  }
  body.appendChild(info);

  // Text content: unique strings, longest first (the prompt rises to the top).
  const seen = new Set();
  const uniq = [];
  for (const s of meta.strings) {
    const k = s.trim();
    if (k.length >= 2 && !seen.has(k)) {
      seen.add(k);
      uniq.push(s);
    }
  }
  uniq.sort((a, b) => b.length - a.length);
  const textHead = document.createElement("div");
  textHead.textContent = "Text content";
  textHead.style.cssText = "font-size:11px;font-weight:600;color:#e4e4e7;margin:6px 0;";
  body.appendChild(textHead);
  const textBlock = document.createElement("div");
  textBlock.style.cssText =
    "white-space:pre-wrap;word-break:break-word;background:#0c0c0e;border:1px solid #27272a;" +
    "border-radius:6px;padding:8px 10px;color:#a1a1aa;max-height:220px;overflow-y:auto;";
  textBlock.textContent = uniq.length ? uniq.join("\n") : "(no text found)";
  body.appendChild(textBlock);

  if (meta.raw) {
    const details = document.createElement("details");
    details.style.cssText = "margin-top:10px;";
    const summary = document.createElement("summary");
    summary.textContent = "Raw workflow JSON";
    summary.style.cssText = "cursor:pointer;color:#818cf8;font-size:11px;";
    const pre = document.createElement("pre");
    pre.textContent = JSON.stringify(meta.raw, null, 2);
    pre.style.cssText =
      "white-space:pre-wrap;word-break:break-word;background:#0c0c0e;border:1px solid #27272a;" +
      "border-radius:6px;padding:8px 10px;color:#71717a;max-height:300px;overflow-y:auto;margin:6px 0 0;";
    details.append(summary, pre);
    body.appendChild(details);
  }
}
