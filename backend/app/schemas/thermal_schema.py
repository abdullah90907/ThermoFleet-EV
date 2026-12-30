"""Pydantic schemas for microclimate thermal grid modeling and analysis."""

from typing import List, Optional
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
    ambient_base_c: Optional[float] = Field(
        default=None,
        description="Real Open-Meteo ambient + solar + wind baseline temperature before synthetic spatial offset",
    )
    synthetic_offset_c: Optional[float] = Field(
        default=None,
        description="Deterministic urban heat-island gradient offset added on top of real baseline",
    )


class ThermalGridRequest(BaseModel):
    """Request payload for querying thermal grid intelligence."""

    bbox: Optional[List[float]] = Field(
        default=None,
        description="Bounding box [min_lat, min_lon, max_lat, max_lon]",
    )
    resolution: str = Field(
        default="20m",
        description="Spatial grid resolution (e.g., '20m', '50m', '100m')",
    )
    layer_mode: str = Field(
        default="hybrid",
        description="'hybrid' (Open-Meteo + synthetic urban gradient) or 'uniform_live' (pure Open-Meteo only)",
    )


class ThermalGridResponse(BaseModel):
    """Response payload containing high-resolution microclimate thermal grid data."""

    location: str = Field(..., description="Human-readable location identifier or city name")
    resolution: str = Field(..., description="Spatial grid resolution of the dataset")
    total_cells: int = Field(..., description="Total number of thermal cells in the grid")
    cells: List[ThermalCell] = Field(..., description="List of thermal cell measurements")
    layer_mode: str = Field(
        default="hybrid",
        description="'hybrid' or 'uniform_live'",
    )
    ambient_temp_c: Optional[float] = Field(
        default=None, description="City-wide Open-Meteo 2m ambient temperature (°C)"
    )
    solar_radiation_wm2: Optional[float] = Field(
        default=None, description="Open-Meteo shortwave solar radiation (W/m²)"
    )
    wind_speed_kmh: Optional[float] = Field(
        default=None, description="Open-Meteo 10m wind speed (km/h)"
    )
    synthetic_delta_range_c: Optional[List[float]] = Field(
        default=None, description="[min, max] synthetic spatial offset added in °C"
    )
