"""ThermoFleet EV FastAPI Application.

Enterprise microclimate navigation, electrothermal fleet dispatch, and autonomous AI reasoning engine.
"""

import asyncio
import math
import os
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app import __version__
from app.agents.fleet_agent import fleet_agent
from app.clients.fortyguard_client import FortyGuardClient
from app.clients.open_meteo_client import open_meteo_client, resolve_city_coords
from app.config import settings
from app.schemas.agent_schema import AgentChatRequest, AgentChatResponse
from app.schemas.route_schema import RouteComparisonResponse, RouteRequest
from app.schemas.thermal_schema import ThermalGridRequest, ThermalGridResponse
from app.services.benchmark import run_benchmark, run_sensitivity_sweep
from app.services.fleet_dispatcher import (
    DispatchOptimizeRequest,
    DispatchOptimizeResponse,
    optimize_dispatch,
)
from app.services.graph_engine import graph_engine
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_forecaster import (
    MODEL_NAME as CHRONOS_MODEL_NAME,
    backtest_fallback_forecast,
    forecast_temperature_12h,
    history_records_to_dataframe,
)
from app.services.thermal_router import scale_cells_for_heatwave, thermal_router

# Singleton FortyGuard client instance
fortyguard_client = FortyGuardClient()


class ThermalGridRequestExt(ThermalGridRequest):
    """Thermal grid request extended with optional city name and heatwave replay flag."""

    city: Optional[str] = Field(
        default=None, description="Optional city label overriding DEFAULT_CITY"
    )
    heatwave_replay: bool = Field(
        default=False,
        description="Scale grid into Phoenix summer heatwave (36.0–47.5°C) when true",
    )


class ThermalGridResponseExt(ThermalGridResponse):
    """Thermal grid response extended with explicit data_source flag."""

    data_source: str = Field(
        default="SIM", description="Origin of thermal telemetry: LIVE, SIM, or FALLBACK"
    )


class RouteRequestExt(RouteRequest):
    """Route request extended with optional hour of day (0-23) and heatwave replay flag."""

    hour: Optional[int] = Field(
        default=None,
        ge=0,
        le=23,
        description="Optional hour of day (0-23) for dynamic diurnal thermal scaling",
    )
    heatwave_replay: bool = Field(
        default=False,
        description="Scale thermal grid into Phoenix summer heatwave (36.0–47.5°C) before routing",
    )


class RouteComparisonResponseExt(RouteComparisonResponse):
    """Route comparison response extended with explicit data_source flag."""

    data_source: str = Field(
        default="SIM", description="Origin of thermal telemetry: LIVE, SIM, or FALLBACK"
    )


class ThermalForecastPoint(BaseModel):
    """Single hourly quantile forecast point from Chronos-2."""

    hour: str
    timestamp: str
    p10: float
    p50: float
    p90: float


class ThermalForecastResponse(BaseModel):
    """12-hour probabilistic temperature forecast response."""

    city: str
    model: str = CHRONOS_MODEL_NAME
    data_source: str = "SIM"
    forecast_source: str = "FALLBACK"
    horizon_hours: int = 12
    forecast: List[ThermalForecastPoint]
    backtest: Optional[Dict[str, Any]] = None


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage application lifecycle resources."""
    yield
    await fortyguard_client.close()


app = FastAPI(
    title="ThermoFleet EV Backend API",
    description="Enterprise Microclimate Navigation, Electrothermal Routing, and Autonomous AI Dispatch Engine",
    version=__version__,
    lifespan=lifespan,
)

# Configure CORS Middleware from ALLOWED_ORIGINS env var
_raw_origins = [
    origin.strip().rstrip("/")
    for origin in settings.ALLOWED_ORIGINS.split(",")
    if origin.strip()
]
_allowed_origins = _raw_origins if _raw_origins else ["*"]
_allow_credentials = "*" not in _allowed_origins

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get(
    "/api/v1/health",
    tags=["System"],
    summary="Service Health Check",
    response_model=Dict[str, Any],
    status_code=status.HTTP_200_OK,
)
async def health_check() -> Dict[str, Any]:
    """Return API operational status, version, and honest data source flags for each subsystem."""
    data_source = await open_meteo_client.check_reachable()
    ocm_key = settings.OPENCHARGEMAP_API_KEY or os.getenv("OPENCHARGEMAP_API_KEY")
    return {
        "status": "ok",
        "version": __version__,
        "service": "ThermoFleet EV",
        "data_source": data_source,
        "provider": "open-meteo",
        "agent_source": fleet_agent.data_source,
        "forecast_source": "FALLBACK",
        "charger_source": "LIVE" if ocm_key else "FALLBACK",
    }


@app.get(
    "/api/v1/thermal/forecast",
    tags=["Thermal Intelligence"],
    summary="12-Hour Probabilistic Thermal Forecast (Chronos-2)",
    response_model=ThermalForecastResponse,
    status_code=status.HTTP_200_OK,
)
async def thermal_forecast(
    city: str = Query(default="Phoenix", description="City name for thermal forecast")
) -> ThermalForecastResponse:
    """Fetch 48h Open-Meteo history and return Chronos-2 12-hour quantile forecast (p10/p50/p90)."""
    try:
        city_label, lat, lng = resolve_city_coords(city)
        records, data_source = await open_meteo_client.fetch_hourly_weather(lat, lng)
        history_df = history_records_to_dataframe(records, item_id=city_label)
        points, forecast_source = await asyncio.to_thread(
            forecast_temperature_12h, history_df, 12
        )
        bt = await asyncio.to_thread(backtest_fallback_forecast, records, 12, 4)
        return ThermalForecastResponse(
            city=city_label,
            model=CHRONOS_MODEL_NAME,
            data_source=data_source,
            forecast_source=forecast_source,
            horizon_hours=len(points),
            forecast=[ThermalForecastPoint(**p) for p in points],
            backtest=bt,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Thermal forecast failed: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/thermal/test-grid",
    tags=["Thermal Intelligence"],
    summary="Generate or Fetch Microclimate Thermal Grid",
    response_model=ThermalGridResponseExt,
    status_code=status.HTTP_200_OK,
)
async def test_grid(
    request: Optional[ThermalGridRequestExt] = None,
    heatwave_replay: bool = Query(
        default=False,
        description="Scale thermal grid to Phoenix summer heatwave (36.0–47.5°C)",
    ),
) -> ThermalGridResponseExt:
    """Retrieve high-density microclimate thermal grid telemetry from Open-Meteo."""
    try:
        bbox = request.bbox if request and request.bbox else settings.DEFAULT_BBOX
        resolution = request.resolution if request and request.resolution else "20m"
        city = request.city if request else None
        layer_mode = request.layer_mode if request and request.layer_mode else "hybrid"
        replay = bool(heatwave_replay or (request and request.heatwave_replay))

        response, data_source = await open_meteo_client.get_heat_intelligence(
            bbox=bbox, resolution=resolution, city=city, layer_mode=layer_mode
        )
        if replay:
            scaled_cells = scale_cells_for_heatwave(response.cells, 36.0, 47.5)
            response = response.model_copy(update={"cells": scaled_cells})
            data_source = "SIM"

        return ThermalGridResponseExt(
            **response.model_dump(),
            data_source=data_source,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate microclimate thermal grid: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/route/calculate",
    tags=["Electrothermal Routing"],
    summary="Calculate and Compare Fastest vs Cool Routes",
    response_model=RouteComparisonResponseExt,
    status_code=status.HTTP_200_OK,
)
async def calculate_route(request: RouteRequestExt) -> RouteComparisonResponseExt:
    """Calculate and compare fastest standard route vs thermal-optimized cool route."""
    try:
        origin = request.origin
        destination = request.destination

        center_lat = (origin.latitude + destination.latitude) / 2.0
        center_lng = (origin.longitude + destination.longitude) / 2.0

        dlat = (destination.latitude - origin.latitude) * 111000.0
        dlon = (
            (destination.longitude - origin.longitude)
            * 111000.0
            * math.cos(math.radians(center_lat))
        )
        trip_distance_meters = math.sqrt(dlat**2 + dlon**2)
        dist_radius = max(3000, int(trip_distance_meters / 2.0 + 2000))

        buffer_deg = (dist_radius / 111000.0) * 1.2
        bbox = [
            round(center_lat - buffer_deg, 6),
            round(center_lng - buffer_deg, 6),
            round(center_lat + buffer_deg, 6),
            round(center_lng + buffer_deg, 6),
        ]

        # 1. Load or fetch spatial road graph off the event loop
        graph = await asyncio.to_thread(
            graph_engine.load_or_fetch_graph,
            center_lat,
            center_lng,
            dist_radius,
        )

        # 2. Fetch microclimate thermal intelligence from Open-Meteo primary provider
        thermal_response, data_source = await open_meteo_client.get_heat_intelligence(
            bbox=bbox, resolution="20m", hour=request.hour
        )
        thermal_cells = thermal_response.cells
        if request.heatwave_replay:
            thermal_cells = scale_cells_for_heatwave(thermal_cells, 36.0, 47.5)
            data_source = "SIM"

        # 3. Non-mutating KD-Tree matching off the event loop
        edge_telemetry = await asyncio.to_thread(
            spatial_matcher.match_temperatures_to_edges,
            graph,
            thermal_cells,
        )

        # 4. Compute standard vs cool routes with per-request weights off the event loop
        # (Open-Meteo already selected the requested hour observation, so pass hour=None to avoid double scaling)
        comparison = await asyncio.to_thread(
            thermal_router.calculate_routes,
            origin,
            destination,
            graph,
            request.vehicle_battery_kwh,
            request.max_ambient_threshold_c,
            edge_telemetry,
            None,
        )

        return RouteComparisonResponseExt(
            **comparison.model_dump(),
            data_source=data_source,
        )

    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Route calculation failed: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/dispatch/optimize",
    tags=["Multi-Stop Dispatch"],
    summary="Optimize Multi-Stop Electrothermal Fleet Dispatch",
    response_model=DispatchOptimizeResponse,
    status_code=status.HTTP_200_OK,
)
async def dispatch_optimize(request: DispatchOptimizeRequest) -> DispatchOptimizeResponse:
    """Cluster and order delivery stops across EV vans, insert DCFC charge stops, and simulate battery ODE."""
    try:
        all_coords = [request.depot] + [s.coordinate for s in request.stops]
        lats = [c.latitude for c in all_coords]
        lngs = [c.longitude for c in all_coords]
        center_lat = (min(lats) + max(lats)) / 2.0
        center_lng = (min(lngs) + max(lngs)) / 2.0

        dlat = (max(lats) - min(lats)) * 111000.0
        dlon = (max(lngs) - min(lngs)) * 111000.0 * math.cos(math.radians(center_lat))
        span_m = math.sqrt(dlat**2 + dlon**2)
        dist_radius = max(3000, min(3800, int(span_m / 2.0 + 1200)))

        buffer_deg = (dist_radius / 111000.0) * 1.15
        bbox = [
            round(center_lat - buffer_deg, 6),
            round(center_lng - buffer_deg, 6),
            round(center_lat + buffer_deg, 6),
            round(center_lng + buffer_deg, 6),
        ]

        graph = await asyncio.to_thread(
            graph_engine.load_or_fetch_graph,
            center_lat,
            center_lng,
            dist_radius,
        )

        thermal_response, data_source = await open_meteo_client.get_heat_intelligence(
            bbox=bbox, resolution="20m", city=request.city, hour=request.hour
        )
        thermal_cells = thermal_response.cells
        if request.heatwave_replay:
            thermal_cells = scale_cells_for_heatwave(thermal_cells, 36.0, 47.5)
            data_source = "SIM"

        edge_telemetry = await asyncio.to_thread(
            spatial_matcher.match_temperatures_to_edges,
            graph,
            thermal_cells,
        )

        return await asyncio.to_thread(
            optimize_dispatch,
            request,
            graph,
            thermal_cells,
            edge_telemetry,
            data_source,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Multi-stop dispatch optimization failed: {str(exc)}",
        ) from exc


@app.get(
    "/api/v1/research/benchmark",
    tags=["Research & Evaluation"],
    summary="Deterministic Multi-Trip Ablation Benchmark (Shortest vs Uniform Live vs Hybrid)",
    response_model=Dict[str, Any],
    status_code=status.HTTP_200_OK,
)
async def research_benchmark(
    city: str = Query(default="Phoenix, AZ", description="City name"),
    n_trips: int = Query(default=12, ge=3, le=30, description="Number of seeded OD pairs"),
    seed: int = Query(default=42, description="Deterministic RNG seed for reproducibility"),
    heatwave_replay: bool = Query(
        default=True, description="Evaluate under Phoenix summer heatwave scaling (36.0–47.5°C)"
    ),
) -> Dict[str, Any]:
    """Run reproducible ablation benchmark comparing Shortest Path, Uniform Live, and Hybrid Thermal routing."""
    try:
        city_label, center_lat, center_lng = resolve_city_coords(city)
        dist_radius = 3000
        buffer_deg = (dist_radius / 111000.0) * 1.15
        bbox = [
            round(center_lat - buffer_deg, 6),
            round(center_lng - buffer_deg, 6),
            round(center_lat + buffer_deg, 6),
            round(center_lng + buffer_deg, 6),
        ]

        graph = await asyncio.to_thread(
            graph_engine.load_or_fetch_graph,
            center_lat,
            center_lng,
            dist_radius,
        )
        hyb_resp, data_source = await open_meteo_client.get_heat_intelligence(
            bbox=bbox, resolution="20m", city=city_label, layer_mode="hybrid"
        )
        uni_resp, _ = await open_meteo_client.get_heat_intelligence(
            bbox=bbox, resolution="20m", city=city_label, layer_mode="uniform_live"
        )
        osm_resp, _ = await asyncio.to_thread(
            lambda: (
                open_meteo_client.build_thermal_grid(
                    records=open_meteo_client.fetch_hourly_weather_sync(center_lat, center_lng)[0],
                    bbox=bbox,
                    resolution="20m",
                    city=city_label,
                    layer_mode="osm_map",
                ),
                None,
            )
        )
        return await asyncio.to_thread(
            run_benchmark,
            graph,
            hyb_resp.cells,
            uni_resp.cells,
            osm_resp.cells,
            city_label,
            n_trips,
            seed,
            75.0,
            35.0,
            heatwave_replay,
            data_source,
            osm_resp.osm_feature_counts,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Benchmark execution failed: {str(exc)}",
        ) from exc


@app.get(
    "/api/v1/research/sensitivity",
    tags=["Research & Evaluation"],
    summary="Sensitivity Sweep over Heat Penalty Weight (alpha) and Threshold (T_threshold)",
    response_model=Dict[str, Any],
    status_code=status.HTTP_200_OK,
)
async def research_sensitivity(
    city: str = Query(default="Phoenix, AZ", description="City name"),
    n_trips: int = Query(default=12, ge=3, le=30, description="Number of seeded OD pairs"),
    seed: int = Query(default=42, description="Deterministic RNG seed"),
    heatwave_replay: bool = Query(default=True, description="Apply 36.0–47.5°C replay scaling"),
) -> Dict[str, Any]:
    """Run reproducible alpha × threshold sensitivity sweep on the osm_map thermal layer."""
    try:
        city_label, center_lat, center_lng = resolve_city_coords(city)
        dist_radius = 3000
        buffer_deg = (dist_radius / 111000.0) * 1.15
        bbox = [
            round(center_lat - buffer_deg, 6),
            round(center_lng - buffer_deg, 6),
            round(center_lat + buffer_deg, 6),
            round(center_lng + buffer_deg, 6),
        ]
        graph = await asyncio.to_thread(
            graph_engine.load_or_fetch_graph,
            center_lat,
            center_lng,
            dist_radius,
        )
        osm_resp = await asyncio.to_thread(
            lambda: open_meteo_client.build_thermal_grid(
                records=open_meteo_client.fetch_hourly_weather_sync(center_lat, center_lng)[0],
                bbox=bbox,
                resolution="20m",
                city=city_label,
                layer_mode="osm_map",
            )
        )
        return await asyncio.to_thread(
            run_sensitivity_sweep,
            graph,
            osm_resp.cells,
            city_label,
            "osm_map",
            n_trips,
            seed,
            75.0,
            heatwave_replay,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Sensitivity sweep failed: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/agent/dispatch",
    tags=["Autonomous AI Dispatch"],
    summary="Autonomous Fleet Dispatch Multi-Tool Reasoning",
    response_model=AgentChatResponse,
    status_code=status.HTTP_200_OK,
)
async def agent_dispatch(request: AgentChatRequest) -> AgentChatResponse:
    """Execute autonomous dispatch agent off the event loop."""
    try:
        return await asyncio.to_thread(
            fleet_agent.run_dispatch,
            request.message,
            request.origin,
            request.destination,
            request.conversation_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Agent dispatch failed: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/agent/chat",
    tags=["Autonomous AI Dispatch"],
    summary="Conversational Fleet Dispatch Interface",
    response_model=AgentChatResponse,
    status_code=status.HTTP_200_OK,
)
async def agent_chat(request: AgentChatRequest) -> AgentChatResponse:
    """Interactive conversational agent with thread-scoped memory off the event loop."""
    try:
        return await asyncio.to_thread(
            fleet_agent.chat,
            request.message,
            request.origin,
            request.destination,
            request.conversation_id,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Agent chat failed: {str(exc)}",
        ) from exc


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=int(os.getenv("PORT", "8000")),
        reload=os.getenv("RELOAD", "false").lower() == "true",
    )
