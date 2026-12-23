// Workflow reuse: reopen an image's embedded graph in a new tab.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { fetchAssetMeta } from "./inspector.js";
import { toast } from "./utils.js";
import { app } from "../../../scripts/app.js";

//
// The "workflow" tEXt chunk of a generated image holds the full UI-format
// graph. The ♻ button reopens it without disturbing the current graph, using
// the frontend's own workflow-tab machinery: the workflow store's
// createTemporary() + openWorkflow() — the same pair the queue's "open job in
// a new tab" uses. That store lives in an ES-module chunk that isn't on the
// public API surface, so it's located at runtime: the loaded workflowStore
// chunk is found via the resource timeline, its export map is parsed to find
// the store composable (the store factory call keyed `workflow`), and the
// chunk is imported dynamically (already in the module registry, so this is
// free). If anything is unavailable — a frontend that restructures this — we
// fall back to app.loadGraphData() in the current tab, which is official and
// stable. Nothing here is coupled to any custom node.
let tabStorePromise = null;

export function findWorkflowStoreChunkUrl() {
  try {
    const entries = performance.getEntriesByType("resource");
    for (let i = entries.length - 1; i >= 0; i--) {
      if (/\/assets\/workflowStore-[^/]+\.js$/.test(entries[i].name)) {
        return entries[i].name;
      }
    }
  } catch {
    /* performance API unavailable */
  }
  return null;
}

// Candidate store-composable locals: <name> = <factory>(`workflow`, ...).
// The `workflow` key distinguishes the main store from e.g. `workflowDraftV2`.
export function parseStoreCandidateLocals(src) {
  const locals = [];
  const re = /([A-Za-z0-9_$]+)\s*=\s*[A-Za-z0-9_$]+\(\s*`workflow`\s*,/g;
  let m;
  while ((m = re.exec(src)) && locals.length < 5) locals.push(m[1]);
  return locals;
}

// Resolve a local binding to its exported name via the module's export map
// (`export{local as exported, ...}`); returns the local itself when exported
// unaliased, or null when the local isn't exported.
export function resolveExportName(src, local) {
  const expIdx = src.lastIndexOf("export{");
  if (expIdx < 0) return null;
  const expEnd = src.indexOf("}", expIdx);
  if (expEnd < 0) return null;
  for (const entry of src.slice(expIdx + "export{".length, expEnd).split(",")) {
    const t = entry.trim();
    if (t === local) return local;
    const m = /^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/.exec(t);
    if (m && m[1] === local) return m[2];
  }
  return null;
}

export async function getWorkflowTabStore() {
  if (!tabStorePromise) {
    tabStorePromise = (async () => {
      const url = findWorkflowStoreChunkUrl();
      if (!url) return null;
      let src = null;
      try {
        const res = await fetch(url);
        if (res.ok) src = await res.text();
      } catch {
        /* chunk unreachable */
      }
      if (!src) return null;
      const mod = await import(url);
      for (const local of parseStoreCandidateLocals(src)) {
        const exportName = resolveExportName(src, local);
        if (!exportName) continue;
        const factory = mod[exportName];
        if (typeof factory !== "function") continue;
        let store = null;
        try {
          store = factory();
        } catch {
          continue;
        }
        if (
          store &&
          typeof store.createTemporary === "function" &&
          typeof store.openWorkflow === "function"
        ) {
          return store;
        }
      }
      return null;
    })();
    // Don't cache failures — a later click may succeed once the chunk loads.
    tabStorePromise.then((s) => {
      if (!s) tabStorePromise = null;
    });
  }
  return tabStorePromise;
}

export async function reuseWorkflow(asset) {
  const meta = await fetchAssetMeta(asset);
  if (!meta || !meta.workflow || typeof meta.workflow !== "object") {
    toast("No workflow metadata in this image");
    return;
  }
  const graph = meta.workflow;
  const store = await getWorkflowTabStore();
  if (store) {
    try {
      const base = (asset.name || "reused").replace(/\.[^.]+$/, "");
      const wf = store.createTemporary(`${base}.json`, graph);
      if (wf) {
        await store.openWorkflow(wf);
        toast("Workflow opened in a new tab");
        return;
      }
    } catch (err) {
      console.warn("[AssetDock] tab-store open failed, falling back", err);
    }
  }
  // Fallback: official app API, current tab.
  try {
    await app.loadGraphData(graph, true, true, null, { initiator: "user" });
    toast("Workflow loaded in the current tab (new-tab API unavailable)");
  } catch (err) {
    console.warn("[AssetDock] loadGraphData failed", err);
    toast("Could not load this image's workflow");
  }
}
