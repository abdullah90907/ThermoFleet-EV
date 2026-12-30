"""Reproducible multi-trip benchmark comparing Shortest Path, Uniform Live, and Hybrid Thermal routing."""

import math
import random
from datetime import datetime, timezone
from typing import Any, Dict, List

import networkx as nx

from app.schemas.route_schema import Coordinate
from app.schemas.thermal_schema import ThermalCell
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_router import scale_cells_for_heatwave, thermal_router

# Published order-of-magnitude activation energy for Li-ion capacity fade Arrhenius scaling (~31.5 kJ/mol)
_ARRHENIUS_EA_J_MOL = 31500.0
_GAS_CONSTANT_R = 8.314


def _arrhenius_rate(temp_c: float) -> float:
    temp_k = max(250.0, temp_c + 273.15)
    return math.exp(-_ARRHENIUS_EA_J_MOL / (_GAS_CONSTANT_R * temp_k))


def run_benchmark(
    graph: nx.MultiDiGraph,
    hybrid_cells: List[ThermalCell],
    uniform_cells: List[ThermalCell],
    city: str = "Phoenix, AZ",
    n_trips: int = 12,
    seed: int = 42,
    battery_kwh: float = 75.0,
    threshold_c: float = 35.0,
    heatwave_replay: bool = True,
    data_source: str = "LIVE",
) -> Dict[str, Any]:
    """Run a deterministic fixed-seed ablation across N OD pairs on the real road graph.

    Separates:
      1. Shortest Path (GPS travel-time baseline)
      2. ThermoFleet — Uniform Live (pure Open-Meteo ambient+solar+wind, ZERO synthetic gradient)
      3. ThermoFleet — Hybrid (Open-Meteo baseline + deterministic urban heat corridor gradient)
    """
    rng = random.Random(seed)
    nodes = list(graph.nodes(data=True))
    if len(nodes) < 4:
        raise ValueError("Graph has fewer than 4 nodes; cannot sample OD pairs.")

    eval_hybrid = (
        scale_cells_for_heatwave(hybrid_cells, 36.0, 47.5)
        if heatwave_replay
        else hybrid_cells
    )
    eval_uniform = uniform_cells
    if heatwave_replay and uniform_cells:
        # Uniform live replay: shift all cells equally to Phoenix July 2023 real peak (46.9°C air/heatwave)
        target_temp = 44.0
        eval_uniform = [
            ThermalCell(
                latitude=c.latitude,
                longitude=c.longitude,
                temperature_c=target_temp,
                persistence_hours=4.0,
                exceedance_flag=True,
                ambient_base_c=target_temp,
                synthetic_offset_c=0.0,
            )
            for c in uniform_cells
        ]

    hybrid_tel = spatial_matcher.match_temperatures_to_edges(graph, eval_hybrid)
    uniform_tel = spatial_matcher.match_temperatures_to_edges(graph, eval_uniform)

    # Sample OD pairs separated by at least ~1.2 km so routes have meaningful choices
    pairs = []
    attempts = 0
    while len(pairs) < n_trips and attempts < n_trips * 40:
        attempts += 1
        _, u_data = rng.choice(nodes)
        _, v_data = rng.choice(nodes)
        dlat = (u_data["y"] - v_data["y"]) * 111000.0
        dlng = (u_data["x"] - v_data["x"]) * 111000.0 * math.cos(math.radians(u_data["y"]))
        dist_m = math.sqrt(dlat * dlat + dlng * dlng)
        if dist_m >= 1200.0:
            pairs.append(
                (
                    Coordinate(latitude=round(u_data["y"], 6), longitude=round(u_data["x"], 6)),
                    Coordinate(latitude=round(v_data["y"], 6), longitude=round(v_data["x"], 6)),
                )
            )

    rows: List[Dict[str, Any]] = []
    for idx, (orig, dest) in enumerate(pairs, start=1):
        try:
            comp_hyb = thermal_router.calculate_routes(
                origin=orig,
                destination=dest,
                graph=graph,
                vehicle_battery_kwh=battery_kwh,
                max_ambient_threshold_c=threshold_c,
                edge_telemetry=hybrid_tel,
                hour=None,
            )
            comp_uni = thermal_router.calculate_routes(
                origin=orig,
                destination=dest,
                graph=graph,
                vehicle_battery_kwh=battery_kwh,
                max_ambient_threshold_c=threshold_c,
                edge_telemetry=uniform_tel,
                hour=None,
            )
        except Exception:
            continue

        fast = comp_hyb.fastest_route
        cool = comp_hyb.cool_route
        uni_cool = comp_uni.cool_route
        uni_fast = comp_uni.fastest_route

        diverged_hyb = abs(cool.total_distance_meters - fast.total_distance_meters) > 1.0 or (
            abs(cool.total_time_seconds - fast.total_time_seconds) > 0.5
        )
        diverged_uni = abs(uni_cool.total_distance_meters - uni_fast.total_distance_meters) > 1.0 or (
            abs(uni_cool.total_time_seconds - uni_fast.total_time_seconds) > 0.5
        )

        # Arrhenius aging ratio (relative degradation rate: cool / fastest; <1 means less aging)
        arr_fast = _arrhenius_rate(fast.average_temperature_c)
        arr_cool = _arrhenius_rate(cool.average_temperature_c)
        arr_reduction_pct = round((1.0 - (arr_cool / max(arr_fast, 1e-12))) * 100.0, 2)

        rows.append(
            {
                "trip_id": idx,
                "origin": [orig.latitude, orig.longitude],
                "destination": [dest.latitude, dest.longitude],
                "shortest_time_s": round(fast.total_time_seconds, 1),
                "shortest_dist_m": round(fast.total_distance_meters, 1),
                "shortest_avg_temp_c": round(fast.average_temperature_c, 2),
                "shortest_max_temp_c": round(fast.max_temperature_c, 2),
                "shortest_total_kwh": round(fast.geojson.get("properties", {}).get("total_energy_kwh", 0.0), 4),
                "cool_time_s": round(cool.total_time_seconds, 1),
                "cool_dist_m": round(cool.total_distance_meters, 1),
                "cool_avg_temp_c": round(cool.average_temperature_c, 2),
                "cool_max_temp_c": round(cool.max_temperature_c, 2),
                "cool_total_kwh": round(cool.geojson.get("properties", {}).get("total_energy_kwh", 0.0), 4),
                "temp_reduction_c": round(fast.average_temperature_c - cool.average_temperature_c, 2),
                "peak_temp_reduction_c": round(fast.max_temperature_c - cool.max_temperature_c, 2),
                "time_delta_s": round(cool.total_time_seconds - fast.total_time_seconds, 1),
                "energy_saved_kwh": round(comp_hyb.energy_saved_kwh, 4),
                "arrhenius_stress_reduction_pct": arr_reduction_pct,
                "diverged_hybrid": diverged_hyb,
                "diverged_uniform_live": diverged_uni,
            }
        )

    def _mean(key: str) -> float:
        return round(sum(r[key] for r in rows) / len(rows), 3) if rows else 0.0

    def _max(key: str) -> float:
        return round(max((r[key] for r in rows), default=0.0), 3)

    n_done = len(rows)
    return {
        "city": city,
        "seed": seed,
        "heatwave_replay": heatwave_replay,
        "data_source": "SIM" if heatwave_replay else data_source,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "parameters": {
            "battery_kwh": battery_kwh,
            "threshold_c": threshold_c,
            "alpha": thermal_router.alpha,
            "beta": thermal_router.beta,
            "arrhenius_ea_j_mol": _ARRHENIUS_EA_J_MOL,
            "phoenix_july_2023_archive_peak_c": 46.9,
        },
        "summary": {
            "n_trips": n_done,
            "hybrid_diverge_rate_pct": round(100.0 * sum(1 for r in rows if r["diverged_hybrid"]) / max(n_done, 1), 1),
            "uniform_live_diverge_rate_pct": round(100.0 * sum(1 for r in rows if r["diverged_uniform_live"]) / max(n_done, 1), 1),
            "mean_avg_temp_reduction_c": _mean("temp_reduction_c"),
            "max_avg_temp_reduction_c": _max("temp_reduction_c"),
            "mean_peak_temp_reduction_c": _mean("peak_temp_reduction_c"),
            "mean_energy_saved_kwh": _mean("energy_saved_kwh"),
            "mean_time_delta_s": _mean("time_delta_s"),
            "mean_arrhenius_stress_reduction_pct": _mean("arrhenius_stress_reduction_pct"),
            "mean_shortest_avg_temp_c": _mean("shortest_avg_temp_c"),
            "mean_cool_avg_temp_c": _mean("cool_avg_temp_c"),
            "mean_shortest_max_temp_c": _mean("shortest_max_temp_c"),
            "mean_cool_max_temp_c": _mean("cool_max_temp_c"),
        },
        "trips": rows,
    }
