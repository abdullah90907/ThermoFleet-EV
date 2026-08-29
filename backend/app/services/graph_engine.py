"""GraphEngine service for fetching, preparing, and caching spatial street networks."""

import logging
import math
from typing import Dict, Optional, Tuple

import networkx as nx
import osmnx as ox
from shapely.geometry import LineString

logger = logging.getLogger(__name__)


class GraphEngine:
    """Singleton service for loading, enriching, and caching spatial street graph networks."""

    _instance: Optional["GraphEngine"] = None

    def __new__(cls) -> "GraphEngine":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
            cls._instance._initialized = False
        return cls._instance

    def __init__(self) -> None:
        if getattr(self, "_initialized", False):
            return
        self._graph_cache: Dict[Tuple[float, float, int], nx.MultiDiGraph] = {}
        self._initialized = True

    def _cache_key(self, lat: float, lng: float, dist: int) -> Tuple[float, float, int]:
        """Generate quantized cache key for graph coordinate queries."""
        return (round(lat, 3), round(lng, 3), int(dist))

    def _ensure_edge_metrics(self, graph: nx.MultiDiGraph) -> nx.MultiDiGraph:
        """Enrich graph edges with speeds and travel times across OSMnx versions."""
        try:
            # Check osmnx module variations
            if hasattr(ox, "routing") and hasattr(ox.routing, "add_edge_speeds"):
                graph = ox.routing.add_edge_speeds(graph)
                graph = ox.routing.add_edge_travel_times(graph)
            elif hasattr(ox, "speed") and hasattr(ox.speed, "add_edge_speeds"):
                graph = ox.speed.add_edge_speeds(graph)
                graph = ox.speed.add_edge_travel_times(graph)
            elif hasattr(ox, "add_edge_speeds"):
                graph = ox.add_edge_speeds(graph)
                graph = ox.add_edge_travel_times(graph)
        except Exception as exc:
            logger.warning("OSMnx speed/travel time calculation fallback used: %s", exc)

        # Ensure all edges have length, speed_kph, and travel_time fallback
        for u, v, k, data in graph.edges(keys=True, data=True):
            if "length" not in data or data["length"] is None or data["length"] <= 0:
                u_node = graph.nodes[u]
                v_node = graph.nodes[v]
                dlat = (v_node.get("y", 0) - u_node.get("y", 0)) * 111000
                dlon = (v_node.get("x", 0) - u_node.get("x", 0)) * 111000 * math.cos(
                    math.radians(u_node.get("y", 0))
                )
                data["length"] = max(1.0, math.sqrt(dlat**2 + dlon**2))

            if "speed_kph" not in data or data["speed_kph"] is None:
                data["speed_kph"] = 45.0  # standard urban speed in km/h

            speed_kph = (
                data["speed_kph"]
                if isinstance(data["speed_kph"], (int, float))
                else 45.0
            )
            speed_mps = max(1.0, (speed_kph * 1000.0) / 3600.0)

            if "travel_time" not in data or data["travel_time"] is None:
                data["travel_time"] = data["length"] / speed_mps

            # Midpoint coordinate calculation for spatial mapping
            u_node = graph.nodes[u]
            v_node = graph.nodes[v]
            mid_lat = (u_node.get("y", 0.0) + v_node.get("y", 0.0)) / 2.0
            mid_lng = (u_node.get("x", 0.0) + v_node.get("x", 0.0)) / 2.0
            data["mid_lat"] = mid_lat
            data["mid_lng"] = mid_lng

            if "geometry" not in data or data["geometry"] is None:
                data["geometry"] = LineString(
                    [(u_node.get("x", 0.0), u_node.get("y", 0.0)),
                     (v_node.get("x", 0.0), v_node.get("y", 0.0))]
                )

        return graph

    def _create_synthetic_grid_graph(
        self, center_lat: float, center_lng: float, dist_meters: int
    ) -> nx.MultiDiGraph:
        """Create a synthetic high-connectivity street network when offline or Overpass fails."""
        logger.info(
            "Constructing synthetic street network around (%f, %f)",
            center_lat,
            center_lng,
        )
        G = nx.MultiDiGraph()
        G.graph["crs"] = "EPSG:4326"

        grid_size = 7
        delta_lat = (dist_meters / 111000.0) / (grid_size - 1)
        delta_lon = (
            dist_meters
            / (111000.0 * max(0.1, math.cos(math.radians(center_lat))))
        ) / (grid_size - 1)

        start_lat = center_lat - (dist_meters / (2.0 * 111000.0))
        start_lon = center_lng - (
            dist_meters
            / (2.0 * 111000.0 * max(0.1, math.cos(math.radians(center_lat))))
        )

        node_id_map: Dict[Tuple[int, int], int] = {}
        curr_id = 1

        for r in range(grid_size):
            for c in range(grid_size):
                lat = start_lat + r * delta_lat
                lon = start_lon + c * delta_lon
                node_id = curr_id
                curr_id += 1
                node_id_map[(r, c)] = node_id
                G.add_node(
                    node_id,
                    y=lat,
                    x=lon,
                    street_count=4,
                )

        for r in range(grid_size):
            for c in range(grid_size):
                u = node_id_map[(r, c)]
                # Connect Horizontal
                if c + 1 < grid_size:
                    v = node_id_map[(r, c + 1)]
                    length = dist_meters / (grid_size - 1)
                    G.add_edge(
                        u,
                        v,
                        0,
                        length=length,
                        speed_kph=45.0,
                        travel_time=length / (45.0 * 1000 / 3600),
                        highway="residential",
                    )
                    G.add_edge(
                        v,
                        u,
                        0,
                        length=length,
                        speed_kph=45.0,
                        travel_time=length / (45.0 * 1000 / 3600),
                        highway="residential",
                    )
                # Connect Vertical
                if r + 1 < grid_size:
                    v = node_id_map[(r + 1, c)]
                    length = dist_meters / (grid_size - 1)
                    G.add_edge(
                        u,
                        v,
                        0,
                        length=length,
                        speed_kph=45.0,
                        travel_time=length / (45.0 * 1000 / 3600),
                        highway="residential",
                    )
                    G.add_edge(
                        v,
                        u,
                        0,
                        length=length,
                        speed_kph=45.0,
                        travel_time=length / (45.0 * 1000 / 3600),
                        highway="residential",
                    )

        return self._ensure_edge_metrics(G)

    def load_or_fetch_graph(
        self, center_lat: float, center_lng: float, dist_meters: int = 4000
    ) -> nx.MultiDiGraph:
        """Load street graph from in-memory cache or download via OSMnx.

        Args:
            center_lat: Latitude center point
            center_lng: Longitude center point
            dist_meters: Radius distance in meters (default: 4000m)

        Returns:
            Enriched NetworkX MultiDiGraph
        """
        key = self._cache_key(center_lat, center_lng, dist_meters)
        if key in self._graph_cache:
            logger.info("Serving graph from memory cache for key: %s", key)
            return self._graph_cache[key]

        try:
            logger.info(
                "Fetching OpenStreetMap graph for (%f, %f) radius=%dm",
                center_lat,
                center_lng,
                dist_meters,
            )
            # Configure OSMnx settings
            if hasattr(ox, "settings"):
                ox.settings.use_cache = True
                ox.settings.log_console = False

            # Download drivable street network
            graph = ox.graph_from_point(
                (center_lat, center_lng),
                dist=dist_meters,
                network_type="drive",
                simplify=True,
            )
            graph = self._ensure_edge_metrics(graph)

        except Exception as exc:
            logger.warning(
                "OSMnx live graph query failed (%s). Generating synthetic street network.",
                exc,
            )
            graph = self._create_synthetic_grid_graph(
                center_lat, center_lng, dist_meters
            )

        self._graph_cache[key] = graph
        return graph

    def clear_cache(self) -> None:
        """Clear the in-memory graph cache."""
        self._graph_cache.clear()


graph_engine = GraphEngine()
