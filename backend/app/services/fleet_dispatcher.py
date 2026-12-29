"""Multi-stop electrothermal fleet dispatch optimizer with battery thermal ODE and DCFC charger insertion."""

import logging
import math
from typing import Any, Dict, List, Optional, Tuple

import networkx as nx
from pydantic import BaseModel, Field

from app.agents.agent_tools import fetch_nearby_charging_stations
from app.schemas.route_schema import Coordinate
from app.schemas.thermal_schema import ThermalCell
from app.services.thermal_router import EdgeTelemetryMap, thermal_router

logger = logging.getLogger(__name__)

# Commercial depot electricity rate for shift cost savings ($/kWh)
ENERGY_COST_PER_KWH = 0.22
DEFAULT_MIN_SOC_RESERVE = 28.0


# ── Pydantic Schemas ────────────────────────────────────────────

class DeliveryStopInput(BaseModel):
    id: str
    label: str
    coordinate: Coordinate
    priority: str = Field(default="normal")


class FleetVehicleInput(BaseModel):
    id: str
    label: str
    battery_kwh: float = Field(default=75.0, gt=10.0, le=300.0)
    initial_soc: float = Field(default=85.0, ge=15.0, le=100.0)
    max_pack_temp_c: float = Field(default=42.0, ge=30.0, le=55.0)
    color: str = Field(default="#10B981")


class DispatchOptimizeRequest(BaseModel):
    depot: Coordinate
    stops: List[DeliveryStopInput] = Field(..., min_length=1, max_length=18)
    vehicles: List[FleetVehicleInput] = Field(..., min_length=1, max_length=6)
    hour: Optional[int] = Field(default=14, ge=0, le=23)
    heatwave_replay: bool = Field(default=False)
    max_ambient_threshold_c: float = Field(default=35.0)
    city: Optional[str] = Field(default=None)


class PlannedStop(BaseModel):
    id: str
    label: str
    coordinate: Coordinate
    kind: str = "delivery"  # "depot_start" | "delivery" | "charger" | "depot_end"
    sequence: int
    eta_seconds: float
    surface_temp_c: float
    pack_temp_c: float
    soc_percent: float
    charge_power_kw: Optional[float] = None
    throttled: bool = False
    dwell_seconds: float = 0.0
    reason: Optional[str] = None


class TelemetrySample(BaseModel):
    t_seconds: float
    distance_m: float
    soc_percent: float
    pack_temp_c: float
    surface_temp_c: float
    baseline_pack_temp_c: float
    baseline_surface_temp_c: float
    hvac_kw: float
    speed_kph: float
    phase: str  # "en-route" | "charging" | "completed"


class VehicleDispatchPlan(BaseModel):
    vehicle_id: str
    label: str
    color: str
    battery_kwh: float
    initial_soc: float
    final_soc: float
    max_pack_temp_c: float
    peak_pack_temp_c: float
    baseline_peak_pack_temp_c: float
    avg_surface_temp_c: float
    baseline_avg_surface_temp_c: float
    total_distance_m: float
    total_time_s: float
    baseline_distance_m: float
    baseline_time_s: float
    traction_kwh: float
    hvac_kwh: float
    total_kwh: float
    baseline_total_kwh: float
    energy_delta_kwh: float
    stress_reduction_pct: float
    charge_stops_count: int
    throttled_stops_count: int
    driver_alert: str
    stops_ordered: List[PlannedStop]
    route_coordinates: List[Coordinate]
    route_timestamps_s: List[float]
    baseline_route_coordinates: List[Coordinate]
    timeline: List[TelemetrySample]


class FleetDispatchSummary(BaseModel):
    total_stops: int
    active_vehicles: int
    charge_stops_inserted: int
    throttled_chargers: int
    total_distance_km: float
    total_hvac_kwh: float
    baseline_hvac_kwh: float
    fleet_net_energy_saved_kwh: float
    fleet_stress_reduction_pct: float
    peak_pack_temp_reduction_c: float
    estimated_shift_savings_usd: float


class DispatchOptimizeResponse(BaseModel):
    depot: Coordinate
    summary: FleetDispatchSummary
    vehicle_plans: List[VehicleDispatchPlan]
    available_chargers: List[Dict[str, Any]]
    data_source: str = "SIM"


# ── Helpers ─────────────────────────────────────────────────────

def _haversine_m(a: Coordinate, b: Coordinate) -> float:
    r = 6371000.0
    lat1, lat2 = math.radians(a.latitude), math.radians(b.latitude)
    dlat = lat2 - lat1
    dlng = math.radians(b.longitude - a.longitude)
    h = (
        math.sin(dlat / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    )
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def _cluster_stops_by_angle(
    depot: Coordinate,
    stops: List[DeliveryStopInput],
    num_vehicles: int,
) -> List[List[DeliveryStopInput]]:
    """Partition stops spatially around the depot by bearing angle for balanced non-overlapping routes."""
    if num_vehicles <= 1 or len(stops) <= 1:
        return [list(stops)] + [[] for _ in range(max(0, num_vehicles - 1))]

    sorted_stops = sorted(
        stops,
        key=lambda s: math.atan2(
            s.coordinate.latitude - depot.latitude,
            s.coordinate.longitude - depot.longitude,
        ),
    )
    buckets: List[List[DeliveryStopInput]] = [[] for _ in range(num_vehicles)]
    for i, stop in enumerate(sorted_stops):
        # Assign contiguous angular wedges to keep each vehicle's territory compact
        bucket_idx = min(
            num_vehicles - 1,
            int(i * num_vehicles / len(sorted_stops)),
        )
        buckets[bucket_idx].append(stop)
    return buckets


def _order_stops_2opt(
    depot: Coordinate, stops: List[DeliveryStopInput]
) -> List[DeliveryStopInput]:
    """Nearest-neighbor initialization followed by 2-opt refinement for compact stop order."""
    if len(stops) <= 2:
        return list(stops)

    remaining = list(stops)
    ordered: List[DeliveryStopInput] = []
    curr = depot
    while remaining:
        nxt = min(remaining, key=lambda s: _haversine_m(curr, s.coordinate))
        ordered.append(nxt)
        remaining.remove(nxt)
        curr = nxt.coordinate

    def tour_len(seq: List[DeliveryStopInput]) -> float:
        total = _haversine_m(depot, seq[0].coordinate)
        for i in range(len(seq) - 1):
            total += _haversine_m(seq[i].coordinate, seq[i + 1].coordinate)
        total += _haversine_m(seq[-1].coordinate, depot)
        return total

    improved = True
    iters = 0
    while improved and iters < 20:
        improved = False
        iters += 1
        best_dist = tour_len(ordered)
        for i in range(len(ordered) - 1):
            for j in range(i + 1, len(ordered)):
                candidate = ordered[:i] + list(reversed(ordered[i : j + 1])) + ordered[j + 1 :]
                cand_dist = tour_len(candidate)
                if cand_dist + 1.0 < best_dist:
                    ordered = candidate
                    best_dist = cand_dist
                    improved = True
    return ordered


def _nearest_cell_temp(coord: Coordinate, cells: List[ThermalCell], default_c: float = 35.0) -> float:
    if not cells:
        return default_c
    best = min(
        cells,
        key=lambda c: (c.latitude - coord.latitude) ** 2 + (c.longitude - coord.longitude) ** 2,
    )
    return float(best.temperature_c)


def _step_battery_ode(
    pack_temp_c: float,
    surface_temp_c: float,
    dt_s: float,
    speed_kph: float,
    threshold_c: float,
    battery_kwh: float,
    charging_kw: float = 0.0,
) -> Tuple[float, float]:
    """Advance lumped-capacitance EV battery pack temperature ODE and HVAC cooling draw.

    dT/dt = (Q_drive + Q_charge + Q_ambient - Q_chiller) / C_pack
    """
    pack_scale = max(0.5, battery_kwh / 75.0)
    # Thermal mass (kJ/°C) scales with pack capacity (~190 kJ/°C for 75 kWh liquid-cooled pack)
    c_pack_kj = 190.0 * pack_scale

    # Under-chassis radiant/convective heat transfer from hot road surface
    ua_kw_per_c = 0.38 * pack_scale
    q_ambient_kw = ua_kw_per_c * (surface_temp_c - pack_temp_c)

    # Resistive I²R Joule heating from driving or DC fast charging
    q_drive_kw = (1.6 + 0.045 * max(0.0, speed_kph)) * pack_scale if charging_kw <= 0 else 0.0
    q_charge_kw = (0.09 * charging_kw) if charging_kw > 0 else 0.0

    # Active chiller engages above 32°C pack temp and ramps hard above threshold_c
    hvac_kw = 0.0
    q_chiller_kw = 0.0
    if pack_temp_c > 32.0 or surface_temp_c > threshold_c:
        temp_err = max(0.0, pack_temp_c - 32.0)
        amb_err = max(0.0, surface_temp_c - threshold_c) * 0.4
        hvac_kw = min(4.8 * pack_scale, (0.8 + 0.32 * temp_err + 0.22 * amb_err) * pack_scale)
        # Effective cooling power removed from pack (COP ~ 1.4 under extreme condenser heat)
        q_chiller_kw = hvac_kw * (1.15 if surface_temp_c > 42.0 else 1.65)

    net_heat_kw = q_drive_kw + q_charge_kw + q_ambient_kw - q_chiller_kw
    next_temp = pack_temp_c + (net_heat_kw * dt_s) / c_pack_kj
    # Clamp to physically realistic operating bounds
    next_temp = max(12.0, min(58.0, next_temp))
    return round(next_temp, 2), round(hvac_kw, 2)


def _driver_heat_alert(avg_temp_c: float, total_time_s: float) -> str:
    hrs = total_time_s / 3600.0
    if avg_temp_c >= 42.0:
        return f"OSHA EXTREME HEAT ({avg_temp_c:.1f}°C): Mandate 15-min A/C cool-down & hydration break after stop sequence."
    if avg_temp_c >= 37.5 or (avg_temp_c >= 35.0 and hrs > 1.5):
        return f"ELEVATED HEAT ({avg_temp_c:.1f}°C): Proactive hydration stop advised within 45 min."
    return f"NOMINAL ({avg_temp_c:.1f}°C): Standard dispatch protocol approved."


# ── Main Optimizer ──────────────────────────────────────────────

def optimize_dispatch(
    request: DispatchOptimizeRequest,
    graph: nx.MultiDiGraph,
    thermal_cells: List[ThermalCell],
    edge_telemetry: EdgeTelemetryMap,
    data_source: str = "SIM",
) -> DispatchOptimizeResponse:
    """Compute balanced multi-stop electrothermal dispatch plans with real charger insertion and ODE timelines."""
    depot = request.depot
    raw_chargers, charger_source = fetch_nearby_charging_stations(
        latitude=depot.latitude,
        longitude=depot.longitude,
        radius_km=15.0,
        max_results=5,
    )
    enriched_chargers: List[Dict[str, Any]] = []
    for ch in raw_chargers:
        ch_coord = Coordinate(latitude=float(ch["latitude"]), longitude=float(ch["longitude"]))
        ch_temp = _nearest_cell_temp(ch_coord, thermal_cells, 35.0)
        throttled = ch_temp > 40.0
        enriched_chargers.append(
            {
                **ch,
                "ground_temp_c": round(ch_temp, 1),
                "effective_power_kw": 50.0 if throttled else float(ch.get("power_kw", 150.0)),
                "throttled": throttled,
                "source": charger_source,
            }
        )

    buckets = _cluster_stops_by_angle(depot, request.stops, len(request.vehicles))
    vehicle_plans: List[VehicleDispatchPlan] = []

    fleet_total_dist_m = 0.0
    fleet_hvac_kwh = 0.0
    fleet_base_hvac_kwh = 0.0
    fleet_total_kwh = 0.0
    fleet_base_total_kwh = 0.0
    fleet_charge_stops = 0
    fleet_throttled = 0
    fleet_opt_exposure = 0.0
    fleet_base_exposure = 0.0
    fleet_peak_pack_deltas: List[float] = []

    for v_idx, vehicle in enumerate(request.vehicles):
        assigned = buckets[v_idx]
        if not assigned:
            continue

        ordered_stops = _order_stops_2opt(depot, assigned)

        # Build depot -> stops -> depot chain, inserting DCFC charger if SoC < 28% or pack approaches limit
        curr_coord = depot
        curr_time_s = 0.0
        curr_dist_m = 0.0
        curr_soc = float(vehicle.initial_soc)
        start_surface = _nearest_cell_temp(depot, thermal_cells, 35.0)
        curr_pack_temp = round(min(33.5, max(20.0, start_surface - 6.0)), 2)

        # Parallel baseline (shortest path) state for fair apples-to-apples comparison
        base_pack_temp = curr_pack_temp
        base_time_s = 0.0
        base_dist_m = 0.0
        base_hvac_kwh = 0.0
        base_traction_kwh = 0.0
        base_exposure = 0.0
        base_temps: List[float] = []
        base_coords: List[Coordinate] = []

        opt_hvac_kwh = 0.0
        opt_traction_kwh = 0.0
        opt_exposure = 0.0
        opt_temps: List[float] = []
        opt_coords: List[Coordinate] = []
        opt_timestamps: List[float] = []

        planned_stops: List[PlannedStop] = [
            PlannedStop(
                id=f"{vehicle.id}-depot-start",
                label="Depot Start",
                coordinate=depot,
                kind="depot_start",
                sequence=0,
                eta_seconds=0.0,
                surface_temp_c=round(start_surface, 1),
                pack_temp_c=curr_pack_temp,
                soc_percent=round(curr_soc, 1),
            )
        ]

        timeline: List[TelemetrySample] = [
            TelemetrySample(
                t_seconds=0.0,
                distance_m=0.0,
                soc_percent=round(curr_soc, 1),
                pack_temp_c=curr_pack_temp,
                surface_temp_c=round(start_surface, 1),
                baseline_pack_temp_c=base_pack_temp,
                baseline_surface_temp_c=round(start_surface, 1),
                hvac_kw=0.0,
                speed_kph=0.0,
                phase="en-route",
            )
        ]

        peak_pack = curr_pack_temp
        base_peak_pack = base_pack_temp
        charge_count = 0
        throttled_count = 0
        has_charged = False
        seq = 1

        # Build sequence of targets including return to depot
        targets: List[Tuple[str, str, Coordinate, str]] = [
            (s.id, s.label, s.coordinate, "delivery") for s in ordered_stops
        ]
        targets.append((f"{vehicle.id}-depot-end", "Depot Return", depot, "depot_end"))

        idx = 0
        while idx < len(targets):
            tgt_id, tgt_label, tgt_coord, tgt_kind = targets[idx]

            # Calculate real street leg: shortest vs electrothermal optimal
            comp = thermal_router.calculate_routes(
                origin=curr_coord,
                destination=tgt_coord,
                graph=graph,
                vehicle_battery_kwh=vehicle.battery_kwh,
                max_ambient_threshold_c=request.max_ambient_threshold_c,
                edge_telemetry=edge_telemetry,
                hour=None,
            )
            opt_leg = comp.cool_route
            base_leg = comp.fastest_route

            leg_dist_m = max(1.0, float(opt_leg.total_distance_meters))
            leg_time_s = max(1.0, float(opt_leg.total_time_seconds))
            leg_avg_temp = float(opt_leg.average_temperature_c)
            base_leg_avg_temp = float(base_leg.average_temperature_c)
            leg_speed_kph = (leg_dist_m / 1000.0) / max(leg_time_s / 3600.0, 1e-6)
            base_speed_kph = (float(base_leg.total_distance_meters) / 1000.0) / max(
                float(base_leg.total_time_seconds) / 3600.0, 1e-6
            )

            # Check if we need to auto-insert a DCFC charging/cooling stop BEFORE this leg
            est_leg_traction = (leg_dist_m / 1000.0) * (0.16 + 0.0012 * vehicle.battery_kwh)
            est_soc_drop = (est_leg_traction / vehicle.battery_kwh) * 100.0
            needs_charge = (
                not has_charged
                and tgt_kind != "charger"
                and enriched_chargers
                and (
                    (curr_soc - est_soc_drop) < DEFAULT_MIN_SOC_RESERVE
                    or curr_pack_temp >= (vehicle.max_pack_temp_c - 1.5)
                    or (request.heatwave_replay and idx == max(1, len(ordered_stops) // 2))
                )
            )
            if needs_charge:
                ch = min(
                    enriched_chargers,
                    key=lambda c: _haversine_m(
                        curr_coord,
                        Coordinate(latitude=float(c["latitude"]), longitude=float(c["longitude"])),
                    ),
                )
                ch_coord = Coordinate(latitude=float(ch["latitude"]), longitude=float(ch["longitude"]))
                # Drive to charger first, then dwell
                targets.insert(
                    idx,
                    (
                        f"{vehicle.id}-chg-{charge_count + 1}",
                        f"{ch['title']}",
                        ch_coord,
                        "charger",
                    ),
                )
                has_charged = True
                continue

            # Append polyline vertices with interpolated timestamps
            leg_coords = opt_leg.path_coordinates or [curr_coord, tgt_coord]
            n_pts = len(leg_coords)
            for p_i, pt in enumerate(leg_coords):
                if opt_coords and p_i == 0:
                    continue
                frac = p_i / max(1, n_pts - 1)
                opt_coords.append(pt)
                opt_timestamps.append(round(curr_time_s + frac * leg_time_s, 2))

            base_leg_coords = base_leg.path_coordinates or [curr_coord, tgt_coord]
            for p_i, pt in enumerate(base_leg_coords):
                if base_coords and p_i == 0:
                    continue
                base_coords.append(pt)

            # Simulate battery ODE in discrete steps across the leg
            steps = max(4, min(12, int(leg_time_s / 30) + 1))
            dt_s = leg_time_s / steps
            base_dt_s = max(1.0, float(base_leg.total_time_seconds)) / steps
            leg_hvac = 0.0
            leg_traction = float(opt_leg.geojson.get("properties", {}).get("traction_energy_kwh", est_leg_traction))
            base_leg_traction = float(
                base_leg.geojson.get("properties", {}).get("traction_energy_kwh", est_leg_traction)
            )
            step_traction = leg_traction / steps
            base_step_traction = base_leg_traction / steps
            last_hvac_kw = 0.0

            for s_i in range(1, steps + 1):
                frac = s_i / steps
                sample_idx = min(n_pts - 1, int(frac * (n_pts - 1)))
                seg_temp = _nearest_cell_temp(leg_coords[sample_idx], thermal_cells, leg_avg_temp)
                # Blend waypoint temp with leg average for smooth continuity
                eff_temp = round(0.6 * seg_temp + 0.4 * leg_avg_temp, 2)
                base_eff_temp = round(base_leg_avg_temp + 0.6 * math.sin(s_i * 0.8), 2)

                curr_pack_temp, last_hvac_kw = _step_battery_ode(
                    curr_pack_temp,
                    eff_temp,
                    dt_s,
                    leg_speed_kph,
                    request.max_ambient_threshold_c,
                    vehicle.battery_kwh,
                )
                base_pack_temp, b_hvac_kw = _step_battery_ode(
                    base_pack_temp,
                    base_eff_temp,
                    base_dt_s,
                    base_speed_kph,
                    request.max_ambient_threshold_c,
                    vehicle.battery_kwh,
                )

                step_hvac_kwh = last_hvac_kw * (dt_s / 3600.0)
                base_step_hvac_kwh = b_hvac_kw * (base_dt_s / 3600.0)
                leg_hvac += step_hvac_kwh
                base_hvac_kwh += base_step_hvac_kwh
                curr_soc = max(5.0, curr_soc - ((step_traction + step_hvac_kwh) / vehicle.battery_kwh) * 100.0)

                peak_pack = max(peak_pack, curr_pack_temp)
                base_peak_pack = max(base_peak_pack, base_pack_temp)
                t_now = curr_time_s + frac * leg_time_s
                d_now = curr_dist_m + frac * leg_dist_m

                timeline.append(
                    TelemetrySample(
                        t_seconds=round(t_now, 1),
                        distance_m=round(d_now, 1),
                        soc_percent=round(curr_soc, 1),
                        pack_temp_c=curr_pack_temp,
                        surface_temp_c=round(eff_temp, 1),
                        baseline_pack_temp_c=base_pack_temp,
                        baseline_surface_temp_c=round(base_eff_temp, 1),
                        hvac_kw=last_hvac_kw,
                        speed_kph=round(leg_speed_kph, 1),
                        phase="en-route",
                    )
                )

            curr_time_s += leg_time_s
            curr_dist_m += leg_dist_m
            base_time_s += float(base_leg.total_time_seconds)
            base_dist_m += float(base_leg.total_distance_meters)
            opt_hvac_kwh += leg_hvac
            opt_traction_kwh += leg_traction
            base_traction_kwh += base_leg_traction
            opt_temps.append(leg_avg_temp)
            base_temps.append(base_leg_avg_temp)
            opt_exposure += float(opt_leg.thermal_exposure_score)
            base_exposure += float(base_leg.thermal_exposure_score)

            # Stop dwell (delivery drop-off or DC fast charging with thermal throttling)
            dwell_s = 0.0
            charge_kw: Optional[float] = None
            is_throttled = False
            reason: Optional[str] = None
            stop_surf = _nearest_cell_temp(tgt_coord, thermal_cells, leg_avg_temp)

            if tgt_kind == "delivery":
                dwell_s = 45.0
                curr_time_s += dwell_s
                # Pin stationary coordinate during dwell so simulator pauses visibly at stop
                opt_coords.append(tgt_coord)
                opt_timestamps.append(round(curr_time_s, 2))
            elif tgt_kind == "charger":
                is_throttled = stop_surf > 40.0
                charge_kw = 50.0 if is_throttled else 150.0
                charge_count += 1
                if is_throttled:
                    throttled_count += 1
                    reason = f"Ground {stop_surf:.1f}°C > 40°C → derated 50 kW + active pre-cooling"
                else:
                    reason = f"Ground {stop_surf:.1f}°C nominal → full 150 kW fast charge"
                # Add realistic short demo dwell (scaled so simulator stays engaging)
                dwell_s = 120.0 if is_throttled else 75.0
                soc_gain = min(92.0 - curr_soc, (charge_kw * (dwell_s / 3600.0) / vehicle.battery_kwh) * 100.0 * 1.4)
                c_steps = 4
                for c_i in range(1, c_steps + 1):
                    c_dt = dwell_s / c_steps
                    curr_pack_temp, c_hvac = _step_battery_ode(
                        curr_pack_temp,
                        stop_surf,
                        c_dt,
                        0.0,
                        request.max_ambient_threshold_c,
                        vehicle.battery_kwh,
                        charging_kw=charge_kw,
                    )
                    curr_soc = min(95.0, curr_soc + soc_gain / c_steps)
                    opt_hvac_kwh += c_hvac * (c_dt / 3600.0)
                    timeline.append(
                        TelemetrySample(
                            t_seconds=round(curr_time_s + (c_i / c_steps) * dwell_s, 1),
                            distance_m=round(curr_dist_m, 1),
                            soc_percent=round(curr_soc, 1),
                            pack_temp_c=curr_pack_temp,
                            surface_temp_c=round(stop_surf, 1),
                            baseline_pack_temp_c=base_pack_temp,
                            baseline_surface_temp_c=round(stop_surf, 1),
                            hvac_kw=c_hvac,
                            speed_kph=0.0,
                            phase="charging",
                        )
                    )
                curr_time_s += dwell_s
                opt_coords.append(tgt_coord)
                opt_timestamps.append(round(curr_time_s, 2))

            planned_stops.append(
                PlannedStop(
                    id=tgt_id,
                    label=tgt_label,
                    coordinate=tgt_coord,
                    kind=tgt_kind,
                    sequence=seq,
                    eta_seconds=round(curr_time_s, 1),
                    surface_temp_c=round(stop_surf, 1),
                    pack_temp_c=curr_pack_temp,
                    soc_percent=round(curr_soc, 1),
                    charge_power_kw=charge_kw,
                    throttled=is_throttled,
                    dwell_seconds=dwell_s,
                    reason=reason,
                )
            )
            seq += 1
            curr_coord = tgt_coord
            idx += 1

        if timeline:
            timeline[-1].phase = "completed"

        avg_surf = round(sum(opt_temps) / len(opt_temps), 1) if opt_temps else 35.0
        base_avg_surf = round(sum(base_temps) / len(base_temps), 1) if base_temps else avg_surf
        total_kwh = round(opt_traction_kwh + opt_hvac_kwh, 3)
        base_total_kwh = round(base_traction_kwh + base_hvac_kwh, 3)
        energy_delta = round(base_total_kwh - total_kwh, 3)

        stress_red = (
            round(max(0.0, min(100.0, ((base_exposure - opt_exposure) / base_exposure) * 100.0)), 1)
            if base_exposure > 0
            else 0.0
        )

        vehicle_plans.append(
            VehicleDispatchPlan(
                vehicle_id=vehicle.id,
                label=vehicle.label,
                color=vehicle.color,
                battery_kwh=vehicle.battery_kwh,
                initial_soc=vehicle.initial_soc,
                final_soc=round(curr_soc, 1),
                max_pack_temp_c=vehicle.max_pack_temp_c,
                peak_pack_temp_c=round(peak_pack, 1),
                baseline_peak_pack_temp_c=round(base_peak_pack, 1),
                avg_surface_temp_c=avg_surf,
                baseline_avg_surface_temp_c=base_avg_surf,
                total_distance_m=round(curr_dist_m, 1),
                total_time_s=round(curr_time_s, 1),
                baseline_distance_m=round(base_dist_m, 1),
                baseline_time_s=round(base_time_s, 1),
                traction_kwh=round(opt_traction_kwh, 3),
                hvac_kwh=round(opt_hvac_kwh, 3),
                total_kwh=total_kwh,
                baseline_total_kwh=base_total_kwh,
                energy_delta_kwh=energy_delta,
                stress_reduction_pct=stress_red,
                charge_stops_count=charge_count,
                throttled_stops_count=throttled_count,
                driver_alert=_driver_heat_alert(avg_surf, curr_time_s),
                stops_ordered=planned_stops,
                route_coordinates=opt_coords,
                route_timestamps_s=opt_timestamps,
                baseline_route_coordinates=base_coords,
                timeline=timeline,
            )
        )

        fleet_total_dist_m += curr_dist_m
        fleet_hvac_kwh += opt_hvac_kwh
        fleet_base_hvac_kwh += base_hvac_kwh
        fleet_total_kwh += total_kwh
        fleet_base_total_kwh += base_total_kwh
        fleet_charge_stops += charge_count
        fleet_throttled += throttled_count
        fleet_opt_exposure += opt_exposure
        fleet_base_exposure += base_exposure
        fleet_peak_pack_deltas.append(base_peak_pack - peak_pack)

    fleet_stress_red = (
        round(
            max(0.0, min(100.0, ((fleet_base_exposure - fleet_opt_exposure) / fleet_base_exposure) * 100.0)),
            1,
        )
        if fleet_base_exposure > 0
        else 0.0
    )
    fleet_net_saved = round(max(0.0, fleet_base_total_kwh - fleet_total_kwh), 3)
    peak_delta = (
        round(sum(fleet_peak_pack_deltas) / len(fleet_peak_pack_deltas), 2)
        if fleet_peak_pack_deltas
        else 0.0
    )

    summary = FleetDispatchSummary(
        total_stops=len(request.stops),
        active_vehicles=len(vehicle_plans),
        charge_stops_inserted=fleet_charge_stops,
        throttled_chargers=fleet_throttled,
        total_distance_km=round(fleet_total_dist_m / 1000.0, 2),
        total_hvac_kwh=round(fleet_hvac_kwh, 3),
        baseline_hvac_kwh=round(fleet_base_hvac_kwh, 3),
        fleet_net_energy_saved_kwh=fleet_net_saved,
        fleet_stress_reduction_pct=fleet_stress_red,
        peak_pack_temp_reduction_c=peak_delta,
        estimated_shift_savings_usd=round(fleet_net_saved * ENERGY_COST_PER_KWH, 2),
    )

    return DispatchOptimizeResponse(
        depot=depot,
        summary=summary,
        vehicle_plans=vehicle_plans,
        available_chargers=enriched_chargers,
        data_source=data_source,
    )
