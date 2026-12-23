// Selection model and dock keyboard handling.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { clearMultiSelect, selectAllVisible } from "./batch.js";
import { toggleFavorite } from "./cards.js";
import { CARD_H_TOTAL, SEL_OUTLINE } from "./constants.js";
import { isInspectorOpen } from "./inspector.js";
import { isLightboxOpen, openLightbox } from "./lightbox.js";
import { closeAssetMenu, isMenuOpen } from "./menu.js";
import { dom, state, visibleAssets } from "./state.js";

export function applySelection() {
  for (const id in dom.cardsById) {
    const on = id === state.selectedId || state.multiSel.has(id);
    dom.cardsById[id].style.outline = on ? SEL_OUTLINE : "";
  }
}

export function selectAsset(id, scroll) {
  state.selectedId = id;
  applySelection();
  if (scroll && dom.cardsById[id]) dom.cardsById[id].scrollIntoView({ block: "nearest" });
}

export function moveSelection(delta) {
  const list = visibleAssets();
  if (!list.length) return;
  let idx = list.findIndex((a) => a.id === state.selectedId);
  if (idx < 0) idx = delta > 0 ? -1 : 0; // start from the edge you're moving toward
  idx = Math.min(list.length - 1, Math.max(0, idx + delta));
  selectAsset(list[idx].id, true);
}

export function selectIndex(idx) {
  const list = visibleAssets();
  if (!list.length) return;
  idx = Math.min(list.length - 1, Math.max(0, idx));
  selectAsset(list[idx].id, true);
}

export function pageStep() {
  const vh = dom.cardsEl ? dom.cardsEl.clientHeight : CARD_H_TOTAL * 2;
  return state.cols * Math.max(1, Math.floor(vh / CARD_H_TOTAL));
}

export function onKeyDown(e) {
  if (isMenuOpen()) {
    if (e.key === "Escape") {
      closeAssetMenu();
      e.preventDefault();
    }
    return;
  }
  if (isInspectorOpen()) return; // the inspector has its own key handler
  if (isLightboxOpen()) return; // the lightbox has its own key handler
  if (!state.open) return;
  const t = e.target;
  if (
    t &&
    (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" ||
      t.tagName === "CANVAS" || t.isContentEditable)
  ) {
    return; // typing, or the graph canvas (arrows pan the canvas there)
  }
  let handled = true;
  if (e.key === "Escape" && state.multiSel.size) {
    clearMultiSelect();
    e.preventDefault();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
    selectAllVisible();
    e.preventDefault();
    return;
  }
  switch (e.key) {
    case "ArrowRight": moveSelection(1); break;
    case "ArrowLeft": moveSelection(-1); break;
    case "ArrowDown": moveSelection(state.cols); break;
    case "ArrowUp": moveSelection(-state.cols); break;
    case "PageDown": moveSelection(pageStep()); break;
    case "PageUp": moveSelection(-pageStep()); break;
    case "Home": selectIndex(0); break;
    case "End": selectIndex(visibleAssets().length - 1); break;
    case "Enter": {
      const sel = visibleAssets().find((a) => a.id === state.selectedId);
      if (sel) openLightbox(sel);
      break;
    }
    case "f": {
      const sel = visibleAssets().find((a) => a.id === state.selectedId);
      if (sel) toggleFavorite(sel);
      break;
    }
    default: handled = false;
  }
  if (handled) e.preventDefault();
}
