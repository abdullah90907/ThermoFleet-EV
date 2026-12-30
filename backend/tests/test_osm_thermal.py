"""Unit tests for the OpenStreetMap feature-based urban surface heat model and sensitivity sweep."""

from app.clients.open_meteo_client import OpenMeteoClient
from app.services.benchmark import run_sensitivity_sweep
from app.services.graph_engine import graph_engine
from app.services.osm_thermal import parse_building_height_m, score_cell_features


def test_parse_building_height_tags():
    """Parses explicit meters, feet, levels, and defaults cleanly."""
    assert parse_building_height_m("18 m", None) == 18.0
    assert parse_building_height_m("30 ft", None) == 9.14
    assert parse_building_height_m(None, "5") == 16.0
    assert parse_building_height_m(None, None) == 4.5
    assert parse_building_height_m("invalid", "nan") == 4.5


def test_osm_scoring_direction_buildings_vs_park_water():
    """Industrial/dense asphalt/tall buildings heat up; parks and water cool down."""
    hot_cell = score_cell_features(
        {
            "building_coverage": 0.55,
            "mean_building_height_m": 16.0,
            "landuse_heat_c": 2.8,
            "road_surface_heat_c": 2.4,
            "vegetation_coverage": 0.0,
            "water_coverage": 0.0,
        },
        solar_radiation_wm2=850.0,
    )
    cool_cell = score_cell_features(
        {
            "building_coverage": 0.0,
            "mean_building_height_m": 0.0,
            "landuse_heat_c": -1.8,
            "road_surface_heat_c": 0.0,
            "vegetation_coverage": 0.70,
            "water_coverage": 0.25,
        },
        solar_radiation_wm2=850.0,
    )
    assert hot_cell["osm_offset_c"] > 5.0
    assert cool_cell["osm_offset_c"] < -4.0
    assert hot_cell["osm_offset_c"] > cool_cell["osm_offset_c"]


def test_osm_solar_inertia_attenuation_at_night():
    """At 0 W/m² solar radiation, offset retains only night thermal inertia floor (40%)."""
    feats = {
        "building_coverage": 0.4,
        "mean_building_height_m": 10.0,
        "landuse_heat_c": 2.0,
        "road_surface_heat_c": 2.0,
        "vegetation_coverage": 0.0,
        "water_coverage": 0.0,
    }
    day = score_cell_features(feats, solar_radiation_wm2=850.0)
    night = score_cell_features(feats, solar_radiation_wm2=0.0)
    assert day["inertia_scale"] == 1.0
    assert night["inertia_scale"] == 0.4
    assert abs(night["osm_offset_c"] - round(day["osm_offset_c"] * 0.4, 2)) <= 0.02


def test_build_thermal_grid_osm_map_uses_exact_decomposition_and_no_synthetic_stripe():
    """osm_map decomposes exactly into ambient_base_c + osm_offset_c and ignores missing cells cleanly."""
    client = OpenMeteoClient()
    records = [
        {
            "timestamp": f"2026-07-20T{h:02d}:00",
            "temperature_2m": 40.0,
            "relative_humidity_2m": 18.0,
            "wind_speed_10m": 8.0,
            "shortwave_radiation": 850.0,
        }
        for h in range(24)
    ]
    # Provide explicit OSM features for only 2 cells to verify zero fake stripe leakage on others
    stub_osm = [
        {
            "i": 0,
            "j": 0,
            "building_coverage": 0.6,
            "mean_building_height_m": 12.0,
            "building_count": 10,
            "dominant_landuse": "industrial",
            "landuse_heat_c": 2.8,
            "vegetation_coverage": 0.0,
            "tree_count": 0,
            "water_coverage": 0.0,
            "dominant_surface": "asphalt",
            "tagged_surface_ways": 4,
            "road_surface_heat_c": 2.4,
        },
        {
            "i": 1,
            "j": 1,
            "building_coverage": 0.0,
            "mean_building_height_m": 0.0,
            "building_count": 0,
            "dominant_landuse": "grass",
            "landuse_heat_c": -1.8,
            "vegetation_coverage": 0.8,
            "tree_count": 15,
            "water_coverage": 0.2,
            "dominant_surface": None,
            "tagged_surface_ways": 0,
            "road_surface_heat_c": 0.0,
        },
    ]
    grid = client.build_thermal_grid(
        records,
        city="Phoenix, AZ",
        grid_steps=4,
        layer_mode="osm_map",
        osm_cell_features=stub_osm,
        osm_feature_counts={"total_features": 29},
    )
    assert grid.layer_mode == "osm_map"
    assert grid.osm_feature_counts == {"total_features": 29}
    assert grid.cells[0].temperature_c > grid.cells[5].temperature_c  # (0,0) hot vs (1,1) cool
    assert grid.cells[0].map_features["dominant_landuse"] == "industrial"
    # Unmapped cell (2,2) stays strictly at real_baseline (no synthetic stripe!)
    assert grid.cells[10].synthetic_offset_c == 0.0
    assert grid.cells[10].temperature_c == grid.cells[10].ambient_base_c


def test_sensitivity_sweep_returns_full_grid_and_is_reproducible():
    """Sensitivity sweep computes all alpha × threshold pairs deterministically."""
    client = OpenMeteoClient()
    records = [
        {
            "timestamp": f"2026-07-20T{h:02d}:00",
            "temperature_2m": 38.0,
            "relative_humidity_2m": 20.0,
            "wind_speed_10m": 8.0,
            "shortwave_radiation": 850.0,
        }
        for h in range(24)
    ]
    g = graph_engine.load_or_fetch_graph(33.4484, -112.0740, dist_meters=3000)
    hyb_cells = client.build_thermal_grid(records, city="Phoenix, AZ", layer_mode="hybrid").cells
    s1 = run_sensitivity_sweep(
        g, hyb_cells, mode_name="hybrid", n_trips=4, seed=42, alphas=[0.01, 0.2], thresholds_c=[34.0, 40.0]
    )
    s2 = run_sensitivity_sweep(
        g, hyb_cells, mode_name="hybrid", n_trips=4, seed=42, alphas=[0.01, 0.2], thresholds_c=[34.0, 40.0]
    )
    assert len(s1["grid"]) == 4
    assert s1["grid"] == s2["grid"]
