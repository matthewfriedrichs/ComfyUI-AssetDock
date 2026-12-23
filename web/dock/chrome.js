// Dock chrome: header bar, panel and corner tab construction.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { CARD_H_TOTAL, DOCK_VERSION, DOCK_Z, GAP, HANDLE_H, MONO } from "./constants.js";
import { renderChips, renderTabs, setCols, setFilter, setFit } from "./controls.js";
import { refreshTop } from "./data.js";
import { applyDockInsets, applyDockLayout, applyOpen, initPanelObservers, isResizeActive, onDockScroll, onHandleMouseDown, onWindowResize, setOpen, toggleCollapsed } from "./geometry.js";
import { applySearch, cancelSearchDebounce, onSearchInput, updateSearchPlaceholder } from "./search.js";
import { dom, state } from "./state.js";
import { applyAria } from "./utils.js";

let headerEl = null;

export function buildHeader() {
  const head = document.createElement("div");
  head.style.cssText =
    "display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid #27272a;";

  const title = document.createElement("span");
  title.textContent = "Asset Dock";
  title.style.cssText = "font-size:12px;font-weight:600;color:#e4e4e7;letter-spacing:.02em;";
  title.title = "Asset Dock v" + DOCK_VERSION;

  dom.countEl = document.createElement("span");
  dom.countEl.style.cssText = "font-size:11px;color:#71717a;font-family:" + MONO + ";";

  dom.tabsEl = document.createElement("div");
  dom.tabsEl.style.cssText = "display:flex;gap:4px;margin-left:4px;";

  dom.chipsEl = document.createElement("div");
  dom.chipsEl.style.cssText = "display:flex;gap:4px;margin-left:8px;";

  dom.searchEl = document.createElement("input");
  dom.searchEl.type = "text";
  updateSearchPlaceholder(); // per-view placeholder; single source of truth
  dom.searchEl.style.cssText =
    "width:190px;background:#101012;border:1px solid #3f3f46;border-radius:4px;" +
    "color:#e4e4e7;font-size:11px;padding:3px 8px;outline:none;";
  dom.searchEl.addEventListener("input", onSearchInput);
  dom.searchEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      cancelSearchDebounce();
      applySearch(dom.searchEl.value.trim());
    } else if (e.key === "Escape") {
      dom.searchEl.value = "";
      cancelSearchDebounce();
      applySearch("");
      dom.searchEl.blur();
    }
  });

  const searchClear = document.createElement("button");
  searchClear.textContent = "✕";
  searchClear.title = "Clear search";
  searchClear.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 7px;cursor:pointer;";
  searchClear.onclick = () => {
    dom.searchEl.value = "";
    cancelSearchDebounce();
    applySearch("");
  };

  const searchWrap = document.createElement("div");
  searchWrap.style.cssText = "display:flex;align-items:center;gap:4px;margin-left:8px;";
  searchWrap.append(dom.searchEl, searchClear);

  dom.searchStatusEl = document.createElement("span");
  dom.searchStatusEl.style.cssText =
    "font-size:11px;color:#71717a;font-family:" + MONO + ";white-space:nowrap;";

  // Cards-per-row stepper: how many columns the wrapping grid uses.
  const colsWrap = document.createElement("div");
  colsWrap.style.cssText = "display:flex;align-items:center;gap:4px;margin-left:8px;";
  colsWrap.title = "Cards per row — keyboard: arrows, PageUp/PageDown, Home/End, Enter";
  const colsLabel = document.createElement("span");
  colsLabel.textContent = "Cols";
  colsLabel.style.cssText = "font-size:11px;color:#71717a;";
  const stepBtn = (txt, title, fn) => {
    const b = document.createElement("button");
    b.textContent = txt;
    b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
      "font-size:12px;padding:1px 8px;cursor:pointer;";
    b.onclick = fn;
    return b;
  };
  dom.colsEl = document.createElement("span");
  dom.colsEl.textContent = String(state.cols);
  dom.colsEl.style.cssText =
    "font-size:11px;color:#e4e4e7;font-family:" + MONO + ";min-width:18px;text-align:center;";
  colsWrap.append(
    colsLabel,
    stepBtn("−", "Fewer columns", () => setCols(state.cols - 1)),
    dom.colsEl,
    stepBtn("+", "More columns", () => setCols(state.cols + 1))
  );

  // Fit toggle: letterbox frames into the available space instead of cropping.
  dom.fitEl = document.createElement("button");
  dom.fitEl.textContent = "Fit";
  dom.fitEl.title = "Fit image/video frames to the available space (no cropping)";
  dom.fitEl.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:11px;padding:2px 8px;cursor:pointer;margin-left:4px;";
  dom.fitEl.onclick = () => setFit(!state.fit);

  const spacer = document.createElement("div");
  spacer.style.flex = "1";

  const refresh = document.createElement("button");
  refresh.textContent = "↻";
  refresh.title = "Refresh";
  refresh.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:13px;padding:2px 10px;cursor:pointer;";
  refresh.onclick = () => refreshTop(true);

  // Minimize toggle: shrink the dock to just its header (the ▾ button still
  // closes it completely). Double-clicking the dock's top edge does the same.
  dom.collapseBtnEl = document.createElement("button");
  dom.collapseBtnEl.textContent = state.collapsed ? "▴" : "–";
  dom.collapseBtnEl.title = "Minimize dock to its header (or double-click the dock's top edge)";
  dom.collapseBtnEl.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  dom.collapseBtnEl.onclick = () => toggleCollapsed();

  const close = document.createElement("button");
  close.textContent = "▾";
  close.title = "Close dock (hide until reopened from the corner tab)";
  close.style.cssText =
    "border:1px solid #3f3f46;border-radius:4px;background:transparent;color:#a1a1aa;" +
    "font-size:12px;padding:2px 10px;cursor:pointer;";
  close.onclick = () => setOpen(false);

  head.append(
    title, dom.countEl, dom.tabsEl, dom.chipsEl, searchWrap, dom.searchStatusEl,
    colsWrap, dom.fitEl, spacer, refresh, dom.collapseBtnEl, close
  );
  renderTabs();
  renderChips();
  return head;
}

export function buildUI() {
  // Collapsed tab
  dom.tabEl = document.createElement("button");
  dom.tabEl.textContent = "▤ Asset Dock";
  dom.tabEl.title = "Asset Dock v" + DOCK_VERSION + " — click to open";
  dom.tabEl.style.cssText =
    "position:fixed;left:12px;bottom:12px;z-index:" + DOCK_Z + ";" +
    "background:#18181b;color:#d4d4d8;border:1px solid #3f3f46;border-radius:6px;" +
    "padding:6px 12px;font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4);";
  dom.tabEl.onclick = () => setOpen(true);
  document.body.appendChild(dom.tabEl);

  // Expanded panel
  dom.panelEl = document.createElement("div");
  dom.panelEl.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;z-index:" + DOCK_Z + ";" +
    `height:${state.panelHeight}px;background:#18181b;border-top:1px solid #3f3f46;` +
    "display:flex;flex-direction:column;box-shadow:0 -6px 24px rgba(0,0,0,.45);";
  // Resize handle along the top edge: drag to resize the dock, double-click
  // to minimize/expand it.
  const handle = document.createElement("div");
  handle.style.cssText =
    "flex:0 0 auto;height:" + HANDLE_H + "px;cursor:ns-resize;background:transparent;";
  handle.title = "Drag to resize · double-click to minimize/expand";
  handle.addEventListener("mousedown", onHandleMouseDown);
  handle.addEventListener("dblclick", toggleCollapsed);
  handle.addEventListener("mouseenter", () => {
    if (!isResizeActive()) handle.style.background = "#27272a";
  });
  handle.addEventListener("mouseleave", () => {
    if (!isResizeActive()) handle.style.background = "transparent";
  });
  headerEl = buildHeader();
  dom.cardsEl = document.createElement("div");
  dom.cardsEl.className = "assetdock-grid";
  dom.cardsEl.style.cssText =
    `flex:1;gap:${GAP}px;padding:8px 10px;` +
    `grid-auto-rows:${CARD_H_TOTAL}px;align-content:start;` +
    "overflow-y:auto;overflow-x:hidden;";
  dom.cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  dom.cardsEl.addEventListener("scroll", onDockScroll);
  dom.panelEl.append(handle, headerEl, dom.cardsEl);
  document.body.appendChild(dom.panelEl);

  // Thumbnail fit mode is a class on the grid: cover (crop to fill, default)
  // or contain (letterbox the whole frame). One stylesheet, zero rebuilds.
  const style = document.createElement("style");
  style.textContent =
    ".assetdock-grid{display:grid}" +
    ".assetdock-media{object-fit:cover}" +
    ".assetdock-fit .assetdock-media{object-fit:contain}";
  document.head.appendChild(style);

  initPanelObservers();
  applyDockInsets();
  applyDockLayout();
  window.addEventListener("resize", onWindowResize);
  setFilter(state.filter); // sync chip styling without clobbering state
  setFit(state.fit);
  applyOpen();
  applyAria(dom.panelEl);
  applyAria(dom.tabEl);
}
