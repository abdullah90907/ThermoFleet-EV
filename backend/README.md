# ThermoFleet EV — Microclimate Navigation & Fleet Dispatch Engine (Phase 1 & Phase 2)

ThermoFleet EV is an enterprise microclimate navigation and electrothermal dispatch platform designed to optimize electric fleet routing, battery longevity, and HVAC efficiency by avoiding extreme urban heat corridors.

---

## 📁 Project Structure

```
backend/
├── app/
│   ├── __init__.py               # Package metadata and version definition
│   ├── main.py                   # FastAPI application, CORS middleware, and API routes
│   ├── config.py                 # Pydantic BaseSettings environment configuration
│   ├── schemas/
│   │   ├── __init__.py
│   │   ├── thermal_schema.py     # ThermalCell, ThermalGridRequest, ThermalGridResponse
│   │   ├── task_schema.py        # TaskSubmissionResponse, TaskStatusResponse
│   │   └── route_schema.py       # Coordinate, RouteRequest, RoutePathSummary, RouteComparisonResponse
│   ├── services/
│   │   ├── __init__.py
│   │   ├── graph_engine.py       # OSMnx network extraction, edge metric calculation & caching
│   │   ├── spatial_matcher.py    # SciPy KD-Tree thermal matching onto road network
│   │   └── thermal_router.py     # Non-linear thermal penalty routing & HVAC cooling estimation
│   └── clients/
│       ├── __init__.py
│       └── fortyguard_client.py  # Asynchronous FortyGuard API client & synthetic generator
├── tests/
│   ├── test_api.py               # Unit tests for Phase 1 endpoints & schemas
│   └── test_routing.py           # Unit tests for Phase 2 spatial graph, KD-Tree & routing
├── requirements.txt              # Core backend dependencies
├── .env.example                  # Template for environment configuration
└── README.md                     # Documentation & startup instructions
```

---

## ⚡ Electrothermal Routing Math & Models

### 1. Dynamic Edge Weight Penalty
For every street segment $e$, the electrothermal traversal cost is modeled as:
$$W_e = t_e \times \left(1 + \alpha \times \max(0, T_e - T_{\text{threshold}})^\beta\right)$$

Where:
- $t_e$: Baseline travel time $(s)$
- $T_e$: Ground surface / ambient microclimate temperature $(^\circ\text{C})$
- $T_{\text{threshold}}$: Thermal threshold (default: $35.0^\circ\text{C}$)
- $\alpha = 0.05$: Sensitivity coefficient
- $\beta = 1.5$: Non-linear thermal stress exponent

### 2. Auxiliary HVAC Battery Cooling Energy
$$E_{\text{cooling}} = \left(\frac{\text{Time In Heat (seconds)}}{3600}\right) \times 3.5\text{ kW}$$

---

## 🚀 Quickstart & Setup

### 1. Prerequisites
- Python 3.10+
- `pip` or virtualenv package manager

### 2. Install Dependencies

```bash
cd backend
pip install -r requirements.txt
```

### 3. Run the API Server

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Interactive API documentation:
- **Swagger UI**: [http://localhost:8000/docs](http://localhost:8000/docs)
- **ReDoc**: [http://localhost:8000/redoc](http://localhost:8000/redoc)

---

## 📡 API Endpoints

### 1. Health Check
- **Endpoint**: `GET /api/v1/health`
- **Response**:
```json
{
  "status": "ok",
  "version": "0.1.0",
  "service": "ThermoFleet EV"
}
```

### 2. Microclimate Thermal Grid
- **Endpoint**: `POST /api/v1/thermal/test-grid`
- **Request Body (Optional)**:
```json
{
  "bbox": [33.4484, -112.0740, 33.4684, -112.0540],
  "resolution": "20m"
}
```

### 3. Electrothermal Route Calculation & Comparison
- **Endpoint**: `POST /api/v1/route/calculate`
- **Request Body**:
```json
{
  "origin": {
    "latitude": 33.4484,
    "longitude": -112.0740
  },
  "destination": {
    "latitude": 33.4584,
    "longitude": -112.0640
  },
  "vehicle_battery_kwh": 75.0,
  "max_ambient_threshold_c": 35.0
}
```
- **Response**:
```json
{
  "fastest_route": {
    "total_distance_meters": 1845.2,
    "total_time_seconds": 147.6,
    "average_temperature_c": 44.8,
    "max_temperature_c": 47.9,
    "battery_cooling_energy_kwh": 0.143,
    "thermal_exposure_score": 24.1,
    "path_coordinates": [...],
    "geojson": {
      "type": "Feature",
      "geometry": { "type": "LineString", "coordinates": [...] },
      "properties": { ... }
    }
  },
  "cool_route": {
    "total_distance_meters": 2012.0,
    "total_time_seconds": 160.9,
    "average_temperature_c": 36.1,
    "max_temperature_c": 38.0,
    "battery_cooling_energy_kwh": 0.038,
    "thermal_exposure_score": 3.2,
    "path_coordinates": [...],
    "geojson": {
      "type": "Feature",
      "geometry": { "type": "LineString", "coordinates": [...] },
      "properties": { ... }
    }
  },
  "energy_saved_kwh": 0.105,
  "degradation_reduction_percent": 86.7,
  "time_difference_seconds": 13.3,
  "recommendation": "RECOMMENDED: Take the Cool Route. Saves 0.105 kWh in auxiliary HVAC draw and reduces battery thermal stress by 86.7% with a delta of 13s."
}
```

---

## 🧪 Testing

Execute full unit and integration test suite:

```bash
pytest
```
