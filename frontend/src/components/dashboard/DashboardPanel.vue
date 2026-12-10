<script setup>
// One Dashboard panel in the 6-column grid. In edit mode it shows
// - a tab at the top to drag it somewhere else (the grid does the dragging)
// - a handle on the right edge to set its width: a third, a half, two thirds or full
import { computed, ref } from "vue";
import { GripHorizontalIcon, GripVerticalIcon } from "@lucide/vue";
import { GRID_COLUMNS, widthsFor } from "@/composables/useDashboardLayout";
import { cn } from "@/lib/utils";

const props = defineProps({
  panel: { type: Object, required: true }, // { id, cols }
  title: { type: String, required: true },
  defaultCols: { type: Number, default: GRID_COLUMNS },
  // Columns of the 6 it covers at this screen size (narrow screens widen panels)
  shownCols: { type: Number, required: true },
  // Widths are only chosen on wide screens
  canResizeWidth: { type: Boolean, default: true },
  editing: { type: Boolean, default: false },
  hidden: { type: Boolean, default: false },
});

// resize-start / resize-end bracket a drag, so squeezed neighbours are worked out from
// the layout as it was when the drag began
const emit = defineEmits(["resize", "resize-start", "resize-end", "move"]);

const root = ref(null);

const style = computed(() => ({
  gridColumn: `span ${props.shownCols} / span ${props.shownCols}`,
}));

// ---- Resizing with the pointer ----
const resizing = ref(null);

function onResizeDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const grid = root.value.parentElement;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
  const colWidth = (grid.clientWidth - gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  resizing.value = {
    pointerId: e.pointerId,
    x: e.clientX,
    width: root.value.getBoundingClientRect().width,
    gap,
    colStep: colWidth + gap,
    startCols: props.panel.cols,
  };
  try {
    e.currentTarget.setPointerCapture(e.pointerId);
  } catch {
    // No capture: resizing still follows moves over the handle
  }
  emit("resize-start");
}

function onResizeMove(e) {
  const r = resizing.value;
  if (!r || e.pointerId !== r.pointerId) return;
  // Columns the pointer asks for; the layout snaps it to an allowed width
  emit("resize", (r.width + (e.clientX - r.x) + r.gap) / r.colStep);
}

function onResizeUp(e) {
  if (!resizing.value || e.pointerId !== resizing.value.pointerId) return;
  resizing.value = null;
  emit("resize-end");
  try {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  } catch {
    // Pointer already gone (e.g. touch ended): capture is released anyway
  }
}

// ---- Keyboard ----
function onResizeKey(e) {
  if (e.key === "Escape" && resizing.value) {
    e.stopPropagation(); // cancel the resize, don't also leave edit mode
    emit("resize", resizing.value.startCols);
    resizing.value = null;
    emit("resize-end");
    return;
  }
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const widths = widthsFor(props.panel.id);
  const next = widths[widths.indexOf(props.panel.cols) + step];
  if (next) emit("resize", next);
}

function onGripKey(e) {
  const delta = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
  if (!delta) return;
  e.preventDefault();
  emit("move", delta);
}

const WIDTH_NAMES = { 2: "⅓ width", 3: "½ width", 4: "⅔ width", 6: "Full width" };
const sizeLabel = computed(() => WIDTH_NAMES[props.shownCols]);

const handleBase =
  "absolute z-20 flex items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm ring-2 ring-background touch-none select-none transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
</script>

<template>
  <div
    ref="root"
    :data-panel-id="panel.id"
    :style="style"
    :class="
      cn(
        'dash-panel relative @container min-w-0 rounded-xl',
        hidden && 'hidden',
        editing && 'outline-2 outline-dashed outline-offset-4 outline-primary/60',
        resizing && 'outline-solid outline-primary z-10',
      )
    "
  >
    <div class="h-full *:h-full">
      <slot />
    </div>

    <template v-if="editing">
      <!-- Move -->
      <button
        type="button"
        data-drag-handle
        :data-grip-for="panel.id"
        :class="
          cn(
            handleBase,
            'top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 hover:scale-105 gap-1.5 px-3 py-1 text-xs font-medium cursor-grab active:cursor-grabbing max-w-[calc(100%-3rem)]',
          )
        "
        :aria-label="`Move ${title} panel. Use the arrow keys to move it earlier or later.`"
        :title="`Drag to move ${title}`"
        @keydown="onGripKey"
      >
        <GripHorizontalIcon class="size-4 shrink-0" />
        <span class="truncate">{{ title }}</span>
      </button>

      <!-- Resize: right edge -->
      <button
        v-if="canResizeWidth"
        type="button"
        :data-resize-for="panel.id"
        :class="
          cn(
            handleBase,
            'peer/resize top-1/2 right-0 translate-x-1/2 -translate-y-1/2 h-14 w-4 cursor-ew-resize hover:scale-110',
          )
        "
        :aria-label="`${title} is ${sizeLabel}. Use the left and right arrow keys to change the width.`"
        title="Drag to change the width · double-click to reset"
        @pointerdown="onResizeDown"
        @pointermove="onResizeMove"
        @pointerup="onResizeUp"
        @pointercancel="onResizeUp"
        @dblclick="emit('resize', defaultCols)"
        @keydown="onResizeKey"
      >
        <GripVerticalIcon class="size-3.5" />
      </button>

      <!-- Current width, beside the handle: on hover or focus, and while resizing -->
      <div
        :class="
          cn(
            'pointer-events-none absolute top-1/2 right-5 -translate-y-1/2 z-20 rounded-md px-2 py-1 text-xs font-medium tabular-nums shadow-sm transition whitespace-nowrap',
            resizing
              ? 'bg-foreground text-background'
              : 'bg-foreground/90 text-background opacity-0 peer-hover/resize:opacity-100 peer-focus-visible/resize:opacity-100',
          )
        "
        aria-hidden="true"
      >
        {{ sizeLabel }}
      </div>
    </template>
  </div>
</template>
