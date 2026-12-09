<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { DollarSignIcon, MousePointerClickIcon } from "@lucide/vue";
import { fetchCostReport } from "@/services/power";
import EnergySelectionCard from "@/components/charts/EnergySelectionCard.vue";
import { VisAxis, VisStackedBar, VisStackedBarSelectors, VisTooltip, VisXYContainer } from "@unovis/vue";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ChartContainer } from "@/components/ui/chart";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import PanelCollapseToggle from "@/components/details/PanelCollapseToggle.vue";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  escapeHtml,
  formatBucket,
  formatEnergy,
  formatMoney,
  formatPercent,
  formatTimestamp,
} from "@/lib/format";

/**
 * Cost for the Details date range. Each reading's cost comes from the
 * power price stored with that row (powerprice), already summed by the API.
 */
const props = defineProps({
  points: { type: Array, default: () => [] }, // [{ timestamp, cost: [6], energyWh: [6] }]
  devices: { type: Array, default: () => [] }, // [{ key, port, label, color }]
  startDate: { type: String, default: "" },
  endDate: { type: String, default: "" },
  bucketSeconds: { type: Number, default: null },
  // Power chart points ({ t, total, [device key]: W }); only used to describe a selected range
  powerPoints: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
});

const HOUR_SLOTS = [
  { key: "thisHour", label: "This hour", hint: "Past 60 minutes" },
  { key: "yesterdayHour", label: "Yesterday", hint: "Same hour" },
  { key: "lastWeek", label: "Last week", hint: "Same hour" },
  { key: "lastMonth", label: "Last month", hint: "Same hour" },
  { key: "lastYear", label: "Last year", hint: "Same hour" },
];

const hourPeriods = ref(null);
const hourLoading = ref(false);
const hourError = ref("");
let hourTimer = null;
let hourInFlight = false;

function hourCost(period, port) {
  return Number(period?.cost?.[port]) || 0;
}

function hourTotal(period) {
  return props.devices.reduce((sum, device) => sum + hourCost(period, device.port), 0);
}

async function loadHourComparison() {
  if (props.loading || hourInFlight) return;
  if (!hourPeriods.value) hourLoading.value = true;
  hourError.value = "";
  hourInFlight = true;
  try {
    hourPeriods.value = (await fetchCostReport()).periods;
  } catch (err) {
    hourError.value = err.message || "Could not load the hour comparison";
  } finally {
    hourInFlight = false;
    hourLoading.value = false;
  }
}

watch(() => props.loading, (isLoading) => {
  if (!isLoading) loadHourComparison();
});

onMounted(() => {
  if (!props.loading) loadHourComparison();
  hourTimer = setInterval(loadHourComparison, 60_000);
});
onUnmounted(() => clearInterval(hourTimer));

const thisHourTotal = computed(() => hourTotal(hourPeriods.value?.thisHour));

const hourCards = computed(() => {
  if (!hourPeriods.value) return [];
  return HOUR_SLOTS.map((slot) => {
    const value = hourTotal(hourPeriods.value[slot.key]);
    const delta = slot.key === "thisHour" || !(value > 0)
      ? null
      : ((thisHourTotal.value - value) / value) * 100;
    return { ...slot, value, delta };
  });
});

const hourRows = computed(() => {
  if (!hourPeriods.value) return [];
  return props.devices
    .map((device) => ({
      ...device,
      thisHour: hourCost(hourPeriods.value.thisHour, device.port),
      yesterdayHour: hourCost(hourPeriods.value.yesterdayHour, device.port),
      lastWeek: hourCost(hourPeriods.value.lastWeek, device.port),
      lastMonth: hourCost(hourPeriods.value.lastMonth, device.port),
      lastYear: hourCost(hourPeriods.value.lastYear, device.port),
    }))
    .sort((a, b) => b.thisHour - a.thisHour);
});

function formatHourDelta(delta) {
  if (delta === null || Number.isNaN(delta)) return "";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${formatPercent(delta)}`;
}

function hourDeltaVariant(delta) {
  if (delta === null || Math.abs(delta) < 0.5) return "outline";
  return delta > 0 ? "destructive" : "secondary";
}

const bars = computed(() =>
  props.points.map((p) => {
    const bar = { t: Date.parse(p.timestamp) };
    let total = 0;
    for (const d of props.devices) {
      const cost = Number(p.cost?.[d.port]) || 0;
      bar[d.key] = cost;
      total += cost;
    }
    bar.total = total;
    return bar;
  }),
);

const byDevice = computed(() => {
  const rows = props.devices.map((d) => {
    let cost = 0;
    let wh = 0;
    for (const p of props.points) {
      cost += Number(p.cost?.[d.port]) || 0;
      wh += Number(p.energyWh?.[d.port]) || 0;
    }
    const kWh = wh / 1000;
    return { ...d, cost, kWh, rate: kWh > 0 ? cost / kWh : null };
  });
  const total = rows.reduce((sum, row) => sum + row.cost, 0);
  return rows
    .map((row) => ({ ...row, percent: total > 0 ? (row.cost / total) * 100 : 0 }))
    .sort((a, b) => b.cost - a.cost);
});

const totalCost = computed(() => byDevice.value.reduce((sum, row) => sum + row.cost, 0));
const totalKWh = computed(() => byDevice.value.reduce((sum, row) => sum + row.kWh, 0));
const averageRate = computed(() => (totalKWh.value > 0 ? totalCost.value / totalKWh.value : null));

const dayCount = computed(() => {
  if (!props.startDate || !props.endDate) return 1;
  const start = new Date(`${props.startDate}T00:00:00`);
  const end = new Date(`${props.endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 1;
  return Math.max(1, Math.round((end - start) / 86_400_000) + 1);
});

const costPerDay = computed(() => totalCost.value / dayCount.value);

const peak = computed(() =>
  bars.value.reduce((best, bar) => (!best || bar.total > best.total ? bar : best), null),
);

const hasData = computed(() => props.points.length > 0 && props.devices.length > 0);

const spanMs = computed(() => {
  if (bars.value.length < 2) return 0;
  return bars.value.at(-1).t - bars.value[0].t;
});

const intervalLabel = computed(() => {
  const label = formatBucket(props.bucketSeconds);
  return label ? `${label} interval` : "interval";
});

const rangeLabel = computed(() => {
  if (props.startDate && props.endDate) return `${props.startDate} to ${props.endDate}`;
  return "the selected range";
});

const chartConfig = computed(() =>
  Object.fromEntries(props.devices.map((d) => [d.key, { label: d.label, color: d.color }])),
);

const costAccessors = computed(() => props.devices.map((d) => (bar) => bar[d.key]));
const costColors = (_d, i) => props.devices[i]?.color;

function formatXTick(ms) {
  if (spanMs.value <= 24 * 3600 * 1000) return formatTimestamp(ms, { date: false });
  return formatTimestamp(ms);
}

const isOpen = ref(true); // panel expanded/collapsed

// ---- Drag-to-select on the chart (same behaviour as the power chart) ----
// The selection snaps to whole bars. Bar timestamps are the start of their interval.
const chartWrapper = ref(null);
const xyChart = ref(null);
const plotMargin = ref({ top: 8, right: 12, bottom: 28, left: 72 });
const renderTick = ref(0); // bumped after every render so the band follows the scale
const selection = ref(null); // { start, end } in ms
const selectionResult = ref(null); // energy and cost of the selection, for the chat assistant
watch(selection, (s) => {
  if (!s) selectionResult.value = null;
});
const drag = ref(null); // { x0, x1 } in px while dragging

const stepMs = computed(() => {
  if (props.bucketSeconds) return props.bucketSeconds * 1000;
  if (bars.value.length > 1) return bars.value[1].t - bars.value[0].t;
  return 0;
});

function onChartRendered(_svg, margin) {
  plotMargin.value = { ...margin };
  renderTick.value++;
}

const getXScale = () => xyChart.value?.component?.components?.[0]?.xScale ?? null;

// Index of the bar whose centre is closest to a pixel x (relative to the wrapper)
function barIndexAt(x) {
  const scale = getXScale();
  if (!scale || bars.value.length === 0) return -1;
  const t = scale.invert(x - plotMargin.value.left);
  let best = 0;
  let bestDist = Infinity;
  bars.value.forEach((bar, i) => {
    const dist = Math.abs(bar.t - t);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  });
  return best;
}

function localX(e) {
  return e.clientX - chartWrapper.value.getBoundingClientRect().left;
}

function plotBounds() {
  const m = plotMargin.value;
  const width = chartWrapper.value?.clientWidth ?? 0;
  return { left: m.left, right: width - m.right };
}

function onPointerDown(e) {
  if (!hasData.value || e.button !== 0 || !stepMs.value || bars.value.length < 1) return;
  const x = localX(e);
  const { left, right } = plotBounds();
  if (x < left || x > right) return;
  drag.value = { x0: x, x1: x };
  chartWrapper.value.setPointerCapture(e.pointerId);
}

function onPointerMove(e) {
  if (drag.value) drag.value = { ...drag.value, x1: localX(e) };
}

function onPointerUp(e) {
  if (!drag.value) return;
  const { x0, x1 } = drag.value;
  drag.value = null;
  chartWrapper.value.releasePointerCapture?.(e.pointerId);
  if (Math.abs(x1 - x0) < 6) return; // a click, not a drag
  const a = barIndexAt(Math.min(x0, x1));
  const b = barIndexAt(Math.max(x0, x1));
  if (a < 0 || b < 0) return;
  selection.value = { start: bars.value[a].t, end: bars.value[b].t + stepMs.value };
}

const band = computed(() => {
  renderTick.value; // re-evaluate after the chart re-renders
  const scale = getXScale();
  if (!scale) return null;
  const { left, right } = plotBounds();
  const clamp = (x) => Math.min(right, Math.max(left, x));
  if (drag.value) {
    const a = clamp(Math.min(drag.value.x0, drag.value.x1));
    const b = clamp(Math.max(drag.value.x0, drag.value.x1));
    return { left: a, width: b - a };
  }
  if (selection.value && stepMs.value) {
    const offset = plotMargin.value.left;
    const half = stepMs.value / 2;
    const a = clamp(offset + scale(selection.value.start - half));
    const b = clamp(offset + scale(selection.value.end - half));
    if (b - a <= 0) return null;
    return { left: a, width: b - a };
  }
  return null;
});

// A different range or set of devices makes the old selection meaningless
watch(
  () => `${props.startDate}|${props.endDate}|${props.devices.map((d) => d.key).join(",")}`,
  () => {
    selection.value = null;
  },
);

const costTriggers = {
  [VisStackedBarSelectors.bar]: (d) => {
    const bar = d?.datum ?? d;
    if (!bar) return "";
    const rows = props.devices
      .filter((device) => bar[device.key] > 0)
      .map(
        (device) => `<div class="flex items-center justify-between gap-3 text-muted-foreground">
          <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-xs" style="background:${escapeHtml(device.color)}"></span>${escapeHtml(device.label)}</span>
          <span class="font-mono text-foreground">${formatMoney(bar[device.key])}</span></div>`,
      )
      .join("");
    return `<div class="rounded-lg border border-border/50 bg-background px-3 py-2 text-xs shadow-xl grid gap-1 min-w-40">
      <div class="font-medium text-foreground">${formatTimestamp(bar.t)} (${escapeHtml(intervalLabel.value)})</div>
      ${rows}
      <div class="flex justify-between gap-3 border-t border-border/50 pt-1"><span class="font-medium">Total</span>
      <span class="font-mono font-semibold">${formatMoney(bar.total)}</span></div></div>`;
  },
};

// ---- Chat assistant summary ----
const round = (n) => +Number(n || 0).toFixed(4);
// An hour with no readings also adds up to 0, so don't report it as free power
const hourCostOrNull = (n) => (n > 0 ? round(n) : null);

/** What this card shows, for the chat assistant. Energy and cost per device are in the page's own summary. */
function chatSummary() {
  return {
    range: hasData.value
      ? {
          totalCost: round(totalCost.value),
          days: dayCount.value,
          costPerDay: round(costPerDay.value),
          averagePricePerKwh: averageRate.value === null ? null : round(averageRate.value),
          highestInterval: peak.value
            ? { at: formatTimestamp(peak.value.t), length: intervalLabel.value, cost: round(peak.value.total) }
            : null,
          byDevice: byDevice.value.map((d) => ({
            name: d.label,
            averagePricePerKwh: d.rate === null ? null : round(d.rate),
            percentOfCost: Math.round(d.percent),
          })),
        }
      : null,
    thisHourCompared: hourPeriods.value
      ? {
          total: hourCards.value.map((c) => ({
            period: c.key === "thisHour" ? "past 60 minutes" : `same hour ${c.label.toLowerCase()}`,
            cost: hourCostOrNull(c.value),
            thisHourVersusThen: formatHourDelta(c.delta) || undefined,
          })),
          byDevice: hourRows.value.map((d) => ({
            name: d.label,
            ...Object.fromEntries(HOUR_SLOTS.map(({ key }) => [key, hourCostOrNull(d[key])])),
          })),
        }
      : hourError.value || "loading",
    chartSelection: selectionResult.value,
  };
}
defineExpose({ chatSummary });
</script>

<template>
  <Collapsible v-model:open="isOpen" class="w-full">
    <Card class="w-full">
      <CardHeader class="flex items-start justify-between gap-3">
        <div class="flex flex-col gap-1">
          <CardTitle class="flex items-center gap-2">
            <DollarSignIcon class="size-4 text-muted-foreground" />
            Cost Analysis
          </CardTitle>
          <CardDescription>
            Cost of the devices in view for {{ rangeLabel }}, using the electricity
            price saved with each reading.
          </CardDescription>
        </div>
        <PanelCollapseToggle :open="isOpen" label="cost analysis" />
      </CardHeader>

      <CollapsibleContent class="flex flex-col gap-4">
        <CardContent>
          <div class="flex flex-col gap-6">
          <div v-if="loading && !hasData" class="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner class="size-4 text-primary" />
            Loading cost…
          </div>

          <Empty v-else-if="devices.length === 0" class="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <DollarSignIcon />
              </EmptyMedia>
              <EmptyTitle>No devices selected</EmptyTitle>
              <EmptyDescription>
                Select one or more devices in the filter to see what they cost.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>

          <Empty v-else-if="!hasData" class="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <DollarSignIcon />
              </EmptyMedia>
              <EmptyTitle>No cost for this range</EmptyTitle>
              <EmptyDescription>
                Choose a date range that has readings. Cost is calculated from the
                price stored with each one.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>

          <div v-else class="flex flex-col gap-6">
            <dl class="m-0 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Total cost</dt>
                <dd class="m-0 text-lg font-semibold text-foreground tabular-nums">
                  {{ formatMoney(totalCost) }}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">
                  Per day
                  <span class="tabular-nums">({{ dayCount }} {{ dayCount === 1 ? "day" : "days" }})</span>
                </dt>
                <dd class="m-0 text-lg font-semibold text-foreground tabular-nums">
                  {{ formatMoney(costPerDay) }}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Average price</dt>
                <dd class="m-0 text-lg font-semibold text-foreground tabular-nums">
                  <template v-if="averageRate !== null">{{ formatMoney(averageRate) }}/kWh</template>
                  <span v-else class="text-muted-foreground">—</span>
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-xs text-muted-foreground">Highest interval</dt>
                <dd class="m-0 text-lg font-semibold text-foreground tabular-nums">
                  <template v-if="peak">{{ formatMoney(peak.total) }}</template>
                  <span v-else class="text-muted-foreground">—</span>
                </dd>
                <p v-if="peak" class="m-0 text-xs text-muted-foreground">
                  {{ formatTimestamp(peak.t) }}
                </p>
              </div>
            </dl>

            <div
              ref="chartWrapper"
              class="relative cursor-crosshair select-none touch-pan-y"
              @pointerdown="onPointerDown"
              @pointermove="onPointerMove"
              @pointerup="onPointerUp"
              @pointercancel="drag = null"
            >
            <ChartContainer :config="chartConfig" class="h-48 w-full aspect-auto">
              <VisXYContainer
                ref="xyChart"
                :data="bars"
                :margin="{ top: 8, right: 12, bottom: 28, left: 72 }"
                :y-domain-min-constraint="[0, 0]"
                :on-render-complete="onChartRendered"
              >
                <VisStackedBar
                  :x="(bar) => bar.t"
                  :y="costAccessors"
                  :color="costColors"
                  :bar-padding="0.15"
                  :rounded-corners="2"
                />
                <VisAxis
                  type="x"
                  :num-ticks="6"
                  :tick-format="formatXTick"
                  :grid-line="false"
                />
                <VisAxis type="y" :num-ticks="4" :tick-format="formatMoney" />
                <VisTooltip :triggers="costTriggers" />
              </VisXYContainer>
            </ChartContainer>

            <div
              v-if="band"
              class="pointer-events-none absolute border-x-2 border-primary bg-primary/15"
              :style="{
                left: band.left + 'px',
                width: band.width + 'px',
                top: plotMargin.top + 'px',
                bottom: plotMargin.bottom + 'px',
              }"
            />
            </div>

            <EnergySelectionCard
              v-if="selection"
              :selection="selection"
              :points="powerPoints"
              :devices="devices"
              @clear="selection = null"
              @result="selectionResult = $event"
            />
            <p v-else class="m-0 flex items-center gap-1.5 text-xs text-muted-foreground">
              <MousePointerClickIcon class="size-3.5" />
              Drag across the chart to see the energy and cost for that time.
            </p>

            <Separator />

            <div class="overflow-auto rounded-md border border-border/50">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Device</TableHead>
                  <TableHead class="text-right">Energy</TableHead>
                  <TableHead class="text-right">Avg price</TableHead>
                  <TableHead class="text-right">Cost</TableHead>
                  <TableHead class="text-right">Share</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="row in byDevice" :key="row.key">
                  <TableCell>
                    <span class="flex items-center gap-2">
                      <span
                        class="size-2.5 shrink-0 rounded-full"
                        :style="{ backgroundColor: row.color }"
                      />
                      <span class="font-medium">{{ row.label }}</span>
                    </span>
                  </TableCell>
                  <TableCell class="text-right font-mono text-muted-foreground">
                    {{ formatEnergy(row.kWh) }}
                  </TableCell>
                  <TableCell class="text-right font-mono text-muted-foreground">
                    <template v-if="row.rate !== null">{{ formatMoney(row.rate) }}/kWh</template>
                    <template v-else>—</template>
                  </TableCell>
                  <TableCell class="text-right font-mono font-medium text-foreground">
                    {{ formatMoney(row.cost) }}
                  </TableCell>
                  <TableCell class="text-right">
                    <Badge variant="secondary">{{ formatPercent(row.percent) }}</Badge>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            </div>
          </div>

          <template v-if="devices.length">
            <Separator />
            <div class="flex flex-col gap-1">
              <h2 class="m-0 text-sm font-medium text-foreground">This hour, compared</h2>
              <p class="m-0 text-xs text-muted-foreground">
                Cost of the past hour next to the same hour yesterday, last week, last month, and last year.
                The percent is this hour against that earlier hour.
              </p>
            </div>

            <div v-if="hourLoading && !hourPeriods" class="flex h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner class="size-4 text-primary" />
              Loading hour comparison…
            </div>
            <p v-else-if="hourError" class="m-0 text-sm text-destructive">{{ hourError }}</p>

            <template v-else-if="hourPeriods">
              <div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <Card v-for="card in hourCards" :key="card.key" size="sm">
                  <CardHeader class="pb-0">
                    <CardDescription>{{ card.label }}</CardDescription>
                    <CardTitle class="text-lg tabular-nums">{{ formatMoney(card.value) }}</CardTitle>
                  </CardHeader>
                  <CardContent class="flex flex-wrap items-center gap-2">
                    <p class="m-0 text-xs text-muted-foreground">{{ card.hint }}</p>
                    <Badge v-if="card.delta !== null" :variant="hourDeltaVariant(card.delta)">
                      {{ formatHourDelta(card.delta) }}
                    </Badge>
                  </CardContent>
                </Card>
              </div>

              <div class="overflow-auto rounded-md border border-border/50">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Device</TableHead>
                      <TableHead class="text-right">This hour</TableHead>
                      <TableHead class="text-right">Yesterday</TableHead>
                      <TableHead class="text-right">Last week</TableHead>
                      <TableHead class="text-right">Last month</TableHead>
                      <TableHead class="text-right">Last year</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow v-for="row in hourRows" :key="row.key">
                      <TableCell>
                        <span class="flex items-center gap-2">
                          <span class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: row.color }" />
                          <span class="font-medium">{{ row.label }}</span>
                        </span>
                      </TableCell>
                      <TableCell class="text-right font-mono">{{ formatMoney(row.thisHour) }}</TableCell>
                      <TableCell class="text-right font-mono text-muted-foreground">{{ formatMoney(row.yesterdayHour) }}</TableCell>
                      <TableCell class="text-right font-mono text-muted-foreground">{{ formatMoney(row.lastWeek) }}</TableCell>
                      <TableCell class="text-right font-mono text-muted-foreground">{{ formatMoney(row.lastMonth) }}</TableCell>
                      <TableCell class="text-right font-mono text-muted-foreground">{{ formatMoney(row.lastYear) }}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </template>
          </template>
          </div>
        </CardContent>

        <CardFooter v-if="hasData" class="text-xs text-muted-foreground">
          A higher average price means that device ran more while the stored rate was higher.
          {{ formatEnergy(totalKWh) }} used in this range.
        </CardFooter>
      </CollapsibleContent>
    </Card>
  </Collapsible>
</template>
