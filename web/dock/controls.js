// View controls: tabs, filter chips, cols/fit/mode/lib/fav setters.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { renderCards } from "./cards.js";
import { LIB_TYPES } from "./constants.js";
import { attachCoverBridge } from "./covers.js";
import { resetAndLoad } from "./data.js";
import { startPromptScan, updateSearchPlaceholder, updateSearchStatus } from "./search.js";
import { dom, state } from "./state.js";
import { clampCols } from "./utils.js";

export function setCols(n) {
  state.cols = clampCols(n);
  localStorage.setItem("assetdock.cols", String(state.cols));
  if (dom.cardsEl) {
    dom.cardsEl.style.gridTemplateColumns = `repeat(${state.cols}, minmax(0, 1fr))`;
  }
  if (dom.colsEl) dom.colsEl.textContent = String(state.cols);
}

export function setFit(on) {
  state.fit = !!on;
  localStorage.setItem("assetdock.fit", state.fit ? "1" : "0");
  if (dom.cardsEl) dom.cardsEl.classList.toggle("assetdock-fit", state.fit);
  if (dom.fitEl) {
    dom.fitEl.style.background = state.fit ? "#312e81" : "transparent";
    dom.fitEl.style.color = state.fit ? "#f4f4f5" : "#a1a1aa";
  }
}

export function setFilter(next) {
  state.filter = next;
  localStorage.setItem("assetdock.filter", next);
  renderChips();
  renderCards();
}

export function setMode(next) {
  if (state.mode === next) return;
  state.mode = next;
  localStorage.setItem("assetdock.mode", next);
  renderTabs();
  renderChips();
  updateSearchPlaceholder();
  resetAndLoad();
  // Keep an active query meaningful across the switch: media/all search prompts.
  if (state.mode !== "models" && state.query) startPromptScan();
  updateSearchStatus();
}

export function setLibType(next) {
  if (!Object.hasOwn(LIB_TYPES, next) || state.libType === next) return;
  state.libType = next;
  localStorage.setItem("assetdock.libType", next);
  renderChips();
  resetAndLoad();
}

export function setFavOnly(on) {
  on = !!on;
  if (state.favOnly === on) return;
  state.favOnly = on;
  localStorage.setItem("assetdock.fav", on ? "1" : "0");
  renderChips();
  resetAndLoad();
}

export function renderTabs() {
  if (!dom.tabsEl) return;
  dom.tabsEl.innerHTML = "";
  const tabBtn = (label, active, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;" +
      "background:" + (active ? "#312e81" : "transparent") + ";color:" + (active ? "#f4f4f5" : "#d4d4d8") + ";" +
      "font-size:11px;font-weight:600;padding:2px 10px;cursor:pointer;";
    b.onclick = fn;
    dom.tabsEl.appendChild(b);
    return b;
  };
  tabBtn("Media", state.mode === "media", () => setMode("media"));
  const modelsBtn = tabBtn("Models", state.mode === "models", () => setMode("models"));
  tabBtn("All", state.mode === "all", () => setMode("all"));
  attachCoverBridge(modelsBtn, setMode); // re-attach the drag-over bridge to the fresh chip
}

export function renderChips() {
  if (!dom.chipsEl) return;
  dom.chipsEl.innerHTML = "";
  const chip = (label, active, title, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (title) b.title = title;
    b.style.cssText =
      "border:1px solid #3f3f46;border-radius:4px;background:" + (active ? "#312e81" : "transparent") +
      ";color:" + (active ? "#f4f4f5" : "#a1a1aa") + ";font-size:11px;padding:2px 8px;cursor:pointer;";
    b.onclick = fn;
    dom.chipsEl.appendChild(b);
  };
  if (state.mode === "models") {
    for (const id of Object.keys(LIB_TYPES)) {
      chip(LIB_TYPES[id].label, state.libType === id, null, () => setLibType(id));
    }
  } else {
    // Media and All share the kind chips; in All, "All" also keeps models
    // visible (Images/Videos filter them out — they have no image/video mime).
    for (const [id, label] of [["all", "All"], ["image", "Images"], ["video", "Videos"]]) {
      chip(label, state.filter === id, null, () => setFilter(id));
    }
  }
  chip("★ Starred", state.favOnly, "Only favorites (server-side)", () => setFavOnly(!state.favOnly));
}
