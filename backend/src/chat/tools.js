// Tools the chat assistant can call. Each tool returns a compact JSON object
// that the model reads to write its answer; the model never makes numbers up.

import { getForecast } from "../forecast/index.js";
import { loadDeviceConfig, CURRENT_KEYS } from "../deviceConfig.js";

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "forecast_energy",
      description:
        "Predict future energy use and cost from the meter's history, using a statistical model trained on past hourly usage. " +
        "Use for any question about the future: expected usage or cost tomorrow / this week, what a device will use, " +
        "or the projected bill for this month. Returns totals with an 80% likely range, a day-by-day breakdown, the busiest " +
        "forecast hours, how accurate the model was on recent days it wasn't trained on, and (when there's enough history) a month-end bill projection.",
      parameters: {
        type: "object",
        properties: {
          horizon: {
            type: "string",
            enum: ["day", "week", "month"],
            description:
              "day = the next 24 hours, week = the next 7 days, month = from now to the end of this calendar month.",
          },
          inputs: {
            type: "array",
            items: { type: "string" },
            description:
              "Inputs to forecast, by name or key (c0-c5). Leave out for the whole household (all enabled inputs).",
          },
        },
        required: ["horizon"],
        additionalProperties: false,
      },
    },
  },
];

// Shown in the chat while a tool runs
export const TOOL_STATUS = {
  forecast_energy: "Running the forecast…",
};

/** One line per input, for the system prompt, so the model can name inputs. */
export function describeInputs() {
  const cfg = loadDeviceConfig();
  return CURRENT_KEYS.map((key) => {
    const input = cfg.inputs[key];
    const name = `"${input.name || `Current Clamp ${key.slice(1)}`}"`;
    return `- ${key}: ${name}${input.enabled ? "" : " (disabled)"}`;
  }).join("\n");
}

// "Fri Dec 4, 3 PM" in the server's (and database's) local time
const localHour = (iso) =>
  new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric" });
const localDay = (date) =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const pct = (fraction) => (fraction === null || fraction === undefined ? null : `${Math.round(fraction * 100)}%`);

/** Shrinks a forecast to what the model needs to answer (no hourly arrays). */
export function summarizeForecast(f) {
  if (f.status !== "ok") {
    return { status: f.status, message: f.message, unknownInputs: f.unknownInputs };
  }
  const peaks = [...f.points]
    .sort((a, b) => b.total - a.total)
    .slice(0, 3)
    .map((p) => ({ hour: localHour(p.timestamp), watts: Math.round(p.total) }));

  return {
    status: "ok",
    note: f.message ?? undefined,
    unknownInputs: f.unknownInputs.length ? f.unknownInputs : undefined,
    period: `${localHour(f.startsAt)} to ${localHour(f.endsAt)} (${f.horizonHours} hours)`,
    pricePerKwh: f.pricePerKwh,
    total: {
      kwh: f.total.kwh,
      likelyRangeKwh: [f.total.kwhLow, f.total.kwhHigh],
      cost: f.total.cost,
      likelyRangeCost: [f.total.costLow, f.total.costHigh],
    },
    inputs: f.inputs.map((i) => ({
      input: i.key,
      name: i.name,
      kwh: i.kwh,
      likelyRangeKwh: [i.kwhLow, i.kwhHigh],
      cost: i.cost,
      model: i.method === "regression" ? "regression model" : "weekly average profile",
      typicalDailyError: pct(i.accuracy.dailyError),
    })),
    days: f.days.map((d) => ({
      day: localDay(d.date),
      kwh: d.kwh,
      cost: d.cost,
      partial: d.hours < 24 ? `${d.hours} hours` : undefined,
    })),
    busiestHours: peaks,
    hourlyTotalWatts:
      f.horizonHours <= 24 ? f.points.map((p) => [localHour(p.timestamp), Math.round(p.total)]) : undefined,
    monthEnd: f.monthEnd?.complete
      ? {
          month: f.monthEnd.month,
          soFarKwh: f.monthEnd.toDateKwh,
          soFarCost: f.monthEnd.toDateCost,
          estimatedUnrecorded: f.monthEnd.unrecordedHours
            ? `${f.monthEnd.unrecordedHours} hours this month had no readings; ${f.monthEnd.unrecordedKwh} kWh estimated for them is included in the projection`
            : undefined,
          projectedKwh: f.monthEnd.projectedKwh,
          projectedCost: f.monthEnd.projectedCost,
          likelyRangeCost: [f.monthEnd.projectedCostLow, f.monthEnd.projectedCostHigh],
          daysRemaining: f.monthEnd.daysRemaining,
        }
      : { month: f.monthEnd?.month, unavailable: f.monthEnd?.message },
    accuracy: {
      typicalDailyError: pct(f.total.accuracy.dailyError),
      typicalHourlyError: pct(f.total.accuracy.hourlyError),
      testedOn: `the last ${Math.round(f.backtest.hours / 24)} days, which the model was not trained on`,
    },
    history: `${f.history.days} days of readings${f.history.staleHours > 1 ? `; newest is ${f.history.staleHours} hours old` : ""}`,
  };
}

async function forecastEnergy(args) {
  const forecast = await getForecast({ horizon: args.horizon, ports: args.inputs, recentHours: 0 });
  return summarizeForecast(forecast);
}

const HANDLERS = { forecast_energy: forecastEnergy };

/** Runs a tool call from the model. Never throws; errors go back to the model. */
export async function runTool(name, rawArgs) {
  const handler = HANDLERS[name];
  if (!handler) return { error: `Unknown tool: ${name}` };
  let args;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return { error: "Arguments were not valid JSON" };
  }
  try {
    return await handler(args);
  } catch (error) {
    console.error(`Tool ${name} failed:`, error.message);
    return { error: "The forecast couldn't be calculated right now." };
  }
}
