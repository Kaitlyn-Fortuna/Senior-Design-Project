<script setup>
import { computed, ref } from "vue";
import { useResizeObserver } from "@vueuse/core";
import { ChartContainer, ChartCrosshair, ChartTooltip } from "@/components/ui/chart";
import { VisArea, VisAxis, VisLine, VisXYContainer } from "@unovis/vue";
import { escapeHtml, formatPower } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Recent actual usage (solid) followed by the forecast (dashed), with the
 * forecast's likely range shaded. Either the total of the selected inputs, or
 * one line per input.
 */
const props = defineProps({
  forecast: { type: Object, required: true }, // response from fetchForecast (status "ok")
  devices: { type: Array, default: () => [] }, // [{ key, port, label, color }] to show
  mode: { type: String, default: "total" }, // "total" | "devices"
  class: { type: [String, Array, Object], default: "" },
});

const TOTAL_COLOR = "var(--chart-3)";
const margin = { top: 20, right: 16, bottom: 28, left: 64 };

const sumPorts = (values) =>
  props.devices.reduce((s, d) => (values[d.port] === null || s === null ? null : s + values[d.port]), 0);

// One row per hour. Past rows have actual values, future rows forecast values.
// The last actual row also gets forecast values so the two lines join up.
const rows = computed(() => {
  const f = props.forecast;
  const past = (f.recent ?? []).map((r) => {
    const row = { t: Date.parse(r.timestamp), past: true, actual: sumPorts(r.ports) };
    for (const d of props.devices) row[`a_${d.key}`] = r.ports[d.port];
    return row;
  });
  const future = (f.points ?? []).map((p) => {
    const row = {
      t: Date.parse(p.timestamp),
      past: false,
      forecast: sumPorts(p.ports),
      // Range for the selected inputs together (the forecast was requested for just these)
      low: p.totalLow,
      high: p.totalHigh,
    };
    for (const d of props.devices) row[`f_${d.key}`] = p.ports[d.port];
    return row;
  });
  // Bridge: the newest actual hour starts the forecast lines
  const last = [...past].reverse().find((r) => r.actual !== null);
  if (last && future.length) {
    last.forecast = last.actual;
    for (const d of props.devices) last[`f_${d.key}`] = last[`a_${d.key}`];
  }
  // The band can't have gaps; on past rows it collapses onto the line
  for (const r of past) {
    const v = r.actual ?? 0;
    r.low = v;
    r.high = v;
  }
  return [...past, ...future];
});

const nowT = computed(() => {
  const first = props.forecast.points?.[0];
  return first ? Date.parse(first.timestamp) : null;
});

const xDomain = computed(() => {
  const ts = rows.value.map((r) => r.t);
  if (!ts.length) return [Date.now() - 3600000, Date.now()];
  return [Math.min(...ts), Math.max(...ts)];
});

const lines = computed(() => {
  if (props.mode === "total") {
    return [
      { id: "actual", y: (d) => d.actual ?? undefined, color: TOTAL_COLOR, dash: undefined },
      { id: "forecast", y: (d) => d.forecast ?? undefined, color: TOTAL_COLOR, dash: [6, 4] },
    ];
  }
  return props.devices.flatMap((d) => [
    { id: `a_${d.key}`, y: (r) => r[`a_${d.key}`] ?? undefined, color: d.color, dash: undefined },
    { id: `f_${d.key}`, y: (r) => r[`f_${d.key}`] ?? undefined, color: d.color, dash: [6, 4] },
  ]);
});

const showBand = computed(() => props.mode === "total");

const yDomain = computed(() => {
  let max = 0;
  for (const r of rows.value) {
    for (const l of lines.value) {
      const v = l.y(r);
      if (Number.isFinite(v)) max = Math.max(max, v);
    }
    if (showBand.value && Number.isFinite(r.high)) max = Math.max(max, r.high);
  }
  return [0, (max || 1) * 1.08];
});

const chartConfig = computed(() =>
  props.mode === "total"
    ? { total: { label: "Total", color: TOTAL_COLOR } }
    : Object.fromEntries(props.devices.map((d) => [d.key, { label: d.label, color: d.color }])),
);

const crosshairY = computed(() =>
  props.mode === "total"
    ? [(d) => (d.past ? d.actual : d.forecast) ?? undefined]
    : props.devices.map((dev) => (r) => (r.past ? r[`a_${dev.key}`] : r[`f_${dev.key}`]) ?? undefined),
);
const crosshairColor = (_d, i) => (props.mode === "total" ? TOTAL_COLOR : props.devices[i]?.color);

function tooltip(d) {
  const label = d.past ? "Actual" : "Forecast";
  const head = `<div class="font-medium text-foreground">${escapeHtml(
    new Date(d.t).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric" }),
  )} <span class="font-normal text-muted-foreground">· ${label}</span></div>`;
  let body;
  if (props.mode === "total") {
    const v = d.past ? d.actual : d.forecast;
    body = `<div class="flex items-center justify-between gap-4"><span class="text-muted-foreground">Total</span>
      <span class="font-mono font-medium text-foreground tabular-nums">${v === null || v === undefined ? "no data" : escapeHtml(formatPower(v))}</span></div>`;
    if (!d.past && Number.isFinite(d.low) && Number.isFinite(d.high)) {
      body += `<div class="flex items-center justify-between gap-4"><span class="text-muted-foreground">Likely range</span>
        <span class="font-mono text-foreground tabular-nums">${escapeHtml(formatPower(d.low))} – ${escapeHtml(formatPower(d.high))}</span></div>`;
    }
  } else {
    body = props.devices
      .map((dev) => {
        const v = d.past ? d[`a_${dev.key}`] : d[`f_${dev.key}`];
        return `<div class="flex items-center justify-between gap-4">
          <span class="flex items-center gap-1.5 text-muted-foreground"><span class="size-2.5 rounded-xs" style="background:${escapeHtml(dev.color)}"></span>${escapeHtml(dev.label)}</span>
          <span class="font-mono font-medium text-foreground tabular-nums">${v === null || v === undefined ? "–" : escapeHtml(formatPower(v))}</span></div>`;
      })
      .join("");
  }
  return `<div class="rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl grid gap-1 min-w-44">${head}${body}</div>`;
}

// Ticks on local midnight (and noon for short spans), at most ~8 of them
const xTicks = computed(() => {
  const [lo, hi] = xDomain.value;
  const days = (hi - lo) / 86400000;
  const stepHours = days <= 4 ? 12 : 24 * Math.max(1, Math.ceil(days / 8));
  const t = new Date(lo);
  t.setHours(t.getHours() < 12 && stepHours === 12 ? 12 : 24, 0, 0, 0);
  const ticks = [];
  while (t.getTime() <= hi) {
    ticks.push(t.getTime());
    t.setHours(t.getHours() + stepHours);
  }
  return ticks;
});

function formatXTick(ms) {
  const d = new Date(ms);
  if (d.getHours() === 12) return "noon";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

// ---- "Now" divider and forecast shading (HTML overlay) ----
const wrapper = ref(null);
const width = ref(0);
useResizeObserver(wrapper, (entries) => {
  width.value = entries[0].contentRect.width;
});
const nowX = computed(() => {
  if (nowT.value === null || !width.value) return null;
  const [lo, hi] = xDomain.value;
  if (hi <= lo) return null;
  const plot = width.value - margin.left - margin.right;
  return margin.left + ((nowT.value - lo) / (hi - lo)) * plot;
});
</script>

<template>
  <div ref="wrapper" :class="cn('relative', props.class)">
    <div
      v-if="nowX !== null"
      class="pointer-events-none absolute bg-muted/50 dark:bg-muted/30 border-l border-dashed border-muted-foreground/50"
      :style="{ left: nowX + 'px', right: margin.right + 'px', top: margin.top + 'px', bottom: margin.bottom + 'px' }"
    >
      <span class="absolute -top-4.5 left-1.5 text-[11px] font-medium text-muted-foreground">Forecast →</span>
    </div>
    <span
      v-if="nowX !== null && nowX - margin.left > 60"
      class="pointer-events-none absolute text-[11px] font-medium text-muted-foreground"
      :style="{ top: '2px', right: `calc(100% - ${nowX - 6}px)` }"
    >← Actual</span>

    <ChartContainer :config="chartConfig" class="h-full w-full aspect-auto">
      <VisXYContainer :data="rows" :margin="margin" :auto-margin="false" :x-domain="xDomain" :y-domain="yDomain">
        <!-- Unovis stacks y on top of the baseline, so y is the band's height -->
        <VisArea
          v-if="showBand"
          :x="(d) => d.t"
          :y="(d) => d.high - d.low"
          :baseline="(d) => d.low"
          :color="TOTAL_COLOR"
          :opacity="0.18"
        />
        <VisLine
          v-for="l in lines"
          :key="l.id"
          :x="(d) => d.t"
          :y="l.y"
          :color="l.color"
          :line-width="2"
          :line-dash-array="l.dash"
        />
        <VisAxis type="x" :tick-values="xTicks" :tick-format="formatXTick" :grid-line="false" />
        <VisAxis type="y" :num-ticks="5" :tick-format="formatPower" />
        <!-- Given its own y, the crosshair no longer borrows x from the lines, so it needs x too -->
        <ChartCrosshair :template="tooltip" :x="(d) => d.t" :y="crosshairY" :color="crosshairColor" />
        <ChartTooltip />
      </VisXYContainer>
    </ChartContainer>
  </div>
</template>
