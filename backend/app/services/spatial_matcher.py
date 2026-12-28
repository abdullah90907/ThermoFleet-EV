"""SpatialMatcher service for indexing and mapping thermal microclimate telemetry onto road network edges."""

import logging
from typing import Any, Dict, List, Tuple, Union

import networkx as nx
import numpy as np
from scipy.spatial import KDTree

from app.schemas.thermal_schema import ThermalCell

logger = logging.getLogger(__name__)

EdgeKey = Tuple[Any, Any, Any]
EdgeTelemetryMap = Dict[EdgeKey, Dict[str, Any]]


class SpatialMatcher:
    """Fast spatial indexer using KD-Tree to fuse microclimate cells with road network edges."""

    def match_temperatures_to_edges(
        self,
        graph: nx.MultiDiGraph,
        thermal_cells: List[Union[ThermalCell, dict]],
    ) -> EdgeTelemetryMap:
        """Return a per-edge thermal telemetry map without mutating the cached graph.

        Args:
            graph: Road network graph with edge coordinates
            thermal_cells: List of ThermalCell schema objects or dictionaries

        Returns:
            Dictionary mapping (u, v, key) -> {temperature_c, persistence_hours, exceedance_flag}
        """
        telemetry: EdgeTelemetryMap = {}

        if not thermal_cells:
            logger.warning("Empty thermal cell dataset provided. Applying default baselines.")
            for u, v, k in graph.edges(keys=True):
                telemetry[(u, v, k)] = {
                    "temperature_c": 35.0,
                    "persistence_hours": 1.0,
                    "exceedance_flag": False,
                }
            return telemetry

        # Parse thermal cell coordinates and attributes
        cell_coords: List[List[float]] = []
        cell_data: List[ThermalCell] = []

        for cell in thermal_cells:
            c_obj = ThermalCell(**cell) if isinstance(cell, dict) else cell
            cell_coords.append([c_obj.latitude, c_obj.longitude])
            cell_data.append(c_obj)

        # Build KD-Tree spatial index over thermal sensor / cell coordinates
        tree = KDTree(np.array(cell_coords))

        edge_keys: List[EdgeKey] = []
        edge_midpoints: List[List[float]] = []

        for u, v, k, data in graph.edges(keys=True, data=True):
            mid_lat = data.get("mid_lat")
            mid_lng = data.get("mid_lng")

            if mid_lat is None or mid_lng is None:
                u_node = graph.nodes[u]
                v_node = graph.nodes[v]
                mid_lat = (u_node.get("y", 0.0) + v_node.get("y", 0.0)) / 2.0
                mid_lng = (u_node.get("x", 0.0) + v_node.get("x", 0.0)) / 2.0

            edge_keys.append((u, v, k))
            edge_midpoints.append([mid_lat, mid_lng])

        if not edge_midpoints:
            return telemetry

        _, indices = tree.query(np.array(edge_midpoints))

        for i, idx in enumerate(indices):
            matched = cell_data[int(idx)]
            telemetry[edge_keys[i]] = {
                "temperature_c": float(matched.temperature_c),
                "persistence_hours": float(matched.persistence_hours),
                "exceedance_flag": bool(matched.exceedance_flag),
            }

        logger.info(
            "Successfully mapped thermal telemetry across %d graph edges via KD-Tree (non-mutating)",
            len(telemetry),
        )
        return telemetry

    def assign_temperatures_to_edges(
        self,
        graph: nx.MultiDiGraph,
        thermal_cells: List[Union[ThermalCell, dict]],
    ) -> nx.MultiDiGraph:
        """Return a fresh MultiDiGraph copy enriched with thermal telemetry without mutating input graph."""
        telemetry = self.match_temperatures_to_edges(graph, thermal_cells)

        enriched = nx.MultiDiGraph(**dict(graph.graph))
        for node_id, node_data in graph.nodes(data=True):
            enriched.add_node(node_id, **dict(node_data))

        for u, v, k, edge_data in graph.edges(keys=True, data=True):
            attrs = dict(edge_data)
            attrs.update(telemetry.get((u, v, k), {}))
            enriched.add_edge(u, v, key=k, **attrs)

        return enriched


spatial_matcher = SpatialMatcher()
