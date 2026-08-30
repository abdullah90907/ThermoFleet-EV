"""Unit and integration tests for Phase 3 Autonomous Fleet Dispatch Agent and LangChain tools."""

import pytest
from starlette.testclient import TestClient

from app.agents.agent_tools import (
    analyze_route_thermal_risk,
    check_driver_heat_strain,
    evaluate_depot_charging_safety,
)
from app.agents.fleet_agent import FleetAgent, fleet_agent
from app.main import app
from app.schemas.agent_schema import AgentChatResponse, DispatchRecommendation
from app.schemas.route_schema import Coordinate


@pytest.fixture
def client():
    """Create FastAPI test client."""
    with TestClient(app) as test_client:
        yield test_client


def test_tool_analyze_route_thermal_risk():
    """Test execution of analyze_route_thermal_risk tool."""
    result = analyze_route_thermal_risk.invoke(
        {
            "origin_lat": 33.4484,
            "origin_lng": -112.0740,
            "dest_lat": 33.4584,
            "dest_lng": -112.0640,
        }
    )
    assert isinstance(result, str)
    assert "ROUTE THERMAL RISK ANALYSIS" in result
    assert "Cool Route" in result or "Fastest Route" in result


def test_tool_evaluate_depot_charging_safety_hot():
    """Test depot charging safety tool with high ground temperature."""
    result = evaluate_depot_charging_safety.invoke(
        {"depot_name": "Phoenix Central", "ambient_ground_temp_c": 44.0}
    )
    assert "CRITICAL THERMAL ALERT" in result
    assert "50 kW" in result


def test_tool_evaluate_depot_charging_safety_nominal():
    """Test depot charging safety tool with safe temperature."""
    result = evaluate_depot_charging_safety.invoke(
        {"depot_name": "Phoenix North", "ambient_ground_temp_c": 36.0}
    )
    assert "SAFE CHARGING STATUS" in result
    assert "150 kW" in result


def test_tool_check_driver_heat_strain():
    """Test driver heat strain tool under hazardous conditions."""
    danger_result = check_driver_heat_strain.invoke(
        {"shift_duration_hours": 5.0, "current_temp_c": 43.0}
    )
    assert "HIGH HEAT STRAIN HAZARD" in danger_result
    assert "Mandatory 20-minute" in danger_result

    safe_result = check_driver_heat_strain.invoke(
        {"shift_duration_hours": 2.0, "current_temp_c": 32.0}
    )
    assert "NOMINAL THERMAL COMFORT" in safe_result


def test_fleet_agent_heuristic_fallback():
    """Test deterministic heuristic execution when API key is empty/mock."""
    agent = FleetAgent(api_key=None)
    origin = Coordinate(latitude=33.4484, longitude=-112.0740)
    destination = Coordinate(latitude=33.4584, longitude=-112.0640)

    response = agent.run_dispatch(
        query="Dispatch EV van 402 for delivery in 43C heat, driver on 4h shift",
        origin=origin,
        destination=destination,
    )

    assert isinstance(response, AgentChatResponse)
    assert response.recommendation is not None
    assert response.recommendation.recommended_route_type in ("Cool Route", "Fastest Route")
    assert response.recommendation.energy_savings_kwh >= 0.0
    assert len(response.tool_logs) == 3

    tool_names = [log.tool_name for log in response.tool_logs]
    assert "analyze_route_thermal_risk" in tool_names
    assert "evaluate_depot_charging_safety" in tool_names
    assert "check_driver_heat_strain" in tool_names


def test_api_agent_dispatch_endpoint(client):
    """Test POST /api/v1/agent/dispatch endpoint."""
    payload = {
        "message": "Heavy traffic on I-10 with 44C road temp. Optimize route and check driver status.",
        "origin": {"latitude": 33.4484, "longitude": -112.0740},
        "destination": {"latitude": 33.4584, "longitude": -112.0640},
    }

    response = client.post("/api/v1/agent/dispatch", json=payload)
    assert response.status_code == 200

    data = response.json()
    assert "response_text" in data
    assert "recommendation" in data
    assert data["recommendation"]["recommended_route_type"] != ""
    assert data["recommendation"]["driver_safety_status"] != ""
    assert data["recommendation"]["charging_depot_status"] != ""
    assert len(data["tool_logs"]) >= 3


def test_api_agent_chat_endpoint(client):
    """Test POST /api/v1/agent/chat conversational endpoint."""
    payload = {
        "message": "What is the charging protocol at Phoenix Central Depot if ambient is 42C?",
        "conversation_id": "conv-test-99",
    }

    response = client.post("/api/v1/agent/chat", json=payload)
    assert response.status_code == 200

    data = response.json()
    assert "response_text" in data
    assert len(data["tool_logs"]) >= 1
