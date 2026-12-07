# Senior Design Project

Real-time energy monitor: Vue.js dashboard + Node/Express API.

## Stack

| Layer     | Technology                                                           |
| ---       | ---                                                                  |
| Frontend  | Vue.js, Chart.js, Socket.IO client                                   |
| Backend   | Node.js, Express, Passport.js (JWT), Socket.IO, PostgreSQL           |

Development cloud database hosted at https://supabase.com/dashboard/project/rjthnnssesqanaoajosf

---

## Run locally

### 1. Install packages
```bash
npm run install:all
npm audit fix --force
```

### 2. Set up environment files
```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```
Fill in the Google authentication values in `backend/.env`.

### 3. Start the dashboard and API
```bash
npm run dev
```

- Frontend: http://localhost:5173
- Backend: http://localhost:3000

Demo login: `demo` / `demo123`

---

## Run the main program (Smart Power Meter)

All commands below are run from the repo root unless they `cd` first.

### 1. Set up the Pi

1. Turn on SPI and I2C: 
    ```bash
    sudo raspi-config # Interface Options → enable SPI and I2C
    ```
2. Reboot pi
    ```bash
    sudo reboot
    ```
3. Install packages
    ```bash
    npm run install:all
    npm audit fix --force
    ```

### 2. Set up the device configuration
```bash
cp backend/src/device-configuration.example.json backend/src/device-configuration.json
```

### 3. Run it
```bash
cd backend
node smartPowerMeter.js
```

Optional flags
```bash
--leds      # Cycles through each LED, then exits
--test      # ADC shorts its inputs internally, every channel should read ~0 V
--dc        # ADC measures an internal DC test signal, every channel should read ~+0.16 V
--raw       # Prints the raw voltage at each ADC pin instead of calculated values
--debug     # Prints the ADC registers at startup, plus raw frames and sample rate every second
```

Press **Ctrl+C** to stop. This turns off the LEDs and releases the GPIO pins.

### Reading the output

```
VS1 121.3 V   VS2 120.8 V   (4000 samples, ~0 missed)
       Irms (A)    P (W)    S (VA)     PF
  CT1     1.204    140.2     146.0  0.960
  ...
```
- **VS1 / VS2**: RMS line voltage on each voltage sensor.
- **Irms**: RMS current through the clamp.
- **P**: real power. **S**: apparent power. **PF**: power factor (P / S).
- **~N missed**: samples dropped during that interval. Should stay at or near 0.

## Database

### Connected to PostgreSQL database
```bash
psql --user postgres
```

### Insert test data into the table
```sql
INSERT INTO powerdata(i0,i1,i2,i3,i4,i5,v0,v1,v2,v3,v4,v5,p0,p1,p2,p3,p4,p5,s0,s1,s2,s3,s4,s5,pf0,pf1,pf2,pf3,pf4,pf5,powerprice) VALUES (3,4,5,6,7,8,120,120,120,120,120,120,300,400,500,600,700,800,360,480,600,720,840,960,1,1,1,1,1,1,11.1);
```
### Fill the table with weeks of realistic history
Generates 6 weeks of made-up household readings (fridge, heat pump, water heater, office, kitchen/lights, laundry on C0-C5), 10 s apart, ending now. Useful for the Forecast page, which needs at least 2 days of history and works best with a few weeks.
```bash
cd backend
npm run seed:history                 # 6 weeks, replaces the previous seed
npm run seed:history -- --days 21    # a different length
npm run seed:history -- --clear      # remove the seeded rows (real readings are kept)
```

---

## Forecast

The **Forecast** page (`/forecast`, button on the dashboard) predicts usage and cost for the next 24 hours, the next 7 days and the rest of the month (projected bill), per device, with an 80% likely range. The chat assistant can run the same forecast through its `forecast_energy` tool ("what will my bill be this month?").

How it works (`backend/src/forecast/`):
- Hourly energy per input is loaded from Postgres (up to 8 weeks).
- Two models per input: a **weekly profile** (recency-weighted average for each hour of the week) and a **ridge regression** on hour of day, weekday/weekend, day of week and recent usage (same hour yesterday / last week, last 24 h average), predicted one hour at a time.
- Both are **backtested** on the most recent days (up to 7) without seeing them; the more accurate one is used, and its errors set the likely ranges and the "daily error" shown.
- Results are cached for 5 minutes. The model itself uses a few MB of memory; most of the time (about 1 s for 6 weeks of 10 s data) is the Postgres query.

Model tests: `cd backend && npm test`
