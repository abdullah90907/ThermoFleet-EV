"""Pydantic schemas for microclimate routing, path summaries, and thermal comparisons."""

from typing import Any, Dict, List
from pydantic import BaseModel, Field


class Coordinate(BaseModel):
    """Geographic coordinate representation."""

    latitude: float = Field(..., description="WGS84 Latitude", ge=-90.0, le=90.0)
    longitude: float = Field(..., description="WGS84 Longitude", ge=-180.0, le=180.0)


class RouteRequest(BaseModel):
    """Payload for requesting standard vs electrothermal cool routes."""

    origin: Coordinate = Field(..., description="Trip origin latitude and longitude")
    destination: Coordinate = Field(..., description="Trip destination latitude and longitude")
    vehicle_battery_kwh: float = Field(
        default=75.0,
        description="EV nominal battery pack capacity in kilowatt-hours (kWh)",
        gt=0.0,
    )
    max_ambient_threshold_c: float = Field(
        default=35.0,
        description="Thermal threshold in Celsius above which battery cooling is prioritized",
    )


class RoutePathSummary(BaseModel):
    """Detailed summary metrics for a computed route trajectory."""

    total_distance_meters: float = Field(..., description="Total path travel distance in meters")
    total_time_seconds: float = Field(..., description="Estimated traversal duration in seconds")
    average_temperature_c: float = Field(
        ..., description="Average ambient ground temperature along path in Celsius"
    )
    max_temperature_c: float = Field(
        ..., description="Maximum peak temperature encountered along path in Celsius"
    )
    battery_cooling_energy_kwh: float = Field(
        ..., description="Estimated auxiliary HVAC battery cooling energy consumption in kWh"
    )
    thermal_exposure_score: float = Field(
        ..., description="Integrated thermal stress index over duration and heat intensity"
    )
    path_coordinates: List[Coordinate] = Field(
        ..., description="Ordered list of GPS waypoints along the route"
    )
    geojson: Dict[str, Any] = Field(
        ..., description="GeoJSON Feature with LineString geometry and thermal properties"
    )


class RouteComparisonResponse(BaseModel):
    """Comprehensive comparison between the fastest baseline route and the thermal cool route."""

    fastest_route: RoutePathSummary = Field(
        ..., description="Standard fastest route optimized purely for time/distance"
    )
    cool_route: RoutePathSummary = Field(
        ..., description="Thermal-aware cool route optimized to avoid high-heat corridors"
    )
    energy_saved_kwh: float = Field(
        ..., description="Net auxiliary energy saved by choosing the cool route in kWh"
    )
    degradation_reduction_percent: float = Field(
        ..., description="Estimated percentage reduction in battery thermal degradation stress"
    )
    time_difference_seconds: float = Field(
        ..., description="Additional travel time for the cool route in seconds"
    )
    recommendation: str = Field(
        ..., description="Operational recommendation for dispatch operator or EV driver"
    )
