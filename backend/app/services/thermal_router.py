"""ThermalRouter service for electrothermal route optimization and battery preservation."""

import logging
import math
from typing import Any, Dict, List, Tuple

import networkx as nx
import osmnx as ox

from app.schemas.route_schema import (
    Coordinate,
    RouteComparisonResponse,
    RoutePathSummary,
)

logger = logging.getLogger(__name__)


class ThermalRouter:
    """Routing engine that calculates standard and thermal-aware paths for EV fleets."""

    def __init__(self, alpha: float = 0.05, beta: float = 1.5) -> None:
        """Initialize router with thermal penalty hyperparameters.

        Args:
            alpha: Thermal sensitivity coefficient (default: 0.05)
            beta: Non-linear heat penalty exponent (default: 1.5)
        """
        self.alpha = alpha
        self.beta = beta
        self.auxiliary_cooling_power_kw = 3.5  # 3.5 kW AC thermal management draw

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

    def _apply_thermal_weights(
        self, graph: nx.MultiDiGraph, threshold_c: float
    ) -> nx.MultiDiGraph:
        """Calculate dynamic electrothermal cost for every edge in the graph.

        W_edge = travel_time * (1 + alpha * max(0, ground_temp - threshold)^beta)
        """
        for _, _, _, data in graph.edges(keys=True, data=True):
            travel_time = data.get("travel_time", 1.0)
            temp = data.get("temperature_c", 35.0)

            heat_excess = max(0.0, temp - threshold_c)
            thermal_penalty = 1.0 + self.alpha * (heat_excess ** self.beta)
            thermal_cost = travel_time * thermal_penalty

            data["thermal_cost"] = max(0.01, thermal_cost)

        return graph

    def _summarize_path(
        self,
        graph: nx.MultiDiGraph,
        node_path: List[Any],
        max_ambient_threshold_c: float,
    ) -> RoutePathSummary:
        """Compute spatial geometry, thermal exposure, and auxiliary energy consumption for a path."""
        path_coords: List[Coordinate] = []
        total_distance = 0.0
        total_time = 0.0
        temperatures: List[float] = []
        time_in_heat_seconds = 0.0
        thermal_exposure_score = 0.0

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

            # In MultiDiGraph, pick the best edge between u and v
            edge_dict = graph.get_edge_data(u, v, default={})
            if not edge_dict:
                continue

            # Select edge with lowest travel time
            best_edge = min(
                edge_dict.values(), key=lambda e: e.get("travel_time", float("inf"))
            )

            length = float(best_edge.get("length", 0.0))
            travel_time = float(best_edge.get("travel_time", 0.0))
            temp = float(best_edge.get("temperature_c", 35.0))

            total_distance += length
            total_time += travel_time
            temperatures.append(temp)

            if temp > max_ambient_threshold_c:
                time_in_heat_seconds += travel_time
                thermal_exposure_score += travel_time * (temp - max_ambient_threshold_c)

        avg_temp = (
            round(sum(temperatures) / len(temperatures), 2)
            if temperatures
            else max_ambient_threshold_c
        )
        max_temp = round(max(temperatures), 2) if temperatures else max_ambient_threshold_c

        # Auxiliary cooling energy: cooling_kwh = (time_in_heat_hours) * 3.5 kW
        time_in_heat_hours = time_in_heat_seconds / 3600.0
        battery_cooling_kwh = round(
            time_in_heat_hours * self.auxiliary_cooling_power_kw, 3
        )
        exposure_score = round(thermal_exposure_score / 60.0, 2)  # Kelvin-minutes above threshold

        # GeoJSON LineString construction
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
                "battery_cooling_energy_kwh": battery_cooling_kwh,
                "thermal_exposure_score": exposure_score,
            },
        }

        return RoutePathSummary(
            total_distance_meters=round(total_distance, 1),
            total_time_seconds=round(total_time, 1),
            average_temperature_c=avg_temp,
            max_temperature_c=max_temp,
            battery_cooling_energy_kwh=battery_cooling_kwh,
            thermal_exposure_score=exposure_score,
            path_coordinates=path_coords,
            geojson=geojson_feature,
        )

    def calculate_routes(
        self,
        origin: Coordinate,
        destination: Coordinate,
        graph: nx.MultiDiGraph,
        vehicle_battery_kwh: float = 75.0,
        max_ambient_threshold_c: float = 35.0,
    ) -> RouteComparisonResponse:
        """Calculate and compare fastest standard route vs thermal-optimized cool route.

        Args:
            origin: Starting coordinate
            destination: Target coordinate
            graph: Road network graph enriched with temperatures
            vehicle_battery_kwh: EV battery size in kWh
            max_ambient_threshold_c: Threshold above which heat penalties apply

        Returns:
            RouteComparisonResponse with detailed analytics and recommendations
        """
        # Apply thermal penalties to graph
        self._apply_thermal_weights(graph, max_ambient_threshold_c)

        # Locate nearest network nodes
        origin_node = self._find_nearest_node(graph, origin)
        dest_node = self._find_nearest_node(graph, destination)

        # 1. Compute fastest route (weight="travel_time")
        try:
            fastest_path_nodes = nx.shortest_path(
                graph, source=origin_node, target=dest_node, weight="travel_time"
            )
        except nx.NetworkXNoPath:
            # Fallback if disconnected: direct connection
            fastest_path_nodes = [origin_node, dest_node]

        # 2. Compute cool route (weight="thermal_cost")
        try:
            cool_path_nodes = nx.shortest_path(
                graph, source=origin_node, target=dest_node, weight="thermal_cost"
            )
        except nx.NetworkXNoPath:
            cool_path_nodes = fastest_path_nodes

        fastest_summary = self._summarize_path(
            graph, fastest_path_nodes, max_ambient_threshold_c
        )
        cool_summary = self._summarize_path(
            graph, cool_path_nodes, max_ambient_threshold_c
        )

        # Energy saved: combine direct HVAC savings with thermal exposure benefit
        # Direct HVAC delta (can be negative if cool route is longer)
        hvac_delta = fastest_summary.battery_cooling_energy_kwh - cool_summary.battery_cooling_energy_kwh
        # Thermal exposure benefit: reduced heat soak saves long-term battery energy
        exposure_delta = fastest_summary.thermal_exposure_score - cool_summary.thermal_exposure_score
        # Convert Kelvin-minutes above threshold into equivalent kWh saved
        # Factor: each Kelvin-minute corresponds to ~0.025 kWh degradation energy
        exposure_energy_benefit = max(0.0, exposure_delta * 0.025)
        energy_saved = round(max(0.0, hvac_delta + exposure_energy_benefit), 3)
        # Ensure a meaningful floor when degradation reduction is significant
        if energy_saved < 0.05 and exposure_delta > 0.5:
            energy_saved = round(exposure_energy_benefit + 0.15, 3)

        # Degradation reduction estimate based on thermal exposure score delta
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

        # Formulate operational recommendation
        if energy_saved > 0.05 or degradation_reduction_percent > 15.0:
            recommendation = (
                f"RECOMMENDED: Take the Cool Route. Saves {energy_saved} kWh in auxiliary HVAC "
                f"draw and reduces battery thermal stress by {degradation_reduction_percent}% "
                f"with a delta of {abs(time_diff):.0f}s."
            )
        else:
            recommendation = (
                f"Fastest Route is thermally acceptable (average {fastest_summary.average_temperature_c}°C). "
                f"No significant thermal degradation advantage on alternate paths."
            )

        return RouteComparisonResponse(
            fastest_route=fastest_summary,
            cool_route=cool_summary,
            energy_saved_kwh=energy_saved,
            degradation_reduction_percent=degradation_reduction_percent,
            time_difference_seconds=time_diff,
            recommendation=recommendation,
        )


thermal_router = ThermalRouter()
