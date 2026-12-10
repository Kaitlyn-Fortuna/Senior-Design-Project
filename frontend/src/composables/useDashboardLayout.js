import { computed, ref, watch } from "vue";

/**
 * Order and size of the Dashboard panels, saved in this browser.
 *
 * The dashboard is a 6-column grid. A panel is 2, 3, 4 or 6 columns wide (a third,
 * a half, two thirds or the full width) and as tall as its content; panels on the same
 * line stretch to the tallest one.
 *
 * Panels flow left to right like the CSS grid does. Widening a panel squeezes the
 * panels beside it instead of pushing them to the next line; only a full-width panel
 * gets a line of its own.
 */

export const GRID_COLUMNS = 6;
export const WIDTHS = [2, 3, 4, 6];

// Panel catalogue, in the default order, with each panel's default and smallest size
export const DASHBOARD_PANELS = [
  { id: "live", title: "Live power", cols: 6, minCols: 2 },
  { id: "readings", title: "Live readings by input", cols: 6, minCols: 2 },
  { id: "usage", title: "Power usage (48 hours)", cols: 4, minCols: 2 },
  { id: "devices", title: "Energy by device", cols: 2, minCols: 2 },
  { id: "phantom", title: "Phantom power", cols: 2, minCols: 2 },
  { id: "cost", title: "Cost of power", cols: 4, minCols: 2 },
];

export const PANEL_INFO = Object.fromEntries(DASHBOARD_PANELS.map((p) => [p.id, p]));

const STORAGE_KEY = "dashboard-layout:v3";

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// Widths a panel may take
export function widthsFor(id) {
  return WIDTHS.filter((w) => w >= PANEL_INFO[id].minCols);
}

// Nearest allowed width to any number of columns
export function snapWidth(id, cols) {
  const options = widthsFor(id);
  return options.reduce((best, w) => (Math.abs(w - cols) < Math.abs(best - cols) ? w : best));
}

function cleanWidth(id, cols) {
  return snapWidth(id, Number.isFinite(cols) ? cols : PANEL_INFO[id].cols);
}

function defaultLayout() {
  return DASHBOARD_PANELS.map(({ id, cols }) => ({ id, cols }));
}

// Keep what is valid in a saved layout: drop unknown panels, add new ones at the end
function normalize(saved) {
  if (!Array.isArray(saved)) return defaultLayout();
  const seen = new Set();
  const panels = [];
  for (const p of saved) {
    if (!PANEL_INFO[p?.id] || seen.has(p.id)) continue;
    seen.add(p.id);
    panels.push({ id: p.id, cols: cleanWidth(p.id, p.cols) });
  }
  for (const p of defaultLayout()) if (!seen.has(p.id)) panels.push(p);
  return panels;
}

function load() {
  try {
    return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return defaultLayout();
  }
}

/**
 * Which line each panel lands on, the way the CSS grid flows them: left to right,
 * starting a new line when a panel doesn't fit. Returns Map id -> line number.
 */
export function placePanels(panels) {
  const lines = new Map();
  let line = 0;
  let used = 0;
  for (const p of panels) {
    if (used + p.cols > GRID_COLUMNS) {
      line++;
      used = 0;
    }
    lines.set(p.id, line);
    used += p.cols;
  }
  return lines;
}

/**
 * Widen or narrow one panel, starting from `start` (the layout before the gesture).
 * Widening squeezes the panels on its line, the ones after it first, so the
 * panel stays on its line. If they can't get small enough, the panel grows as far as
 * it can. Full width always works: the panel then takes a line of its own.
 */
export function resizeWidth(start, id, target) {
  const index = start.findIndex((p) => p.id === id);
  const current = start[index];
  const withWidths = (widths) => start.map((p) => (widths.has(p.id) ? { ...p, cols: widths.get(p.id) } : p));

  if (target <= current.cols || target === GRID_COLUMNS) {
    return withWidths(new Map([[id, target]]));
  }

  // Panels on the same line as this one
  const before = placePanels(start);
  const mates = start.filter((p) => p.id !== id && before.get(p.id) === before.get(id));
  const stayed = (layout) => {
    const after = placePanels(layout);
    return [current, ...mates].every((p) => after.get(p.id) === before.get(p.id));
  };

  // Try the widest width first; for each, every way of narrowing the neighbours
  const targets = WIDTHS.filter((w) => w > current.cols && w <= target && w < GRID_COLUMNS).reverse();
  for (const width of targets) {
    let best = null;
    const choose = (i, widths, cost) => {
      if (best && cost.shrink > best.cost.shrink) return;
      if (i === mates.length) {
        const layout = withWidths(new Map([...widths, [id, width]]));
        if (!stayed(layout)) return;
        const better =
          !best ||
          cost.shrink < best.cost.shrink ||
          (cost.shrink === best.cost.shrink && cost.order < best.cost.order);
        if (better) best = { layout, cost };
        return;
      }
      const mate = mates[i];
      const mateIndex = start.indexOf(mate);
      // Squeeze the panels after this one first, nearest first
      const distance = mateIndex > index ? mateIndex - index : 100 + index - mateIndex;
      for (const w of widthsFor(mate.id).filter((w) => w <= mate.cols)) {
        const shrink = mate.cols - w;
        choose(i + 1, new Map([...widths, [mate.id, w]]), {
          shrink: cost.shrink + shrink,
          order: cost.order + shrink * distance,
        });
      }
    };
    choose(0, new Map(), { shrink: 0, order: 0 });
    if (best) return best.layout;
  }
  return start;
}

export function useDashboardLayout() {
  const panels = ref(load());

  watch(
    panels,
    (value) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
      } catch {
        // Storage full or blocked: the layout still works for this visit
      }
    },
    { deep: true },
  );

  const isDefault = computed(
    () => JSON.stringify(panels.value) === JSON.stringify(defaultLayout()),
  );

  function reset() {
    panels.value = defaultLayout();
  }

  // Move a panel by `delta` places (keyboard reordering)
  function move(id, delta) {
    const from = panels.value.findIndex((p) => p.id === id);
    const to = clamp(from + delta, 0, panels.value.length - 1);
    if (from < 0 || from === to) return false;
    const next = [...panels.value];
    const [panel] = next.splice(from, 1);
    next.splice(to, 0, panel);
    panels.value = next;
    return true;
  }

  // Resize from `start` (the layout when the drag began), or from the current layout
  function resize(id, cols, start = panels.value) {
    const next = resizeWidth(start.map((p) => ({ ...p })), id, snapWidth(id, cols));
    if (JSON.stringify(next) !== JSON.stringify(panels.value)) panels.value = next;
  }

  return { panels, reset, move, resize, isDefault };
}
