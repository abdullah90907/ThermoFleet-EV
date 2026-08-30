"""ThermoFleet EV FastAPI Application.

Enterprise microclimate navigation, electrothermal fleet dispatch, and autonomous AI reasoning engine.
"""

import math
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Dict, Optional

from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware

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


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage application lifecycle resources."""
    yield
    # Cleanup client sessions on shutdown
    await fortyguard_client.close()


app = FastAPI(
    title="ThermoFleet EV Backend API",
    description="Enterprise Microclimate Navigation, Electrothermal Routing, and Autonomous AI Dispatch Engine",
    version=__version__,
    lifespan=lifespan,
)

# Configure CORS Middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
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
    """Return API operational status and current software version."""
    return {
        "status": "ok",
        "version": __version__,
        "service": "ThermoFleet EV",
    }


@app.post(
    "/api/v1/thermal/test-grid",
    tags=["Thermal Intelligence"],
    summary="Generate or Fetch Microclimate Thermal Grid",
    response_model=ThermalGridResponse,
    status_code=status.HTTP_200_OK,
)
async def test_grid(
    request: Optional[ThermalGridRequest] = None,
) -> ThermalGridResponse:
    """Retrieve microclimate thermal grid telemetry for the given bounding box.

    If request payload is omitted, the engine uses the default Phoenix, AZ metropolitan bounding box.
    """
    try:
        bbox = request.bbox if request and request.bbox else settings.DEFAULT_BBOX
        resolution = request.resolution if request and request.resolution else "20m"

        response = await fortyguard_client.get_heat_intelligence(
            bbox=bbox, resolution=resolution
        )
        return response
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to generate microclimate thermal grid: {str(exc)}",
        ) from exc


@app.post(
    "/api/v1/route/calculate",
    tags=["Electrothermal Routing"],
    summary="Calculate and Compare Fastest vs Cool Routes",
    response_model=RouteComparisonResponse,
    status_code=status.HTTP_200_OK,
)
async def calculate_route(request: RouteRequest) -> RouteComparisonResponse:
    """Calculate and compare fastest standard route vs thermal-optimized cool route.

    Enriches the road network with FortyGuard microclimate ground temperatures and
    optimizes routing to minimize battery thermal degradation and auxiliary HVAC energy.
    """
    try:
        origin = request.origin
        destination = request.destination

        # Determine spatial bounding box and network query radius
        center_lat = (origin.latitude + destination.latitude) / 2.0
        center_lng = (origin.longitude + destination.longitude) / 2.0

        # Calculate approximate Euclidean distance to determine graph buffer
        dlat = (destination.latitude - origin.latitude) * 111000.0
        dlon = (
            (destination.longitude - origin.longitude)
            * 111000.0
            * math.cos(math.radians(center_lat))
        )
        trip_distance_meters = math.sqrt(dlat**2 + dlon**2)
        dist_radius = max(3000, int(trip_distance_meters / 2.0 + 2000))

        # Dynamic bbox for FortyGuard thermal grid
        buffer_deg = (dist_radius / 111000.0) * 1.2
        bbox = [
            round(center_lat - buffer_deg, 6),
            round(center_lng - buffer_deg, 6),
            round(center_lat + buffer_deg, 6),
            round(center_lng + buffer_deg, 6),
        ]

        # 1. Load or fetch spatial road graph
        graph = graph_engine.load_or_fetch_graph(
            center_lat=center_lat, center_lng=center_lng, dist_meters=dist_radius
        )

        # 2. Fetch microclimate thermal intelligence
        thermal_response = await fortyguard_client.get_heat_intelligence(
            bbox=bbox, resolution="20m"
        )

        # 3. Spatial KD-Tree matching: fuse thermal cells onto road network edges
        enriched_graph = spatial_matcher.assign_temperatures_to_edges(
            graph=graph, thermal_cells=thermal_response.cells
        )

        # 4. Compute standard vs cool paths with electrothermal optimization
        comparison = thermal_router.calculate_routes(
            origin=origin,
            destination=destination,
            graph=enriched_graph,
            vehicle_battery_kwh=request.vehicle_battery_kwh,
            max_ambient_threshold_c=request.max_ambient_threshold_c,
        )

        return comparison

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
    """Execute autonomous dispatch agent to optimize routing, assess driver heat strain, and evaluate depot charging safety."""
    try:
        response = fleet_agent.run_dispatch(
            query=request.message,
            origin=request.origin,
            destination=request.destination,
        )
        return response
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
    """Interactive conversational agent for fleet dispatchers and EV operators."""
    try:
        response = fleet_agent.chat(
            query=request.message,
            origin=request.origin,
            destination=request.destination,
            conversation_id=request.conversation_id,
        )
        return response
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Agent chat failed: {str(exc)}",
        ) from exc


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)
