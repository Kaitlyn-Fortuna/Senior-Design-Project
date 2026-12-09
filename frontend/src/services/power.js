import { connectSocket } from "./socket";

const TIMEOUT_MS = 15000;

// Ask the backend for data over the socket and wait for its answer (ack).
function request(event, params) {
  const socket = connectSocket();
  return new Promise((resolve, reject) => {
    socket.timeout(TIMEOUT_MS).emit(event, params, (err, response) => {
      if (err) return reject(new Error("The server took too long to answer"));
      if (response?.error) return reject(new Error(response.error));
      resolve(response);
    });
  });
}

/**
 * Readings averaged into buckets.
 * params: { startDate, endDate } (ISO) or { sinceSeconds }, plus maxPoints / bucketSeconds.
 * -> { bucketSeconds, span, points: [{ timestamp, ports, currents, voltages, powerFactors, energyWh, cost, seconds }] }
 */
export const fetchPowerSeries = (params) => request("power:series", params);

/**
 * Energy and cost per port over a window.
 * -> { energyWh: [6], cost: [6], avgW, peakW, peakTotalW, seconds, count, first, last }
 */
export const fetchEnergy = (params) => request("power:energy", params);

/**
 * Projected usage from past readings (statistical model, see backend forecast/).
 * params: { horizon: "day" | "week" | "month", ports?: number[], recentHours? }
 * -> { status, message, inputs, total, outlook: { day, week }, days, monthEnd, points, recent, ... }
 *    status is "ok", "insufficient_data" or "no_inputs".
 */
export const fetchForecast = (params) => request("power:forecast", params);

/**
 * This hour compared with the same hour yesterday, last week, last month, and last year.
 * -> { periods: { thisHour, yesterdayHour, lastWeek, lastMonth, lastYear } }
 * Each period is { cost: number[6] }.
 */
export const fetchCostReport = () => request("power:cost-report", {});
