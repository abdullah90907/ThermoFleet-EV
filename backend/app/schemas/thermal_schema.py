"""Pydantic schemas for microclimate thermal grid modeling and analysis."""

from typing import List
from pydantic import BaseModel, Field


class ThermalCell(BaseModel):
    """Represents a localized microclimate grid cell with thermal telemetry."""

    latitude: float = Field(..., description="Latitude coordinate of the cell center")
    longitude: float = Field(..., description="Longitude coordinate of the cell center")
    temperature_c: float = Field(..., description="Ground/surface temperature in Celsius")
    persistence_hours: float = Field(
        ..., description="Estimated consecutive hours above critical thermal threshold"
    )
    exceedance_flag: bool = Field(
        ..., description="Flag indicating if temperature exceeds safe operational baseline"
    )


class ThermalGridRequest(BaseModel):
    """Request payload for querying thermal grid intelligence."""

    bbox: List[float] = Field(
        ...,
        description="Bounding box [min_lat, min_lon, max_lat, max_lon]",
        min_length=4,
        max_length=4,
    )
    resolution: str = Field(
        default="20m",
        description="Spatial grid resolution (e.g., '20m', '50m', '100m')",
    )


class ThermalGridResponse(BaseModel):
    """Response payload containing high-resolution microclimate thermal grid data."""

    location: str = Field(..., description="Human-readable location identifier or city name")
    resolution: str = Field(..., description="Spatial grid resolution of the dataset")
    total_cells: int = Field(..., description="Total number of thermal cells in the grid")
    cells: List[ThermalCell] = Field(..., description="List of thermal cell measurements")
