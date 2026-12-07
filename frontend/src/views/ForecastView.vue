<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  ArrowLeftIcon,
  CalendarRangeIcon,
  ChartLineIcon,
  FlaskConicalIcon,
  HistoryIcon,
  ReceiptIcon,
  SunIcon,
  TriangleAlertIcon,
} from "@lucide/vue";
import { getUser } from "@/services/auth";
import { enabledCurrentInputs } from "@/services/inputs";
import { fetchForecast } from "@/services/power";
import { setChatContext, clearChatContext } from "@/services/chatContext";
import { formatEnergy, formatMoney, formatPower } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAiSummary } from "@/composables/useAiSummary";
import ForecastChart from "@/components/charts/ForecastChart.vue";
import SummarizeButton from "@/components/summary/SummarizeButton.vue";
import SummaryPanel from "@/components/summary/SummaryPanel.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const router = useRouter();
const user = getUser();

const HORIZONS = [
  { value: "day", label: "24 hours", recentHours: 48 },
  { value: "week", label: "7 days", recentHours: 168 },
  { value: "month", label: "Rest of month", recentHours: 336 },
];
const REFRESH_MS = 5 * 60 * 1000; // the server caches forecasts for 5 minutes too

const horizon = ref("week");
const mode = ref("total"); // chart: "total" | "devices"

// ---- Which inputs ----
const devices = enabledCurrentInputs;
const deselected = ref(new Set()); // keys the user turned off (new inputs start selected)
const selectedDevices = computed(() => devices.value.filter((d) => !deselected.value.has(d.key)));
function toggleDevice(key) {
  const next = new Set(deselected.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  deselected.value = next;
}
const allSelected = computed(() => selectedDevices.value.length === devices.value.length);

// ---- Loading ----
const forecast = ref(null);
const loading = ref(true);
const error = ref("");
let requestId = 0;

async function load() {
  const id = ++requestId;
  loading.value = true;
  if (selectedDevices.value.length === 0) {
    forecast.value = null;
    loading.value = false;
    return;
  }
  try {
    const result = await fetchForecast({
      horizon: horizon.value,
      ports: selectedDevices.value.map((d) => d.port),
      recentHours: HORIZONS.find((h) => h.value === horizon.value).recentHours,
    });
    if (id !== requestId) return;
    forecast.value = result;
    error.value = "";
  } catch (err) {
    if (id === requestId) error.value = err.message;
  } finally {
    if (id === requestId) loading.value = false;
  }
}

let debounce = null;
watch([horizon, () => selectedDevices.value.map((d) => d.port).join(",")], () => {
  clearTimeout(debounce);
  debounce = setTimeout(load, 250);
});

let timer = null;
onMounted(() => {
  load();
  timer = setInterval(load, REFRESH_MS);
});
onUnmounted(() => {
  clearInterval(timer);
  clearTimeout(debounce);
});

const ok = computed(() => forecast.value?.status === "ok");
const horizonLabel = computed(() => {
  const f = forecast.value;
  if (!ok.value) return "";
  if (horizon.value === "month") return `rest of ${f.monthEnd?.month?.split(" ")[0] ?? "the month"}`;
  if (f.truncated) return `next ${Math.round((f.horizonHours / 24) * 10) / 10} days`;
  return horizon.value === "day" ? "next 24 hours" : "next 7 days";
});

// ---- Display helpers ----
const pct = (fraction) => (fraction === null || fraction === undefined ? "–" : `±${Math.round(fraction * 100)}%`);
const range = (lo, hi, fmt) => `${fmt(lo)} – ${fmt(hi)}`;
const modelLabel = (m) => (m === "regression" ? "Regression" : "Weekly profile");

// How much to trust a daily total, from the backtest
function accuracyBadge(dailyError) {
  if (dailyError === null || dailyError === undefined) return { label: "Untested", variant: "outline" };
  if (dailyError <= 0.15) return { label: "Good", variant: "connected" };
  if (dailyError <= 0.35) return { label: "Fair", variant: "secondary" };
  return { label: "Rough", variant: "outline" };
}

const dayLabel = (date) =>
  new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const maxDayKwh = computed(() => Math.max(1e-9, ...(forecast.value?.days ?? []).map((d) => d.kwh)));
const dateTime = (iso) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const peak = computed(() => {
  if (!ok.value) return null;
  return forecast.value.points.reduce((best, p) => (!best || p.total > best.total ? p : best), null);
});

// ---- Chat assistant and inline summary ----
function chatSummary() {
  const f = forecast.value;
  if (!f) return { page: "Forecast", status: loading.value ? "loading" : "no forecast", error: error.value || undefined };
  if (f.status !== "ok") return { page: "Forecast", status: f.status, message: f.message };
  return {
    page: "Forecast",
    showing: horizonLabel.value,
    inputs: f.inputs.map((i) => i.name),
    pricePerKwh: f.pricePerKwh,
    next24Hours: { kwh: f.outlook.day.kwh, cost: f.outlook.day.cost, likelyCost: [f.outlook.day.costLow, f.outlook.day.costHigh] },
    next7Days: { kwh: f.outlook.week.kwh, cost: f.outlook.week.cost, likelyCost: [f.outlook.week.costLow, f.outlook.week.costHigh] },
    monthEnd: f.monthEnd?.complete
      ? {
          month: f.monthEnd.month,
          soFarCost: f.monthEnd.toDateCost,
          projectedCost: f.monthEnd.projectedCost,
          likelyCost: [f.monthEnd.projectedCostLow, f.monthEnd.projectedCostHigh],
        }
      : f.monthEnd?.message,
    byInput: f.inputs.map((i) => ({
      name: i.name,
      kwh: i.kwh,
      cost: i.cost,
      model: modelLabel(i.method),
      typicalDailyError: pct(i.accuracy.dailyError),
    })),
    byDay: f.days.map((d) => ({ day: dayLabel(d.date), kwh: d.kwh, cost: d.cost, hours: d.hours })),
    busiestHour: peak.value ? { at: dateTime(peak.value.timestamp), watts: Math.round(peak.value.total) } : null,
    overallTypicalDailyError: pct(f.total.accuracy.dailyError),
    testedOnDays: Math.round(f.backtest.hours / 24),
    historyDays: f.history.days,
  };
}
onMounted(() => setChatContext("forecast", chatSummary));
onUnmounted(() => clearChatContext("forecast", chatSummary));

const summary = useAiSummary("forecast", chatSummary);
// A summary describes one horizon and set of inputs; close it when those change
watch([horizon, () => selectedDevices.value.map((d) => d.port).join(",")], () => summary.dismiss());
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-7 pb-12 flex flex-col gap-6 w-full">
    <!-- Header -->
    <header class="flex flex-col gap-4">
      <div class="flex items-center justify-between">
        <Button variant="outline" size="sm" @click="router.push('/')">
          <ArrowLeftIcon data-icon="inline-start" />
          Back to Dashboard
        </Button>
        <span v-if="user" class="text-sm text-muted-foreground">
          Logged in as <strong class="text-foreground">{{ user.username }}</strong>
        </span>
      </div>
      <div class="flex flex-col gap-1 border-b border-border/50 pb-5">
        <h1 class="text-2xl sm:text-3xl font-bold tracking-tight text-foreground m-0">Energy Forecast</h1>
        <p class="text-sm text-muted-foreground m-0">
          Predicted usage and cost, learned from your past readings. Ranges show where the real number will
          likely land (80% of the time).
        </p>
      </div>
    </header>

    <!-- Controls -->
    <Card class="py-4 gap-3">
      <CardContent class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Forecast</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              :model-value="horizon"
              @update:model-value="(v) => v && (horizon = v)"
            >
              <ToggleGroupItem v-for="h in HORIZONS" :key="h.value" :value="h.value">{{ h.label }}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div class="flex items-center gap-2">
            <span class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Chart</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              :model-value="mode"
              @update:model-value="(v) => v && (mode = v)"
            >
              <ToggleGroupItem value="total">Total</ToggleGroupItem>
              <ToggleGroupItem value="devices">By device</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div v-if="loading" class="flex items-center gap-1.5 text-xs text-primary ml-auto">
            <Spinner class="size-3.5" />
            Calculating…
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button
            v-for="device in devices"
            :key="device.key"
            type="button"
            :class="
              cn(
                'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium border transition-all cursor-pointer',
                !deselected.has(device.key)
                  ? 'bg-card text-foreground border-border shadow-xs hover:border-primary/50'
                  : 'bg-muted/40 text-muted-foreground border-transparent opacity-50 line-through hover:opacity-75',
              )
            "
            :aria-pressed="!deselected.has(device.key)"
            @click="toggleDevice(device.key)"
          >
            <span class="size-2.5 rounded-xs" :style="{ backgroundColor: device.color }" />
            {{ device.label }}
          </button>
          <Button
            v-if="!allSelected"
            variant="ghost"
            size="xs"
            class="text-muted-foreground"
            @click="deselected = new Set()"
          >
            Select all
          </Button>
        </div>
      </CardContent>
    </Card>

    <!-- States -->
    <div v-if="loading && !forecast" class="h-64 flex items-center justify-center">
      <Spinner class="size-6 text-primary" />
    </div>
    <p v-else-if="error && !forecast" class="text-sm text-destructive m-0">{{ error }}</p>
    <Empty v-else-if="selectedDevices.length === 0" class="border">
      <EmptyHeader>
        <EmptyTitle>No inputs selected</EmptyTitle>
        <EmptyDescription>Pick at least one input above to forecast.</EmptyDescription>
      </EmptyHeader>
    </Empty>
    <Empty v-else-if="forecast && !ok" class="border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><HistoryIcon /></EmptyMedia>
        <EmptyTitle>Not enough history yet</EmptyTitle>
        <EmptyDescription>
          {{ forecast.message }} Forecasts need at least two days of readings, and get better with a few weeks.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>

    <template v-else-if="ok">
      <div
        v-if="forecast.message || forecast.history.staleHours > 1"
        class="flex items-start gap-2 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground"
      >
        <TriangleAlertIcon class="size-4 shrink-0 mt-0.5" />
        <span>
          <template v-if="forecast.message">{{ forecast.message }} </template>
          <template v-if="forecast.history.staleHours > 1">
            The newest readings are {{ forecast.history.staleHours }} hours old. The model fills in that gap, and
            the month's bill includes an estimate for it<template v-if="forecast.monthEnd?.unrecordedKwh">
            ({{ formatEnergy(forecast.monthEnd.unrecordedKwh) }})</template>.
          </template>
        </span>
      </div>

      <!-- Tiles -->
      <section class="grid grid-cols-1 md:grid-cols-3 gap-4" aria-label="Forecast totals">
        <Card class="gap-2 py-4">
          <CardHeader class="px-4">
            <CardDescription class="flex items-center gap-1.5"><SunIcon class="size-3.5" />Next 24 hours</CardDescription>
            <CardTitle class="text-3xl tabular-nums">{{ formatMoney(forecast.outlook.day.cost) }}</CardTitle>
          </CardHeader>
          <CardContent class="px-4 text-xs text-muted-foreground flex flex-col gap-0.5">
            <span class="text-sm text-foreground">{{ formatEnergy(forecast.outlook.day.kwh) }}</span>
            <span>Likely {{ range(forecast.outlook.day.costLow, forecast.outlook.day.costHigh, formatMoney) }}</span>
          </CardContent>
        </Card>
        <Card class="gap-2 py-4">
          <CardHeader class="px-4">
            <CardDescription class="flex items-center gap-1.5">
              <CalendarRangeIcon class="size-3.5" />Next {{ forecast.outlook.week.hours < 168 ? `${Math.round(forecast.outlook.week.hours / 24)} days` : "7 days" }}
            </CardDescription>
            <CardTitle class="text-3xl tabular-nums">{{ formatMoney(forecast.outlook.week.cost) }}</CardTitle>
          </CardHeader>
          <CardContent class="px-4 text-xs text-muted-foreground flex flex-col gap-0.5">
            <span class="text-sm text-foreground">{{ formatEnergy(forecast.outlook.week.kwh) }}</span>
            <span>Likely {{ range(forecast.outlook.week.costLow, forecast.outlook.week.costHigh, formatMoney) }}</span>
          </CardContent>
        </Card>
        <Card class="gap-2 py-4 border-primary/40">
          <CardHeader class="px-4">
            <CardDescription class="flex items-center gap-1.5">
              <ReceiptIcon class="size-3.5" />{{ forecast.monthEnd.month }} projected bill
            </CardDescription>
            <CardTitle v-if="forecast.monthEnd.complete" class="text-3xl tabular-nums">
              {{ formatMoney(forecast.monthEnd.projectedCost) }}
            </CardTitle>
            <CardTitle v-else class="text-base text-muted-foreground font-normal">{{ forecast.monthEnd.message }}</CardTitle>
          </CardHeader>
          <CardContent v-if="forecast.monthEnd.complete" class="px-4 text-xs text-muted-foreground flex flex-col gap-0.5">
            <span class="text-sm text-foreground">
              {{ formatMoney(forecast.monthEnd.toDateCost) }} so far · {{ forecast.monthEnd.daysRemaining }} days to go
            </span>
            <span>
              Likely {{ range(forecast.monthEnd.projectedCostLow, forecast.monthEnd.projectedCostHigh, formatMoney) }}
              · {{ formatEnergy(forecast.monthEnd.projectedKwh) }}
            </span>
          </CardContent>
        </Card>
      </section>
      <p v-if="!allSelected" class="text-xs text-muted-foreground -mt-3 m-0">
        Totals cover the {{ selectedDevices.length }} selected inputs only.
      </p>

      <!-- Chart -->
      <Card>
        <CardHeader>
          <CardTitle class="flex items-center gap-2"><ChartLineIcon class="size-4 text-muted-foreground" />Usage forecast</CardTitle>
          <CardDescription>
            Hourly average power, {{ horizonLabel }} · {{ formatEnergy(forecast.total.kwh) }} ·
            {{ formatMoney(forecast.total.cost) }}
            <template v-if="peak"> · busiest {{ dateTime(peak.timestamp) }} ({{ formatPower(peak.total) }})</template>
          </CardDescription>
          <CardAction>
            <SummarizeButton :loading="summary.loading.value" @click="summary.generate()" />
          </CardAction>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <ForecastChart :forecast="forecast" :devices="selectedDevices" :mode="mode" class="h-80" />
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span class="flex items-center gap-1.5"><span class="h-0.5 w-5 bg-(--chart-3)" />Actual</span>
            <span class="flex items-center gap-1.5">
              <span class="h-0 w-5 border-t-2 border-dashed border-(--chart-3)" />Forecast
            </span>
            <span v-if="mode === 'total'" class="flex items-center gap-1.5">
              <span class="h-3 w-5 rounded-xs bg-(--chart-3)/20" />Likely range (80%)
            </span>
          </div>
          <SummaryPanel :summary="summary" title="Forecast" />
        </CardContent>
      </Card>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <!-- Per input -->
        <Card class="lg:col-span-2">
          <CardHeader>
            <CardTitle>By device</CardTitle>
            <CardDescription>Projected for the {{ horizonLabel }}, with how accurate each model was in testing</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Device</TableHead>
                  <TableHead class="text-right">Energy</TableHead>
                  <TableHead class="text-right">Cost</TableHead>
                  <TableHead class="text-right hidden xl:table-cell">Likely range</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead class="text-right">Daily error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="input in forecast.inputs" :key="input.key">
                  <TableCell>
                    <span class="flex items-center gap-2">
                      <span class="size-2.5 shrink-0 rounded-xs" :style="{ backgroundColor: selectedDevices.find((d) => d.key === input.key)?.color ?? input.color }" />
                      {{ selectedDevices.find((d) => d.key === input.key)?.label ?? input.name }}
                    </span>
                  </TableCell>
                  <TableCell class="text-right tabular-nums">{{ formatEnergy(input.kwh) }}</TableCell>
                  <TableCell class="text-right tabular-nums">{{ formatMoney(input.cost) }}</TableCell>
                  <TableCell class="text-right tabular-nums text-muted-foreground hidden xl:table-cell">
                    {{ range(input.costLow, input.costHigh, formatMoney) }}
                  </TableCell>
                  <TableCell
                    :title="`Hourly error in testing: weekly profile ${pct(input.accuracy.baselineHourlyError)}, regression ${pct(input.accuracy.regressionHourlyError)}`"
                  >
                    {{ modelLabel(input.method) }}
                  </TableCell>
                  <TableCell class="text-right">
                    <span class="inline-flex items-center gap-2">
                      <span class="tabular-nums">{{ pct(input.accuracy.dailyError) }}</span>
                      <Badge :variant="accuracyBadge(input.accuracy.dailyError).variant">
                        {{ accuracyBadge(input.accuracy.dailyError).label }}
                      </Badge>
                    </span>
                  </TableCell>
                </TableRow>
                <TableRow class="font-medium">
                  <TableCell>Total</TableCell>
                  <TableCell class="text-right tabular-nums">{{ formatEnergy(forecast.total.kwh) }}</TableCell>
                  <TableCell class="text-right tabular-nums">{{ formatMoney(forecast.total.cost) }}</TableCell>
                  <TableCell class="text-right tabular-nums text-muted-foreground hidden xl:table-cell">
                    {{ range(forecast.total.costLow, forecast.total.costHigh, formatMoney) }}
                  </TableCell>
                  <TableCell />
                  <TableCell class="text-right">
                    <span class="inline-flex items-center gap-2">
                      <span class="tabular-nums">{{ pct(forecast.total.accuracy.dailyError) }}</span>
                      <Badge :variant="accuracyBadge(forecast.total.accuracy.dailyError).variant">
                        {{ accuracyBadge(forecast.total.accuracy.dailyError).label }}
                      </Badge>
                    </span>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <!-- By day -->
        <Card>
          <CardHeader>
            <CardTitle>By day</CardTitle>
            <CardDescription>Projected energy and cost per day</CardDescription>
          </CardHeader>
          <CardContent class="flex flex-col gap-2 max-h-96 overflow-y-auto">
            <div v-for="day in forecast.days" :key="day.date" class="flex flex-col gap-1 text-sm">
              <div class="flex items-baseline justify-between gap-2">
                <span class="text-foreground">
                  {{ dayLabel(day.date) }}
                  <span v-if="day.hours < 24" class="text-xs text-muted-foreground">({{ day.hours }} h)</span>
                </span>
                <span class="tabular-nums text-muted-foreground text-xs">
                  {{ formatEnergy(day.kwh) }} · <span class="text-foreground">{{ formatMoney(day.cost) }}</span>
                </span>
              </div>
              <div class="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  class="h-full rounded-full bg-(--chart-3)"
                  :class="day.hours < 24 && 'opacity-50'"
                  :style="{ width: `${(day.kwh / maxDayKwh) * 100}%` }"
                />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <!-- Method -->
      <Card>
        <CardHeader>
          <CardTitle class="flex items-center gap-2"><FlaskConicalIcon class="size-4 text-muted-foreground" />How this forecast works</CardTitle>
        </CardHeader>
        <CardContent class="grid gap-4 md:grid-cols-3 text-sm text-muted-foreground">
          <div class="flex flex-col gap-1">
            <p class="m-0 font-medium text-foreground">Two models per device</p>
            <p class="m-0">
              A <strong class="text-foreground">weekly profile</strong> averages each hour of the week, with recent
              weeks counting more. A <strong class="text-foreground">regression model</strong> learns from the
              hour of day, weekdays vs weekends, and recent usage (the same hour yesterday and last week).
            </p>
          </div>
          <div class="flex flex-col gap-1">
            <p class="m-0 font-medium text-foreground">Tested before it's trusted</p>
            <p class="m-0">
              Each model is trained without the last {{ Math.round(forecast.backtest.hours / 24) }} days
              ({{ dateTime(forecast.backtest.from) }} to {{ dateTime(forecast.backtest.to) }}), then asked to
              predict them. The more accurate one is used, and its misses set the likely ranges.
            </p>
          </div>
          <div class="flex flex-col gap-1">
            <p class="m-0 font-medium text-foreground">What it can't know</p>
            <p class="m-0">
              It learns from {{ forecast.history.days }} days of readings. Devices that switch on at random
              (water heaters, laundry) are hard to predict hour by hour, and weather or schedule changes it hasn't
              seen will push real usage outside the range.
            </p>
          </div>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
