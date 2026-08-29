"""SpatialMatcher service for indexing and mapping thermal microclimate telemetry onto road network edges."""

import logging
from typing import List, Union

import networkx as nx
import numpy as np
from scipy.spatial import KDTree

from app.schemas.thermal_schema import ThermalCell

logger = logging.getLogger(__name__)


class SpatialMatcher:
    """Fast spatial indexer using KD-Tree to fuse microclimate cells with road network edges."""

    def assign_temperatures_to_edges(
        self,
        graph: nx.MultiDiGraph,
        thermal_cells: List[Union[ThermalCell, dict]],
    ) -> nx.MultiDiGraph:
        """Map nearest thermal grid telemetry to every road segment in the network.

        Args:
            graph: Road network graph with edge coordinates
            thermal_cells: List of ThermalCell schema objects or dictionaries

        Returns:
            Enriched NetworkX MultiDiGraph with thermal attributes on all edges
        """
        if not thermal_cells:
            logger.warning("Empty thermal cell dataset provided. Applying default baselines.")
            for _, _, _, data in graph.edges(keys=True, data=True):
                data["temperature_c"] = 35.0
                data["persistence_hours"] = 1.0
                data["exceedance_flag"] = False
            return graph

        # Parse thermal cell coordinates and attributes
        cell_coords: List[List[float]] = []
        cell_data: List[ThermalCell] = []

        for cell in thermal_cells:
            if isinstance(cell, dict):
                c_obj = ThermalCell(**cell)
            else:
                c_obj = cell
            cell_coords.append([c_obj.latitude, c_obj.longitude])
            cell_data.append(c_obj)

        # Build KD-Tree spatial index over thermal sensor / cell coordinates
        tree = KDTree(np.array(cell_coords))

        # Collect midpoints of all graph edges
        edge_refs = []
        edge_midpoints = []

        for u, v, k, data in graph.edges(keys=True, data=True):
            mid_lat = data.get("mid_lat")
            mid_lng = data.get("mid_lng")

            if mid_lat is None or mid_lng is None:
                u_node = graph.nodes[u]
                v_node = graph.nodes[v]
                mid_lat = (u_node.get("y", 0.0) + v_node.get("y", 0.0)) / 2.0
                mid_lng = (u_node.get("x", 0.0) + v_node.get("x", 0.0)) / 2.0
                data["mid_lat"] = mid_lat
                data["mid_lng"] = mid_lng

            edge_refs.append(data)
            edge_midpoints.append([mid_lat, mid_lng])

        if not edge_midpoints:
            return graph

        # Batch query nearest thermal cell for all edge midpoints
        _, indices = tree.query(np.array(edge_midpoints))

        # Vectorized assignment
        for i, idx in enumerate(indices):
            matched = cell_data[int(idx)]
            edge_refs[i]["temperature_c"] = float(matched.temperature_c)
            edge_refs[i]["persistence_hours"] = float(matched.persistence_hours)
            edge_refs[i]["exceedance_flag"] = bool(matched.exceedance_flag)

        logger.info(
            "Successfully assigned thermal telemetry across %d graph edges via KD-Tree",
            len(edge_refs),
        )
        return graph


spatial_matcher = SpatialMatcher()
