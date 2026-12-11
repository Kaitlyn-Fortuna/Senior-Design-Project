// Fills the powerdata table with realistic, made-up history so features that
// need weeks of data (like the forecast) can be developed and demonstrated
// without the meter running for weeks.
//
//   node scripts/seedHistory.js              6 weeks of history, ending now
//   node scripts/seedHistory.js --days 21    3 weeks instead
//   node scripts/seedHistory.js --end-hours-ago 30   stop 30 hours ago (as if the meter went quiet)
//   node scripts/seedHistory.js --clear      remove what the last run added
//
// Each input simulates a typical household load:
//   C0 refrigerator   compressor cycling, defrost heater a few times a day
//   C1 heat pump      follows a simulated outdoor temperature, setback at night
//   C2 water heater   morning and evening hot-water use, standby reheats
//   C3 home office    weekday working hours, some evening use
//   C4 kitchen/lights lights in the evening, cooking spikes
//   C5 laundry        washer then dryer, mostly on weekends
//
// Rows are 10 s apart. Energy queries treat a gap over gapCapSeconds as "not
// recording" (see energySettings in src/database/powerQueries.js): that is
// max(insert_seconds x 5, 10) s on the Dashboard and Detail pages, and at
// least 120 s for the forecast. A step larger than 10 s still forecasts (up to
// 120 s), but those pages will under-count energy unless insert_seconds is
// raised to at least step / 5.
//
// Seeded rows are recorded in scripts/.seed-range.json (by primary key and
// time) so --clear removes exactly those rows and nothing the meter saved.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as db from "../src/database/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const RANGE_FILE = path.join(here, ".seed-range.json");

const STEP_SECONDS = 10;
const BATCH_ROWS = 4000;
const PRICE_PER_KWH = 0.15;

function parseArgs(argv) {
  const args = { days: 42, clear: false, seed: 42, endHoursAgo: 0 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--clear") args.clear = true;
    else if (argv[i] === "--days") args.days = Number(argv[++i]);
    else if (argv[i] === "--seed") args.seed = Number(argv[++i]);
    else if (argv[i] === "--end-hours-ago") args.endHoursAgo = Number(argv[++i]);
  }
  if (!Number.isFinite(args.endHoursAgo) || args.endHoursAgo < 0) {
    throw new Error("--end-hours-ago must be 0 or more");
  }
  if (!Number.isFinite(args.days) || args.days <= 0 || args.days > 120) {
    throw new Error("--days must be between 1 and 120");
  }
  return args;
}

// Small seeded random generator (mulberry32) so runs are repeatable
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n) => String(n).padStart(2, "0");
// Local wall time, which is what the timestamp column stores
const wallTime = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

// ---------------------------------------------------------------------------
// Household simulation. Each device keeps a little state and returns watts.
// ---------------------------------------------------------------------------

function makeHousehold(rand, startMs) {
  const gauss = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const chance = (perHour) => rand() < (perHour * STEP_SECONDS) / 3600;

  // Outdoor temperature (°F): daily swing, a slow cooling trend into winter,
  // and weather fronts that drift over a few days
  let front = 0;
  const outdoorTemp = (d, ms) => {
    const days = (ms - startMs) / 86400000;
    const hour = d.getHours() + d.getMinutes() / 60;
    front += (-front * 0.00004 + gauss() * 0.012) * (STEP_SECONDS / 10);
    const daily = -7 * Math.cos(((hour - 4) / 24) * 2 * Math.PI); // coldest ~4 am
    return 50 - days * 0.25 + daily + front;
  };

  // C0 refrigerator
  const fridge = { on: false, left: 0, defrostLeft: 0, nextDefrost: 8 * 3600 };
  const fridgeWatts = (d) => {
    const hour = d.getHours();
    const busy = hour >= 7 && hour <= 22; // door opened more while people are up
    fridge.nextDefrost -= STEP_SECONDS;
    if (fridge.nextDefrost <= 0) {
      fridge.defrostLeft = 20 * 60;
      fridge.nextDefrost = (7 + rand() * 2) * 3600;
    }
    if (fridge.defrostLeft > 0) {
      fridge.defrostLeft -= STEP_SECONDS;
      return 380 + gauss() * 8;
    }
    fridge.left -= STEP_SECONDS;
    if (fridge.left <= 0) {
      fridge.on = !fridge.on;
      fridge.left = fridge.on
        ? (busy ? 18 : 13) * 60 * (0.8 + rand() * 0.4)
        : (busy ? 22 : 30) * 60 * (0.8 + rand() * 0.4);
    }
    return fridge.on ? 135 + gauss() * 6 : 3 + rand();
  };

  // C1 heat pump: duty cycle from how far the house is below its setpoint
  const heat = { on: false, left: 0 };
  const heatPumpWatts = (d, temp) => {
    const hour = d.getHours();
    const weekday = d.getDay() >= 1 && d.getDay() <= 5;
    let setpoint = 69;
    if (hour < 6 || hour >= 23) setpoint = 63; // night setback
    else if (weekday && hour >= 9 && hour < 17) setpoint = 64; // nobody home
    const demand = Math.min(Math.max((setpoint - temp) / 45, 0), 0.95);
    heat.left -= STEP_SECONDS;
    if (heat.left <= 0) {
      heat.on = rand() < demand;
      heat.left = (8 + rand() * 7) * 60;
    }
    if (!heat.on) return 12 + rand() * 3; // controls and crankcase heater
    return 2600 + (55 - temp) * 12 + gauss() * 40;
  };

  // C2 water heater: draws cause long reheats, plus standby losses
  const tank = { left: 0 };
  const waterHeaterWatts = (d) => {
    const hour = d.getHours();
    const weekday = d.getDay() >= 1 && d.getDay() <= 5;
    let rate = 0.08; // reheat starts per hour from standby losses
    if (weekday && hour >= 6 && hour < 8) rate = 1.6; // showers
    if (!weekday && hour >= 8 && hour < 11) rate = 1.1;
    if (hour >= 19 && hour < 22) rate = 0.7; // dishes, baths
    if (tank.left <= 0 && chance(rate)) tank.left = (12 + rand() * 25) * 60;
    if (tank.left > 0) {
      tank.left -= STEP_SECONDS;
      return 4450 + gauss() * 30;
    }
    return 0;
  };

  // C3 home office: weekday work hours, sometimes an evening session
  const office = { evening: false, day: -1 };
  const officeWatts = (d) => {
    const hour = d.getHours() + d.getMinutes() / 60;
    const weekday = d.getDay() >= 1 && d.getDay() <= 5;
    if (d.getDate() !== office.day) {
      office.day = d.getDate();
      office.evening = rand() < (weekday ? 0.35 : 0.55);
    }
    if (weekday && hour >= 8.5 && hour < 17.5) {
      const lunch = hour >= 12 && hour < 12.75;
      return (lunch ? 70 : 185) + gauss() * 15;
    }
    if (office.evening && hour >= 20 && hour < 23) return 310 + gauss() * 30;
    return 14 + rand() * 2; // standby
  };

  // C4 kitchen and lights
  const kitchen = { cookLeft: 0, cookWatts: 0, microLeft: 0, ovenDay: -1, ovenToday: false };
  const kitchenWatts = (d) => {
    const hour = d.getHours() + d.getMinutes() / 60;
    if (d.getDate() !== kitchen.ovenDay) {
      kitchen.ovenDay = d.getDate();
      kitchen.ovenToday = rand() < 0.45;
    }
    let lights = 25;
    if (hour >= 6 && hour < 8) lights = 90;
    else if (hour >= 17 && hour < 23) lights = 170 + (hour >= 18 && hour < 21 ? 60 : 0);
    if (kitchen.microLeft <= 0) {
      const mealtime = (hour >= 7 && hour < 8.5) || (hour >= 12 && hour < 13) || (hour >= 18 && hour < 19.5);
      if (chance(mealtime ? 1.2 : 0.08)) kitchen.microLeft = (1 + rand() * 3) * 60;
    }
    if (kitchen.cookLeft <= 0 && kitchen.ovenToday && hour >= 17.5 && hour < 17.5 + STEP_SECONDS / 3600) {
      kitchen.cookLeft = (35 + rand() * 30) * 60;
      kitchen.cookWatts = 2300 + rand() * 400;
    }
    let watts = lights + gauss() * 4;
    if (kitchen.microLeft > 0) {
      kitchen.microLeft -= STEP_SECONDS;
      watts += 1150;
    }
    if (kitchen.cookLeft > 0) {
      kitchen.cookLeft -= STEP_SECONDS;
      // the oven element cycles once it is up to temperature
      watts += kitchen.cookLeft % 300 < 180 ? kitchen.cookWatts : 60;
    }
    return watts;
  };

  // C5 laundry: a washer cycle followed by a dryer cycle per load
  const laundry = { queue: [], day: -1 };
  const laundryWatts = (d) => {
    const dow = d.getDay();
    const hour = d.getHours();
    if (d.getDate() !== laundry.day) {
      laundry.day = d.getDate();
      let loads = 0;
      if (dow === 6) loads = 2 + (rand() < 0.5 ? 1 : 0);
      else if (dow === 0) loads = rand() < 0.6 ? 1 : 0;
      else if (dow === 3) loads = rand() < 0.4 ? 1 : 0;
      const startHour = dow === 3 ? 19 : 9 + Math.floor(rand() * 2);
      laundry.plan = { startHour, loads };
    }
    if (laundry.plan.loads > 0 && laundry.queue.length === 0 && hour >= laundry.plan.startHour) {
      laundry.plan.loads--;
      laundry.queue.push({ watts: 480, left: 45 * 60 }, { watts: 5200, left: (45 + rand() * 20) * 60 });
    }
    const job = laundry.queue[0];
    if (!job) return 0;
    job.left -= STEP_SECONDS;
    if (job.left <= 0) laundry.queue.shift();
    return job.watts + gauss() * (job.watts > 1000 ? 50 : 30);
  };

  const POWER_FACTORS = [0.84, 0.95, 1.0, 0.93, 0.97, 0.99];

  return (d, ms) => {
    const temp = outdoorTemp(d, ms);
    const watts = [
      fridgeWatts(d),
      heatPumpWatts(d, temp),
      waterHeaterWatts(d),
      officeWatts(d),
      kitchenWatts(d),
      laundryWatts(d),
    ].map((w) => Math.max(0, w));
    const volts = 120.5 + gauss() * 0.6 - watts.reduce((a, b) => a + b, 0) / 2000; // sags a little under load
    return watts.map((w, i) => {
      const pf = w > 0 ? POWER_FACTORS[i] : 0;
      const amps = w > 0 ? w / (volts * pf) : 0;
      return { p: w, v: volts, i: amps, s: volts * amps, pf };
    });
  };
}

// ---------------------------------------------------------------------------

const COLS = [
  "tstamp", "powerprice",
  ...[0, 1, 2, 3, 4, 5].flatMap((p) => [`i${p}`, `v${p}`, `p${p}`, `s${p}`, `pf${p}`]),
];

async function insertBatch(rows) {
  const columns = COLS.map(() => []);
  for (const row of rows) row.forEach((value, c) => columns[c].push(value));
  const types = COLS.map((c) => (c === "tstamp" ? "timestamp[]" : c === "powerprice" ? "numeric[]" : "real[]"));
  const sql = `INSERT INTO powerdata (${COLS.join(", ")})
    SELECT tstamp, powerprice::money, ${COLS.slice(2).join(", ")}
    FROM unnest(${types.map((t, i) => `$${i + 1}::${t}`).join(", ")}) AS x(${COLS.join(", ")})
    RETURNING pkey`;
  const { rows: keys } = await db.query(sql, columns);
  const ids = keys.map((k) => Number(k.pkey));
  return { min: Math.min(...ids), max: Math.max(...ids) };
}

function readRange() {
  try {
    return JSON.parse(fs.readFileSync(RANGE_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function clearSeeded() {
  const range = readRange();
  if (!range) {
    console.log("Nothing to clear (no scripts/.seed-range.json).");
    return;
  }
  const { rowCount } = await db.query(
    `DELETE FROM powerdata WHERE pkey BETWEEN $1 AND $2 AND tstamp BETWEEN $3::timestamp AND $4::timestamp`,
    [range.firstKey, range.lastKey, range.from, range.to],
  );
  fs.rmSync(RANGE_FILE, { force: true });
  console.log(`Removed ${rowCount} seeded rows (${range.from} to ${range.to}).`);
}

async function seed({ days, seed, endHoursAgo }) {
  await clearSeeded(); // re-running replaces the previous seed instead of doubling it

  const { rows } = await db.query(`SELECT to_char(LOCALTIMESTAMP, 'YYYY-MM-DD"T"HH24:MI:SS') AS now`);
  const end = new Date(rows[0].now); // database "now" as local wall time
  end.setSeconds(end.getSeconds() - (end.getSeconds() % STEP_SECONDS), 0);
  end.setTime(end.getTime() - endHoursAgo * 3600000);
  const start = new Date(end.getTime() - days * 86400000);

  const rand = makeRandom(seed);
  const household = makeHousehold(rand, start.getTime());
  const total = Math.floor((end - start) / 1000 / STEP_SECONDS);
  console.log(`Seeding ${total.toLocaleString()} rows, ${wallTime(start)} to ${wallTime(end)} ...`);

  let firstKey = Infinity;
  let lastKey = -Infinity;
  let batch = [];
  let written = 0;
  const flush = async () => {
    if (!batch.length) return;
    const keys = await insertBatch(batch);
    firstKey = Math.min(firstKey, keys.min);
    lastKey = Math.max(lastKey, keys.max);
    written += batch.length;
    batch = [];
    if (written % (BATCH_ROWS * 10) === 0 || written === total) {
      process.stdout.write(`  ${Math.round((written / total) * 100)}%\r`);
    }
  };

  for (let n = 0; n < total; n++) {
    const ms = start.getTime() + n * STEP_SECONDS * 1000;
    const d = new Date(ms);
    const ports = household(d, ms);
    batch.push([
      wallTime(d),
      PRICE_PER_KWH,
      ...ports.flatMap((x) => [x.i, x.v, x.p, x.s, x.pf]),
    ]);
    if (batch.length >= BATCH_ROWS) await flush();
  }
  await flush();

  fs.writeFileSync(
    RANGE_FILE,
    JSON.stringify({ from: wallTime(start), to: wallTime(end), firstKey, lastKey, rows: written }, null, 2),
  );
  console.log(`\nDone: ${written.toLocaleString()} rows. Remove them with: node scripts/seedHistory.js --clear`);
}

const args = parseArgs(process.argv.slice(2));
try {
  if (args.clear) await clearSeeded();
  else await seed(args);
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
