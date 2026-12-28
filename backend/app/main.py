"""ThermoFleet EV FastAPI Application.

Enterprise microclimate navigation, electrothermal fleet dispatch, and autonomous AI reasoning engine.
"""

import asyncio
import math
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Dict, Optional

from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import Field

from app import __version__
from app.agents.fleet_agent import fleet_agent
from app.clients.fortyguard_client import FortyGuardClient
from app.config import settings
from app.schemas.agent_schema import AgentChatRequest, AgentChatResponse
from app.schemas.route_schema import RouteComparisonResponse, RouteRequest
from app.schemas.thermal_schema import ThermalGridRequest, ThermalGridResponse
from app.services.graph_engine import graph_engine
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_router import thermal_router

# Singleton FortyGuard client instance
fortyguard_client = FortyGuardClient()


class ThermalGridRequestExt(ThermalGridRequest):
    """Thermal grid request extended with optional city name."""

    city: Optional[str] = Field(
        default=None, description="Optional city label overriding DEFAULT_CITY"
    )


class ThermalGridResponseExt(ThermalGridResponse):
    """Thermal grid response extended with explicit data_source flag."""

    data_source: str = Field(
        default="SIM", description="Origin of thermal telemetry: LIVE, SIM, or FALLBACK"
    )


class RouteRequestExt(RouteRequest):
    """Route request extended with optional hour of day (0-23)."""

    hour: Optional[int] = Field(
        default=None,
        ge=0,
        le=23,
        description="Optional hour of day (0-23) for dynamic diurnal thermal scaling",
    )


class RouteComparisonResponseExt(RouteComparisonResponse):
    """Route comparison response extended with explicit data_source flag."""

    data_source: str = Field(
        default="SIM", description="Origin of thermal telemetry: LIVE, SIM, or FALLBACK"
    )


def _configured_thermal_source() -> str:
    """Return configured FortyGuard data source mode without making an outbound request."""
    key = settings.FORTYGUARD_API_KEY or ""
    return "LIVE" if key and "mock" not in key.lower() else "SIM"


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

# Configure CORS Middleware (credentials disabled when allowing wildcard origins)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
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
    """Return API operational status, version, and data source flags."""
    return {
        "status": "ok",
        "version": __version__,
        "service": "ThermoFleet EV",
        "data_source": _configured_thermal_source(),
        "agent_source": fleet_agent.data_source,
    }


@app.post(
    "/api/v1/thermal/test-grid",
    tags=["Thermal Intelligence"],
    summary="Generate or Fetch Microclimate Thermal Grid",
    response_model=ThermalGridResponseExt,
    status_code=status.HTTP_200_OK,
)
async def test_grid(
    request: Optional[ThermalGridRequestExt] = None,
) -> ThermalGridResponseExt:
    """Retrieve microclimate thermal grid telemetry for the given bounding box."""
    try:
        bbox = request.bbox if request and request.bbox else settings.DEFAULT_BBOX
        resolution = request.resolution if request and request.resolution else "20m"
        city = request.city if request else None

        response, data_source = await fortyguard_client.get_heat_intelligence_with_source(
            bbox=bbox, resolution=resolution, city=city
        )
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

        # 2. Fetch microclimate thermal intelligence asynchronously
        thermal_response, data_source = await fortyguard_client.get_heat_intelligence_with_source(
            bbox=bbox, resolution="20m"
        )

        # 3. Non-mutating KD-Tree matching off the event loop
        edge_telemetry = await asyncio.to_thread(
            spatial_matcher.match_temperatures_to_edges,
            graph,
            thermal_response.cells,
        )

        # 4. Compute standard vs cool routes with per-request weights off the event loop
        comparison = await asyncio.to_thread(
            thermal_router.calculate_routes,
            origin,
            destination,
            graph,
            request.vehicle_battery_kwh,
            request.max_ambient_threshold_c,
            edge_telemetry,
            request.hour,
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

    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
