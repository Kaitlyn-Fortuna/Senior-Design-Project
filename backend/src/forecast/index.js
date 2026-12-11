// Energy forecast: loads hourly history, runs the models in model.js for each
// input, and returns forecasts with ranges, totals, cost and a month-end
// projection. Used by the power:forecast socket event and the chat assistant.
//
// Memory: only hourly totals are loaded (at most 8 weeks x 24 h x 6 inputs,
// about 8k numbers). Postgres does the heavy lifting over the raw readings.

import { loadDeviceConfig, CURRENT_KEYS } from "../deviceConfig.js";
import {
  energySettings,
  queryEnergy,
  queryDataHours,
  queryHourlyEnergy,
  queryWallClock,
} from "../database/powerQueries.js";
import {
  HOURS_PER_DAY,
  backtest,
  dailySigmaWh,
  errorStats,
  forecastSeries,
  hourToWall,
  hourlyBand,
  totalRangeWh,
  wallToHour,
} from "./model.js";

const PORTS = [0, 1, 2, 3, 4, 5];

// History used for training
const HISTORY_DAYS = 56;
// Below this many recorded hours there is no forecast at all
const MIN_HISTORY_HOURS = 2 * HOURS_PER_DAY;
// Readings older than this are too stale to forecast "from now"
const MAX_STALE_HOURS = 7 * HOURS_PER_DAY;
// Never forecast further ahead than this
const MAX_HORIZON_HOURS = 31 * HOURS_PER_DAY;
// An hour counts only if at least this much of it was recorded
const MIN_COVERAGE_SECONDS = 1800;
const RECENT_HOURS_DEFAULT = 72;
// The forecast works on whole hours, so it can trust a much longer gap between
// rows than the live pages do (their cap follows the insert interval, which
// can be 1 s). This lets sparse history, such as seed data 60 s apart, count
// in full while the meter keeps saving fast. A gap longer than this still
// counts as "not recording".
const FORECAST_GAP_CAP_SECONDS = 120;

export const HORIZONS = { day: 24, week: 168 }; // plus "month": until the end of the month

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map();

// Hours as days with one decimal: 110 -> 4.6
const days1 = (hours) => Math.round((hours / 24) * 10) / 10;

const round = (v, digits = 2) => (v === null || v === undefined ? v : Number(v.toFixed(digits)));

// Wall time -> real instant, assuming the server and database share a time zone
// (the same assumption the rest of the app makes about the timestamp column)
const wallToIso = (wall) => new Date(wall).toISOString();

function inputInfo(cfg, port) {
  const key = CURRENT_KEYS[port];
  const input = cfg.inputs[key];
  return {
    port,
    key,
    name: input.name || `Current Clamp ${port}`, // same default as the frontend
    color: input.color,
    enabled: input.enabled,
  };
}

/**
 * Turns a list of inputs into port numbers. Accepts 0-5, "c0"-"c5", or input
 * names (case-insensitive), so the chat assistant can say "fridge".
 * Returns { ports, unknown }.
 */
export function resolvePorts(cfg, wanted) {
  const all = PORTS.map((p) => inputInfo(cfg, p));
  if (!Array.isArray(wanted) || wanted.length === 0) {
    return { ports: all.filter((i) => i.enabled).map((i) => i.port), unknown: [] };
  }
  const ports = new Set();
  const unknown = [];
  for (const w of wanted) {
    const text = String(w).trim().toLowerCase();
    const match = all.find(
      (i) => String(i.port) === text || i.key === text || i.name.toLowerCase() === text,
    ) ?? all.find((i) => text.length >= 3 && i.name.toLowerCase().includes(text));
    if (match) ports.add(match.port);
    else unknown.push(String(w));
  }
  return { ports: [...ports].sort(), unknown };
}

// Hours from `nowHour` to midnight at the start of next month
function hoursToMonthEnd(nowHour) {
  const d = new Date(nowHour * 3600000);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 3600000;
  return next - nowHour;
}

function monthStartHour(nowHour) {
  const d = new Date(nowHour * 3600000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 3600000;
}

const monthLabel = (nowHour) =>
  new Date(nowHour * 3600000).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Builds the forecast.
 * @param {object} params
 * @param {"day"|"week"|"month"} [params.horizon] how far ahead (default "week")
 * @param {Array<number|string>} [params.ports] inputs to include (default: enabled ones)
 * @param {number} [params.recentHours] actual history to return for charts (default 72)
 */
export async function getForecast(params = {}) {
  const cfg = loadDeviceConfig();
  const live = energySettings(cfg);
  const settings = { ...live, gapCapSeconds: Math.max(live.gapCapSeconds, FORECAST_GAP_CAP_SECONDS) };
  const price = settings.defaultPrice;
  const { ports, unknown } = resolvePorts(cfg, params.ports);
  const horizon = ["day", "week", "month"].includes(params.horizon) ? params.horizon : "week";
  const recentHours = Math.min(Math.max(Number(params.recentHours ?? RECENT_HOURS_DEFAULT) || 0, 0), 336);

  const nowWall = await queryWallClock();
  const nowHour = wallToHour(nowWall); // the current (partial) hour; forecasts start here

  const base = {
    generatedAt: new Date().toISOString(),
    horizon,
    pricePerKwh: price,
    inputs: ports.map((p) => inputInfo(cfg, p)),
    unknownInputs: unknown,
  };
  if (ports.length === 0) {
    return { ...base, status: "no_inputs", message: "No inputs selected (or none are enabled)." };
  }

  // New data (a new hour of readings, or a re-seeded table) gives a new key
  const dataHours = await queryDataHours();
  const key = JSON.stringify({ horizon, ports, recentHours, nowHour, price, dataHours, names: base.inputs.map((i) => i.name) });
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const value = await buildForecast({ cfg, settings, price, ports, horizon, recentHours, nowHour, base });
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 20) cache.delete(cache.keys().next().value);
  return value;
}

async function buildForecast({ settings, price, ports, horizon, recentHours, nowHour, base }) {
  // Complete hours only: the current hour is still being recorded
  const rows = await queryHourlyEnergy(
    {
      startDate: new Date(hourToWall(nowHour - HISTORY_DAYS * 24)),
      endDate: new Date(hourToWall(nowHour)),
    },
    settings,
  );
  const hourly = rows
    .map((r) => ({ h: wallToHour(r.hour), seconds: r.seconds, energyWh: r.energyWh }))
    .filter((r) => r.h < nowHour && r.seconds >= MIN_COVERAGE_SECONDS);
  // Newest hour with any reading at all (even a partly recorded one)
  const lastRecordedHour = rows.reduce((m, r) => Math.max(m, Math.min(wallToHour(r.hour), nowHour - 1)), -Infinity);

  if (hourly.length < MIN_HISTORY_HOURS) {
    return {
      ...base,
      status: "insufficient_data",
      message: `Not enough history to forecast yet: ${hourly.length} recorded hours in the last ${HISTORY_DAYS} days, at least ${MIN_HISTORY_HOURS} needed.`,
      history: { recordedHours: hourly.length },
    };
  }

  const start = hourly[0].h;
  const last = hourly.at(-1).h;
  const staleHours = nowHour - last - 1;
  if (staleHours > MAX_STALE_HOURS) {
    return {
      ...base,
      status: "insufficient_data",
      message: `The newest readings are ${Math.round(staleHours / 24)} days old, too old to forecast from.`,
      history: { recordedHours: hourly.length, lastHour: wallToIso(hourToWall(last)) },
    };
  }

  // Average watts per hour per port, on a gap-aware grid
  const length = last - start + 1;
  const seriesByPort = PORTS.map(() => ({ start, values: new Array(length).fill(null) }));
  for (const r of hourly) {
    PORTS.forEach((p) => {
      seriesByPort[p].values[r.h - start] = (r.energyWh[p] * 3600) / r.seconds;
    });
  }

  // How far ahead: limited by how much history there is
  const historyHours = length;
  const maxHours = Math.min(MAX_HORIZON_HOURS, historyHours);
  const monthHours = hoursToMonthEnd(nowHour);
  const requested = horizon === "month" ? monthHours : HORIZONS[horizon];
  const horizonHours = Math.min(requested, maxHours);
  // Always run far enough for the 24-hour, 7-day and month-end summaries
  const runHours = Math.min(Math.max(requested, monthHours, HORIZONS.week), maxHours);

  // Backtest and forecast each input
  const perPort = new Map();
  for (const p of ports) {
    const series = seriesByPort[p];
    const test = backtest(series);
    const predicted = forecastSeries(series, test.method, nowHour, nowHour + runHours);
    perPort.set(p, { test, predicted, band: hourlyBand(test.chosen), sigmaDay: dailySigmaWh(test.chosen) });
  }

  // The household total, tested the same way (sum of each input's backtest)
  const first = perPort.get(ports[0]).test;
  const totalActual = first.actual.map((_, k) =>
    ports.every((p) => perPort.get(p).test.actual[k] !== null)
      ? ports.reduce((s, p) => s + perPort.get(p).test.actual[k], 0)
      : null,
  );
  const totalPredicted = first.actual.map((_, k) =>
    ports.reduce((s, p) => s + perPort.get(p).test.chosen.predicted[k], 0),
  );
  const totalStats = errorStats(totalActual, totalPredicted);
  const totalBand = hourlyBand(totalStats);
  const totalSigmaDay = dailySigmaWh(totalStats);

  // Hourly points over the requested horizon
  const points = [];
  for (let k = 0; k < horizonHours; k++) {
    const ports6 = PORTS.map(() => null);
    const low6 = PORTS.map(() => null);
    const high6 = PORTS.map(() => null);
    let total = 0;
    for (const p of ports) {
      const { predicted, band } = perPort.get(p);
      const y = predicted[k];
      ports6[p] = round(y, 1);
      low6[p] = round(Math.max(0, y + band.low), 1);
      high6[p] = round(Math.max(0, y + band.high), 1);
      total += y;
    }
    points.push({
      timestamp: wallToIso(hourToWall(nowHour + k)),
      ports: ports6,
      low: low6,
      high: high6,
      total: round(total, 1),
      totalLow: round(Math.max(0, total + totalBand.low), 1),
      totalHigh: round(Math.max(0, total + totalBand.high), 1),
    });
  }

  // Energy totals (W over one hour = Wh)
  const sumWh = (arr, n) => arr.slice(0, n).reduce((s, y) => s + y, 0);
  const totals = (whFor, sigma, hours) => {
    const wh = whFor(hours);
    const range = totalRangeWh(wh, sigma, hours, first.holdout);
    return {
      kwh: round(wh / 1000, 2),
      kwhLow: round(range.low / 1000, 2),
      kwhHigh: round(range.high / 1000, 2),
      cost: round((wh / 1000) * price, 2),
      costLow: round((range.low / 1000) * price, 2),
      costHigh: round((range.high / 1000) * price, 2),
    };
  };
  const accuracy = (stats) => ({
    hourlyError: round(stats.wape, 3), // typical miss on one hour, as a fraction of usage
    dailyError:
      stats.dailyActualWh.length >= 2
        ? round(dailySigmaWh(stats) / (stats.dailyActualWh.reduce((a, b) => a + b, 0) / stats.dailyActualWh.length), 3)
        : null, // typical miss on a day's total, as a fraction
  });

  const inputs = base.inputs.map((info) => {
    const { test, predicted, sigmaDay } = perPort.get(info.port);
    return {
      ...info,
      method: test.method,
      accuracy: {
        ...accuracy(test.chosen),
        baselineHourlyError: round(test.results.profile.wape, 3),
        regressionHourlyError: round(test.results.regression?.wape ?? null, 3),
      },
      ...totals((n) => sumWh(predicted, n), sigmaDay, horizonHours),
    };
  });

  const totalWhFor = (n) => ports.reduce((s, p) => s + sumWh(perPort.get(p).predicted, n), 0);
  const total = {
    ...totals(totalWhFor, totalSigmaDay, horizonHours),
    accuracy: accuracy(totalStats),
  };

  // Household totals for the next 24 hours and 7 days, whatever the horizon
  const outlook = Object.fromEntries(
    Object.entries(HORIZONS).map(([name, hours]) => {
      const covered = Math.min(hours, runHours);
      return [name, { hours: covered, ...totals(totalWhFor, totalSigmaDay, covered) }];
    }),
  );

  // Day-by-day totals over the horizon (local calendar days)
  const days = [];
  for (let k = 0; k < horizonHours; k++) {
    const date = hourToWall(nowHour + k).slice(0, 10);
    const wh = ports.reduce((s, p) => s + perPort.get(p).predicted[k], 0);
    if (days.at(-1)?.date !== date) days.push({ date, hours: 0, wh: 0 });
    days.at(-1).hours++;
    days.at(-1).wh += wh;
  }

  // Month-end projection: actual so far this month + forecast for the rest
  let monthEnd = null;
  if (monthHours <= runHours) {
    const energy = await queryEnergy(
      { startDate: new Date(hourToWall(monthStartHour(nowHour))), endDate: new Date(hourToWall(nowHour)) },
      settings,
    );
    const toDateWh = ports.reduce((s, p) => s + energy.energyWh[p], 0);
    const toDateCost = ports.reduce((s, p) => s + energy.cost[p], 0);

    // Hours this month after the newest reading but before now (meter off, or
    // demo data that has aged) have no readings: estimate them with the model
    // so the bill isn't missing them
    const gapFrom = Math.max(lastRecordedHour + 1, monthStartHour(nowHour));
    const gapHours = Math.max(0, nowHour - gapFrom);
    const gapWh = gapHours
      ? ports.reduce(
          (s, p) => s + forecastSeries(seriesByPort[p], perPort.get(p).test.method, gapFrom, nowHour).reduce((a, b) => a + b, 0),
          0,
        )
      : 0;

    const restWh = totalWhFor(monthHours) + gapWh;
    const range = totalRangeWh(restWh, totalSigmaDay, monthHours + gapHours, first.holdout);
    monthEnd = {
      month: monthLabel(nowHour),
      complete: true,
      daysRemaining: round(monthHours / 24, 1),
      toDateKwh: round(toDateWh / 1000, 2),
      toDateCost: round(toDateCost, 2),
      unrecordedHours: gapHours, // hours so far this month with no readings, estimated
      unrecordedKwh: round(gapWh / 1000, 2),
      remainingKwh: round(totalWhFor(monthHours) / 1000, 2),
      projectedKwh: round((toDateWh + restWh) / 1000, 2),
      projectedKwhLow: round((toDateWh + range.low) / 1000, 2),
      projectedKwhHigh: round((toDateWh + range.high) / 1000, 2),
      projectedCost: round(toDateCost + (restWh / 1000) * price, 2),
      projectedCostLow: round(toDateCost + (range.low / 1000) * price, 2),
      projectedCostHigh: round(toDateCost + (range.high / 1000) * price, 2),
    };
  } else {
    monthEnd = {
      month: monthLabel(nowHour),
      complete: false,
      message: `Needs ${days1(monthHours)} days of history to project to the end of the month (have ${days1(historyHours)}).`,
    };
  }

  // Recent actual usage, for charts
  const recent = [];
  for (let h = Math.max(start, nowHour - recentHours); h < nowHour; h++) {
    const k = h - start;
    const inRange = k < length;
    const ports6 = PORTS.map((p) => {
      const y = inRange ? seriesByPort[p].values[k] : null;
      return ports.includes(p) && y !== null ? round(y, 1) : null;
    });
    const recorded = ports.every((p) => ports6[p] !== null);
    recent.push({
      timestamp: wallToIso(hourToWall(h)),
      ports: ports6,
      total: recorded ? round(ports.reduce((s, p) => s + ports6[p], 0), 1) : null,
    });
  }

  const truncated = horizonHours < requested;
  return {
    ...base,
    status: "ok",
    message: truncated
      ? `Only ${days1(historyHours)} days of history, so the forecast covers ${days1(horizonHours)} days instead of the full ${horizon}.`
      : null,
    startsAt: wallToIso(hourToWall(nowHour)),
    endsAt: wallToIso(hourToWall(nowHour + horizonHours)),
    horizonHours,
    truncated,
    history: {
      firstHour: wallToIso(hourToWall(start)),
      lastHour: wallToIso(hourToWall(last)),
      recordedHours: hourly.length,
      days: round(historyHours / 24, 1),
      staleHours: Math.max(0, staleHours),
    },
    backtest: {
      hours: first.holdout,
      from: wallToIso(hourToWall(first.from)),
      to: wallToIso(hourToWall(first.from + first.holdout)),
    },
    inputs,
    total,
    outlook,
    days: days.map((d) => ({
      date: d.date,
      hours: d.hours,
      kwh: round(d.wh / 1000, 2),
      cost: round((d.wh / 1000) * price, 2),
    })),
    monthEnd,
    points,
    recent,
  };
}
