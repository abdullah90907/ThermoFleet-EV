"""ThermalRouter service for electrothermal route optimization and battery preservation."""

import logging
import math
from typing import Any, Dict, List, Optional, Tuple

import networkx as nx
import osmnx as ox

from app.schemas.route_schema import (
    Coordinate,
    RouteComparisonResponse,
    RoutePathSummary,
)
from app.schemas.thermal_schema import ThermalCell

logger = logging.getLogger(__name__)

EdgeTelemetryMap = Dict[Tuple[Any, Any, Any], Dict[str, Any]]


def scale_cells_for_heatwave(
    cells: List[ThermalCell],
    min_temp_c: float = 36.0,
    max_temp_c: float = 47.5,
) -> List[ThermalCell]:
    """Deterministically scale thermal grid cells into a Phoenix summer heatwave range (36.0–47.5°C)."""
    if not cells:
        return cells
    temps = [float(c.temperature_c) for c in cells]
    t_min = min(temps)
    t_max = max(temps)
    span = max(t_max - t_min, 1e-6)

    scaled: List[ThermalCell] = []
    for c in cells:
        norm = (float(c.temperature_c) - t_min) / span
        new_temp = round(min_temp_c + norm * (max_temp_c - min_temp_c), 2)
        scaled.append(
            ThermalCell(
                latitude=c.latitude,
                longitude=c.longitude,
                temperature_c=new_temp,
                persistence_hours=round(max(2.0, c.persistence_hours + norm * 4.0), 1),
                exceedance_flag=new_temp >= 40.0,
            )
        )
    return scaled


def apply_diurnal_scaling(base_temp_c: float, hour: Optional[int]) -> float:
    """Scale ground temperature dynamically by hour of day (0-23) relative to 13:00 baseline."""
    if hour is None:
        return base_temp_c
    h = max(0, min(23, int(hour)))
    solar_curve = math.cos(math.radians((h - 14) * 15))
    baseline_curve = math.cos(math.radians((13 - 14) * 15))
    adjusted = base_temp_c + 6.5 * (solar_curve - baseline_curve)
    return round(max(15.0, min(55.0, adjusted)), 2)


class ThermalRouter:
    """Routing engine that calculates standard and thermal-aware paths for EV fleets."""

    def __init__(self, alpha: float = 0.05, beta: float = 2.0) -> None:
        """Initialize router with thermal penalty hyperparameters.

        Args:
            alpha: Thermal sensitivity coefficient (default: 0.05)
            beta: Non-linear heat penalty exponent (default: 1.5)
        """
        self.alpha = alpha
        self.beta = beta
        self.auxiliary_cooling_power_kw = 3.5  # Nominal 3.5 kW AC draw for a 75 kWh pack

    def _find_nearest_node(
        self, graph: nx.MultiDiGraph, coord: Coordinate
    ) -> Any:
        """Locate the closest graph node to the requested coordinate."""
        try:
            if hasattr(ox, "distance") and hasattr(ox.distance, "nearest_nodes"):
                return ox.distance.nearest_nodes(
                    graph, coord.longitude, coord.latitude
                )
            elif hasattr(ox, "nearest_nodes"):
                return ox.nearest_nodes(graph, coord.longitude, coord.latitude)
        except Exception as exc:
            logger.debug("OSMnx nearest node fallback: %s", exc)

        # Fast Euclidean fallback over node coordinates
        best_node = None
        min_dist_sq = float("inf")
        target_lat = coord.latitude
        target_lon = coord.longitude

        for node_id, data in graph.nodes(data=True):
            lat = data.get("y", 0.0)
            lon = data.get("x", 0.0)
            dist_sq = (lat - target_lat) ** 2 + (lon - target_lon) ** 2
            if dist_sq < min_dist_sq:
                min_dist_sq = dist_sq
                best_node = node_id

        if best_node is None:
            raise ValueError(f"No valid graph node found near ({target_lat}, {target_lon})")

        return best_node

    def _edge_temperature(
        self,
        u: Any,
        v: Any,
        k: Any,
        edge_data: Dict[str, Any],
        edge_telemetry: Optional[EdgeTelemetryMap],
        hour: Optional[int],
    ) -> float:
        """Resolve effective edge temperature from per-request telemetry map or edge attributes."""
        if edge_telemetry is not None and (u, v, k) in edge_telemetry:
            base_temp = float(edge_telemetry[(u, v, k)].get("temperature_c", 35.0))
        else:
            base_temp = float(edge_data.get("temperature_c", 35.0))
        return apply_diurnal_scaling(base_temp, hour)

    def _compute_thermal_cost(
        self, travel_time: float, temp_c: float, threshold_c: float
    ) -> float:
        """Calculate dynamic electrothermal cost for a single edge without mutating the graph.

        W_edge = travel_time * (1 + alpha * max(0, ground_temp - threshold)^beta)
        """
        heat_excess = max(0.0, temp_c - threshold_c)
        thermal_penalty = 1.0 + self.alpha * (heat_excess ** self.beta)
        return max(0.01, travel_time * thermal_penalty)

    def _estimate_traction_kwh(
        self, distance_meters: float, total_time_seconds: float, vehicle_battery_kwh: float
    ) -> float:
        """Estimate drivetrain traction energy from distance, average speed, and battery-pack mass proxy."""
        if distance_meters <= 0.0:
            return 0.0
        distance_km = distance_meters / 1000.0
        avg_speed_kph = (distance_km / max(total_time_seconds / 3600.0, 1e-6))
        # Base consumption scales modestly with battery capacity (heavier pack -> higher rolling load)
        base_kwh_per_km = 0.16 + 0.0012 * max(10.0, vehicle_battery_kwh)
        # Aerodynamic drag penalty above 50 km/h
        aero_factor = 1.0 + 0.003 * max(0.0, avg_speed_kph - 50.0)
        return round(distance_km * base_kwh_per_km * aero_factor, 4)

    def _summarize_path(
        self,
        graph: nx.MultiDiGraph,
        node_path: List[Any],
        max_ambient_threshold_c: float,
        vehicle_battery_kwh: float = 75.0,
        edge_telemetry: Optional[EdgeTelemetryMap] = None,
        hour: Optional[int] = None,
    ) -> Tuple[RoutePathSummary, float]:
        """Compute geometry, thermal exposure, HVAC cooling kWh, and traction kWh for a path."""
        path_coords: List[Coordinate] = []
        total_distance = 0.0
        total_time = 0.0
        temperatures: List[float] = []
        cooling_kwh_total = 0.0
        thermal_exposure_score = 0.0
        pack_scale = max(0.4, vehicle_battery_kwh / 75.0)

        for node_id in node_path:
            node_data = graph.nodes[node_id]
            path_coords.append(
                Coordinate(
                    latitude=round(node_data.get("y", 0.0), 6),
                    longitude=round(node_data.get("x", 0.0), 6),
                )
            )

        # Traverse sequential edge segments
        for i in range(len(node_path) - 1):
            u = node_path[i]
            v = node_path[i + 1]

            edge_dict = graph.get_edge_data(u, v, default={})
            if not edge_dict:
                continue

            best_key, best_edge = min(
                edge_dict.items(),
                key=lambda item: item[1].get("travel_time", float("inf")),
            )

            length = float(best_edge.get("length", 0.0))
            travel_time = float(best_edge.get("travel_time", 0.0))
            temp = self._edge_temperature(
                u, v, best_key, best_edge, edge_telemetry, hour
            )

            total_distance += length
            total_time += travel_time
            temperatures.append(temp)

            if temp > max_ambient_threshold_c:
                excess = temp - max_ambient_threshold_c
                thermal_exposure_score += travel_time * excess
                # Active thermal management power scales with excess heat and battery pack size
                cooling_kw = min(
                    6.0 * pack_scale,
                    (1.5 + 0.35 * excess) * pack_scale,
                )
                cooling_kwh_total += (travel_time / 3600.0) * cooling_kw

        avg_temp = (
            round(sum(temperatures) / len(temperatures), 2)
            if temperatures
            else max_ambient_threshold_c
        )
        max_temp = round(max(temperatures), 2) if temperatures else max_ambient_threshold_c

        battery_cooling_kwh = round(cooling_kwh_total, 4)
        traction_kwh = self._estimate_traction_kwh(
            total_distance, total_time, vehicle_battery_kwh
        )
        total_energy_kwh = round(traction_kwh + battery_cooling_kwh, 4)
        exposure_score = round(thermal_exposure_score / 60.0, 2)  # Kelvin-minutes above threshold

        geojson_feature: Dict[str, Any] = {
            "type": "Feature",
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [c.longitude, c.latitude] for c in path_coords
                ],
            },
            "properties": {
                "total_distance_meters": round(total_distance, 1),
                "total_time_seconds": round(total_time, 1),
                "average_temperature_c": avg_temp,
                "max_temperature_c": max_temp,
                "battery_cooling_energy_kwh": round(battery_cooling_kwh, 3),
                "traction_energy_kwh": round(traction_kwh, 3),
                "total_energy_kwh": round(total_energy_kwh, 3),
                "thermal_exposure_score": exposure_score,
                "hour": hour,
            },
        }

        summary = RoutePathSummary(
            total_distance_meters=round(total_distance, 1),
            total_time_seconds=round(total_time, 1),
            average_temperature_c=avg_temp,
            max_temperature_c=max_temp,
            battery_cooling_energy_kwh=round(battery_cooling_kwh, 3),
            thermal_exposure_score=exposure_score,
            path_coordinates=path_coords,
            geojson=geojson_feature,
        )
        return summary, total_energy_kwh

    def calculate_routes(
        self,
        origin: Coordinate,
        destination: Coordinate,
        graph: nx.MultiDiGraph,
        vehicle_battery_kwh: float = 75.0,
        max_ambient_threshold_c: float = 35.0,
        edge_telemetry: Optional[EdgeTelemetryMap] = None,
        hour: Optional[int] = None,
    ) -> RouteComparisonResponse:
        """Calculate and compare fastest standard route vs thermal-optimized cool route.

        Uses per-request weight callables so the cached MultiDiGraph is never mutated.
        """
        origin_node = self._find_nearest_node(graph, origin)
        dest_node = self._find_nearest_node(graph, destination)

        def fastest_weight(_u: Any, _v: Any, d: Dict[Any, Dict[str, Any]]) -> float:
            return min(
                (max(0.01, float(attr.get("travel_time", 1.0))) for attr in d.values()),
                default=0.01,
            )

        def thermal_weight(u: Any, v: Any, d: Dict[Any, Dict[str, Any]]) -> float:
            return min(
                (
                    self._compute_thermal_cost(
                        travel_time=float(attr.get("travel_time", 1.0)),
                        temp_c=self._edge_temperature(
                            u, v, k, attr, edge_telemetry, hour
                        ),
                        threshold_c=max_ambient_threshold_c,
                    )
                    for k, attr in d.items()
                ),
                default=0.01,
            )

        # 1. Compute fastest route
        try:
            fastest_path_nodes = nx.shortest_path(
                graph, source=origin_node, target=dest_node, weight=fastest_weight
            )
        except nx.NetworkXNoPath:
            fastest_path_nodes = [origin_node, dest_node]

        # 2. Compute cool route using per-request electrothermal cost callable
        try:
            cool_path_nodes = nx.shortest_path(
                graph, source=origin_node, target=dest_node, weight=thermal_weight
            )
        except nx.NetworkXNoPath:
            cool_path_nodes = fastest_path_nodes

        fastest_summary, fastest_total_kwh = self._summarize_path(
            graph,
            fastest_path_nodes,
            max_ambient_threshold_c,
            vehicle_battery_kwh=vehicle_battery_kwh,
            edge_telemetry=edge_telemetry,
            hour=hour,
        )
        cool_summary, cool_total_kwh = self._summarize_path(
            graph,
            cool_path_nodes,
            max_ambient_threshold_c,
            vehicle_battery_kwh=vehicle_battery_kwh,
            edge_telemetry=edge_telemetry,
            hour=hour,
        )

        # True net energy savings (traction + active HVAC cooling) with no artificial floor
        net_energy_saved = round(max(0.0, fastest_total_kwh - cool_total_kwh), 3)

        # Degradation reduction estimate based strictly on thermal exposure score delta
        if fastest_summary.thermal_exposure_score > 0:
            exposure_reduction = (
                fastest_summary.thermal_exposure_score
                - cool_summary.thermal_exposure_score
            )
            degradation_reduction_percent = round(
                max(
                    0.0,
                    min(
                        100.0,
                        (exposure_reduction / fastest_summary.thermal_exposure_score)
                        * 100.0,
                    ),
                ),
                1,
            )
        else:
            degradation_reduction_percent = 0.0

        time_diff = round(
            cool_summary.total_time_seconds - fastest_summary.total_time_seconds, 1
        )

        temp_drop = round(
            fastest_summary.average_temperature_c - cool_summary.average_temperature_c, 2
        )
        if (
            net_energy_saved > 0.01
            or degradation_reduction_percent > 15.0
            or (fastest_summary.average_temperature_c >= 38.0 and temp_drop >= 0.4)
        ):
            recommendation = (
                f"RECOMMENDED: Take the Cool Route ({cool_summary.average_temperature_c:.1f}°C avg, "
                f"-{max(0.0, temp_drop):.1f}°C vs shortest). Cuts battery thermal stress by "
                f"{degradation_reduction_percent}% (net energy delta {net_energy_saved} kWh, "
                f"time {time_diff:+.0f}s)."
            )
        elif fastest_summary.average_temperature_c >= 38.0:
            recommendation = (
                f"HEAT CAUTION: All corridors exceed 38°C (avg {fastest_summary.average_temperature_c:.1f}°C). "
                f"Pre-cool battery pack and monitor HVAC draw."
            )
        else:
            recommendation = (
                f"Fastest Route is thermally nominal (average {fastest_summary.average_temperature_c:.1f}°C). "
                f"No significant thermal advantage on alternate paths."
            )

        return RouteComparisonResponse(
            fastest_route=fastest_summary,
            cool_route=cool_summary,
            energy_saved_kwh=net_energy_saved,
            degradation_reduction_percent=degradation_reduction_percent,
            time_difference_seconds=time_diff,
            recommendation=recommendation,
        )


thermal_router = ThermalRouter()
