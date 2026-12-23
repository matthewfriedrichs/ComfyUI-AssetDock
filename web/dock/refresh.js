// Live updates: queue-drain refresh and periodic total probe.
// Part of the Asset Dock frontend — overview in ../assetdock.js.

import { LIVE_POLL_MS } from "./constants.js";
import { buildListUrl, refreshTop, resetAndLoad } from "./data.js";
import { state } from "./state.js";
import { api } from "../../../scripts/api.js";

// The server broadcasts "status" on queue changes; refresh once the queue
// drains so finished generations appear without a manual click.
export function onStatus(evt) {
  const status = evt.detail && evt.detail.status;
  if (!status) return;
  const remaining = status.exec_info ? status.exec_info.queue_remaining : 0;
  const busy =
    (remaining | 0) > 0 ||
    (status.queue_running && status.queue_running.length) > 0 ||
    (status.queue_pending && status.queue_pending.length) > 0;
  const drained = state.lastBusy && !busy;
  state.lastBusy = busy;
  if (drained && state.open) schedulePostDrainRefresh();
}

// The assets DB indexes new files asynchronously — the seeder queues an output
// scan after execution, so a single refresh at queue-drain can run before the
// new file is indexed and miss it. Retry until the total grows (or give up).
export function schedulePostDrainRefresh() {
  const startTotal = state.total;
  refreshTop(true);
  let attempt = 0;
  const retry = () => {
    if (!state.open || attempt >= 4) return;
    if (state.total > startTotal) return; // indexed and picked up
    attempt++;
    refreshTop(true).then(() => setTimeout(retry, 2500));
  };
  setTimeout(retry, 2000);
}

// Live updates: a lightweight probe every LIVE_POLL_MS while the dock is open
// and the page is visible. It fetches one asset (limit=1) with the current
// query and compares the reported total — ~1 KB, no thumbnails. If the total
// grew, the first page is refreshed (new items prepend, scroll preserved); if
// it shrank, the view is rebuilt from scratch (removals disappear). This is
// the safety net that makes the dock fully hands-off: it catches generations
// the queue-drain refresh missed (indexing lag), files copied in or deleted
// outside ComfyUI, and anything else that changes the asset set. The
// drain-triggered refresh above stays as the fast path.
let livePollTimer = null;

export function startLivePoll() {
  if (livePollTimer) return;
  livePollTimer = setInterval(livePollTick, LIVE_POLL_MS);
}

export function stopLivePoll() {
  if (livePollTimer) {
    clearInterval(livePollTimer);
    livePollTimer = null;
  }
}

export async function livePollTick() {
  if (!state.open || document.hidden) return;
  if (state.inflight) return; // don't overlap a user-triggered fetch
  try {
    const res = await api.fetchApi(buildListUrl(null, 1));
    if (!res.ok) return;
    const data = await res.json();
    const total = typeof data.total === "number" ? data.total : null;
    if (total === null || total === state.total) return;
    if (total > state.total) refreshTop(true);
    else resetAndLoad(); // removals: rebuild so stale cards disappear
  } catch {
    /* transient network error: try again next tick */
  }
}

export function onVisibilityChange() {
  // Catch up immediately when the tab becomes visible again.
  if (!document.hidden && state.open) livePollTick();
}
