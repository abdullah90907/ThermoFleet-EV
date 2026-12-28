"""LangChain structured tools for autonomous thermal fleet dispatch reasoning."""

import asyncio
import concurrent.futures
import logging
import math
import os
from typing import Any, Dict, List, Optional, Tuple

import httpx
from langchain_core.tools import tool

from app.clients.fortyguard_client import FortyGuardClient
from app.schemas.route_schema import Coordinate
from app.services.graph_engine import graph_engine
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_router import thermal_router

logger = logging.getLogger(__name__)

# In-memory cache for Open Charge Map station lookups keyed by quantized (lat, lng)
_CHARGER_CACHE: Dict[Tuple[float, float], Tuple[List[Dict[str, Any]], str]] = {}

# Fallback Phoenix DC fast-charging stations when Open Charge Map is unreachable/rate-limited
_PHOENIX_FALLBACK_STATIONS: List[Dict[str, Any]] = [
    {
        "title": "Electrify America — Phoenix Downtown",
        "address": "201 E Jefferson St, Phoenix, AZ",
        "power_kw": 150.0,
        "latitude": 33.4458,
        "longitude": -112.0713,
    },
    {
        "title": "EVgo — Sky Harbor Airport Hub",
        "address": "3400 E Sky Harbor Blvd, Phoenix, AZ",
        "power_kw": 150.0,
        "latitude": 33.4373,
        "longitude": -112.0078,
    },
    {
        "title": "ChargePoint — Central & Camelback",
        "address": "5020 N Central Ave, Phoenix, AZ",
        "power_kw": 62.5,
        "latitude": 33.5092,
        "longitude": -112.0738,
    },
]


def _run_async(coro: Any) -> Any:
    """Execute an async coroutine safely from synchronous tool code."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


def fetch_nearby_charging_stations(
    latitude: float = 33.4484,
    longitude: float = -112.0740,
    radius_km: float = 10.0,
    max_results: int = 3,
) -> Tuple[List[Dict[str, Any]], str]:
    """Fetch nearby EV charging stations via Open Charge Map API with cached Phoenix fallback."""
    cache_key = (round(latitude, 2), round(longitude, 2))
    if cache_key in _CHARGER_CACHE:
        return _CHARGER_CACHE[cache_key]

    url = "https://api.openchargemap.io/v3/poi/"
    params: Dict[str, Any] = {
        "output": "json",
        "latitude": latitude,
        "longitude": longitude,
        "distance": radius_km,
        "distanceunit": "KM",
        "maxresults": max_results,
        "compact": "true",
        "verbose": "false",
    }
    api_key = os.getenv("OPENCHARGEMAP_API_KEY")
    if api_key:
        params["key"] = api_key

    try:
        with httpx.Client(timeout=4.0) as client:
            resp = client.get(url, params=params)
            if resp.status_code == 200:
                raw_items = resp.json()
                stations: List[Dict[str, Any]] = []
                for item in raw_items[:max_results]:
                    addr_info = item.get("AddressInfo") or {}
                    conns = item.get("Connections") or []
                    max_kw = max(
                        (
                            float(c.get("PowerKW"))
                            for c in conns
                            if isinstance(c.get("PowerKW"), (int, float))
                        ),
                        default=50.0,
                    )
                    stations.append(
                        {
                            "title": addr_info.get("Title", "EV Charging Station"),
                            "address": addr_info.get("AddressLine1", "Unknown address"),
                            "power_kw": max_kw,
                            "latitude": addr_info.get("Latitude", latitude),
                            "longitude": addr_info.get("Longitude", longitude),
                        }
                    )
                if stations:
                    result = (stations, "LIVE")
                    _CHARGER_CACHE[cache_key] = result
                    return result
    except Exception as exc:
        logger.info("Open Charge Map API fallback used: %s", exc)

    fallback = (_PHOENIX_FALLBACK_STATIONS[:max_results], "FALLBACK")
    _CHARGER_CACHE[cache_key] = fallback
    return fallback


async def _fetch_thermal_intelligence(bbox: List[float]) -> Tuple[Any, str]:
    """Retrieve heat intelligence via FortyGuardClient and ensure session cleanup."""
    async with FortyGuardClient() as client:
        return await client.get_heat_intelligence_with_source(bbox=bbox)


@tool
def analyze_route_thermal_risk(
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
    hour: Optional[int] = None,
) -> str:
    """Analyze and compare microclimate thermal risk between standard fastest and cool routes.

    Calculates travel times, surface temperatures, HVAC battery cooling kWh draw,
    and battery degradation reduction across high-heat corridors.

    Args:
        origin_lat: Origin latitude
        origin_lng: Origin longitude
        dest_lat: Destination latitude
        dest_lng: Destination longitude
        hour: Optional hour of day (0-23) for dynamic solar temperature scaling
    """
    try:
        origin = Coordinate(latitude=origin_lat, longitude=origin_lng)
        destination = Coordinate(latitude=dest_lat, longitude=dest_lng)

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

        graph = graph_engine.load_or_fetch_graph(
            center_lat=center_lat, center_lng=center_lng, dist_meters=dist_radius
        )

        thermal_response, data_source = _run_async(_fetch_thermal_intelligence(bbox))

        edge_telemetry = spatial_matcher.match_temperatures_to_edges(
            graph=graph, thermal_cells=thermal_response.cells
        )

        comparison = thermal_router.calculate_routes(
            origin=origin,
            destination=destination,
            graph=graph,
            vehicle_battery_kwh=75.0,
            max_ambient_threshold_c=35.0,
            edge_telemetry=edge_telemetry,
            hour=hour,
        )

        fastest = comparison.fastest_route
        cool = comparison.cool_route

        return (
            f"ROUTE THERMAL RISK ANALYSIS (source={data_source}):\n"
            f"- Fastest Route: Distance={fastest.total_distance_meters:.0f}m, "
            f"Time={fastest.total_time_seconds:.0f}s, AvgTemp={fastest.average_temperature_c}°C, "
            f"MaxTemp={fastest.max_temperature_c}°C, CoolingEnergy={fastest.battery_cooling_energy_kwh} kWh\n"
            f"- Cool Route: Distance={cool.total_distance_meters:.0f}m, "
            f"Time={cool.total_time_seconds:.0f}s, AvgTemp={cool.average_temperature_c}°C, "
            f"MaxTemp={cool.max_temperature_c}°C, CoolingEnergy={cool.battery_cooling_energy_kwh} kWh\n"
            f"- Comparison: Energy Saved={comparison.energy_saved_kwh} kWh, "
            f"Battery Degradation Stress Reduction={comparison.degradation_reduction_percent}%, "
            f"Time Delta={comparison.time_difference_seconds:.0f}s\n"
            f"- Recommendation: {comparison.recommendation}"
        )
    except Exception as exc:
        logger.error("Error in analyze_route_thermal_risk: %s", exc)
        return (
            "ROUTE THERMAL RISK ANALYSIS (source=FALLBACK): Unable to compute live routing; "
            "apply standard thermal caution along high-heat corridors."
        )


@tool
def evaluate_depot_charging_safety(
    depot_name: str,
    ambient_ground_temp_c: float,
    latitude: float = 33.4484,
    longitude: float = -112.0740,
) -> str:
    """Evaluate DC fast charging thermal safety at a specific depot using nearby station telemetry.

    Checks if depot ground temperature exceeds 40.0°C and advises on 150kW fast charging vs 50kW thermal throttling.

    Args:
        depot_name: Name or identifier of the fleet charging depot
        ambient_ground_temp_c: Current ambient/ground surface temperature in Celsius
        latitude: Optional latitude for Open Charge Map station lookup
        longitude: Optional longitude for Open Charge Map station lookup
    """
    stations, station_source = fetch_nearby_charging_stations(
        latitude=latitude, longitude=longitude
    )
    station_list = "; ".join(
        f"{s['title']} ({s['power_kw']:.0f} kW, {s['address']})" for s in stations
    )

    if ambient_ground_temp_c > 40.0:
        return (
            f"CRITICAL THERMAL ALERT at '{depot_name}': Ground temp is {ambient_ground_temp_c:.1f}°C "
            f"(exceeds 40.0°C safety threshold). High risk of battery thermal runaway and active cooling saturation. "
            f"RECOMMENDATION: Throttle DC fast charging from 150 kW to derated 50 kW profile. "
            f"Initiate battery cabin pre-cooling prior to charging. "
            f"Nearby stations (source={station_source}): {station_list}."
        )
    return (
        f"SAFE CHARGING STATUS at '{depot_name}': Ground temp is {ambient_ground_temp_c:.1f}°C "
        f"(within nominal <=40.0°C operational limit). "
        f"RECOMMENDATION: Approved for full 150 kW ultra-fast charging profile with standard cooling. "
        f"Nearby stations (source={station_source}): {station_list}."
    )


@tool
def check_driver_heat_strain(
    shift_duration_hours: float, current_temp_c: float
) -> str:
    """Assess occupational driver heat strain index and determine mandatory rest/hydration stops.

    Args:
        shift_duration_hours: Cumulative hours driver has been on active shift
        current_temp_c: Ambient / cabin exterior microclimate temperature in Celsius
    """
    heat_strain_score = shift_duration_hours * max(0.0, current_temp_c - 30.0)

    if (
        current_temp_c >= 42.0
        or heat_strain_score >= 40.0
        or (current_temp_c >= 38.0 and shift_duration_hours >= 4.0)
    ):
        return (
            f"HIGH HEAT STRAIN HAZARD: Driver shift {shift_duration_hours:.1f}h at {current_temp_c:.1f}°C. "
            f"Heat strain index is {heat_strain_score:.1f} (DANGER). "
            f"RECOMMENDATION: Mandatory 20-minute air-conditioned cool-down break and hydration stop "
            f"required immediately under OSHA extreme heat protocols."
        )
    elif current_temp_c >= 36.0:
        return (
            f"MODERATE HEAT STRESS: Driver shift {shift_duration_hours:.1f}h at {current_temp_c:.1f}°C. "
            f"Heat strain index is {heat_strain_score:.1f} (ELEVATED). "
            f"RECOMMENDATION: Schedule proactive 10-minute shaded hydration rest stop within the next 45 minutes."
        )
    return (
        f"NOMINAL THERMAL COMFORT: Driver shift {shift_duration_hours:.1f}h at {current_temp_c:.1f}°C. "
        f"Heat strain index is {heat_strain_score:.1f} (SAFE). Standard shift operation approved."
    )


fleet_tools = [
    analyze_route_thermal_risk,
    evaluate_depot_charging_safety,
    check_driver_heat_strain,
]
