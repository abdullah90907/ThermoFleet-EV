"""Unit tests verifying routing math, battery ODE invariants, layer decomposition, safety guardrails, and reproducibility."""

import copy

from app.agents.fleet_agent import _infer_workspace_actions
from app.clients.open_meteo_client import OpenMeteoClient
from app.schemas.route_schema import Coordinate
from app.schemas.thermal_schema import ThermalCell
from app.services.benchmark import run_benchmark
from app.services.fleet_dispatcher import (
    DeliveryStopInput,
    DispatchOptimizeRequest,
    FleetVehicleInput,
    _step_battery_ode,
    optimize_dispatch,
)
from app.services.graph_engine import graph_engine
from app.services.spatial_matcher import spatial_matcher
from app.services.thermal_forecaster import backtest_fallback_forecast
from app.services.thermal_router import scale_cells_for_heatwave, thermal_router


def test_thermal_cost_is_monotonic_and_thresholded():
    """Cost equals travel time below threshold and strictly increases with heat above threshold."""
    t = 100.0
    assert thermal_router._compute_thermal_cost(t, 30.0, 35.0) == t
    assert thermal_router._compute_thermal_cost(t, 35.0, 35.0) == t
    c38 = thermal_router._compute_thermal_cost(t, 38.0, 35.0)
    c45 = thermal_router._compute_thermal_cost(t, 45.0, 35.0)
    assert c38 > t
    assert c45 > c38


def test_battery_ode_physical_invariants():
    """Hot road warms pack faster, chiller engages above 32°C, and output stays bounded."""
    t_cool, hvac_cool = _step_battery_ode(
        pack_temp_c=28.0, surface_temp_c=25.0, dt_s=60.0, speed_kph=30.0, threshold_c=35.0, battery_kwh=75.0
    )
    t_hot, hvac_hot = _step_battery_ode(
        pack_temp_c=36.0, surface_temp_c=47.0, dt_s=60.0, speed_kph=30.0, threshold_c=35.0, battery_kwh=75.0
    )
    assert hvac_cool == 0.0
    assert hvac_hot > 0.0
    assert t_hot > t_cool
    assert 12.0 <= t_cool <= 58.0
    assert 12.0 <= t_hot <= 58.0


def test_heatwave_scaling_bounds_and_rank():
    """scale_cells_for_heatwave maps exactly onto [36.0, 47.5] preserving rank order."""
    cells = [
        ThermalCell(latitude=33.44, longitude=-112.07, temperature_c=10.0, persistence_hours=1.0, exceedance_flag=False),
        ThermalCell(latitude=33.45, longitude=-112.07, temperature_c=15.0, persistence_hours=1.0, exceedance_flag=False),
        ThermalCell(latitude=33.46, longitude=-112.07, temperature_c=20.0, persistence_hours=1.0, exceedance_flag=False),
    ]
    scaled = scale_cells_for_heatwave(cells, 36.0, 47.5)
    assert [c.temperature_c for c in scaled] == [36.0, 41.75, 47.5]
    assert scaled[0].exceedance_flag is False
    assert scaled[2].exceedance_flag is True


def test_open_meteo_uniform_vs_hybrid_decomposition():
    """uniform_live produces zero synthetic offset across all 256 cells; hybrid separates real baseline."""
    client = OpenMeteoClient()
    records = [
        {
            "timestamp": f"2026-07-20T{h:02d}:00",
            "temperature_2m": 38.0,
            "relative_humidity_2m": 20.0,
            "wind_speed_10m": 10.0,
            "shortwave_radiation": 800.0,
        }
        for h in range(24)
    ]
    uni = client.build_thermal_grid(records, city="Phoenix, AZ", layer_mode="uniform_live")
    hyb = client.build_thermal_grid(records, city="Phoenix, AZ", layer_mode="hybrid")
    assert uni.layer_mode == "uniform_live"
    assert all(c.synthetic_offset_c == 0.0 for c in uni.cells)
    assert len({c.temperature_c for c in uni.cells}) == 1
    assert hyb.layer_mode == "hybrid"
    assert any(c.synthetic_offset_c != 0.0 for c in hyb.cells)
    assert all(
        abs(c.temperature_c - ((c.ambient_base_c or 0.0) + (c.synthetic_offset_c or 0.0))) <= 0.02
        for c in hyb.cells
    )


def test_cached_graph_not_mutated_by_matching_or_routing():
    """match_temperatures_to_edges and calculate_routes leave cached graph attributes intact."""
    g = graph_engine.load_or_fetch_graph(33.4484, -112.0740, dist_meters=2000)
    sample_edge = next(iter(g.edges(keys=True, data=True)))
    before = copy.deepcopy(sample_edge[3])
    cells = [
        ThermalCell(latitude=33.4484, longitude=-112.0740, temperature_c=46.0, persistence_hours=4.0, exceedance_flag=True)
    ]
    tel = spatial_matcher.match_temperatures_to_edges(g, cells)
    thermal_router.calculate_routes(
        origin=Coordinate(latitude=33.4430, longitude=-112.0780),
        destination=Coordinate(latitude=33.4550, longitude=-112.0680),
        graph=g,
        vehicle_battery_kwh=75.0,
        max_ambient_threshold_c=35.0,
        edge_telemetry=tel,
    )
    after = dict(g.edges[sample_edge[0], sample_edge[1], sample_edge[2]])
    assert after == before


def test_dispatch_no_forced_charger_on_high_soc_and_safe_pack():
    """With forced heatwave hack removed, a cool high-SoC EV skips charger insertion even under heatwave_replay."""
    g = graph_engine.load_or_fetch_graph(33.4484, -112.0740, dist_meters=3000)
    cells = [
        ThermalCell(latitude=33.4484, longitude=-112.0740, temperature_c=38.0, persistence_hours=2.0, exceedance_flag=False)
    ]
    tel = spatial_matcher.match_temperatures_to_edges(g, cells)
    req = DispatchOptimizeRequest(
        depot=Coordinate(latitude=33.4484, longitude=-112.0740),
        stops=[
            DeliveryStopInput(id="s1", label="Stop 1", coordinate=Coordinate(latitude=33.4520, longitude=-112.0700)),
            DeliveryStopInput(id="s2", label="Stop 2", coordinate=Coordinate(latitude=33.4450, longitude=-112.0690)),
        ],
        vehicles=[FleetVehicleInput(id="ev-401", label="EV-401", battery_kwh=100.0, initial_soc=95.0, max_pack_temp_c=48.0)],
        heatwave_replay=True,
        max_ambient_threshold_c=40.0,
    )
    plan = optimize_dispatch(req, g, cells, tel, data_source="SIM")
    kinds = [st.kind for st in plan.vehicle_plans[0].stops_ordered]
    assert "charger" not in kinds


def test_benchmark_is_deterministic_with_fixed_seed():
    """Identical seed yields identical benchmark summaries and trip lists."""
    client = OpenMeteoClient()
    records = [
        {
            "timestamp": f"2026-07-20T{h:02d}:00",
            "temperature_2m": 38.0,
            "relative_humidity_2m": 20.0,
            "wind_speed_10m": 10.0,
            "shortwave_radiation": 800.0,
        }
        for h in range(24)
    ]
    g = graph_engine.load_or_fetch_graph(33.4484, -112.0740, dist_meters=3000)
    hyb = client.build_thermal_grid(records, city="Phoenix, AZ", layer_mode="hybrid").cells
    uni = client.build_thermal_grid(records, city="Phoenix, AZ", layer_mode="uniform_live").cells
    r1 = run_benchmark(g, hyb, uni, n_trips=5, seed=42, heatwave_replay=True)
    r2 = run_benchmark(g, hyb, uni, n_trips=5, seed=42, heatwave_replay=True)
    assert r1["summary"] == r2["summary"]
    assert r1["trips"] == r2["trips"]
    assert r1["summary"]["uniform_live_diverge_rate_pct"] == 0.0


def test_forecast_backtest_metrics_are_valid():
    """Walk-forward backtest produces finite MAE, RMSE >= MAE, and PICP within [0, 1]."""
    records = [
        {
            "timestamp": f"2026-07-{18 + h // 24:02d}T{h % 24:02d}:00",
            "temperature_2m": round(36.0 + 6.0 * (1 if 10 <= (h % 24) <= 19 else -0.5), 2),
        }
        for h in range(60)
    ]
    bt = backtest_fallback_forecast(records, prediction_length=12, stride=4)
    assert bt["status"] == "ok"
    assert bt["n_origins"] >= 1
    assert bt["mae_c"] >= 0.0
    assert bt["rmse_c"] >= bt["mae_c"]
    assert 0.0 <= bt["picp_80"] <= 1.0


def test_agent_blocks_autoplay_on_low_soc():
    """Safety guardrail pauses rather than auto-playing when query reports <20% SoC."""
    actions = _infer_workspace_actions("Start sim now, EV-401 has 12% battery in 44C heatwave")
    sim_actions = [a for a in actions if a["type"] == "sim_control"]
    assert sim_actions and sim_actions[0]["action"] == "pause"
