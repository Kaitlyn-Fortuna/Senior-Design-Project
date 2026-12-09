// Forecasting models for hourly power. Pure functions, no database access.
//
// Time is an hour index: whole hours since 1970-01-01 00:00 in local *wall*
// time (the timestamp column has no time zone). Treating wall time as if it
// were UTC gives a grid with no daylight-saving jumps, and hour of day and day
// of week come straight from the index.
//
// A series is { start, values }: values[k] is the average power (W) during
// hour start + k, or null when that hour wasn't recorded well enough.
//
// Two models:
//   profile     average for the same hour of the week, recent weeks weighted
//               more (half-life two weeks). The baseline.
//   regression  ridge regression on hour of day, weekday/weekend profile, day
//               of week, and recent usage (same hour yesterday and last week,
//               average of the last 24 hours). Predicts one hour at a time,
//               feeding its own predictions back in for later hours.
// Each is tested on the most recent days it wasn't trained on (backtest), and
// the one with the smaller error is used.

export const HOURS_PER_DAY = 24;
export const HOURS_PER_WEEK = 168;

// Regression needs this much training history (it uses last week's value)
export const MIN_REGRESSION_HOURS = 10 * HOURS_PER_DAY;
const RIDGE_LAMBDA = 2;
const PROFILE_HALF_LIFE_HOURS = 14 * HOURS_PER_DAY;
// z for a two-sided 80% interval
const Z80 = 1.2816;

export const hourOfDay = (h) => ((h % 24) + 24) % 24;
// 1970-01-01 was a Thursday (4); 0 = Sunday
export const dayOfWeek = (h) => (((Math.floor(h / 24) + 4) % 7) + 7) % 7;
export const isWeekend = (h) => {
  const d = dayOfWeek(h);
  return d === 0 || d === 6;
};

/** 'YYYY-MM-DDTHH:..' wall time -> hour index */
export function wallToHour(wall) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2})/.exec(wall);
  if (!m) throw new Error(`Bad wall time: ${wall}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]) / 3600000;
}

/** hour index -> 'YYYY-MM-DDTHH:00:00' wall time */
export function hourToWall(h) {
  return new Date(h * 3600000).toISOString().slice(0, 13) + ":00:00";
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// ---------------------------------------------------------------------------
// Profile (baseline)
// ---------------------------------------------------------------------------

/**
 * Fits the hour-of-week profile on a series.
 * Returns predict(h) for any hour index. Slots with no data fall back to the
 * hour-of-day average, then the overall average.
 */
export function fitProfile(series, halfLife = PROFILE_HALF_LIFE_HOURS) {
  const week = new Float64Array(HOURS_PER_WEEK * 2); // [sum, weight] pairs
  const day = new Float64Array(HOURS_PER_DAY * 2);
  let sum = 0;
  let weight = 0;
  const last = series.start + series.values.length - 1;
  series.values.forEach((y, k) => {
    if (!isNum(y)) return;
    const h = series.start + k;
    const w = 0.5 ** ((last - h) / halfLife);
    const slot = dayOfWeek(h) * 24 + hourOfDay(h);
    week[slot * 2] += w * y;
    week[slot * 2 + 1] += w;
    day[hourOfDay(h) * 2] += w * y;
    day[hourOfDay(h) * 2 + 1] += w;
    sum += w * y;
    weight += w;
  });
  const overall = weight > 0 ? sum / weight : 0;
  return (h) => {
    const slot = dayOfWeek(h) * 24 + hourOfDay(h);
    if (week[slot * 2 + 1] > 0) return week[slot * 2] / week[slot * 2 + 1];
    const hd = hourOfDay(h);
    if (day[hd * 2 + 1] > 0) return day[hd * 2] / day[hd * 2 + 1];
    return overall;
  };
}

// ---------------------------------------------------------------------------
// Ridge regression
// ---------------------------------------------------------------------------

// Feature layout
const F_HOUR = 1; // 23 columns: hour of day 1..23 (hour 0 is the intercept)
const F_WEEKEND_HOUR = 24; // 24 columns: weekend x hour of day
const F_DOW = 48; // 6 columns: day of week 1..6 (Sunday is the intercept)
const F_LAG24 = 54;
const F_LAG168 = 55;
const F_MEAN24 = 56;
export const FEATURE_COUNT = 57;

/**
 * Features for hour h. value(h) gives the power for any earlier hour
 * (actual, predicted, or a profile fill-in for gaps).
 */
function features(h, value, scale) {
  const x = new Float64Array(FEATURE_COUNT);
  x[0] = 1;
  const hd = hourOfDay(h);
  if (hd > 0) x[F_HOUR + hd - 1] = 1;
  if (isWeekend(h)) x[F_WEEKEND_HOUR + hd] = 1;
  const dw = dayOfWeek(h);
  if (dw > 0) x[F_DOW + dw - 1] = 1;
  x[F_LAG24] = value(h - 24) / scale;
  x[F_LAG168] = value(h - 168) / scale;
  let mean = 0;
  for (let k = 1; k <= 24; k++) mean += value(h - k);
  x[F_MEAN24] = mean / 24 / scale;
  return x;
}

/** Solves A x = b (A is n x n, row-major Float64Array) by Gaussian elimination. */
export function solveLinear(A, b, n) {
  const M = Float64Array.from(A);
  const v = Float64Array.from(b);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[pivot * n + c])) pivot = r;
    if (Math.abs(M[pivot * n + c]) < 1e-12) continue; // singular column; ridge normally prevents this
    if (pivot !== c) {
      for (let k = 0; k < n; k++) [M[c * n + k], M[pivot * n + k]] = [M[pivot * n + k], M[c * n + k]];
      [v[c], v[pivot]] = [v[pivot], v[c]];
    }
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / M[c * n + c];
      if (f === 0) continue;
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
      v[r] -= f * v[c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    if (Math.abs(M[r * n + r]) < 1e-12) continue;
    let s = v[r];
    for (let k = r + 1; k < n; k++) s -= M[r * n + k] * x[k];
    x[r] = s / M[r * n + r];
  }
  return x;
}

// value(h) over a series, filling gaps (and hours before it) from the profile
function valueLookup(series, profile, extra) {
  return (h) => {
    if (extra && extra.has(h)) return extra.get(h);
    const k = h - series.start;
    const y = k >= 0 && k < series.values.length ? series.values[k] : null;
    return isNum(y) ? y : profile(h);
  };
}

/**
 * Fits the ridge regression on a series. Returns null when there isn't
 * enough history. Rows start a week in, so every lag is a real reading or
 * a gap fill-in rather than a guess about time before the data starts.
 */
export function fitRegression(series, profile = fitProfile(series), lambda = RIDGE_LAMBDA) {
  const n = series.values.length;
  if (n < MIN_REGRESSION_HOURS) return null;
  const observed = series.values.filter(isNum);
  if (observed.length < MIN_REGRESSION_HOURS * 0.6) return null;

  // Lag features are divided by the typical level so one lambda suits every device
  const scale = Math.max(observed.reduce((a, b) => a + b, 0) / observed.length, 1);
  const value = valueLookup(series, profile);
  const P = FEATURE_COUNT;
  const XtX = new Float64Array(P * P);
  const Xty = new Float64Array(P);
  let rows = 0;
  for (let k = HOURS_PER_WEEK; k < n; k++) {
    const y = series.values[k];
    if (!isNum(y)) continue;
    const x = features(series.start + k, value, scale);
    for (let i = 0; i < P; i++) {
      if (x[i] === 0) continue;
      Xty[i] += x[i] * (y / scale);
      for (let j = 0; j < P; j++) XtX[i * P + j] += x[i] * x[j];
    }
    rows++;
  }
  if (rows < 3 * HOURS_PER_DAY) return null;
  for (let i = 1; i < P; i++) XtX[i * P + i] += lambda; // don't shrink the intercept
  const beta = solveLinear(XtX, Xty, P);
  return { beta, scale, profile };
}

/**
 * Predicts hours [from, to) with a fitted regression, one hour at a time.
 * Hours between the end of the series and `from` are predicted too (so
 * forecasting from "now" works when the latest readings are a while old).
 */
export function predictRegression(model, series, from, to) {
  const { beta, scale, profile } = model;
  const predicted = new Map();
  const value = valueLookup(series, profile, predicted);
  const out = [];
  const begin = Math.min(from, series.start + series.values.length);
  for (let h = begin; h < to; h++) {
    const x = features(h, value, scale);
    let y = 0;
    for (let i = 0; i < FEATURE_COUNT; i++) y += x[i] * beta[i];
    y = Math.max(0, y * scale);
    predicted.set(h, y);
    if (h >= from) out.push(y);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fitting, backtest and intervals
// ---------------------------------------------------------------------------

function fitMethod(method, series) {
  const profile = fitProfile(series);
  if (method === "regression") {
    const model = fitRegression(series, profile);
    if (model) return (from, to) => predictRegression(model, series, from, to);
    return null;
  }
  return (from, to) => {
    const out = [];
    for (let h = from; h < to; h++) out.push(profile(h));
    return out;
  };
}

const slice = (series, endK) => ({ start: series.start, values: series.values.slice(0, endK) });

/** How many recent hours to hold out for testing, given the history length. */
export function holdoutHours(length) {
  return Math.max(HOURS_PER_DAY, Math.min(HOURS_PER_WEEK, Math.floor(length / 4 / 24) * 24));
}

export function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Error measures for predictions against actuals (nulls skipped).
 * wape: total absolute error / total actual (0.2 = typically 20% off per hour).
 */
export function errorStats(actual, predicted) {
  let absErr = 0;
  let absActual = 0;
  let n = 0;
  const residuals = [];
  actual.forEach((a, k) => {
    if (!isNum(a) || !isNum(predicted[k])) return;
    const e = a - predicted[k];
    residuals.push(e);
    absErr += Math.abs(e);
    absActual += Math.abs(a);
    n++;
  });
  // Daily totals: whole 24-hour blocks counted from the end of the holdout
  const dailyErrorsWh = [];
  const dailyActualWh = [];
  for (let end = actual.length; end - 24 >= 0; end -= 24) {
    let a = 0;
    let p = 0;
    let ok = true;
    for (let k = end - 24; k < end; k++) {
      if (!isNum(actual[k])) { ok = false; break; }
      a += actual[k];
      p += predicted[k];
    }
    if (ok) {
      dailyErrorsWh.push(a - p);
      dailyActualWh.push(a);
    }
  }
  return {
    n,
    mae: n ? absErr / n : null,
    wape: absActual > 0 ? absErr / absActual : null,
    residuals,
    dailyErrorsWh,
    dailyActualWh,
  };
}

/**
 * Tests both models on the most recent `holdout` hours of the series (fitting
 * on everything before), picks the better one, and returns its predictions on
 * the holdout as well as its error measures.
 */
export function backtest(series, holdout = holdoutHours(series.values.length)) {
  const trainEnd = series.values.length - holdout;
  const train = slice(series, trainEnd);
  const actual = series.values.slice(trainEnd);
  const from = series.start + trainEnd;
  const results = {};
  for (const method of ["profile", "regression"]) {
    const predict = fitMethod(method, train);
    if (!predict) continue;
    const predicted = predict(from, from + holdout);
    results[method] = { predicted, ...errorStats(actual, predicted) };
  }
  const base = results.profile;
  const reg = results.regression;
  const method = reg && reg.wape !== null && base.wape !== null && reg.wape < base.wape ? "regression" : "profile";
  return { method, holdout, from, actual, results, chosen: results[method] };
}

/** Prediction interval (80%) around hourly predictions, from backtest residuals. */
export function hourlyBand(chosen) {
  const sorted = [...chosen.residuals].sort((a, b) => a - b);
  return { low: quantile(sorted, 0.1), high: quantile(sorted, 0.9) };
}

/**
 * Typical error of a daily energy total (Wh, one standard deviation) from the
 * backtest. Falls back to treating hours as independent when the holdout has
 * fewer than two whole days.
 */
export function dailySigmaWh(chosen) {
  const d = chosen.dailyErrorsWh;
  if (d.length >= 2) return Math.sqrt(d.reduce((s, e) => s + e * e, 0) / d.length);
  const r = chosen.residuals;
  const hourly = r.length ? Math.sqrt(r.reduce((s, e) => s + e * e, 0) / r.length) : 0;
  return hourly * Math.sqrt(24);
}

/**
 * 80% range for an energy total over `hours`, given the daily error.
 * Within the backtested span, daily misses are treated as independent (the
 * range grows with the square root of the days). Past it the model is
 * untested and misses tend to run the same way (a cold week), so the range
 * grows in proportion to the days instead.
 */
export function totalRangeWh(totalWh, sigmaDayWh, hours, testedHours = HOURS_PER_WEEK) {
  const days = hours / 24;
  const tested = Math.max(testedHours / 24, 1);
  const spread = days <= tested ? Math.sqrt(days) : Math.sqrt(tested) * (days / tested);
  const half = Z80 * sigmaDayWh * spread;
  return { low: Math.max(0, totalWh - half), high: totalWh + half };
}

/**
 * Fits the chosen method on the whole series and predicts [from, to).
 */
export function forecastSeries(series, method, from, to) {
  const predict = fitMethod(method, series) ?? fitMethod("profile", series);
  return predict(from, to);
}
