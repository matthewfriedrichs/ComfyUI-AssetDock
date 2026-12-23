// Dock geometry: sidebar-aware insets, resize, minimize, open/close.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { updateBatchBar } from "./batch.js";
import { SCROLL_MARGIN } from "./constants.js";
import { loadMore, refreshTop } from "./data.js";
import { startLivePoll, stopLivePoll } from "./refresh.js";
import { dom, state } from "./state.js";
import { clampPanelHeight } from "./utils.js";

let panelRO = null; // tracks ComfyUI side-panel size changes
let panelMO = null; // re-attaches the RO if panels are re-created
let panelAttachTimer = null;

let resizeDrag = null;

export function isResizeActive() {
  return !!resizeDrag;
}

//
// The dock sits at the bottom of the viewport, but ComfyUI's own side panels
// (the assets/nodes/models/console sidebar, the docked agent panel) occupy the
// screen edges and can cover it. The dock insets itself (and its collapsed tab)
// so nothing is hidden, whichever side a panel is on. Insets come from two
// sources: the known panel selectors the frontend's own canvas-viewport
// observer uses, plus a generic two-pass edge scan (narrow edge-hugging
// chrome at any CSS position, plus the frontend's own inset workspace area —
// see edgeChromeInsets). A ResizeObserver tracks collapse/resize smoothly; a debounced
// MutationObserver re-attaches it if the panels are re-created; each applied
// inset change logs one console line naming what it measured. A 6px strip
// along the dock's top edge resizes its height (drag; double-click minimizes),
// and the header's – button minimizes the dock to just its header. Height and
// collapsed state persist.
const SIDE_PANEL_SELECTORS = [
  "#first-side-panel",
  "#last-side-panel",
  '[data-testid="docked-agent-panel"]',
];

export function applyPanelRect(rect, insets, matched, label) {
  if (!rect || rect.width <= 0) return;
  const vw = window.innerWidth;
  const centerX = rect.left + rect.width / 2;
  if (centerX < vw / 2) {
    // left-side panel: the dock starts after it
    if (rect.right > insets.left) {
      insets.left = Math.ceil(rect.right);
      matched.push(label);
    }
  } else {
    // right-side panel: the dock ends before it
    if (vw - rect.left > insets.right) {
      insets.right = Math.ceil(vw - rect.left);
      matched.push(label);
    }
  }
}

// Generic fallback, two passes over the DOM:
// 1. Narrow chrome: any element hugging a viewport edge that is tall (>=60vh)
//    and narrow (<=50vw) is a side rail/panel. No CSS-position requirement:
//    the minimized icon rail is an in-flow flex child, not a fixed overlay,
//    so position would filter out exactly the case we need to catch.
// 2. Workspace area: the frontend sizes the canvas/workspace to the space
//    left over after its chrome (rail, open side panel). Such an element is
//    wide but not full-width, tall, and starts near the top-left; its edges
//    are ground truth for the insets in every state — panel expanded, panel
//    minimized to the rail, or focus mode with no chrome at all.
// Catches side panels whose ids/classes we don't know — e.g. a sidebar
// rendered under a different frontend version or layout mode.
export function edgeChromeInsets(insets, matched) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxW = vw * 0.5; // narrow chrome is at most half the viewport wide
  const minH = vh * 0.6; // chrome spans most of the viewport height
  const all = document.body.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (
      el === dom.panelEl || el === dom.tabEl ||
      (dom.panelEl && dom.panelEl.contains(el)) ||
      (dom.tabEl && dom.tabEl.contains(el)) ||
      el.id === "assetdock-toast"
    ) {
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (r.height < minH) continue;
    const label =
      (el.id && "#" + el.id) ||
      (el.getAttribute("data-testid") && "[data-testid=" + el.getAttribute("data-testid") + "]") ||
      (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/)[0] : el.tagName);
    if (r.width <= maxW) {
      // pass 1: narrow edge-hugging chrome
      if (r.left < vw * 0.2 && r.right > 0 && r.right < vw * 0.5) {
        if (r.right > insets.left) {
          insets.left = Math.ceil(r.right);
          matched.push(label);
        }
      } else if (r.right > vw * 0.8 && r.left > vw * 0.5 && r.left < vw) {
        const inset = vw - r.left;
        if (inset > insets.right) {
          insets.right = Math.ceil(inset);
          matched.push(label);
        }
      }
      continue;
    }
    // pass 2: wide workspace/canvas area inset by the surrounding chrome
    if (r.width >= vw * 0.99) continue; // body-level wrapper: spans everything
    if (r.top >= vh * 0.2 || r.left >= vw * 0.2) continue;
    if (r.left > insets.left) {
      insets.left = Math.ceil(r.left);
      matched.push(label);
    }
    const rightInset = vw - r.right;
    if (rightInset > 0 && rightInset < maxW && rightInset > insets.right) {
      insets.right = Math.ceil(rightInset);
      matched.push(label);
    }
  }
}

export function sidePanelInsets() {
  const insets = { left: 0, right: 0 };
  const matched = [];
  for (const sel of SIDE_PANEL_SELECTORS) {
    let rect = null;
    try {
      rect = document.querySelector(sel)?.getBoundingClientRect();
    } catch {
      /* selector engine hiccup: ignore this panel */
    }
    applyPanelRect(rect, insets, matched, sel);
  }
  edgeChromeInsets(insets, matched);
  return { insets, matched };
}

let insetRaf = 0;

let lastInsetKey = "";

// Diagnostics are opt-in: set assetdock.debug=1 in localStorage to get the
// one-line-per-change inset log (useful when the dock ever mis-measures).
export function dockDebug(...args) {
  try {
    if (localStorage.getItem("assetdock.debug") === "1") console.info("[AssetDock]", ...args);
  } catch {
    /* storage unavailable (private mode): diagnostics off */
  }
}

export function applyDockInsets() {
  // Coalesce bursts (ResizeObserver fires per animation frame while a panel
  // slides) into one measurement per frame.
  if (insetRaf) return;
  insetRaf = requestAnimationFrame(() => {
    insetRaf = 0;
    if (!dom.panelEl || !dom.tabEl) return;
    const { insets, matched } = sidePanelInsets();
    dom.panelEl.style.left = insets.left + "px";
    dom.panelEl.style.right = insets.right + "px";
    dom.tabEl.style.left = 12 + insets.left + "px";
    const key = insets.left + "/" + insets.right;
    if (key !== lastInsetKey) {
      lastInsetKey = key;
      // One line per change: shows what the dock considers edge chrome, so a
      // misplaced dock can be diagnosed from the browser console.
      dockDebug("side insets", key, "via", matched.join(", ") || "(none)");
    }
  });
}

export function observeSidePanels() {
  if (!panelRO) return;
  for (const sel of SIDE_PANEL_SELECTORS) {
    const el = document.querySelector(sel);
    if (el) panelRO.observe(el);
  }
}

export function initPanelObservers() {
  if (panelRO) return;
  panelRO = new ResizeObserver(() => applyDockInsets());
  // Panels can be re-created when the layout mode changes; re-attach whenever
  // the DOM changes (debounced — the RO's initial callback for a newly
  // observed element re-applies the insets, so the dock follows along).
  panelMO = new MutationObserver(() => {
    clearTimeout(panelAttachTimer);
    panelAttachTimer = setTimeout(observeSidePanels, 300);
  });
  panelMO.observe(document.body, { childList: true, subtree: true });
  observeSidePanels();
}

export function onWindowResize() {
  applyDockInsets();
  const h = clampPanelHeight(state.panelHeight);
  if (h !== state.panelHeight) {
    state.panelHeight = h;
    applyDockLayout();
  }
}

export function applyDockLayout() {
  if (!dom.panelEl) return;
  // display:grid lives in the .assetdock-grid stylesheet rule, so clearing the
  // inline property on expand restores the grid. (Clearing an inline
  // display:grid declaration instead would collapse the grid to block and
  // make the Cols control a no-op.)
  dom.cardsEl.style.display = state.collapsed ? "none" : "";
  dom.panelEl.style.height = state.collapsed ? "auto" : state.panelHeight + "px";
  if (dom.collapseBtnEl) {
    dom.collapseBtnEl.textContent = state.collapsed ? "▴" : "–";
    dom.collapseBtnEl.title = state.collapsed
      ? "Expand dock"
      : "Minimize dock to its header (or double-click the dock's top edge)";
  }
}

export function setCollapsed(collapsed) {
  state.collapsed = !!collapsed;
  localStorage.setItem("assetdock.collapsed", state.collapsed ? "1" : "0");
  applyDockLayout();
  updateBatchBar(); // the floating bar would sit on the header while minimized
}

export function toggleCollapsed() {
  setCollapsed(!state.collapsed);
}

export function onHandleMouseDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  if (state.collapsed) setCollapsed(false); // dragging from minimized expands
  resizeDrag = { startY: e.clientY, startH: dom.panelEl.getBoundingClientRect().height };
  document.addEventListener("mousemove", onResizeMove);
  document.addEventListener("mouseup", onResizeUp);
  document.body.style.userSelect = "none";
  document.body.style.cursor = "ns-resize";
}

export function onResizeMove(e) {
  if (!resizeDrag) return;
  state.panelHeight = clampPanelHeight(
    resizeDrag.startH + (resizeDrag.startY - e.clientY)
  );
  dom.panelEl.style.height = state.panelHeight + "px";
}

export function onResizeUp() {
  resizeDrag = null;
  document.removeEventListener("mousemove", onResizeMove);
  document.removeEventListener("mouseup", onResizeUp);
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
  localStorage.setItem("assetdock.height", String(state.panelHeight));
}

export function onDockScroll() {
  if (!dom.cardsEl) return;
  if (
    dom.cardsEl.scrollTop + dom.cardsEl.clientHeight >=
    dom.cardsEl.scrollHeight - SCROLL_MARGIN
  ) {
    loadMore();
  }
}

export function applyOpen() {
  const show = state.open;
  dom.panelEl.style.display = show ? "flex" : "none";
  dom.tabEl.style.display = show ? "none" : "block";
  localStorage.setItem("assetdock.open", show ? "1" : "0");
  if (show) {
    applyDockInsets(); // sidebar state may have changed while the dock was closed
    if (state.loadedOnce) refreshTop();
    else loadMore();
    startLivePoll();
  } else {
    stopLivePoll();
  }
}

export function setOpen(open) {
  state.open = open;
  applyOpen();
}
