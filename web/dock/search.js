// Client-side prompt search: PNG chunk parsing, scan workers, status line.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { renderCards } from "./cards.js";
import { PROMPT_CONCURRENCY, SEARCH_DEBOUNCE_MS } from "./constants.js";
import { resetAndLoad } from "./data.js";
import { dom, promptCache, promptCandidates, queryMatches, state } from "./state.js";
import { isModelAsset } from "./utils.js";
import { api } from "../../../scripts/api.js";

let promptGen = 0; // bumped to cancel in-flight scans (query/mode change)
let scanTicks = 0;
const promptInflight = new Set(); // asset ids currently being fetched

let searchTimer = null;

export function startPromptScan() {
  const gen = ++promptGen;
  const scanLoop = async () => {
    for (;;) {
      if (gen !== promptGen) return;
      const asset = promptCandidates().find(
        (a) => !promptCache.has(a.id) && !promptInflight.has(a.id)
      );
      if (!asset) return;
      promptInflight.add(asset.id);
      try {
        promptCache.set(asset.id, await fetchPromptBlob(asset));
      } catch {
        promptCache.set(asset.id, ""); // unreachable file: treated as no match
      } finally {
        promptInflight.delete(asset.id);
      }
      if (++scanTicks % 10 === 0) {
        updateSearchStatus();
        renderCards(); // show matches progressively
      }
    }
  };
  const workers = [];
  const n = Math.min(PROMPT_CONCURRENCY, promptCandidates().length);
  for (let i = 0; i < n; i++) workers.push(scanLoop());
  Promise.all(workers).then(() => {
    if (gen !== promptGen) return;
    updateSearchStatus();
    renderCards();
  });
}

export async function fetchPromptBlob(asset) {
  const res = await api.fetchApi(asset.preview_url);
  if (!res.ok) return "";
  const bytes = new Uint8Array(await res.arrayBuffer());
  const parts = [];
  for (const chunk of pngTextChunks(bytes)) {
    if (chunk.keyword === "prompt") {
      try {
        collectPromptStrings(JSON.parse(chunk.value), parts, 0);
      } catch {
        collectPromptStrings(chunk.value, parts, 0); // not JSON: search raw
      }
    }
  }
  return parts.join("\n");
}

// Walk PNG chunks and collect tEXt keyword/value pairs. Text is UTF-8 when
// that decodes cleanly, latin1 otherwise (what most encoders emit).
export function pngTextChunks(bytes) {
  const out = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8; // skip PNG signature
  while (off + 8 <= bytes.byteLength) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(
      bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]
    );
    const dataStart = off + 8;
    if (dataStart + len > bytes.byteLength) break; // truncated file
    if (type === "tEXt") {
      const chunk = bytes.subarray(dataStart, dataStart + len);
      let z = 0;
      while (z < chunk.length && chunk[z] !== 0) z++;
      const keyword = new TextDecoder("latin1").decode(chunk.subarray(0, z));
      const raw = chunk.subarray(z + 1);
      let value;
      try {
        value = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch {
        value = new TextDecoder("latin1").decode(raw);
      }
      out.push({ keyword, value });
    } else if (type === "iEND") {
      break;
    }
    off = dataStart + len + 4; // skip CRC
  }
  return out;
}

// Recursively collect every meaningful string from the embedded API prompt
// (widget texts, directives, filenames…) so searches match prompt content
// without any knowledge of specific node types.
export function collectPromptStrings(value, out, depth) {
  if (depth > 12 || out.length > 400) return;
  if (typeof value === "string") {
    if (value.length >= 2) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectPromptStrings(v, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const k of Object.keys(value)) {
      if (k === "class_type" || k === "_meta") continue; // structural noise
      collectPromptStrings(value[k], out, depth + 1);
    }
  }
}

export function updateSearchStatus() {
  if (!dom.searchStatusEl) return;
  if (!state.query || state.mode === "models") {
    dom.searchStatusEl.textContent = "";
    return;
  }
  const candidates = promptCandidates();
  const scanned = candidates.filter((a) => promptCache.has(a.id)).length;
  if (scanned < candidates.length) {
    dom.searchStatusEl.textContent = `scanning ${scanned}/${candidates.length}…`;
    return;
  }
  const q = state.query.toLowerCase();
  let matches = candidates.filter((a) => queryMatches(a, q)).length;
  if (state.mode === "all") {
    matches += state.assets.filter((a) => isModelAsset(a) && queryMatches(a, q)).length;
  }
  const scope =
    state.mode === "all"
      ? ` in latest ${candidates.length} images + ${state.assets.filter(isModelAsset).length} models`
      : ` in latest ${candidates.length}`;
  dom.searchStatusEl.textContent = matches
    ? `${matches} match${matches === 1 ? "" : "es"}${scope}`
    : `no matches${scope}`;
}

export function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(
    () => applySearch(dom.searchEl.value.trim()),
    SEARCH_DEBOUNCE_MS
  );
}

// Cancel a pending debounced apply — Enter/Escape in the search box apply
// immediately instead of waiting out the debounce.
export function cancelSearchDebounce() {
  clearTimeout(searchTimer);
  searchTimer = null;
}

export function applySearch(q) {
  if (state.query === q) return;
  state.query = q;
  if (state.mode === "models") {
    resetAndLoad(); // server-side name_contains
    return;
  }
  if (q) {
    startPromptScan();
  } else {
    promptGen++; // cancel any in-flight scan
  }
  updateSearchStatus();
  renderCards();
}

export function updateSearchPlaceholder() {
  if (!dom.searchEl) return;
  dom.searchEl.placeholder =
    state.mode === "models"
      ? "Search model names…"
      : state.mode === "all"
        ? "Search prompts and model names…"
        : "Search prompts in images…";
}
