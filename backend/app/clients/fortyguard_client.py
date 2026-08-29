"""Asynchronous client for FortyGuard Heat Intelligence API with synthetic fallback."""

import asyncio
import logging
import math
import random
from typing import Any, Dict, List, Optional

import aiohttp

from app.config import settings
from app.schemas.thermal_schema import ThermalCell, ThermalGridResponse

logger = logging.getLogger(__name__)


class FortyGuardClient:
    """Asynchronous client for interacting with the FortyGuard Microclimate API."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        polling_interval: Optional[float] = None,
        polling_max_retries: Optional[int] = None,
        session: Optional[aiohttp.ClientSession] = None,
    ) -> None:
        """Initialize FortyGuardClient with configuration and optional session."""
        self.api_key = api_key or settings.FORTYGUARD_API_KEY
        self.base_url = (base_url or settings.FORTYGUARD_BASE_URL).rstrip("/")
        self.polling_interval = (
            polling_interval
            if polling_interval is not None
            else settings.POLLING_INTERVAL_SECONDS
        )
        self.polling_max_retries = (
            polling_max_retries
            if polling_max_retries is not None
            else settings.POLLING_MAX_RETRIES
        )
        self._session = session
        self._owns_session = False

    async def _get_session(self) -> aiohttp.ClientSession:
        """Get or create an active aiohttp ClientSession."""
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(
                headers={
                    "Authorization": f"Bearer {self.api_key}",
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                }
            )
            self._owns_session = True
        return self._session

    async def close(self) -> None:
        """Close the underlying aiohttp session if owned."""
        if self._owns_session and self._session and not self._session.closed:
            await self._session.close()

    async def __aenter__(self) -> "FortyGuardClient":
        """Async context manager entry."""
        await self._get_session()
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        """Async context manager exit."""
        await self.close()

    async def submit_task(self, endpoint: str, payload: Dict[str, Any]) -> str:
        """Submit an asynchronous job to FortyGuard API and return the task_id.

        Args:
            endpoint: API endpoint relative to base_url (e.g., 'tasks/heat-grid')
            payload: JSON serializable request dictionary

        Returns:
            task_id: Unique task identifier string

        Raises:
            aiohttp.ClientError: If network or HTTP request fails
            ValueError: If response does not contain a task_id
        """
        clean_endpoint = endpoint.lstrip("/")
        url = f"{self.base_url}/{clean_endpoint}"
        session = await self._get_session()

        logger.info("Submitting task to FortyGuard endpoint: %s", url)
        async with session.post(url, json=payload, timeout=15) as response:
            if response.status not in (200, 201, 202):
                text = await response.text()
                raise aiohttp.ClientResponseError(
                    request_info=response.request_info,
                    history=response.history,
                    status=response.status,
                    message=f"Task submission failed: {text}",
                )

            data = await response.json()
            task_id = data.get("task_id") or data.get("id")
            if not task_id:
                raise ValueError(f"No task_id returned in response: {data}")

            return str(task_id)

    async def poll_task_status(self, task_id: str) -> Dict[str, Any]:
        """Poll the FortyGuard API until task completes, fails, or retries run out.

        Args:
            task_id: Unique task identifier

        Returns:
            Completed task result payload dictionary

        Raises:
            TimeoutError: If max retries reached before task completion
            RuntimeError: If task execution fails on server
            aiohttp.ClientError: On network connection errors
        """
        url = f"{self.base_url}/tasks/{task_id}"
        session = await self._get_session()

        for attempt in range(1, self.polling_max_retries + 1):
            logger.debug(
                "Polling task %s (attempt %d/%d)",
                task_id,
                attempt,
                self.polling_max_retries,
            )
            async with session.get(url, timeout=10) as response:
                if response.status != 200:
                    text = await response.text()
                    raise aiohttp.ClientResponseError(
                        request_info=response.request_info,
                        history=response.history,
                        status=response.status,
                        message=f"Polling failed with status {response.status}: {text}",
                    )

                result = await response.json()
                status = result.get("status", "").lower()

                if status in ("completed", "succeeded", "success"):
                    return result.get("data", result)
                elif status in ("failed", "error"):
                    error_msg = result.get("error", "Unknown FortyGuard task failure")
                    raise RuntimeError(f"Task {task_id} failed: {error_msg}")

            await asyncio.sleep(self.polling_interval)

        raise TimeoutError(
            f"Task {task_id} did not complete within {self.polling_max_retries} attempts"
        )

    def generate_mock_thermal_grid(
        self, bbox: List[float], resolution: str = "20m"
    ) -> ThermalGridResponse:
        """Generate realistic 20m synthetic ground temperatures between 32.0°C and 48.0°C.

        Args:
            bbox: Bounding box [min_lat, min_lon, max_lat, max_lon]
            resolution: Grid resolution label

        Returns:
            ThermalGridResponse with simulated microclimate cell data
        """
        if len(bbox) != 4:
            bbox = settings.DEFAULT_BBOX

        min_lat, min_lon, max_lat, max_lon = bbox

        # Ensure correct coordinate order
        if min_lat > max_lat:
            min_lat, max_lat = max_lat, min_lat
        if min_lon > max_lon:
            min_lon, max_lon = max_lon, min_lon

        # Grid discretization: 10x10 sampling representing ~20m-50m microclimate clusters
        grid_steps = 10
        lat_step = (max_lat - min_lat) / max(grid_steps, 1)
        lon_step = (max_lon - min_lon) / max(grid_steps, 1)

        center_lat = (min_lat + max_lat) / 2.0
        center_lon = (min_lon + max_lon) / 2.0

        cells: List[ThermalCell] = []
        random.seed(42)  # Deterministic seed for reproducible baseline simulation

        for i in range(grid_steps):
            for j in range(grid_steps):
                cell_lat = round(min_lat + (i + 0.5) * lat_step, 6)
                cell_lon = round(min_lon + (j + 0.5) * lon_step, 6)

                # Distance from center creates an urban heat island gradient
                dist_factor = math.sqrt(
                    ((cell_lat - center_lat) / max(lat_step * grid_steps, 0.0001)) ** 2
                    + ((cell_lon - center_lon) / max(lon_step * grid_steps, 0.0001)) ** 2
                )
                urban_heat_bias = max(0.0, 1.0 - dist_factor) * 8.0

                # Microclimate temperature between 32.0°C and 48.0°C
                base_temp = 34.0 + urban_heat_bias + random.uniform(-2.0, 6.0)
                clamped_temp = round(max(32.0, min(48.0, base_temp)), 2)

                # Persistence hours correlated with high surface temp
                persistence = round(
                    max(0.5, (clamped_temp - 32.0) / 2.5 + random.uniform(-0.5, 1.0)), 1
                )
                exceedance_flag = clamped_temp >= 40.0

                cells.append(
                    ThermalCell(
                        latitude=cell_lat,
                        longitude=cell_lon,
                        temperature_c=clamped_temp,
                        persistence_hours=persistence,
                        exceedance_flag=exceedance_flag,
                    )
                )

        return ThermalGridResponse(
            location=settings.DEFAULT_CITY,
            resolution=resolution,
            total_cells=len(cells),
            cells=cells,
        )

    async def get_heat_intelligence(
        self, bbox: List[float], resolution: str = "20m"
    ) -> ThermalGridResponse:
        """Fetch heat intelligence from FortyGuard API with automatic mock fallback.

        Args:
            bbox: Bounding box [min_lat, min_lon, max_lat, max_lon]
            resolution: Requested resolution

        Returns:
            ThermalGridResponse containing live or high-fidelity synthetic microclimate data
        """
        try:
            # Check if using placeholder/offline mock key
            if not self.api_key or "mock" in self.api_key.lower():
                logger.info("Using mock FortyGuard engine for thermal grid generation.")
                return self.generate_mock_thermal_grid(bbox, resolution=resolution)

            # Live API invocation flow
            payload = {"bbox": bbox, "resolution": resolution}
            task_id = await self.submit_task("thermal/grid", payload)
            data = await self.poll_task_status(task_id)

            if "cells" in data:
                return ThermalGridResponse(**data)
            else:
                logger.warning(
                    "Unexpected FortyGuard data format, falling back to synthetic grid"
                )
                return self.generate_mock_thermal_grid(bbox, resolution=resolution)

        except Exception as err:
            logger.warning(
                "FortyGuard live API unavailable (%s). Falling back to synthetic microclimate model.",
                str(err),
            )
            return self.generate_mock_thermal_grid(bbox, resolution=resolution)
