"""Comprehensive test suite for ThermoFleet EV endpoints, client, and schemas."""

import pytest
from starlette.testclient import TestClient

from app.main import app
from app.clients.fortyguard_client import FortyGuardClient
from app.schemas.thermal_schema import ThermalGridRequest, ThermalGridResponse
from app.schemas.task_schema import TaskSubmissionResponse, TaskStatusResponse
from app.config import settings


@pytest.fixture
def client():
    """Create a FastAPI test client instance."""
    with TestClient(app) as test_client:
        yield test_client


def test_health_check_endpoint(client):
    """Verify health check endpoint returns 200 OK and version."""
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "version" in data
    assert data["service"] == "ThermoFleet EV"


def test_thermal_test_grid_endpoint_default(client):
    """Verify thermal test-grid endpoint returns simulated thermal grid with default bbox."""
    response = client.post("/api/v1/thermal/test-grid")
    assert response.status_code == 200
    data = response.json()
    assert data["location"] == settings.DEFAULT_CITY
    assert data["resolution"] == "20m"
    assert data["total_cells"] == 256
    assert len(data["cells"]) == 256
    assert data["data_source"] in ("LIVE", "SIM")

    first_cell = data["cells"][0]
    assert "latitude" in first_cell
    assert "longitude" in first_cell
    assert "temperature_c" in first_cell
    assert -10.0 <= first_cell["temperature_c"] <= 60.0
    assert "persistence_hours" in first_cell
    assert "exceedance_flag" in first_cell


def test_thermal_test_grid_endpoint_custom_bbox(client):
    """Verify thermal test-grid endpoint with explicit bbox."""
    payload = {
        "bbox": [33.4400, -112.0800, 33.4700, -112.0500],
        "resolution": "20m"
    }
    response = client.post("/api/v1/thermal/test-grid", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert data["total_cells"] == 256
    assert len(data["cells"]) == 256
    assert data["data_source"] in ("LIVE", "SIM")


@pytest.mark.asyncio
async def test_mock_thermal_grid_generation():
    """Verify FortyGuardClient synthetic grid calculation."""
    client = FortyGuardClient()
    bbox = [33.4484, -112.0740, 33.4684, -112.0540]
    response = client.generate_mock_thermal_grid(bbox)

    assert isinstance(response, ThermalGridResponse)
    assert response.total_cells == 100
    assert len(response.cells) == 100

    for cell in response.cells:
        assert 32.0 <= cell.temperature_c <= 48.0
        assert cell.persistence_hours >= 0.0
        assert isinstance(cell.exceedance_flag, bool)


@pytest.mark.asyncio
async def test_get_heat_intelligence_fallback():
    """Verify FortyGuardClient fallback mechanism when offline/mock key."""
    client = FortyGuardClient(api_key="mock_key")
    bbox = [33.4484, -112.0740, 33.4684, -112.0540]
    response = await client.get_heat_intelligence(bbox)

    assert isinstance(response, ThermalGridResponse)
    assert response.location == settings.DEFAULT_CITY
    assert response.resolution == "20m"
    assert len(response.cells) == 100


def test_schema_instantiations():
    """Verify Task schemas serialization and field validation."""
    task_sub = TaskSubmissionResponse(
        task_id="task_12345",
        status="queued",
        created_at="2026-08-29T12:00:00Z"
    )
    assert task_sub.task_id == "task_12345"

    task_status = TaskStatusResponse(
        task_id="task_12345",
        status="running",
        progress=45.5,
        data={"info": "analyzing"}
    )
    assert task_status.progress == 45.5
