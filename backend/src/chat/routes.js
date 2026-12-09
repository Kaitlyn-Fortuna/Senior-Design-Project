import { Router } from "express";
import passport from "passport";
import OpenAI from "openai";
import { config } from "../config.js";
import { TOOLS, TOOL_STATUS, describeInputs, runTool } from "./tools.js";

const router = Router();

// Most rounds of tool calls in one reply (the last round must answer in text)
const MAX_TOOL_ROUNDS = 3;

// Largest view summary accepted from the browser (characters of JSON)
const MAX_CONTEXT_CHARS = 8000;
// Largest data block accepted for an inline "Summarize" request
const MAX_SUMMARY_DATA_CHARS = 16000;

const BASE_PROMPT = `You are the Energy Assistant inside a home smart power meter web app.
The meter has up to six current clamps (inputs C0-C5, one per circuit or appliance) and two voltage sensors (V0, V1, one per leg of split-phase power). Each clamp is paired with one voltage sensor to calculate real power (W), apparent power (VA) and power factor. Readings are saved to a database every few seconds.
Be helpful, concise and accurate. Use the "current view summary" below as the source of truth for the user's numbers; it describes what is on their screen right now. Don't invent readings that aren't in it. If the summary doesn't contain what they ask, say so and tell them where in the app to find it. Use plain language and short answers (a few sentences or a short list). Format money as dollars and energy in kWh. Round like the app does: money to the cent ($0.27, not $0.2696; show more digits only for amounts under a cent) and energy to 1 or 2 decimals.
Your reply is rendered as Markdown: use **bold** for key numbers and short bullet lists where they help. Avoid headings and long tables.
Predictions: for any question about future usage or cost (tomorrow, this week, a device's usage ahead, the projected bill for the month), call the forecast_energy tool instead of estimating yourself. Give the forecast number with its likely range, and mention how accurate the model has been (its typical daily error) in a few words. Say it's an estimate based on past usage. If the tool says there isn't enough data, explain that instead of guessing. The Forecast page in the app shows the same forecast as a chart.
Cost of power: cost = energy (kWh) x electricity price ($/kWh); 1,000 W running for one hour is 1 kWh. The price is set on the Setup page and saved with every reading, so changing it only affects new readings and past costs keep the price they were recorded with. The app uses one flat price and doesn't know about fixed fees, taxes or time-of-use rates, so the real utility bill can differ. Cost is on the Dashboard ("Cost of Power" card, last hour) and the Details page ("Cost Analysis" card, any date range).
Phantom power (also called standby power or vampire load): electricity a device keeps drawing when nobody is using it, such as a TV on standby, a game console, a charger or a cable box. It's small at any moment but runs 24 hours a day, so it adds up over a year. How the app finds it: for each input it takes the power level the readings stay at or above about 90% of the time in the period, and counts that as phantom power if it's at least 1 W. An input that sits at zero for more than about 10% of the period shows none. "Per year" assumes the same draw all year at the average price paid in the period. It's on the "Phantom Power" card on the Dashboard (last 48 hours) and the Details page (chosen dates and devices).
When you discuss phantom power: it's an estimate, and the app can't tell waste from something that is meant to run all the time. If an input looks like a fridge, freezer, router, or medical or security equipment, say its constant draw is probably normal, and never suggest unplugging it. One input can be a whole circuit, so the draw may come from several things on it. Ways to cut real standby power: a smart plug or switched power strip, unplugging, or turning off "instant on" settings. If someone asks what phantom power or cost means, explain it in plain words first, then use their own numbers if the summary has them.`;

const PAGE_PROMPTS = {
  dashboard: `The user is on the DASHBOARD (main page). It shows:
- A Live section (only when readings are arriving in real time) with total power, per-input power, current, voltage and power factor, and live graphs.
- A power usage chart for the last 48 hours. Users can click and drag across the chart to select a time range and see the energy (kWh) and cost for it.
- Energy by device (pie chart) for the same 48 hours.
- A "Phantom Power" card: the always-on standby load over the last 48 hours in watts, its share of average usage, what it cost in that time and per year, and the draw of each device. It says "None detected" if every device dropped to idle.
- A "Cost of Power" card: what usage costs right now ($ per minute and per hour, only while live), the total for the last hour, and a bar for the cost of each 1-minute interval over the last hour, split by device.
Help the user understand their usage, what is using the most power, what it costs, how much is phantom power, and how to save energy. Inputs that are turned off are hidden here.`,

  details: `The user is on the DETAILS page. It has a date range filter, device (input) filters, a multi-line chart of power per device and a table of averaged readings. The page refreshes on its own while the range includes today. Users can drag across the chart to select a time range and get its energy and cost. Disabled inputs are hidden unless "Show disabled sources" is turned on (useful for history from inputs that are now off). Below the chart are two cards that follow the same date range and device filters:
- "Phantom Power": the always-on standby load in watts, its share of average usage, its cost in this range and per year, and the draw of each device.
- "Cost Analysis": total cost, cost per day, average price paid per kWh, the most expensive interval, a bar chart of cost over time (users can drag across it too), and each device's energy, average price, cost and share. If average prices differ between devices, the saved price changed during the range and they ran at different times. Its "This hour, compared" section is not tied to the date range: it compares the cost of the past 60 minutes with the same hour yesterday, last week, last month and last year. A positive percent means this hour costs more than it did then.
Phantom power is worked out from readings averaged into intervals, and long date ranges use longer intervals. Averaging hides short off periods, so over weeks or months a device that cycles on and off can look always on; a range of a few days is more reliable. That's also why this page can differ from the Dashboard.
In the summary these are phantomPower and costAnalysis. In thisHourCompared, null means no usage or no readings were recorded for that hour; say there are no readings to compare with, and don't call it $0 or "null".
Help the user analyse the selected range: compare devices, spot peaks and unusual usage, explain energy (kWh = average kW x hours) and cost (kWh x price).`,

  setup: `The user is on the SETUP page, where the meter is configured. Changes save automatically. Help them set it up correctly. What the settings mean:
- Each input can be enabled/disabled, given a display name and a colour (the colour is used for that input on every chart). Disabled inputs read zero and are hidden on the dashboard.
- Electricity price ($/kWh) is saved with each reading and used for all cost numbers. Typical US residential prices are about $0.10-$0.30/kWh; check the utility bill.
- Current clamp (CT) advanced settings: CT ratio (turns ratio of the clamp, e.g. 2400 for a 2400:1 CT), burden resistor (ohms across the CT output), turns (how many times the wire passes through the clamp; power is divided by this), voltage sensor (which leg V0/V1 the circuit is on; wrong leg gives a bad power factor or negative power), gain (ADC gain; higher for small currents but clips large ones) and calibration (fine multiplier 0.5-2, adjust by comparing to a known meter).
- Voltage sensor advanced settings: transformer input/output voltage (e.g. 120 V -> 10.4 V), divider ratio, gain, calibration.
- Advanced system settings: ADC oversampling ratio and report interval (need a restart and can break hardware, change rarely), database insert interval and minimum voltage/current/power (smaller readings are saved as 0 to hide noise), and LED thresholds.
Common problems: negative power -> clamp on backwards or wrong voltage leg; power factor far from 1 on a resistive load -> wrong leg; readings of 0 -> input disabled or below the minimums.`,

  forecast: `The user is on the FORECAST page. It predicts usage from past readings:
- Tiles for the next 24 hours, the next 7 days and the projected bill for this month, each with an 80% likely range.
- A chart of recent actual usage followed by the forecast (dashed) with a shaded likely range. Users pick the horizon (24 hours, 7 days, rest of month) and which inputs to include.
- A table per input: projected energy and cost, which model was used, and its accuracy.
How it works: hourly usage for each input is modelled two ways, a weekly average profile (average for each hour of the week, recent weeks weighted more) and a regression model (hour of day, weekday vs weekend, and recent usage such as the same hour yesterday and last week). Both are tested on the most recent days, which they weren't trained on, and the more accurate one is used. "Typical error" is how far off it was in that test. Devices that switch on at random (water heater, laundry) are harder to predict hour by hour than steady ones, but their daily totals are more predictable.
The view summary has the forecast on screen; call forecast_energy for other horizons or inputs.`,
};

// What each inline "Summarize" button covers
const SUMMARY_SECTIONS = {
  "dashboard-48h": "the last 48 hours of power usage on the dashboard (total energy and cost, per-device share, peak, and an hourly profile of total power)",
  selection: "a time range the user selected on a power chart (energy, cost and average power, total and per device, plus the power profile inside the range)",
  "details-range": "the date range and devices the user picked on the Details page (totals, per-device energy, cost and peaks, and a power profile over the range)",
  forecast: "an energy forecast (projected energy and cost with likely ranges, per device, day by day, and the projected month-end bill, plus how accurate the model was on recent days). Describe it as a projection, not as usage that already happened",
};

const SUMMARY_PROMPT = `You write short inline summaries inside a home smart power meter web app. The summary appears directly under a chart, so the user can see the chart too.
Rules:
- 2 to 4 bullet points, under 90 words in total. No headings, no intro sentence, no sign-off.
- Lead with the key takeaway (total energy and cost, or the biggest consumer).
- Point out patterns in the profile: when usage peaked, quiet periods, anything unusual (e.g. a device drawing power all night, a sudden spike).
- If there's a clear, practical way to save money, add it as the last bullet. Otherwise skip it.
- Use **bold** for the most important numbers. Money in dollars, energy in kWh, power in W or kW.
- Only use numbers that are in the data. If the data is empty or all zero, say so in one bullet.`;

function stringifyLimited(value, limit) {
  const text = JSON.stringify(value);
  return text.length > limit ? `${text.slice(0, limit)}... (truncated)` : text;
}

function getClient() {
  return new OpenAI({ apiKey: config.openai.apiKey });
}

function isConfigured() {
  return Boolean(config.openai.apiKey && config.openai.model);
}

function buildSystemPrompt(page, context) {
  const parts = [BASE_PROMPT, PAGE_PROMPTS[page] ?? PAGE_PROMPTS.dashboard];
  try {
    parts.push(`The meter's current inputs (key: name):\n${describeInputs()}`);
  } catch (error) {
    console.error("Could not list inputs for the assistant:", error.message);
  }
  if (context && typeof context === "object") {
    const summary = stringifyLimited(context, MAX_CONTEXT_CHARS);
    parts.push(`Current view summary (JSON, generated ${new Date().toISOString()}):\n${summary}`);
  } else {
    parts.push("No view summary is available yet (data may still be loading).");
  }
  return parts.join("\n\n");
}

router.post(
  "/",
  passport.authenticate("jwt", { session: false }),
  async (req, res) => {
    if (!isConfigured()) {
      return res
        .status(503)
        .json({ error: "Assistant isn't configured properly" });
    }

    const { message, page, context } = req.body;

    if (!Array.isArray(message) || message.length === 0) {
      return res.status(400).json({ error: "Invalid message format" });
    }

    const history = message
        .filter((m) => ["user", "assistant"].includes(m.role) && typeof m.content === "string")
        .slice(-20);

    const pageKey = typeof page === "string" && PAGE_PROMPTS[page] ? page : "dashboard";

    // The reply is streamed as newline-delimited JSON events:
    //   {"delta":"text"} ... then {"done":true}, or {"error":"message"} if it fails partway.
    //   {"status":"text"} says what the assistant is doing while a tool runs.
    // When the model calls a tool (e.g. the forecast), the tool runs here and the
    // model is asked again with its result, up to MAX_TOOL_ROUNDS times.
    const messages = [{ role: "system", content: buildSystemPrompt(pageKey, context) }, ...history];
    let stream; // the completion being streamed right now
    let clientGone = false;
    res.on("close", () => {
      if (!res.writableEnded) {
        clientGone = true;
        stream?.controller.abort(); // stop paying for tokens nobody will read
      }
    });

    let streaming = false;
    const send = (event) => res.write(`${JSON.stringify(event)}\n`);
    const startStreaming = () => {
      res.status(200).set({
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no", // keep reverse proxies (nginx) from holding the stream
      });
      res.flushHeaders();
      streaming = true;
    };

    try {
      let sentText = false;
      for (let round = 0; ; round++) {
        const allowTools = round < MAX_TOOL_ROUNDS;
        try {
          stream = await getClient().chat.completions.create({
            model: config.openai.model,
            messages,
            stream: true,
            ...(allowTools ? { tools: TOOLS } : {}),
          });
        } catch (error) {
          if (clientGone) return;
          console.error("Error generating response:", error.message);
          if (streaming) {
            send({ error: "Failed to generate response" });
            res.end();
          } else {
            res.status(502).json({ error: "Failed to generate response" });
          }
          return;
        }
        if (clientGone) {
          stream.controller.abort();
          return;
        }
        if (!streaming) startStreaming();

        // Text goes straight to the browser; tool calls arrive in pieces and are assembled
        let text = "";
        const toolCalls = [];
        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta;
          if (!delta) continue;
          if (delta.content) {
            // Keep any text from before a tool call apart from the answer after it
            if (!text && sentText) send({ delta: "\n\n" });
            text += delta.content;
            sentText = true;
            send({ delta: delta.content });
          }
          for (const call of delta.tool_calls ?? []) {
            const slot = (toolCalls[call.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
            if (call.id) slot.id = call.id;
            if (call.function?.name) slot.function.name += call.function.name;
            if (call.function?.arguments) slot.function.arguments += call.function.arguments;
          }
        }

        // An aborted stream can end quietly with a half-assembled tool call
        if (clientGone) return;
        const calls = toolCalls.filter(Boolean);
        if (calls.length === 0) break;

        messages.push({ role: "assistant", content: text || null, tool_calls: calls });
        for (const call of calls) {
          send({ status: TOOL_STATUS[call.function.name] ?? "Working…" });
          const result = await runTool(call.function.name, call.function.arguments);
          if (clientGone) return;
          messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
        }
      }
      send({ done: true });
    } catch (error) {
      if (!clientGone) {
        console.error("Error streaming response:", error.message);
        send({ error: "The reply was interrupted" });
      }
    }
    res.end();
  },
);

// Short inline summary of one section of a page (shown under the chart, not in the chat)
router.post(
  "/summarize",
  passport.authenticate("jwt", { session: false }),
  async (req, res) => {
    if (!isConfigured()) {
      return res.status(503).json({ error: "Assistant isn't configured properly" });
    }

    const { section, data } = req.body;
    if (typeof section !== "string" || !SUMMARY_SECTIONS[section]) {
      return res.status(400).json({ error: "Unknown section" });
    }
    if (!data || typeof data !== "object") {
      return res.status(400).json({ error: "Missing data" });
    }

    try {
      const completion = await getClient().chat.completions.create({
        model: config.openai.model,
        messages: [
          { role: "system", content: SUMMARY_PROMPT },
          {
            role: "user",
            content: `Summarize ${SUMMARY_SECTIONS[section]}.\nGenerated ${new Date().toISOString()}. Data (JSON):\n${stringifyLimited(data, MAX_SUMMARY_DATA_CHARS)}`,
          },
        ],
      });
      return res.json({ summary: completion.choices[0].message.content });
    } catch (error) {
      console.error("Error generating summary:", error.message);
      return res.status(502).json({ error: "Failed to generate summary" });
    }
  },
);

export default router;
