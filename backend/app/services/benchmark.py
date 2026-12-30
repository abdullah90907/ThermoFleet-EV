"""Reproducible multi-trip benchmark (3 modes) and parameter sensitivity sweep."""

import math
import random
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import networkx as nx

from app.schemas.route_schema import Coordinate
from app.schemas.thermal_schema import ThermalCell
from app.services.osm_thermal import OSM_THERMAL_PARAMETERS
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_router import ThermalRouter, scale_cells_for_heatwave, thermal_router

# Published order-of-magnitude activation energy for Li-ion capacity fade Arrhenius scaling (~31.5 kJ/mol)
_ARRHENIUS_EA_J_MOL = 31500.0
_GAS_CONSTANT_R = 8.314


def _arrhenius_rate(temp_c: float) -> float:
    temp_k = max(250.0, temp_c + 273.15)
    return math.exp(-_ARRHENIUS_EA_J_MOL / (_GAS_CONSTANT_R * temp_k))


def _sample_od_pairs(
    graph: nx.MultiDiGraph, n_trips: int, seed: int, min_dist_m: float = 1200.0
) -> List[Tuple[Coordinate, Coordinate]]:
    rng = random.Random(seed)
    nodes = list(graph.nodes(data=True))
    if len(nodes) < 4:
        raise ValueError("Graph has fewer than 4 nodes; cannot sample OD pairs.")

    pairs: List[Tuple[Coordinate, Coordinate]] = []
    attempts = 0
    while len(pairs) < n_trips and attempts < n_trips * 40:
        attempts += 1
        _, u_data = rng.choice(nodes)
        _, v_data = rng.choice(nodes)
        dlat = (u_data["y"] - v_data["y"]) * 111000.0
        dlng = (u_data["x"] - v_data["x"]) * 111000.0 * math.cos(math.radians(u_data["y"]))
        if math.sqrt(dlat * dlat + dlng * dlng) >= min_dist_m:
            pairs.append(
                (
                    Coordinate(latitude=round(u_data["y"], 6), longitude=round(u_data["x"], 6)),
                    Coordinate(latitude=round(v_data["y"], 6), longitude=round(v_data["x"], 6)),
                )
            )
    return pairs


def _prepare_eval_cells(
    cells: List[ThermalCell], mode_name: str, heatwave_replay: bool
) -> List[ThermalCell]:
    if not heatwave_replay or not cells:
        return cells
    if mode_name == "uniform_live":
        target = 44.0
        return [
            ThermalCell(
                latitude=c.latitude,
                longitude=c.longitude,
                temperature_c=target,
                persistence_hours=4.0,
                exceedance_flag=True,
                ambient_base_c=target,
                synthetic_offset_c=0.0,
            )
            for c in cells
        ]
    return scale_cells_for_heatwave(cells, 36.0, 47.5)


def _evaluate_single_mode(
    graph: nx.MultiDiGraph,
    cells: List[ThermalCell],
    pairs: List[Tuple[Coordinate, Coordinate]],
    router: ThermalRouter,
    battery_kwh: float,
    threshold_c: float,
) -> Dict[str, Any]:
    tel = spatial_matcher.match_temperatures_to_edges(graph, cells)
    rows: List[Dict[str, Any]] = []

    for idx, (orig, dest) in enumerate(pairs, start=1):
        try:
            comp = router.calculate_routes(
                origin=orig,
                destination=dest,
                graph=graph,
                vehicle_battery_kwh=battery_kwh,
                max_ambient_threshold_c=threshold_c,
                edge_telemetry=tel,
                hour=None,
            )
        except Exception:
            continue

        fast = comp.fastest_route
        cool = comp.cool_route
        diverged = (
            abs(cool.total_distance_meters - fast.total_distance_meters) > 1.0
            or abs(cool.total_time_seconds - fast.total_time_seconds) > 0.5
        )
        arr_fast = _arrhenius_rate(fast.average_temperature_c)
        arr_cool = _arrhenius_rate(cool.average_temperature_c)
        arr_red_pct = round((1.0 - (arr_cool / max(arr_fast, 1e-12))) * 100.0, 2)

        fast_kwh = float(fast.geojson.get("properties", {}).get("total_energy_kwh", 0.0))
        cool_kwh = float(cool.geojson.get("properties", {}).get("total_energy_kwh", 0.0))

        rows.append(
            {
                "trip_id": idx,
                "origin": [orig.latitude, orig.longitude],
                "destination": [dest.latitude, dest.longitude],
                "shortest_time_s": round(fast.total_time_seconds, 1),
                "shortest_dist_m": round(fast.total_distance_meters, 1),
                "shortest_avg_temp_c": round(fast.average_temperature_c, 2),
                "shortest_max_temp_c": round(fast.max_temperature_c, 2),
                "shortest_total_kwh": round(fast_kwh, 4),
                "cool_time_s": round(cool.total_time_seconds, 1),
                "cool_dist_m": round(cool.total_distance_meters, 1),
                "cool_avg_temp_c": round(cool.average_temperature_c, 2),
                "cool_max_temp_c": round(cool.max_temperature_c, 2),
                "cool_total_kwh": round(cool_kwh, 4),
                "temp_reduction_c": round(fast.average_temperature_c - cool.average_temperature_c, 2),
                "peak_temp_reduction_c": round(fast.max_temperature_c - cool.max_temperature_c, 2),
                "time_delta_s": round(cool.total_time_seconds - fast.total_time_seconds, 1),
                "energy_saved_kwh": round(comp.energy_saved_kwh, 4),
                "arrhenius_stress_reduction_pct": arr_red_pct,
                "diverged": diverged,
            }
        )

    def _mean(k: str) -> float:
        return round(sum(r[k] for r in rows) / len(rows), 3) if rows else 0.0

    def _max(k: str) -> float:
        return round(max((r[k] for r in rows), default=0.0), 3)

    n_done = len(rows)
    return {
        "summary": {
            "n_trips": n_done,
            "diverge_rate_pct": round(100.0 * sum(1 for r in rows if r["diverged"]) / max(n_done, 1), 1),
            "diverged_trips": sum(1 for r in rows if r["diverged"]),
            "mean_shortest_avg_temp_c": _mean("shortest_avg_temp_c"),
            "mean_cool_avg_temp_c": _mean("cool_avg_temp_c"),
            "mean_avg_temp_reduction_c": _mean("temp_reduction_c"),
            "max_avg_temp_reduction_c": _max("temp_reduction_c"),
            "mean_shortest_max_temp_c": _mean("shortest_max_temp_c"),
            "mean_cool_max_temp_c": _mean("cool_max_temp_c"),
            "mean_peak_temp_reduction_c": _mean("peak_temp_reduction_c"),
            "mean_arrhenius_stress_reduction_pct": _mean("arrhenius_stress_reduction_pct"),
            "mean_time_delta_s": _mean("time_delta_s"),
            "mean_shortest_total_kwh": _mean("shortest_total_kwh"),
            "mean_cool_total_kwh": _mean("cool_total_kwh"),
            "mean_energy_saved_kwh": _mean("energy_saved_kwh"),
        },
        "trips": rows,
    }


def run_benchmark(
    graph: nx.MultiDiGraph,
    hybrid_cells: List[ThermalCell],
    uniform_cells: List[ThermalCell],
    osm_cells: Optional[List[ThermalCell]] = None,
    city: str = "Phoenix, AZ",
    n_trips: int = 12,
    seed: int = 42,
    battery_kwh: float = 75.0,
    threshold_c: float = 35.0,
    heatwave_replay: bool = True,
    data_source: str = "LIVE",
    osm_feature_counts: Optional[Dict[str, int]] = None,
) -> Dict[str, Any]:
    """Run deterministic 3-mode benchmark: uniform_live, hybrid (synthetic), and osm_map (real OSM features)."""
    pairs = _sample_od_pairs(graph, n_trips=n_trips, seed=seed)

    mode_inputs: Dict[str, List[ThermalCell]] = {
        "uniform_live": _prepare_eval_cells(uniform_cells, "uniform_live", heatwave_replay),
        "hybrid": _prepare_eval_cells(hybrid_cells, "hybrid", heatwave_replay),
    }
    if osm_cells:
        mode_inputs["osm_map"] = _prepare_eval_cells(osm_cells, "osm_map", heatwave_replay)

    modes: Dict[str, Dict[str, Any]] = {}
    for m_name, m_cells in mode_inputs.items():
        modes[m_name] = _evaluate_single_mode(
            graph=graph,
            cells=m_cells,
            pairs=pairs,
            router=thermal_router,
            battery_kwh=battery_kwh,
            threshold_c=threshold_c,
        )

    # Backwards-compatible top-level summary mirrors osm_map when available, else hybrid
    primary_key = "osm_map" if "osm_map" in modes else "hybrid"
    prim = modes[primary_key]["summary"]
    compat_summary = {
        **prim,
        "hybrid_diverge_rate_pct": modes["hybrid"]["summary"]["diverge_rate_pct"],
        "uniform_live_diverge_rate_pct": modes["uniform_live"]["summary"]["diverge_rate_pct"],
        "osm_map_diverge_rate_pct": modes["osm_map"]["summary"]["diverge_rate_pct"] if "osm_map" in modes else 0.0,
    }

    return {
        "city": city,
        "seed": seed,
        "heatwave_replay": heatwave_replay,
        "data_source": "SIM" if heatwave_replay else data_source,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "parameters": {
            "n_trips": n_trips,
            "battery_kwh": battery_kwh,
            "threshold_c": threshold_c,
            "alpha": thermal_router.alpha,
            "beta": thermal_router.beta,
            "arrhenius_ea_j_mol": _ARRHENIUS_EA_J_MOL,
            "phoenix_july_2023_archive_peak_c": 46.9,
            "osm_thermal_model": OSM_THERMAL_PARAMETERS,
        },
        "osm_feature_counts": osm_feature_counts,
        "summary": compat_summary,
        "modes": modes,
        "trips": modes[primary_key]["trips"],
    }


def run_sensitivity_sweep(
    graph: nx.MultiDiGraph,
    cells: List[ThermalCell],
    city: str = "Phoenix, AZ",
    mode_name: str = "osm_map",
    n_trips: int = 12,
    seed: int = 42,
    battery_kwh: float = 75.0,
    heatwave_replay: bool = True,
    alphas: Optional[List[float]] = None,
    thresholds_c: Optional[List[float]] = None,
) -> Dict[str, Any]:
    """Sweep heat penalty weight (alpha) and threshold temperature (T_threshold) on fixed OD pairs."""
    alpha_list = alphas or [0.01, 0.05, 0.15, 0.30]
    thresh_list = thresholds_c or [33.0, 35.0, 38.0, 41.0]
    pairs = _sample_od_pairs(graph, n_trips=n_trips, seed=seed)
    eval_cells = _prepare_eval_cells(cells, mode_name, heatwave_replay)

    results: List[Dict[str, Any]] = []
    for alpha in alpha_list:
        for thresh in thresh_list:
            router = ThermalRouter(alpha=float(alpha), beta=thermal_router.beta)
            ev = _evaluate_single_mode(
                graph=graph,
                cells=eval_cells,
                pairs=pairs,
                router=router,
                battery_kwh=battery_kwh,
                threshold_c=float(thresh),
            )
            results.append(
                {
                    "alpha": float(alpha),
                    "threshold_c": float(thresh),
                    **ev["summary"],
                }
            )

    return {
        "city": city,
        "mode": mode_name,
        "seed": seed,
        "n_trips": len(pairs),
        "heatwave_replay": heatwave_replay,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "parameters": {
            "beta": thermal_router.beta,
            "battery_kwh": battery_kwh,
            "alphas": alpha_list,
            "thresholds_c": thresh_list,
        },
        "grid": results,
    }
