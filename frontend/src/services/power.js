
import { connectSocket } from "./socket";

const TIMEOUT_MS = 15000;

// Ask the backend for data over the socket and wait for its answer.
function request(event, params) {
  const socket = connectSocket();

  return new Promise((resolve, reject) => {
    socket.timeout(TIMEOUT_MS).emit(
      event,
      params,
      (err, response) => {
        if (err) {
          return reject(
            new Error("The server took too long to answer")
          );
        }

        if (response?.error) {
          return reject(new Error(response.error));
        }

        resolve(response);
      }
    );
  });
}

/**
 * Readings averaged into buckets.
 */
export const fetchPowerSeries = (params) =>
  request("power:series", params);

/**
 * Energy and cost per port over a window.
 */
export const fetchEnergy = (params) =>
  request("power:energy", params);

/**
 * Projected usage from past readings.
 */
export const fetchForecast = (params) =>
  request("power:forecast", params);

/**
 * Compare this hour with previous periods.
 */
export const fetchCostReport = () =>
  request("power:cost-report", {});
