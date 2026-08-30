<p align="center">
  <strong>⚡🌡️ ThermoFleet EV</strong>
</p>

<p align="center">
  <em>Enterprise Microclimate Navigation & Electrothermal Fleet Dispatch Engine</em>
</p>

<p align="center">
  <img alt="Python" src="https://img.shields.io/badge/Python-3.11+-3776ab?style=flat-square&logo=python&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-0.110+-009688?style=flat-square&logo=fastapi&logoColor=white" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-15+-000000?style=flat-square&logo=next.js&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.x-3178c6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="OSMnx" src="https://img.shields.io/badge/OSMnx-2.x-orange?style=flat-square" />
  <img alt="FortyGuard" src="https://img.shields.io/badge/FortyGuard-API-06b6d4?style=flat-square" />
  <img alt="LangChain" src="https://img.shields.io/badge/LangChain-Agents-1c3c3c?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-green?style=flat-square" />
</p>

<p align="center">
  <a href="https://abdullah-siddique-dev.netlify.app/">Portfolio</a> ·
  <a href="https://github.com/abdullah90907/ThermoFleet-EV">GitHub</a> ·
  <a href="https://www.linkedin.com/in/mr-abdullah-siddique/">LinkedIn</a>
</p>

---

## Executive Summary

**ThermoFleet EV** is a full-stack, AI-powered microclimate navigation platform that fuses **FortyGuard's 20-meter ground-temperature intelligence** with graph-based electrothermal routing to protect EV batteries, optimize HVAC energy consumption, and safeguard drivers operating in extreme urban heat corridors.

### The Problem: Invisible Microclimate Risks

Traditional weather services report ambient air temperature at 2 meters above rooftop level (WMO standard). On a 40°C Phoenix afternoon, asphalt surface temperatures routinely exceed **65°C**. This thermodynamic gap creates invisible hazards:

| Layer | Measurement | Typical Phoenix Value |
|:------|:------------|:----------------------|
| Macro Weather (Rooftop 2m) | Ambient air | 40°C |
| FortyGuard Ground Surface | Asphalt / concrete | 55–68°C |
| EV Battery Pack Proximity | Under-chassis radiant heat | 48–58°C |

**Consequences for EV fleets:**
- **Battery thermal degradation** accelerates exponentially above 40°C surface exposure, reducing pack lifespan by 12–18% annually
- **Auxiliary HVAC cooling** draws 3–5 kW continuously, consuming 8–15% of usable range
- **Driver occupational heat strain** triggers mandatory OSHA rest protocols above cumulative exposure thresholds

ThermoFleet EV solves this by routing fleets through thermally optimized corridors using real-time FortyGuard ground-temperature data.

---

## System Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                     THERMOFLEET EV ARCHITECTURE                     │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ┌──────────────┐    ┌──────────────────────────────────────────┐   │
│  │   FRONTEND    │    │              BACKEND (FastAPI)           │   │
│  │  (Next.js)    │    │                                          │   │
│  │               │    │  ┌────────────────────────────────────┐  │   │
│  │  MapLibre GL  │◄──►│  │  /api/v1/health                   │  │   │
│  │  Thermal Grid │    │  │  /api/v1/thermal/test-grid         │  │   │
│  │  Route Viz    │    │  │  /api/v1/route/calculate           │  │   │
│  │  Telemetry    │    │  │  /api/v1/agent/dispatch            │  │   │
│  │  Agent Chat   │    │  │  /api/v1/agent/chat                │  │   │
│  │               │    │  └──────────┬─────────────────────────┘  │   │
│  └──────────────┘    │             │                             │   │
│                       │  ┌──────────▼─────────────────────────┐  │   │
│                       │  │         SERVICE LAYER               │  │   │
│                       │  │                                     │  │   │
│                       │  │  GraphEngine ─── OSMnx/NetworkX    │  │   │
│                       │  │  SpatialMatcher ── SciPy KD-Tree   │  │   │
│                       │  │  ThermalRouter ── Cost Optimization │  │   │
│                       │  │  FleetAgent ──── LangChain Tools   │  │   │
│                       │  └──────────┬─────────────────────────┘  │   │
│                       │             │                             │   │
│                       │  ┌──────────▼─────────────────────────┐  │   │
│                       │  │      FortyGuard Client (aiohttp)   │  │   │
│                       │  │  ┌─────────┐ ┌────────┐ ┌───────┐ │  │   │
│                       │  │  │Snapshot │ │Persist │ │Exceed │ │  │   │
│                       │  │  │  Grid   │ │ Hours  │ │ Flag  │ │  │   │
│                       │  │  └─────────┘ └────────┘ └───────┘ │  │   │
│                       │  └────────────────────────────────────┘  │   │
│                       └──────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## FortyGuard Temperature API Integration

ThermoFleet EV consumes three critical FortyGuard analysis layers:

### 1. Snapshot Ground Temperature Grid
- **Resolution**: 20-meter spatial cells across the urban bounding box
- **Range**: 32.0°C – 48.0°C realistic surface temperatures
- **Visualization**: GeoJSON polygon grid with heat-gradient coloring

### 2. Thermal Persistence Analysis
- **Metric**: Consecutive hours a cell has maintained temperature above a critical baseline
- **Application**: Identifies chronic heat corridors vs transient thermal events

### 3. Exceedance Flagging
- **Threshold**: Cells exceeding 40°C ground surface temperature
- **Application**: Binary routing constraint for battery-sensitive segments

---

## Electrothermal Graph Routing

### Mathematical Cost Function

For every road segment *e* in the street graph, the electrothermal traversal cost is:

```
W_e = t_e × (1 + α × max(0, T_e − T_threshold)^β)
```

Where:
| Symbol | Description | Default |
|:-------|:------------|:--------|
| `t_e` | Baseline travel time (seconds) | from OSMnx |
| `T_e` | FortyGuard ground surface temperature (°C) | matched via KD-Tree |
| `T_threshold` | Thermal penalty activation threshold | 35.0°C |
| `α` | Thermal sensitivity coefficient | 0.05 |
| `β` | Non-linear heat stress exponent | 1.5 |

### Auxiliary HVAC Battery Cooling Model

```
E_cooling = (time_in_heat_seconds / 3600) × 3.5 kW
```

The 3.5 kW draw represents the auxiliary thermal management system operating at full capacity to maintain battery pack temperature below degradation thresholds.

---

## LangChain Autonomous Dispatch Agent

The AI dispatch agent binds three structured tools:

| Tool | Purpose |
|:-----|:--------|
| `analyze_route_thermal_risk` | Compares fastest vs cool route energy, temperature, and degradation metrics |
| `evaluate_depot_charging_safety` | Assesses DC fast charging thermal safety (150 kW vs 50 kW throttling) |
| `check_driver_heat_strain` | Computes occupational heat index and mandates OSHA rest protocols |

The agent includes a **zero-downtime heuristic fallback** that executes tools deterministically when OpenAI API keys are unset, ensuring full functionality during demos and testing.

---

## Project Structure

```
ThermoFleet-EV/
├── backend/
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py               # FastAPI app, CORS, 5 endpoints
│   │   ├── config.py             # Pydantic BaseSettings
│   │   ├── schemas/
│   │   │   ├── thermal_schema.py # ThermalCell, ThermalGridRequest/Response
│   │   │   ├── task_schema.py    # Async task polling schemas
│   │   │   ├── route_schema.py   # Coordinate, RouteRequest, RouteComparisonResponse
│   │   │   └── agent_schema.py   # AgentChatRequest/Response, DispatchRecommendation
│   │   ├── services/
│   │   │   ├── graph_engine.py   # OSMnx graph caching + synthetic fallback
│   │   │   ├── spatial_matcher.py# SciPy KD-Tree thermal→edge assignment
│   │   │   └── thermal_router.py # Electrothermal cost routing + GeoJSON
│   │   ├── clients/
│   │   │   └── fortyguard_client.py # Async FortyGuard API + mock generator
│   │   └── agents/
│   │       ├── agent_tools.py    # LangChain @tool definitions
│   │       └── fleet_agent.py    # FleetAgent with LLM + heuristic fallback
│   ├── tests/
│   │   ├── test_api.py           # Phase 1 endpoint tests
│   │   ├── test_routing.py       # Phase 2 graph + routing tests
│   │   └── test_agent.py         # Phase 3 agent + tool tests
│   ├── requirements.txt
│   ├── .env.example
│   └── README.md
├── frontend/
│   ├── src/
│   │   ├── app/
│   │   │   ├── layout.tsx        # Root layout with metadata
│   │   │   ├── page.tsx          # Dashboard orchestrator
│   │   │   └── globals.css       # Glassmorphism design system
│   │   ├── components/
│   │   │   ├── Navbar.tsx        # Logo, API status, developer badges
│   │   │   ├── Footer.tsx        # Copyright, hackathon credits
│   │   │   ├── MapCanvas.tsx     # MapLibre GL thermal + route rendering
│   │   │   ├── TelemetryPanel.tsx# Animated HUD metrics
│   │   │   ├── RouteDetails.tsx  # Route comparison drawer
│   │   │   └── AgentChat.tsx     # AI dispatch console
│   │   ├── types/
│   │   │   └── index.ts          # TypeScript API interfaces
│   │   └── lib/
│   │       └── api.ts            # Typed fetch wrappers
│   ├── .env.local.example
│   └── package.json
└── README.md                     # This file
```

---

## Local Setup Guide

### Prerequisites
- Python 3.10+
- Node.js 18+
- npm or yarn

### Backend

```bash
cd backend

# Create and activate virtual environment
python -m venv venv
# Windows PowerShell:
.\venv\Scripts\Activate.ps1
# Linux/macOS:
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Configure environment
cp .env.example .env
# Edit .env with your FortyGuard and OpenAI keys (optional)

# Start the API server
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

### Frontend

```bash
cd frontend

# Install dependencies
npm install

# Configure environment
cp .env.local.example .env.local

# Start the dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) to access the dashboard.
Backend API docs at [http://localhost:8000/docs](http://localhost:8000/docs).

---

## API Reference

| Method | Endpoint | Description |
|:-------|:---------|:------------|
| `GET` | `/api/v1/health` | Service health check and version |
| `POST` | `/api/v1/thermal/test-grid` | Fetch or generate 20m microclimate thermal grid |
| `POST` | `/api/v1/route/calculate` | Calculate fastest vs cool route comparison |
| `POST` | `/api/v1/agent/dispatch` | Autonomous multi-tool fleet dispatch reasoning |
| `POST` | `/api/v1/agent/chat` | Conversational fleet dispatch interface |

### POST `/api/v1/route/calculate`

**Request:**
```json
{
  "origin": { "latitude": 33.4484, "longitude": -112.0740 },
  "destination": { "latitude": 33.4584, "longitude": -112.0640 },
  "vehicle_battery_kwh": 75.0,
  "max_ambient_threshold_c": 35.0
}
```

**Response:** Returns `RouteComparisonResponse` with `fastest_route`, `cool_route`, `energy_saved_kwh`, `degradation_reduction_percent`, `time_difference_seconds`, `recommendation`, and GeoJSON geometries.

### POST `/api/v1/agent/dispatch`

**Request:**
```json
{
  "message": "Dispatch EV van 402 through 44°C heat, driver on 5h shift",
  "origin": { "latitude": 33.4484, "longitude": -112.0740 },
  "destination": { "latitude": 33.4584, "longitude": -112.0640 }
}
```

**Response:** Returns `AgentChatResponse` with natural language reasoning, `DispatchRecommendation` matrix, and `tool_logs` audit trace.

---

## Testing

```bash
cd backend
.\venv\Scripts\python.exe -m pytest
# 17 passed — Phase 1 (API), Phase 2 (Routing), Phase 3 (Agent)
```

---

## Hackathon Challenge Track Alignment

| Track | ThermoFleet EV Contribution |
|:------|:----------------------------|
| **Resilient Cities** | Transforms ground-level thermal intelligence into actionable fleet routing to reduce urban heat exposure for vehicles and drivers |
| **Future Buildings** | Depot charging safety evaluation prevents thermal runaway at covered parking structures with high ground heat |
| **Industrial Logistics** | Electrothermal dispatch optimization directly reduces fleet operating costs through HVAC energy savings and battery preservation |
| **Agentic AI** | LangChain-powered autonomous dispatch agent with multi-tool reasoning and zero-downtime heuristic fallback |

---

## Academic Research Relevance

ThermoFleet EV intersects several active research domains:

- **Cyber-Physical Systems (CPS)**: Sensor-to-actuator feedback loop from microclimate telemetry to fleet control decisions
- **GeoAI & Spatial Computing**: KD-Tree spatial indexing, graph-based shortest path optimization with non-linear cost functions
- **Energy Informatics**: Quantifiable HVAC energy savings and battery thermal degradation modeling
- **Human-Computer Interaction**: Real-time glassmorphism dashboard with animated telemetry for operator situational awareness
- **Occupational Health & Safety**: Computational heat strain index for driver welfare compliance (OSHA guidelines)

---

## Tech Stack

| Layer | Technologies |
|:------|:-------------|
| **Backend** | Python, FastAPI, Pydantic v2, aiohttp, OSMnx, NetworkX, SciPy, Shapely |
| **AI Agent** | LangChain, LangChain-OpenAI, GPT-4o-mini (with heuristic fallback) |
| **Frontend** | Next.js 15, React 19, TypeScript, Tailwind CSS v4, MapLibre GL |
| **Design** | Glassmorphism, Lucide Icons, JetBrains Mono, Inter typeface |
| **Data** | FortyGuard Microclimate API (20m ground-temperature intelligence) |

---

## Developer

<table>
  <tr>
    <td>
      <strong>Abdullah Siddique</strong><br/>
      Full-Stack AI Engineer<br/><br/>
      <a href="https://abdullah-siddique-dev.netlify.app/">🌐 Portfolio</a><br/>
      <a href="https://github.com/abdullah90907/ThermoFleet-EV">💻 GitHub</a><br/>
      <a href="https://www.linkedin.com/in/mr-abdullah-siddique/">🔗 LinkedIn</a>
    </td>
  </tr>
</table>

Built for the **FortyGuard Global AI Hackathon 2026**.

---

<p align="center">
  <sub>© 2026 Abdullah Siddique · ThermoFleet EV v0.1.0</sub>
</p>
