<p align="center">
  <strong>⚡ ThermoFleet EV</strong>
</p>

<p align="center">
  <em>Microclimate-Aware EV Fleet Routing, Battery Thermal Simulation & Autonomous AI Dispatch</em>
</p>

<p align="center">
  <a href="https://thermofleet-ev-production.up.railway.app/"><img alt="Live Demo" src="https://img.shields.io/badge/Live%20Demo-Railway-10B981?style=flat-square&logo=railway&logoColor=white" /></a>
  <img alt="Python" src="https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.141-009688?style=flat-square&logo=fastapi&logoColor=white" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16.3-000000?style=flat-square&logo=next.js&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="MapLibre GL" src="https://img.shields.io/badge/MapLibre%20GL-6.6-396CB2?style=flat-square" />
  <img alt="OSMnx" src="https://img.shields.io/badge/OSMnx-2.1-F97316?style=flat-square" />
  <img alt="LangGraph" src="https://img.shields.io/badge/LangGraph-1.2-1C3C3C?style=flat-square" />
</p>

<p align="center">
  <a href="https://thermofleet-ev-production.up.railway.app/"><strong>🚀 Live App</strong></a> ·
  <a href="https://abdullahsiddique.cv/"><strong>🌐 Portfolio</strong></a> ·
  <a href="https://github.com/abdullah90907"><strong>💻 GitHub</strong></a> ·
  <a href="https://www.linkedin.com/in/mr-abdullah-siddique/"><strong>🔗 LinkedIn</strong></a>
</p>

---

## Overview

**ThermoFleet EV** is a full-stack geospatial fleet operations workspace that combines **live Open-Meteo weather telemetry**, **OSMnx street-network routing**, **multi-stop EV dispatch with discrete battery pack thermal ODE modeling**, **interactive 3D MapLibre GL visualization**, and a **LangChain / LangGraph autonomous dispatch agent**.

It ships as a **single-container Railway production deployment** serving both the Next.js 16 standalone frontend and the FastAPI backend behind one public domain with zero CORS friction.

- **Live Deployment:** [https://thermofleet-ev-production.up.railway.app/](https://thermofleet-ev-production.up.railway.app/)
- **Cities Included:** Phoenix, AZ · Tempe, AZ · Scottsdale, AZ *(plus click-to-add custom delivery stops on the map)*
- **Operating Modes:** `Live Weather` (real Open-Meteo feed) and `Heatwave Replay (44°C)` (36.0–47.5°C summer stress test)

---

## Screenshots

*(Captured directly from the live production deployment at [thermofleet-ev-production.up.railway.app](https://thermofleet-ev-production.up.railway.app/))*

### 1. Multi-Stop Dispatch Workspace (Plan View + Smooth Heatmap + 3D Buildings)
![ThermoFleet EV Dispatch Workspace](docs/screenshots/01-dispatch-workspace.png)
*Docked matte-dark sidebar displaying peak road heat, thermal stress delta, per-vehicle stop manifests with auto-inserted DCFC charge stops, live simulation playback dock (`SimDock`), OpenFreeMap 3D buildings, smooth ground heatmap, and emerald thermal-optimal vs. dashed baseline routing.*

### 2. Extruded H3 3D Thermal Hexes + Telemetry Charts (Battery ODE & 12h Forecast)
![ThermoFleet EV H3 3D Hexes and Charts](docs/screenshots/02-h3-3d-charts.png)
*Resolution-9 extruded H3 hexagons rendered natively in MapLibre GL (`single WebGL context` — zero parallax drift), paired with the discrete battery pack thermal ODE curve (`Optimal vs Base`), traction/HVAC kWh breakdown, OSHA extreme-heat driver alert, and 12-hour probabilistic temperature forecast (`p10–p90` band).*

### 3. Fleet Pack Controls + AI Dispatch Agent Drawer
![ThermoFleet EV Fleet Settings and Dispatch Agent](docs/screenshots/03-ai-agent.png)
*Per-vehicle pack configuration sliders (`Battery Capacity`, `Starting SoC`, `Max Pack Temp Limit`) with live re-optimization, alongside the LangGraph-powered Dispatch Agent drawer featuring quick prompts, Markdown responses, and structured `workspace_actions` that control the map and simulation directly.*

---

## Technical Architecture

ThermoFleet EV runs both tiers inside **one multi-stage Docker container** on Railway: Next.js handles public traffic on `0.0.0.0:$PORT` and proxies `/api/:path*` internally to FastAPI running on `127.0.0.1:8000`.

```mermaid
flowchart LR
  User["Browser Client (MapLibre GL v6 + React 19)"] -->|"HTTPS / same-origin"| Next["Next.js 16 Standalone (0.0.0.0:$PORT)"]

  subgraph Container["Single Railway Container (start.sh supervisor)"]
    Next -->|"rewrite /api/:path* (proxyTimeout: 180s)"| API["FastAPI + Uvicorn (127.0.0.1:8000)"]

    API --> OM["OpenMeteoClient (TTL cache + 16x16 grid)"]
    API --> GE["GraphEngine (OSMnx + disk/mem cache)"]
    API --> SM["SpatialMatcher (SciPy KD-Tree)"]
    API --> TR["ThermalRouter (per-request weights)"]
    API --> FD["FleetDispatcher (clustering + 2-opt + ODE)"]
    API --> TF["ThermalForecaster (Chronos-2 / quantile fallback)"]
    API --> FA["FleetAgent (LangChain create_agent + InMemorySaver)"]
  end

  User -->|"Vector tiles & 3D buildings"| OFM["OpenFreeMap (tiles.openfreemap.org)"]
  OM -->|"Past 48h + 24h forecast"| OMAPI["Open-Meteo API"]
  GE -->|"Street networks"| OSM["OpenStreetMap / Overpass"]
  FA -->|"LLM tool calling"| GROQ["Groq API (llama-3.3-70b-versatile)"]
  FA -->|"DCFC station lookup"| OCM["Open Charge Map API (Phoenix fallback)"]
```

### Single-Service Railway Process Architecture
- **[Dockerfile](Dockerfile)** *(repo root, multi-stage)*:
  - **Stage 1 (`node:22-bookworm-slim`)**: Runs `npm ci` and `npm run build` with `ENV NEXT_PUBLIC_API_URL=""` (`output: "standalone"`).
  - **Stage 2 (`python:3.12-slim-bookworm`)**: Installs `libstdc++6` for the copied `node` binary, installs `backend/requirements.txt`, copies `backend/app`, `/usr/local/bin/node`, `.next/standalone`, `.next/static`, `public/` *(including vendored `public/maplibre/` workers)*, and `start.sh`.
- **[start.sh](start.sh)**: Supervises `uvicorn app.main:app --host 127.0.0.1 --port 8000` and `HOSTNAME=0.0.0.0 PORT=${PORT:-8080} node server.js`. Uses `wait -n` and `trap cleanup EXIT INT TERM` so if either process exits, the container exits cleanly and Railway restarts it.
- **[frontend/next.config.ts](frontend/next.config.ts)**: Configures `output: "standalone"`, `experimental.proxyTimeout: 180000`, and `/api/:path*` → `http://127.0.0.1:8000/api/:path*`.
- **[frontend/src/lib/api.ts](frontend/src/lib/api.ts)**: Uses nullish coalescing (`??`) so `""` enables same-origin requests in production while unset local dev still targets `http://localhost:8000`.
- **[.dockerignore](.dockerignore)**: Excludes `.env*` *(preventing local `frontend/.env.local` from overriding `NEXT_PUBLIC_API_URL=""` during image builds)*, `node_modules`, `.next`, `venv`, caches, and `.git`.

---

## Core Engineering Modules & Methodology

### 1. Microclimate Grid (`backend/app/clients/open_meteo_client.py`)
- Fetches live + past 48h + 24h forecast hourly weather (`temperature_2m`, `relative_humidity_2m`, `wind_speed_10m`, `shortwave_radiation`) from Open-Meteo with a **5-minute TTL cache**.
- Builds a `16 × 16` (**256-cell**) spatial grid combining live ambient temperature, solar surface offset (`shortwave_radiation × 0.008`), wind cooling (`min(2.0, wind_speed × 0.05)`), and a deterministic urban core/corridor/shaded-pocket gradient so routing always has realistic corridor gradients.
- When `heatwave_replay=true`, the backend scales cells via `scale_cells_for_heatwave(cells, 36.0, 47.5)` **before** edge matching and Dijkstra routing so sidebar KPIs, route deltas, and thermal layers stay 100% consistent.

### 2. Non-Mutating Spatial Matching & Electrothermal Routing (`spatial_matcher.py`, `thermal_router.py`)
- **Non-mutating design:** Cached `MultiDiGraph` instances from `GraphEngine` are never mutated in place; `spatial_matcher.match_temperatures_to_edges()` returns a per-request telemetry dict via **SciPy KD-Tree**, and `thermal_router` evaluates per-request edge weight callables.
- **Electrothermal edge cost:**

  $$W_e = t_e \cdot \left(1 + \alpha \cdot \max(0, T_e - T_{\text{threshold}})^\beta\right)$$

  with defaults `α = 0.05`, `β = 2.0`, and `T_threshold = 35.0°C` (or user-supplied threshold).
- **Offloaded execution:** Blocking OSMnx, NetworkX, KD-Tree, dispatch optimization, and agent calls execute via `asyncio.to_thread()` inside FastAPI so the event loop stays responsive.

### 3. Multi-Stop Fleet Dispatcher & Battery Thermal ODE (`fleet_dispatcher.py`)
- **Angular clustering** assigns delivery stops across EV vans (`EV-401`, `EV-402`, `EV-403`).
- **2-opt tour ordering** orders each vehicle's delivery stops before querying **leg-by-leg real street routing** on the OSMnx graph (`dist_radius` clamped to `3000–3800 m` for predictable cold-load latency).
- **DC fast-charger insertion & thermal throttling:** Evaluates charging at nearby stations (`150 kW` nominal, automatically throttled to **`50 kW`** when ground surface temperature exceeds **`40°C`**).
- **Discrete battery pack thermal ODE (`_step_battery_ode`):** Tracks pack temperature evolution along both optimal and shortest-path baselines, reporting traction kWh, HVAC kWh, SoC trajectory, peak pack °C, and OSHA heat-strain alerts.

### 4. Probabilistic 12-Hour Forecasting (`thermal_forecaster.py`)
- Lazy-loads **`amazon/chronos-2`** on CPU when `chronos-forecasting` is installed (`backend/requirements-ml.txt`).
- To keep Railway container images small and builds fast (avoiding ~2.5 GB of PyTorch/HuggingFace dependencies in the default image), `chronos-forecasting>=2.0` is separated into `backend/requirements-ml.txt`. Without it, the service automatically returns a **deterministic diurnal quantile fallback** (`p10`, `p50`, `p90`) clearly labeled `forecast_source: "FALLBACK"`.

### 5. Autonomous AI Dispatch Agent (`fleet_agent.py`, `agent_tools.py`)
- Built with **LangChain v1 `create_agent`** + **LangGraph `InMemorySaver`** (`thread_id` mapped from `conversation_id` for multi-turn memory) using Groq **`llama-3.3-70b-versatile`**.
- Binds three structured tools:
  - `analyze_route_thermal_risk`
  - `evaluate_depot_charging_safety` *(Open Charge Map API lookup with cached Phoenix DCFC fallback)*
  - `check_driver_heat_strain`
- Returns both Markdown reasoning and structured **`workspace_actions`** (`set_city`, `set_heatwave`, `select_vehicle`, `reoptimize`, `sim_control`) that drive the map and playback dock directly from chat.
- Falls back cleanly to deterministic tool execution (`agent_source: "FALLBACK"`) when `GROQ_API_KEY` is unset or unreachable.

### 6. 3D Geospatial Frontend (`frontend/src/components/`)
- **Single WebGL Context (`MapCanvas.tsx`)**: Native **MapLibre GL v6.6.0** with **OpenFreeMap** dark vector tiles and real `openmaptiles` **3D building extrusions** — replacing an earlier deck.gl overlay to eliminate 3D parallax drift between elevated paths and ground pins.
- **Vendored Worker for Next.js 16**: `public/maplibre/maplibre-gl-worker.mjs` and `maplibre-gl-shared.mjs` loaded via `setWorkerUrl("/maplibre/maplibre-gl-worker.mjs")` so Web Workers run reliably in production standalone builds.
- **3-Way Thermal Toggle:** `Heat` (smooth ground heatmap) · `H3 3D` (resolution-9 extruded hexagons via `h3-js`) · `Off`, plus `3D View`, `Buildings`, `Routes`, `Chargers`, `Add Stop` mode, click-to-focus EV tracking, and `Follow`.
- **Finite Playback Simulator (`fleetSim.ts`, `SimDock.tsx`):** Smooth timestamp interpolation along computed routes (`Play / Pause / Reset`, `1x / 5x / 15x / 30x`, timeline scrubber, live event readout) stopping cleanly at the end of the shift.
- **Exportable Shift Plans (`DispatchPanel.tsx`):** Recharts ODE `LineChart`, 12h forecast `AreaChart`, editable pack settings, and one-click JSON shift-plan export.

---

## API Reference

| Method | Endpoint | Purpose |
|:-------|:---------|:--------|
| `GET` | `/api/v1/health` | Service status, version, and honest subsystem flags (`data_source`, `agent_source`, `forecast_source`, `charger_source`) |
| `GET` | `/api/v1/thermal/forecast?city=Phoenix` | 12-hour quantile temperature forecast (`p10`, `p50`, `p90`) + walk-forward `backtest` (`MAE`, `RMSE`, `PICP 80%`) |
| `POST` | `/api/v1/thermal/test-grid` | 256-cell thermal grid (`city`, `bbox`, `layer_mode`: `hybrid` or `uniform_live`, `heatwave_replay`) |
| `POST` | `/api/v1/route/calculate` | Fastest vs. cool route comparison (`hour`, `heatwave_replay`, battery config) |
| `POST` | `/api/v1/dispatch/optimize` | Multi-stop EV clustering, 2-opt tour, SoC/thermal-only DCFC stops, baseline comparison & ODE timeline |
| `GET` | `/api/v1/research/benchmark` | Reproducible fixed-seed multi-trip ablation (`Shortest` vs `uniform_live` vs `hybrid`, Arrhenius ratio) |
| `POST` | `/api/v1/agent/dispatch` | Autonomous multi-tool dispatch reasoning + safety-guarded `workspace_actions` |
| `POST` | `/api/v1/agent/chat` | Conversational multi-turn dispatch interface (`conversation_id` memory) |

### Example: `GET /api/v1/health` (Live Production Response)
```json
{
  "status": "ok",
  "version": "0.1.0",
  "service": "ThermoFleet EV",
  "data_source": "LIVE",
  "provider": "open-meteo",
  "agent_source": "FALLBACK"
}
```

### Example: `POST /api/v1/route/calculate`
```json
{
  "origin": { "latitude": 33.4484, "longitude": -112.0740 },
  "destination": { "latitude": 33.4684, "longitude": -112.0540 },
  "vehicle_battery_kwh": 75.0,
  "max_ambient_threshold_c": 40.0,
  "heatwave_replay": true
}
```

---

## Verification Results & Engineering Honesty

### Automated Checks Executed
| Check | Command | Result |
|:------|:--------|:-------|
| Backend test suite | `pytest -q` | **`26 passed`** (17 API/routing/agent + 9 physics/ODE/decomposition/determinism/guardrail tests) |
| Frontend typecheck | `npx tsc --noEmit` | **0 errors** (exit `0`) |
| Frontend lint | `npm run lint` | **0 errors, 0 warnings** (exit `0`) |
| Standalone production build | `npm run build` | **Succeeded** (`output: "standalone"`, `proxyTimeout: 180000`) |
| Combined proxy test (`PORT=8080` → `127.0.0.1:8000`) | `GET /`, `GET /api/v1/health`, `POST /api/v1/route/calculate` | **All `HTTP 200 OK`** |
| Live Railway healthcheck | `GET https://thermofleet-ev-production.up.railway.app/api/v1/health` | **`HTTP 200 OK` (`data_source: "LIVE"`)** |
| Live Railway UI | `GET https://thermofleet-ev-production.up.railway.app/` | **`HTTP 200 OK`** *(screenshots above)* |

### Reproducible Benchmark Results (`docs/benchmark_phoenix_seed42.json`)
Executed on the real Phoenix OSMnx graph (`seed=42`, `n_trips=12`, `75 kWh`, `heatwave_replay=true`, validated against real **Open-Meteo July 18–20, 2023 Phoenix archive peak `46.9°C` / `947 W/m²` solar**):

| Metric | Shortest Path | ThermoFleet (`uniform_live`) | ThermoFleet (`hybrid`) |
|:-------|:--------------|:-----------------------------|:-----------------------|
| Trips diverging from shortest path | — | **`0.0%`** *(single city-wide temp)* | **`66.7%`** *(8 / 12 trips)* |
| Mean avg road temperature | `42.26°C` | `44.00°C` | **`41.34°C`** (**`-0.93°C`**, max **`-5.19°C`**) |
| Mean peak road temperature | `45.57°C` | `44.00°C` | **`45.01°C`** (**`-0.56°C`**) |
| Mean Arrhenius stress reduction (`Ea=31.5 kJ/mol`) | — | `0.0%` | **`3.33%`** |
| Mean net energy saved / time delta | — | `0.0 kWh` / `0.0 s` | **`0.016 kWh`** / **`+11.3 s`** |

- **Real vs. Synthetic Grid Decomposition (live Phoenix snapshot):** Open-Meteo baseline `10.3°C` (`0.0 W/m²` solar, `7.6 km/h` wind) vs. synthetic urban gradient range **`[-2.12°C, +7.24°C]`**.
- **Walk-Forward Forecast Backtest (fallback vs. real 72h Open-Meteo history, 10 origins / 120 points):** **`MAE = 3.06°C`**, **`RMSE = 4.22°C`**, **`80% PICP coverage = 45.8%`** *(under-dispersed — clearly flagged as `FALLBACK` in both UI and API)*.

### Transparent Status of Data & Fallbacks
Every surface flags its actual origin rather than hiding fallbacks:

| Component | Current Status | Notes |
|:----------|:---------------|:------|
| Open-Meteo Weather Feed | **LIVE** | Free hourly live + 48h history + 24h forecast (5-min TTL cache) |
| OSMnx Street Routing & OpenFreeMap 3D | **LIVE** | Real drivable street graphs + real vector 3D buildings |
| 256-cell Urban Heat Field | **Hybrid (LIVE + Synthetic Gradient)** | Driven by live Open-Meteo ambient/solar/wind + deterministic urban corridor/shaded-pocket model (not yet OSM land-use albedo) |
| Heatwave Replay (`44°C`) | **SIM** | Scales the thermal grid into `36.0–47.5°C` before routing (not yet historical archive replay) |
| 12h Quantile Forecast | **FALLBACK** *(unless `requirements-ml.txt` installed)* | Uses deterministic diurnal quantile fallback when `torch`/`chronos` are omitted from the lean Railway image |
| AI Dispatch Agent | **FALLBACK** on Railway *(LIVE locally with `GROQ_API_KEY`)* | Executes tools deterministically until `GROQ_API_KEY` is added in Railway Variables |
| EV Charger Stations | **Fallback list** *(unless `OPENCHARGEMAP_API_KEY` set)* | Falls back cleanly to 3 cached Phoenix DCFC stations |
| Legacy `FortyGuardClient` | Present, inactive | Kept in `backend/app/clients/fortyguard_client.py` (Open-Meteo is primary) |

---

## Tech Stack

| Layer | Technologies |
|:------|:-------------|
| **Frontend** | Next.js 16.3.3 (Turbopack, standalone), React 19.2, TypeScript 5.9, Tailwind CSS v4, MapLibre GL 6.6, `h3-js` 4.5, Recharts 3.11, `react-markdown`, Lucide Icons |
| **Backend** | Python 3.12, FastAPI 0.141, Uvicorn 0.52, Pydantic v2, httpx, aiohttp, OSMnx 2.1, NetworkX 3.6, SciPy 1.18, Shapely 2.1, GeoPandas 1.1, pandas 3.0 |
| **AI & Agents** | LangChain 1.3 (`create_agent`), LangGraph 1.2 (`InMemorySaver`), `langchain-groq` (`llama-3.3-70b-versatile`), optional `chronos-forecasting>=2.0` (`requirements-ml.txt`) |
| **Geospatial & Data** | Open-Meteo API, OpenStreetMap / Overpass, OpenFreeMap vector tiles (3D buildings), Open Charge Map API |
| **Deployment** | Single-container multi-stage Docker (`node:22-bookworm-slim` + `python:3.12-slim-bookworm`), `start.sh` supervisor, Railway |

---

## Project Structure

```text
ThermoFleet-EV/
├── Dockerfile                    # Single-service multi-stage Railway image (root)
├── start.sh                      # Supervisor: uvicorn (127.0.0.1:8000) + Next (0.0.0.0:$PORT)
├── .dockerignore                 # Excludes .env*, node_modules, venv, caches, .git
├── RAILWAY_DEPLOY.md             # Split-service deployment notes & Railway IaC reference
├── docs/
│   └── screenshots/              # Live production screenshots (1440×900)
│       ├── 01-dispatch-workspace.png
│       ├── 02-h3-3d-charts.png
│       └── 03-ai-agent.png
├── backend/
│   ├── Dockerfile                # Standalone backend image (for split-service deploys)
│   ├── requirements.txt          # Lean runtime dependencies (pinned floors)
│   ├── requirements-ml.txt       # Optional Chronos-2 / PyTorch ML dependency
│   ├── .env.example
│   ├── app/
│   │   ├── main.py               # FastAPI app, CORS, 7 endpoints, asyncio.to_thread
│   │   ├── config.py             # Pydantic BaseSettings (ALLOWED_ORIGINS, API keys)
│   │   ├── clients/
│   │   │   ├── open_meteo_client.py   # Primary live weather + 256-cell thermal grid
│   │   │   └── fortyguard_client.py   # Legacy FortyGuard API client
│   │   ├── services/
│   │   │   ├── graph_engine.py        # OSMnx graph fetch & cache
│   │   │   ├── spatial_matcher.py     # Non-mutating SciPy KD-Tree matching
│   │   │   ├── thermal_router.py      # Electrothermal cost routing & replay scaling
│   │   │   ├── fleet_dispatcher.py    # Multi-stop clustering, 2-opt, DCFC & ODE
│   │   │   └── thermal_forecaster.py  # Lazy Chronos-2 + deterministic quantile fallback
│   │   ├── agents/
│   │   │   ├── agent_tools.py         # Structured LangChain tools + charger lookup
│   │   │   └── fleet_agent.py         # LangGraph ReAct agent + workspace_actions
│   │   └── schemas/                   # Pydantic request/response schemas
│   └── tests/                         # 17 automated pytest tests
└── frontend/
    ├── Dockerfile                # Standalone frontend image (for split-service deploys)
    ├── next.config.ts            # output: "standalone", proxyTimeout, /api/* rewrites
    ├── public/maplibre/          # Vendored MapLibre v6 ESM worker (keep tracked)
    ├── src/
    │   ├── app/
    │   │   ├── layout.tsx        # SEO & OpenGraph metadata
    │   │   ├── page.tsx          # Workspace orchestrator & finite sim loop
    │   │   └── globals.css       # Matte dark theme & MapLibre control styles
    │   ├── components/
    │   │   ├── Navbar.tsx        # City selector, Live/Replay toggle, author links, status
    │   │   ├── DispatchPanel.tsx # Plan / Charts / Fleet tabs, ODE & forecast charts, export
    │   │   ├── MapCanvas.tsx     # MapLibre GL v6 3D buildings, Heat / H3 3D, routes, stops
    │   │   ├── SimDock.tsx       # Play/Pause/Reset, speed controls, timeline scrubber
    │   │   └── AgentChat.tsx     # Markdown AI drawer + workspace_actions chips
    │   ├── lib/
    │   │   ├── api.ts            # Same-origin-safe typed fetch wrappers (?? operator)
    │   │   └── fleetSim.ts       # City manifests & finite route interpolation
    │   └── types/index.ts        # Shared TypeScript interfaces
    └── package.json
```

---

## Local Development Setup

### Prerequisites
- Python **3.11+** (3.12 recommended)
- Node.js **20.9+** (22 LTS recommended)

### 1. Backend (FastAPI on `:8000`)
```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1     # macOS/Linux: source venv/bin/activate
pip install -r requirements.txt
Copy-Item .env.example .env     # Optional: add GROQ_API_KEY / OPENCHARGEMAP_API_KEY
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
*(Optional heavy ML install for live `amazon/chronos-2` inference: `pip install -r requirements-ml.txt`.)*

### 2. Frontend (Next.js on `:3000`)
```powershell
cd frontend
npm ci
Copy-Item .env.local.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:8000
npm run dev
```
- UI: [http://localhost:3000](http://localhost:3000)
- OpenAPI docs: [http://localhost:8000/docs](http://localhost:8000/docs)

### 3. Run Tests & Checks
```powershell
# Backend
cd backend
.\venv\Scripts\python.exe -m pytest -q

# Frontend
cd frontend
npx tsc --noEmit
npm run lint
npm run build
```

---

## Deploying to Railway (Single Service — Recommended)

1. Push this repo to GitHub.
2. In Railway, click **New Project → Deploy from GitHub repo** and select `ThermoFleet-EV`.
3. Keep **Root Directory** at **`/`** (blank / repo root) — Railway automatically builds the root **[Dockerfile](Dockerfile)**.
4. Leave `NEXT_PUBLIC_API_URL` **unset** (so the build-time `""` activates same-origin `/api/*` proxying).
5. Add optional runtime variables under **Variables**:
   - `GROQ_API_KEY` — enables live `llama-3.3-70b-versatile` reasoning (`agent_source: "LIVE"`)
   - `OPENCHARGEMAP_API_KEY` — enables live Open Charge Map station lookups
   - `DEFAULT_CITY` — defaults to `Phoenix, AZ`
6. Generate a public domain under **Settings → Networking** and open `/api/v1/health` to verify.

*(Note: optional `backend/Dockerfile` and `frontend/Dockerfile` remain available if you ever prefer a 2-service split deployment — see [RAILWAY_DEPLOY.md](RAILWAY_DEPLOY.md). Also remember to keep `frontend/public/maplibre/` tracked in Git; it is required by MapLibre GL v6 in production.)*

---

## Author

**Abdullah Siddique** — Full-Stack & AI Engineer

- 🌐 **Portfolio:** [https://abdullahsiddique.cv/](https://abdullahsiddique.cv/)
- 💻 **GitHub:** [https://github.com/abdullah90907](https://github.com/abdullah90907)
- 🔗 **LinkedIn:** [https://www.linkedin.com/in/mr-abdullah-siddique/](https://www.linkedin.com/in/mr-abdullah-siddique/)
- 🚀 **Live Demo:** [https://thermofleet-ev-production.up.railway.app/](https://thermofleet-ev-production.up.railway.app/)

---

<p align="center">
  <sub>© 2026 Abdullah Siddique · ThermoFleet EV v0.1.0</sub>
</p>
