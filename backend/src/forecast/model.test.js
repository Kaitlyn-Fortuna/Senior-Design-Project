// Run with: npm test (from backend/)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backtest,
  dayOfWeek,
  fitProfile,
  fitRegression,
  forecastSeries,
  hourOfDay,
  hourToWall,
  holdoutHours,
  predictRegression,
  quantile,
  solveLinear,
  totalRangeWh,
  wallToHour,
} from "./model.js";

// A household-like series: a daily shape, quieter weekends, a little noise
function synthetic(days, { start = "2026-10-05T00:00:00", noise = 0.05, seed = 1 } = {}) {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const h0 = wallToHour(start);
  const values = [];
  for (let k = 0; k < days * 24; k++) {
    const h = h0 + k;
    const hd = hourOfDay(h);
    const weekend = dayOfWeek(h) === 0 || dayOfWeek(h) === 6;
    const shape = hd >= 8 && hd < 18 ? (weekend ? 300 : 900) : 200;
    values.push(shape * (1 + (rand() - 0.5) * 2 * noise));
  }
  return { start: h0, values };
}

test("wall time and hour index round-trip, with the right calendar", () => {
  const h = wallToHour("2026-12-04T15:00:00");
  assert.equal(hourToWall(h), "2026-12-04T15:00:00");
  assert.equal(hourOfDay(h), 15);
  assert.equal(dayOfWeek(h), 5); // a Friday
  assert.equal(dayOfWeek(wallToHour("2026-12-06T00:00:00")), 0); // Sunday
});

test("solveLinear solves a small system", () => {
  const x = solveLinear([2, 1, 1, 3], [5, 10], 2);
  assert.ok(Math.abs(x[0] - 1) < 1e-9);
  assert.ok(Math.abs(x[1] - 3) < 1e-9);
});

test("profile learns the hour-of-week pattern", () => {
  const series = synthetic(21, { noise: 0 });
  const predict = fitProfile(series);
  const monday10 = wallToHour("2026-10-26T10:00:00");
  const saturday10 = wallToHour("2026-10-31T10:00:00");
  assert.ok(Math.abs(predict(monday10) - 900) < 1e-6);
  assert.ok(Math.abs(predict(saturday10) - 300) < 1e-6);
});

test("profile fills a slot with no data from the hour-of-day average", () => {
  const series = synthetic(3, { noise: 0 }); // Mon-Wed only
  const predict = fitProfile(series);
  const saturday3 = wallToHour("2026-10-10T03:00:00");
  assert.ok(Math.abs(predict(saturday3) - 200) < 1e-6);
});

test("regression needs enough history", () => {
  assert.equal(fitRegression(synthetic(5)), null);
  assert.notEqual(fitRegression(synthetic(28)), null);
});

test("regression forecasts a regular pattern closely", () => {
  const series = synthetic(28);
  const model = fitRegression(series);
  const from = series.start + series.values.length;
  const truth = synthetic(35).values.slice(series.values.length);
  const predicted = predictRegression(model, series, from, from + 168);
  const wape = predicted.reduce((s, p, k) => s + Math.abs(p - truth[k]), 0) / truth.reduce((s, v) => s + v, 0);
  assert.ok(wape < 0.08, `regression error ${wape}`);
});

test("forecasting from a later hour bridges a gap after the data", () => {
  const series = synthetic(28, { noise: 0 });
  const from = series.start + series.values.length + 30; // readings stopped 30 h ago
  const predicted = forecastSeries(series, "regression", from, from + 24);
  assert.equal(predicted.length, 24);
  assert.ok(predicted.every((y) => y >= 0 && Number.isFinite(y)));
});

test("missing hours don't break fitting or the backtest", () => {
  const series = synthetic(28);
  for (let k = 100; k < 160; k++) series.values[k] = null;
  const result = backtest(series);
  assert.ok(["profile", "regression"].includes(result.method));
  assert.ok(result.chosen.wape < 0.2);
});

test("backtest holds out between one day and one week", () => {
  assert.equal(holdoutHours(48), 24);
  assert.equal(holdoutHours(24 * 20), 24 * 5);
  assert.equal(holdoutHours(24 * 60), 168);
});

test("backtest picks the model with the smaller error and reports both", () => {
  const result = backtest(synthetic(28));
  const { profile, regression } = result.results;
  assert.ok(profile && regression);
  const best = regression.wape < profile.wape ? "regression" : "profile";
  assert.equal(result.method, best);
});

test("energy ranges widen with the horizon, faster past the tested span", () => {
  const day = totalRangeWh(10000, 1000, 24);
  const week = totalRangeWh(70000, 1000, 168);
  const month = totalRangeWh(300000, 1000, 720);
  const width = (r) => r.high - r.low;
  assert.ok(width(week) > width(day));
  assert.ok(Math.abs(width(week) / width(day) - Math.sqrt(7)) < 1e-9);
  assert.ok(width(month) / width(week) > Math.sqrt(720 / 168)); // grows faster than sqrt past a week
  assert.equal(totalRangeWh(100, 1000, 24).low, 0); // never negative
});

test("quantile interpolates", () => {
  assert.equal(quantile([0, 10], 0.5), 5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.1), 1.4);
});
