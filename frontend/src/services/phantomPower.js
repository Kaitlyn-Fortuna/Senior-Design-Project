import { computed, toValue } from "vue";

export const PHANTOM_DEFAULTS = {
  noiseFloorW: 1, // readings under this are sensor noise, not standby
  percentile: 0.1, // low percentile treated as a device's baseline
  minPoints: 3, // readings needed before the result is trusted
  ratePerKwh: 0.15, // fallback price when the range has no cost data
};

function lowPercentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * Pure detection. Phantom power is the load that never switches off:
 * a device whose low-percentile power stays above the noise floor.
 *
 * points:  [{ ports: {port: W}, energyWh: {port: Wh}, cost: {port: $} }]
 * devices: [{ key, port, label, color }]
 */
export function detectPhantomPower(points, devices, opts = {}) {
  const o = { ...PHANTOM_DEFAULTS, ...opts };

  if (!devices.length || points.length < o.minPoints) {
    return { status: "nodata", phantomW: 0, share: 0, devices: [] };
  }

  const perDevice = devices.map((d) => {
    const readings = points
      .map((p) => p.ports?.[d.port])
      .filter((v) => typeof v === "number" && Number.isFinite(v));
    const base = lowPercentile(readings, o.percentile);
    const avgW = readings.length
      ? readings.reduce((s, v) => s + v, 0) / readings.length
      : 0;
    return { ...d, avgW, baselineW: base >= o.noiseFloorW ? base : 0 };
  });

  const phantomW = perDevice.reduce((s, d) => s + d.baselineW, 0);
  const avgW = perDevice.reduce((s, d) => s + d.avgW, 0);

  // Effective price from the data, so it matches the Cost of Power card
  let wh = 0;
  let cost = 0;
  for (const p of points) {
    for (const d of devices) {
      wh += p.energyWh?.[d.port] ?? 0;
      cost += p.cost?.[d.port] ?? 0;
    }
  }
  const rate = wh > 0 && cost > 0 ? cost / (wh / 1000) : o.ratePerKwh;

  const hours = (points.length * (opts.bucketSeconds ?? 60)) / 3600;
  const rangeKWh = (phantomW * hours) / 1000;
  const yearKWh = (phantomW * 24 * 365) / 1000;

  return {
    status: phantomW > 0 ? "detected" : "none",
    phantomW,
    share: avgW > 0 ? phantomW / avgW : 0,
    rangeKWh,
    rangeCost: rangeKWh * rate,
    yearKWh,
    yearCost: yearKWh * rate,
    devices: perDevice
      .filter((d) => d.baselineW > 0)
      .sort((a, b) => b.baselineW - a.baselineW),
  };
}

/** Reactive wrapper: accepts refs, getters or plain values. */
export function usePhantomPower(points, devices, options = {}) {
  return computed(() =>
    detectPhantomPower(toValue(points) ?? [], toValue(devices) ?? [], {
      ...toValue(options),
    }),
  );
}

const STATUS_NOTES = {
  loading: "still loading",
  nodata: "not checked: not enough readings yet, or no devices selected",
  none: "none detected: every device dropped to idle for part of this period",
};

/**
 * Compact version of a result for the chat assistant.
 * status: the status shown on the card, which can also be "loading".
 */
export function describePhantomPower(result, status = result.status) {
  if (status !== "detected") return { status: STATUS_NOTES[status] ?? status };
  const round = (n, d) => +Number(n || 0).toFixed(d);
  const rate = result.yearCost / result.yearKWh;
  return {
    status: "detected",
    alwaysOnW: round(result.phantomW, 1),
    percentOfAverageUsage: Math.round(result.share * 100),
    thisPeriod: { kWh: round(result.rangeKWh, 4), cost: round(result.rangeCost, 4) },
    perYearAtThisRate: { kWh: round(result.yearKWh, 1), cost: round(result.yearCost, 2) },
    pricePerKwh: round(rate, 4),
    byDevice: result.devices.map((d) => ({
      name: d.label,
      alwaysOnW: round(d.baselineW, 1),
      averageW: round(d.avgW, 1),
      costPerYear: round(((d.baselineW * 24 * 365) / 1000) * rate, 2),
    })),
  };
}
