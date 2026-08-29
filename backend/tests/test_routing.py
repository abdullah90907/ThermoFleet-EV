"""Unit and integration test suite for Phase 2 spatial graph, thermal matching, and electrothermal routing."""

import pytest
from starlette.testclient import TestClient

from app.main import app
from app.schemas.route_schema import Coordinate, RouteRequest, RouteComparisonResponse
from app.schemas.thermal_schema import ThermalCell
from app.services.graph_engine import graph_engine
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_router import thermal_router


@pytest.fixture
def client():
    """Create FastAPI test client."""
    with TestClient(app) as test_client:
        yield test_client


def test_graph_engine_loading_and_attributes():
    """Verify graph loading, edge length, speed limits, and travel time enrichment."""
    center_lat = 33.4484
    center_lng = -112.0740
    dist_meters = 2000

    graph = graph_engine.load_or_fetch_graph(center_lat, center_lng, dist_meters=dist_meters)

    assert graph is not None
    assert len(graph.nodes) > 0
    assert len(graph.edges) > 0

    # Verify edge attributes
    for _, _, _, data in graph.edges(keys=True, data=True):
        assert "length" in data
        assert data["length"] > 0
        assert "travel_time" in data
        assert data["travel_time"] > 0
        assert "mid_lat" in data
        assert "mid_lng" in data


def test_spatial_matcher_kdtree_assignment():
    """Verify KD-Tree maps nearest thermal telemetry to all road network edges."""
    center_lat = 33.4484
    center_lng = -112.0740
    graph = graph_engine.load_or_fetch_graph(center_lat, center_lng, dist_meters=2000)

    # Sample microclimate cells
    thermal_cells = [
        ThermalCell(
            latitude=33.4480,
            longitude=-112.0740,
            temperature_c=46.5,
            persistence_hours=5.0,
            exceedance_flag=True,
        ),
        ThermalCell(
            latitude=33.4500,
            longitude=-112.0700,
            temperature_c=34.2,
            persistence_hours=1.2,
            exceedance_flag=False,
        ),
    ]

    enriched = spatial_matcher.assign_temperatures_to_edges(graph, thermal_cells)

    for _, _, _, data in enriched.edges(keys=True, data=True):
        assert "temperature_c" in data
        assert data["temperature_c"] in (46.5, 34.2)
        assert "persistence_hours" in data
        assert "exceedance_flag" in data


def test_thermal_router_cool_vs_fastest():
    """Verify that thermal router optimizes routes and penalizes hot edges."""
    center_lat = 33.4484
    center_lng = -112.0740
    graph = graph_engine.load_or_fetch_graph(center_lat, center_lng, dist_meters=3000)

    # Artificially assign high temperature to a hotspot
    thermal_cells = [
        ThermalCell(
            latitude=33.4484,
            longitude=-112.0740,
            temperature_c=47.5,
            persistence_hours=6.0,
            exceedance_flag=True,
        ),
        ThermalCell(
            latitude=33.4600,
            longitude=-112.0600,
            temperature_c=33.0,
            persistence_hours=0.5,
            exceedance_flag=False,
        ),
    ]
    enriched = spatial_matcher.assign_temperatures_to_edges(graph, thermal_cells)

    origin = Coordinate(latitude=33.4400, longitude=-112.0800)
    destination = Coordinate(latitude=33.4550, longitude=-112.0650)

    comparison = thermal_router.calculate_routes(
        origin=origin,
        destination=destination,
        graph=enriched,
        vehicle_battery_kwh=75.0,
        max_ambient_threshold_c=35.0,
    )

    assert isinstance(comparison, RouteComparisonResponse)
    assert comparison.fastest_route.total_distance_meters > 0
    assert comparison.cool_route.total_distance_meters > 0
    assert comparison.fastest_route.geojson["type"] == "Feature"
    assert comparison.cool_route.geojson["type"] == "Feature"
    assert "LineString" == comparison.cool_route.geojson["geometry"]["type"]
    assert len(comparison.cool_route.path_coordinates) >= 2
    assert comparison.recommendation != ""


def test_api_route_calculate_endpoint(client):
    """Test full POST /api/v1/route/calculate endpoint workflow."""
    payload = {
        "origin": {"latitude": 33.4484, "longitude": -112.0740},
        "destination": {"latitude": 33.4584, "longitude": -112.0640},
        "vehicle_battery_kwh": 75.0,
        "max_ambient_threshold_c": 35.0,
    }

    response = client.post("/api/v1/route/calculate", json=payload)
    assert response.status_code == 200

    data = response.json()
    assert "fastest_route" in data
    assert "cool_route" in data
    assert "energy_saved_kwh" in data
    assert "degradation_reduction_percent" in data
    assert "time_difference_seconds" in data
    assert "recommendation" in data

    fastest = data["fastest_route"]
    cool = data["cool_route"]

    assert fastest["total_distance_meters"] > 0
    assert fastest["total_time_seconds"] > 0
    assert cool["total_distance_meters"] > 0
    assert len(cool["path_coordinates"]) > 0
    assert cool["geojson"]["geometry"]["type"] == "LineString"
