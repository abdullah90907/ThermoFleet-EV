"""Asynchronous and synchronous client for Open-Meteo live + historical microclimate telemetry."""

import logging
import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.config import settings
from app.schemas.thermal_schema import ThermalCell, ThermalGridResponse
from app.services.osm_thermal import get_osm_cell_features, score_cell_features

logger = logging.getLogger(__name__)

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
_CACHE_TTL_SECONDS = 300.0  # 5-minute TTL cache

CITY_COORDS: Dict[str, Tuple[str, float, float]] = {
    "phoenix": ("Phoenix, AZ", 33.4484, -112.0740),
    "phoenix, az": ("Phoenix, AZ", 33.4484, -112.0740),
    "tempe": ("Tempe, AZ", 33.4255, -111.9400),
    "tempe, az": ("Tempe, AZ", 33.4255, -111.9400),
    "scottsdale": ("Scottsdale, AZ", 33.4942, -111.9261),
    "scottsdale, az": ("Scottsdale, AZ", 33.4942, -111.9261),
    "dubai": ("Dubai, UAE", 25.2048, 55.2708),
    "abu dhabi": ("Abu Dhabi, UAE", 24.4539, 54.3773),
    "las vegas": ("Las Vegas, NV", 36.1699, -115.1398),
    "tucson": ("Tucson, AZ", 32.2226, -110.9747),
}


def resolve_city_coords(city: Optional[str]) -> Tuple[str, float, float]:
    """Resolve city name to canonical label and (lat, lng), defaulting to Phoenix, AZ."""
    if not city:
        return (settings.DEFAULT_CITY, 33.4484, -112.0740)
    key = city.strip().lower()
    if key in CITY_COORDS:
        return CITY_COORDS[key]
    return (city.strip(), 33.4484, -112.0740)


def _generate_fallback_hourly(lat: float, lng: float) -> List[Dict[str, Any]]:
    """Generate deterministic 48h past + 24h forecast hourly weather series when offline."""
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = now - timedelta(hours=48)
    # Desert latitude-aware ambient baseline
    base_temp = 28.0 if abs(lat) > 30 else 33.0
    records: List[Dict[str, Any]] = []
    for offset in range(72):
        ts = start + timedelta(hours=offset)
        hour = ts.hour
        diurnal = math.cos(math.radians((hour - 14) * 15))
        temp = round(base_temp + 7.5 * diurnal, 2)
        radiation = round(max(0.0, 920.0 * math.cos(math.radians((hour - 12.5) * 15))), 1)
        humidity = round(max(12.0, min(85.0, 38.0 - 18.0 * diurnal)), 1)
        wind = round(max(2.0, 9.0 + 4.0 * math.sin(math.radians(offset * 15))), 1)
        records.append(
            {
                "timestamp": ts.strftime("%Y-%m-%dT%H:00"),
                "temperature_2m": temp,
                "relative_humidity_2m": humidity,
                "wind_speed_10m": wind,
                "shortwave_radiation": radiation,
            }
        )
    return records


def _parse_open_meteo_payload(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Parse Open-Meteo JSON response into normalized hourly dicts."""
    hourly = data.get("hourly") or {}
    times = hourly.get("time") or []
    temps = hourly.get("temperature_2m") or []
    hums = hourly.get("relative_humidity_2m") or []
    winds = hourly.get("wind_speed_10m") or []
    rads = hourly.get("shortwave_radiation") or []

    records: List[Dict[str, Any]] = []
    for i, ts in enumerate(times):
        temp = temps[i] if i < len(temps) and temps[i] is not None else None
        if temp is None:
            continue
        records.append(
            {
                "timestamp": str(ts),
                "temperature_2m": float(temp),
                "relative_humidity_2m": float(hums[i]) if i < len(hums) and hums[i] is not None else 30.0,
                "wind_speed_10m": float(winds[i]) if i < len(winds) and winds[i] is not None else 8.0,
                "shortwave_radiation": float(rads[i]) if i < len(rads) and rads[i] is not None else 0.0,
            }
        )
    return records


class OpenMeteoClient:
    """Client for fetching live/historical microclimate data from Open-Meteo."""

    def __init__(self, timeout_seconds: float = 6.0) -> None:
        self.timeout_seconds = timeout_seconds
        self._weather_cache: Dict[Tuple[float, float], Tuple[float, List[Dict[str, Any]], str]] = {}

    def _cache_key(self, lat: float, lng: float) -> Tuple[float, float]:
        return (round(lat, 2), round(lng, 2))

    def _get_cached(self, lat: float, lng: float) -> Optional[Tuple[List[Dict[str, Any]], str]]:
        entry = self._weather_cache.get(self._cache_key(lat, lng))
        if entry and (time.monotonic() - entry[0]) < _CACHE_TTL_SECONDS:
            return entry[1], entry[2]
        return None

    def _set_cache(self, lat: float, lng: float, records: List[Dict[str, Any]], source: str) -> None:
        self._weather_cache[self._cache_key(lat, lng)] = (time.monotonic(), records, source)

    def _request_params(self, lat: float, lng: float) -> Dict[str, Any]:
        return {
            "latitude": round(lat, 4),
            "longitude": round(lng, 4),
            "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m,shortwave_radiation",
            "past_days": 2,
            "forecast_days": 1,
            "timezone": "auto",
        }

    async def fetch_hourly_weather(
        self, lat: float, lng: float
    ) -> Tuple[List[Dict[str, Any]], str]:
        """Fetch past 48h + 24h forecast hourly weather asynchronously; returns (records, 'LIVE'|'SIM')."""
        cached = self._get_cached(lat, lng)
        if cached is not None:
            return cached

        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                resp = await client.get(OPEN_METEO_URL, params=self._request_params(lat, lng))
                resp.raise_for_status()
                records = _parse_open_meteo_payload(resp.json())
                if records:
                    self._set_cache(lat, lng, records, "LIVE")
                    return records, "LIVE"
        except Exception as exc:
            logger.info("Open-Meteo async fetch failed (%s); using SIM weather fallback.", exc)

        fallback = _generate_fallback_hourly(lat, lng)
        self._set_cache(lat, lng, fallback, "SIM")
        return fallback, "SIM"

    def fetch_hourly_weather_sync(
        self, lat: float, lng: float
    ) -> Tuple[List[Dict[str, Any]], str]:
        """Fetch past 48h + 24h forecast hourly weather synchronously; returns (records, 'LIVE'|'SIM')."""
        cached = self._get_cached(lat, lng)
        if cached is not None:
            return cached

        try:
            with httpx.Client(timeout=self.timeout_seconds) as client:
                resp = client.get(OPEN_METEO_URL, params=self._request_params(lat, lng))
                resp.raise_for_status()
                records = _parse_open_meteo_payload(resp.json())
                if records:
                    self._set_cache(lat, lng, records, "LIVE")
                    return records, "LIVE"
        except Exception as exc:
            logger.info("Open-Meteo sync fetch failed (%s); using SIM weather fallback.", exc)

        fallback = _generate_fallback_hourly(lat, lng)
        self._set_cache(lat, lng, fallback, "SIM")
        return fallback, "SIM"

    def _select_reference_hour(
        self, records: List[Dict[str, Any]], hour: Optional[int] = None
    ) -> Dict[str, Any]:
        """Select the latest past/current reading, or match the requested hour-of-day (0-23)."""
        if not records:
            return {
                "timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:00"),
                "temperature_2m": 32.0,
                "relative_humidity_2m": 25.0,
                "wind_speed_10m": 8.0,
                "shortwave_radiation": 600.0,
            }
        # Index ~48 corresponds to current hour when past_days=2
        current_idx = min(len(records) - 1, 48)
        if hour is None:
            return records[current_idx]

        target_h = max(0, min(23, int(hour)))
        # Search recent 24h window around current index first
        window = records[max(0, current_idx - 23) : min(len(records), current_idx + 24)]
        for rec in reversed(window):
            ts = rec.get("timestamp", "")
            if len(ts) >= 13:
                try:
                    if int(ts[11:13]) == target_h:
                        return rec
                except ValueError:
                    continue
        return records[current_idx]

    def build_thermal_grid(
        self,
        records: List[Dict[str, Any]],
        bbox: Optional[List[float]] = None,
        resolution: str = "20m",
        city: Optional[str] = None,
        hour: Optional[int] = None,
        grid_steps: int = 16,
        layer_mode: str = "hybrid",
        osm_cell_features: Optional[List[Dict[str, Any]]] = None,
        osm_feature_counts: Optional[Dict[str, int]] = None,
    ) -> ThermalGridResponse:
        """Build a spatial thermal grid separating real Open-Meteo baseline from spatial offset.

        layer_mode:
          - 'osm_map': real Open-Meteo baseline + OpenStreetMap feature-based surface offset
          - 'hybrid': real ambient+solar+wind baseline + legacy synthetic urban corridor gradient
          - 'uniform_live': pure Open-Meteo ambient+solar+wind only (zero spatial offset)
        """
        raw_mode = str(layer_mode).lower()
        if raw_mode == "uniform_live":
            mode = "uniform_live"
        elif raw_mode == "osm_map":
            mode = "osm_map"
        else:
            mode = "hybrid"

        city_label, center_lat_default, center_lng_default = resolve_city_coords(city)
        if not bbox or len(bbox) != 4:
            if city:
                bbox = [
                    round(center_lat_default - 0.015, 6),
                    round(center_lng_default - 0.015, 6),
                    round(center_lat_default + 0.015, 6),
                    round(center_lng_default + 0.015, 6),
                ]
            else:
                bbox = settings.DEFAULT_BBOX

        min_lat, min_lon, max_lat, max_lon = bbox
        if min_lat > max_lat:
            min_lat, max_lat = max_lat, min_lat
        if min_lon > max_lon:
            min_lon, max_lon = max_lon, min_lon

        ref = self._select_reference_hour(records, hour=hour)
        ambient_temp = float(ref["temperature_2m"])
        solar_radiation = float(ref.get("shortwave_radiation", 0.0))
        wind_speed = float(ref.get("wind_speed_10m", 0.0))

        # Surface heating offset: shortwave_radiation * 0.008; capped wind cooling
        solar_heating_offset = solar_radiation * 0.008
        wind_cooling = min(2.0, wind_speed * 0.05)
        real_baseline = round(ambient_temp + solar_heating_offset - wind_cooling, 2)

        # Persistence baseline: consecutive recent hours within 4°C of ref or >=35°C
        recent = records[max(0, len(records) - 48) :]
        hot_hours = sum(1 for r in recent if float(r["temperature_2m"]) >= max(30.0, ambient_temp - 3.0))
        base_persistence = round(max(0.5, min(24.0, hot_hours / 4.0)), 1)

        lat_step = (max_lat - min_lat) / max(grid_steps, 1)
        lon_step = (max_lon - min_lon) / max(grid_steps, 1)
        center_lat = (min_lat + max_lat) / 2.0
        center_lon = (min_lon + max_lon) / 2.0
        half_lat = max((max_lat - min_lat) / 2.0, 1e-4)
        half_lon = max((max_lon - min_lon) / 2.0, 1e-4)

        osm_map_idx: Dict[Tuple[int, int], Dict[str, Any]] = {}
        if mode == "osm_map":
            if osm_cell_features is None:
                fetched, fetched_counts, _ = get_osm_cell_features(
                    [min_lat, min_lon, max_lat, max_lon], grid_steps=grid_steps
                )
                osm_cell_features = fetched
                osm_feature_counts = fetched_counts
            if osm_cell_features:
                for entry in osm_cell_features:
                    osm_map_idx[(int(entry["i"]), int(entry["j"]))] = entry

        cells: List[ThermalCell] = []
        offsets: List[float] = []
        for i in range(grid_steps):
            for j in range(grid_steps):
                cell_lat = round(min_lat + (i + 0.5) * lat_step, 6)
                cell_lon = round(min_lon + (j + 0.5) * lon_step, 6)
                map_feat: Optional[Dict[str, Any]] = None

                if mode == "uniform_live":
                    urban_gradient = 0.0
                    spatial_offset = 0.0
                elif mode == "osm_map" and (i, j) in osm_map_idx:
                    scored = score_cell_features(osm_map_idx[(i, j)], solar_radiation_wm2=solar_radiation)
                    spatial_offset = float(scored["osm_offset_c"])
                    urban_gradient = max(0.0, spatial_offset)
                    map_feat = scored
                elif mode == "osm_map":
                    # Honest zero offset if OSM data unavailable for a cell (never invent synthetic stripe!)
                    urban_gradient = 0.0
                    spatial_offset = 0.0
                else:
                    norm_lat = (cell_lat - center_lat) / half_lat
                    norm_lon = (cell_lon - center_lon) / half_lon
                    norm_dist = math.sqrt(norm_lat ** 2 + norm_lon ** 2)

                    # Legacy deterministic urban heat-island corridor (comparison baseline only)
                    urban_gradient = max(0.0, 1.0 - norm_dist / 1.35) * 4.5
                    corridor_dist = abs(norm_lat - 0.85 * norm_lon) / math.sqrt(1.0 + 0.85 ** 2)
                    asphalt_corridor = 4.2 * math.exp(-((corridor_dist / 0.22) ** 2))
                    shaded_pocket = -5.5 * math.exp(
                        -(((norm_lat - 0.35) / 0.38) ** 2 + ((norm_lon + 0.25) / 0.38) ** 2)
                    )
                    canopy_variation = 1.2 * math.sin(i * 0.9 + j * 0.45) * math.cos(j * 0.7)
                    spatial_offset = round(
                        urban_gradient + asphalt_corridor + shaded_pocket + canopy_variation, 2
                    )

                surface_temp = round(real_baseline + spatial_offset, 2)
                offsets.append(spatial_offset)

                persistence = round(
                    max(0.5, base_persistence + max(0.0, urban_gradient) * 0.5), 1
                )
                exceedance_flag = surface_temp >= 40.0

                cells.append(
                    ThermalCell(
                        latitude=cell_lat,
                        longitude=cell_lon,
                        temperature_c=surface_temp,
                        persistence_hours=persistence,
                        exceedance_flag=exceedance_flag,
                        ambient_base_c=real_baseline,
                        synthetic_offset_c=spatial_offset,
                        map_features=map_feat,
                    )
                )

        return ThermalGridResponse(
            location=city_label,
            resolution=resolution,
            total_cells=len(cells),
            cells=cells,
            layer_mode=mode,
            ambient_temp_c=round(ambient_temp, 2),
            solar_radiation_wm2=round(solar_radiation, 1),
            wind_speed_kmh=round(wind_speed, 1),
            synthetic_delta_range_c=[round(min(offsets), 2), round(max(offsets), 2)] if offsets else [0.0, 0.0],
            osm_feature_counts=osm_feature_counts if mode == "osm_map" else None,
        )

    async def get_heat_intelligence(
        self,
        bbox: Optional[List[float]] = None,
        resolution: str = "20m",
        city: Optional[str] = None,
        hour: Optional[int] = None,
        layer_mode: str = "hybrid",
    ) -> Tuple[ThermalGridResponse, str]:
        """Fetch Open-Meteo telemetry and build a high-density spatial grid; returns (grid, 'LIVE'|'SIM')."""
        _, default_lat, default_lng = resolve_city_coords(city)
        if bbox and len(bbox) == 4:
            center_lat = (bbox[0] + bbox[2]) / 2.0
            center_lng = (bbox[1] + bbox[3]) / 2.0
        else:
            center_lat, center_lng = default_lat, default_lng

        records, data_source = await self.fetch_hourly_weather(center_lat, center_lng)
        grid = self.build_thermal_grid(
            records=records,
            bbox=bbox,
            resolution=resolution,
            city=city,
            hour=hour,
            layer_mode=layer_mode,
        )
        return grid, data_source

    def get_heat_intelligence_sync(
        self,
        bbox: Optional[List[float]] = None,
        resolution: str = "20m",
        city: Optional[str] = None,
        hour: Optional[int] = None,
    ) -> Tuple[ThermalGridResponse, str]:
        """Synchronous variant of get_heat_intelligence for LangChain tools."""
        _, default_lat, default_lng = resolve_city_coords(city)
        if bbox and len(bbox) == 4:
            center_lat = (bbox[0] + bbox[2]) / 2.0
            center_lng = (bbox[1] + bbox[3]) / 2.0
        else:
            center_lat, center_lng = default_lat, default_lng

        records, data_source = self.fetch_hourly_weather_sync(center_lat, center_lng)
        grid = self.build_thermal_grid(
            records=records,
            bbox=bbox,
            resolution=resolution,
            city=city,
            hour=hour,
        )
        return grid, data_source

    async def check_reachable(self, lat: float = 33.4484, lng: float = -112.0740) -> str:
        """Return 'LIVE' if Open-Meteo is reachable (using TTL cache), else 'SIM'."""
        _, source = await self.fetch_hourly_weather(lat, lng)
        return source


open_meteo_client = OpenMeteoClient()
