"""Real OpenStreetMap feature-based urban surface heat offset model.

Computes per-cell surface heat/cooling offsets strictly from live/cached OSM features:
  - landuse type
  - building footprint coverage and height (height tag or building:levels * 3.2m)
  - tree, wood, scrub, grass, garden, and park cover
  - water bodies and waterways
  - tagged road/path surface material (asphalt, concrete, paving_stones, gravel, etc.)

All coefficients are documented, literature-informed engineering estimates — NOT calibrated
against ground-truth surface radiometers or thermal cameras.
"""

import hashlib
import json
import logging
import math
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import box
from shapely.strtree import STRtree

logger = logging.getLogger(__name__)

_CACHE_DIR = Path(__file__).resolve().parents[2] / "cache"

# Relative surface heat-offset estimates (°C at peak solar ~850 W/m²)
LANDUSE_OFFSETS_C: Dict[str, float] = {
    "parking": 3.0,
    "industrial": 2.8,
    "garages": 2.4,
    "railway": 2.4,
    "commercial": 2.2,
    "retail": 2.0,
    "construction": 1.8,
    "brownfield": 1.5,
    "residential": 0.6,
    "institutional": 0.5,
    "education": 0.2,
    "cemetery": -1.0,
    "recreation_ground": -1.2,
    "farmland": -1.4,
    "grass": -1.8,
    "meadow": -1.8,
    "village_green": -1.9,
    "orchard": -2.4,
    "vineyard": -2.2,
    "forest": -2.8,
}

SURFACE_OFFSETS_C: Dict[str, float] = {
    "asphalt": 2.4,
    "tarmac": 2.4,
    "bitumen": 2.3,
    "concrete": 1.6,
    "concrete:plates": 1.6,
    "concrete:lanes": 1.5,
    "paved": 1.5,
    "metal": 2.8,
    "paving_stones": 0.8,
    "cobblestone": 0.9,
    "sett": 0.9,
    "brick": 0.9,
    "compacted": 0.5,
    "gravel": 0.4,
    "fine_gravel": 0.4,
    "unpaved": 0.4,
    "dirt": 0.3,
    "earth": 0.3,
    "sand": 0.5,
    "ground": 0.0,
    "grass": -0.8,
    "wood": -0.4,
}

VEG_LEISURE = {"park", "garden", "golf_course", "pitch", "recreation_ground"}
VEG_NATURAL = {"wood", "scrub", "grassland", "heath", "tree_row", "tree"}
VEG_LANDUSE = {"forest", "grass", "meadow", "village_green", "orchard", "vineyard", "recreation_ground"}

# Model hyperparameter metadata (exported into JSON benchmark artifacts for auditability)
OSM_THERMAL_PARAMETERS: Dict[str, Any] = {
    "solar_peak_wm2": 850.0,
    "night_inertia_floor": 0.40,
    "default_building_height_m": 4.5,
    "meters_per_level": 3.2,
    "building_coverage_coeff_c": 4.5,
    "building_volume_height_coeff": 0.08,
    "building_heat_cap_c": 3.8,
    "vegetation_cool_coeff_c": 4.5,
    "vegetation_cool_cap_c": 4.2,
    "tree_point_area_m2": 38.0,
    "water_cool_coeff_c": 5.0,
    "water_cool_cap_c": 3.5,
    "waterway_line_area_bonus": 0.04,
}


def parse_building_height_m(height_val: Any, levels_val: Any) -> float:
    """Parse OSM height or building:levels tag into meters; falls back to 4.5m default."""
    if height_val is not None and str(height_val).strip().lower() not in ("", "nan", "none"):
        s = str(height_val).strip().lower()
        m = re.search(r"(\d+(?:\.\d+)?)", s)
        if m:
            val = float(m.group(1))
            if "ft" in s or "'" in s:
                val *= 0.3048
            if 1.5 <= val <= 350.0:
                return round(val, 2)
    if levels_val is not None and str(levels_val).strip().lower() not in ("", "nan", "none"):
        m = re.search(r"(\d+(?:\.\d+)?)", str(levels_val))
        if m:
            levels = float(m.group(1))
            if 0.5 <= levels <= 100.0:
                return round(levels * OSM_THERMAL_PARAMETERS["meters_per_level"], 2)
    return float(OSM_THERMAL_PARAMETERS["default_building_height_m"])


def _clean_tag(val: Any) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip().lower()
    if s in ("", "nan", "none"):
        return None
    return s


def score_cell_features(
    features: Dict[str, Any],
    solar_radiation_wm2: float = 850.0,
) -> Dict[str, Any]:
    """Convert extracted per-cell OSM features into decomposed surface heat/cooling offset (°C).

    Pure deterministic function used by both live grid builder and unit tests.
    """
    b_cov = max(0.0, min(1.0, float(features.get("building_coverage", 0.0))))
    b_height = max(0.0, float(features.get("mean_building_height_m", 0.0)))
    veg_cov = max(0.0, min(1.0, float(features.get("vegetation_coverage", 0.0))))
    water_cov = max(0.0, min(1.0, float(features.get("water_coverage", 0.0))))
    landuse_heat = float(features.get("landuse_heat_c", 0.0))
    road_surface_heat = float(features.get("road_surface_heat_c", 0.0))

    solar_factor = max(0.0, min(1.0, float(solar_radiation_wm2) / OSM_THERMAL_PARAMETERS["solar_peak_wm2"]))
    inertia_scale = OSM_THERMAL_PARAMETERS["night_inertia_floor"] + (
        1.0 - OSM_THERMAL_PARAMETERS["night_inertia_floor"]
    ) * solar_factor

    building_heat = min(
        OSM_THERMAL_PARAMETERS["building_heat_cap_c"],
        b_cov * OSM_THERMAL_PARAMETERS["building_coverage_coeff_c"]
        + (b_cov * b_height) * OSM_THERMAL_PARAMETERS["building_volume_height_coeff"],
    )
    vegetation_cool = -min(
        OSM_THERMAL_PARAMETERS["vegetation_cool_cap_c"],
        veg_cov * OSM_THERMAL_PARAMETERS["vegetation_cool_coeff_c"],
    )
    water_cool = -min(
        OSM_THERMAL_PARAMETERS["water_cool_cap_c"],
        water_cov * OSM_THERMAL_PARAMETERS["water_cool_coeff_c"],
    )

    raw_offset = building_heat + landuse_heat + road_surface_heat + vegetation_cool + water_cool
    total_offset = round(raw_offset * inertia_scale, 2)

    return {
        "building_coverage": round(b_cov, 3),
        "mean_building_height_m": round(b_height, 1),
        "vegetation_coverage": round(veg_cov, 3),
        "water_coverage": round(water_cov, 3),
        "dominant_landuse": features.get("dominant_landuse"),
        "dominant_surface": features.get("dominant_surface"),
        "building_count": int(features.get("building_count", 0)),
        "tree_count": int(features.get("tree_count", 0)),
        "tagged_surface_ways": int(features.get("tagged_surface_ways", 0)),
        "inertia_scale": round(inertia_scale, 3),
        "building_heat_c": round(building_heat, 2),
        "landuse_heat_c": round(landuse_heat, 2),
        "road_surface_heat_c": round(road_surface_heat, 2),
        "vegetation_cool_c": round(vegetation_cool, 2),
        "water_cool_c": round(water_cool, 2),
        "osm_offset_c": total_offset,
    }


def _cache_path(bbox: List[float], grid_steps: int) -> Path:
    key = f"{bbox[0]:.4f}_{bbox[1]:.4f}_{bbox[2]:.4f}_{bbox[3]:.4f}_{grid_steps}"
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    return _CACHE_DIR / f"osm_thermal_{digest}.json"


def _extract_grid_features_from_osm(
    bbox: List[float], grid_steps: int = 16
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Fetch real OSM features via osmnx and aggregate into grid_steps × grid_steps cells."""
    import osmnx as ox
    from shapely.ops import transform

    min_lat, min_lon, max_lat, max_lon = bbox
    center_lat = (min_lat + max_lat) / 2.0
    m_lat = 111320.0
    m_lon = 111320.0 * max(0.2, math.cos(math.radians(center_lat)))

    def to_meters(x, y, z=None):
        return ((x - min_lon) * m_lon, (y - min_lat) * m_lat)

    tags: Dict[str, Any] = {
        "building": True,
        "landuse": True,
        "leisure": ["park", "garden", "golf_course", "pitch", "recreation_ground"],
        "natural": ["water", "wood", "tree", "tree_row", "scrub", "grassland"],
        "waterway": True,
        "surface": True,
    }
    ox.settings.requests_timeout = 60
    ox.settings.use_cache = True
    # OSMnx 2.x bbox order: (left, bottom, right, top) = (min_lon, min_lat, max_lon, max_lat)
    import time as _t
    _s = _t.time()
    gdf = ox.features_from_bbox(bbox=(min_lon, min_lat, max_lon, max_lat), tags=tags)
    logger.info("OSM fetch finished in %.1fs (%d features)", _t.time() - _s, len(gdf))
    print(f"[osm_thermal] fetched {len(gdf)} features in {_t.time() - _s:.1f}s", flush=True)

    counts: Dict[str, int] = {
        "total_features": int(len(gdf)),
        "buildings": 0,
        "buildings_with_height_or_levels": 0,
        "landuse": 0,
        "parks_and_vegetation": 0,
        "trees": 0,
        "water": 0,
        "tagged_surfaces": 0,
    }

    bldg_geoms, bldg_heights = [], []
    lu_geoms, lu_types = [], []
    veg_geoms, veg_is_pt = [], []
    water_geoms, water_is_line = [], []
    surf_geoms, surf_types = [], []

    cols = set(gdf.columns)
    geom_list = list(gdf.geometry)
    b_list = list(gdf["building"]) if "building" in cols else [None] * len(geom_list)
    h_list = list(gdf["height"]) if "height" in cols else [None] * len(geom_list)
    lvl_list = list(gdf["building:levels"]) if "building:levels" in cols else [None] * len(geom_list)
    lu_list = list(gdf["landuse"]) if "landuse" in cols else [None] * len(geom_list)
    leis_list = list(gdf["leisure"]) if "leisure" in cols else [None] * len(geom_list)
    nat_list = list(gdf["natural"]) if "natural" in cols else [None] * len(geom_list)
    ww_list = list(gdf["waterway"]) if "waterway" in cols else [None] * len(geom_list)
    surf_list = list(gdf["surface"]) if "surface" in cols else [None] * len(geom_list)

    for idx_row, geom in enumerate(geom_list):
        if geom is None or geom.is_empty:
            continue
        pgeom = transform(to_meters, geom)
        if pgeom.is_empty:
            continue
        gtype = pgeom.geom_type

        b_tag = _clean_tag(b_list[idx_row])
        if b_tag is not None and gtype in ("Polygon", "MultiPolygon"):
            h_val = h_list[idx_row]
            lvl_val = lvl_list[idx_row]
            if _clean_tag(h_val) is not None or _clean_tag(lvl_val) is not None:
                counts["buildings_with_height_or_levels"] += 1
            bldg_geoms.append(pgeom)
            bldg_heights.append(parse_building_height_m(h_val, lvl_val))
            counts["buildings"] += 1

        lu_tag = _clean_tag(lu_list[idx_row])
        if lu_tag is not None and gtype in ("Polygon", "MultiPolygon"):
            lu_geoms.append(pgeom)
            lu_types.append(lu_tag)
            counts["landuse"] += 1
            if lu_tag in VEG_LANDUSE:
                veg_geoms.append(pgeom)
                veg_is_pt.append(False)
                counts["parks_and_vegetation"] += 1

        leis_tag = _clean_tag(leis_list[idx_row])
        if leis_tag in VEG_LEISURE and gtype in ("Polygon", "MultiPolygon"):
            veg_geoms.append(pgeom)
            veg_is_pt.append(False)
            counts["parks_and_vegetation"] += 1

        nat_tag = _clean_tag(nat_list[idx_row])
        if nat_tag == "water" and gtype in ("Polygon", "MultiPolygon"):
            water_geoms.append(pgeom)
            water_is_line.append(False)
            counts["water"] += 1
        elif nat_tag == "tree" and gtype == "Point":
            veg_geoms.append(pgeom)
            veg_is_pt.append(True)
            counts["trees"] += 1
        elif nat_tag in VEG_NATURAL:
            veg_geoms.append(pgeom)
            veg_is_pt.append(gtype == "Point")
            counts["parks_and_vegetation"] += 1

        ww_tag = _clean_tag(ww_list[idx_row])
        if ww_tag is not None:
            water_geoms.append(pgeom)
            water_is_line.append(gtype in ("LineString", "MultiLineString"))
            counts["water"] += 1

        s_tag = _clean_tag(surf_list[idx_row])
        if s_tag is not None:
            surf_geoms.append(pgeom)
            surf_types.append(s_tag)
            counts["tagged_surfaces"] += 1

    bldg_tree = STRtree(bldg_geoms) if bldg_geoms else None
    lu_tree = STRtree(lu_geoms) if lu_geoms else None
    veg_tree = STRtree(veg_geoms) if veg_geoms else None
    water_tree = STRtree(water_geoms) if water_geoms else None
    surf_tree = STRtree(surf_geoms) if surf_geoms else None

    lat_step = (max_lat - min_lat) / max(grid_steps, 1)
    lon_step = (max_lon - min_lon) / max(grid_steps, 1)
    width_m = (max_lon - min_lon) * m_lon
    height_m = (max_lat - min_lat) * m_lat
    cw = width_m / max(grid_steps, 1)
    ch = height_m / max(grid_steps, 1)
    cell_area_m2 = max(1.0, cw * ch)

    cells_out: List[Dict[str, Any]] = []
    for i in range(grid_steps):
        for j in range(grid_steps):
            c_box = box(j * cw, i * ch, (j + 1) * cw, (i + 1) * ch)
            cell_lat = round(min_lat + (i + 0.5) * lat_step, 6)
            cell_lon = round(min_lon + (j + 0.5) * lon_step, 6)

            # Buildings: footprint coverage & area-weighted height
            b_area = 0.0
            b_h_sum = 0.0
            b_count = 0
            if bldg_tree is not None:
                for idx in bldg_tree.query(c_box):
                    try:
                        inter = bldg_geoms[idx].intersection(c_box)
                        ia = inter.area
                    except Exception:
                        continue
                    if ia > 0.0:
                        b_area += ia
                        b_h_sum += ia * bldg_heights[idx]
                        b_count += 1
            b_cov = min(1.0, b_area / cell_area_m2)
            mean_bh = (b_h_sum / b_area) if b_area > 0 else 0.0

            # Land use: area-weighted heat offset + dominant label
            lu_weights: Dict[str, float] = {}
            if lu_tree is not None:
                for idx in lu_tree.query(c_box):
                    try:
                        ia = lu_geoms[idx].intersection(c_box).area
                    except Exception:
                        continue
                    if ia > 0.0:
                        lt = lu_types[idx]
                        lu_weights[lt] = lu_weights.get(lt, 0.0) + ia
            lu_total = sum(lu_weights.values())
            dom_lu = max(lu_weights, key=lu_weights.get) if lu_weights else None
            lu_heat = 0.0
            if lu_total > 0:
                weighted_sum = sum(
                    w * LANDUSE_OFFSETS_C.get(lt, 0.0) for lt, w in lu_weights.items()
                )
                # Blend by covered fraction of the cell (capped at 1.0)
                lu_heat = (weighted_sum / lu_total) * min(1.0, lu_total / cell_area_m2)

            # Vegetation / parks / trees
            veg_area = 0.0
            tree_count = 0
            if veg_tree is not None:
                for idx in veg_tree.query(c_box):
                    if veg_is_pt[idx]:
                        if c_box.contains(veg_geoms[idx]):
                            tree_count += 1
                            veg_area += float(OSM_THERMAL_PARAMETERS["tree_point_area_m2"])
                    else:
                        try:
                            veg_area += veg_geoms[idx].intersection(c_box).area
                        except Exception:
                            continue
            veg_cov = min(1.0, veg_area / cell_area_m2)

            # Water bodies & waterways
            water_frac = 0.0
            if water_tree is not None:
                for idx in water_tree.query(c_box):
                    if water_is_line[idx]:
                        try:
                            if water_geoms[idx].intersects(c_box):
                                water_frac += float(OSM_THERMAL_PARAMETERS["waterway_line_area_bonus"])
                        except Exception:
                            continue
                    else:
                        try:
                            water_frac += water_geoms[idx].intersection(c_box).area / cell_area_m2
                        except Exception:
                            continue
            water_cov = min(1.0, water_frac)

            # Tagged road/path surface material
            surf_weights: Dict[str, float] = {}
            surf_hits = 0
            if surf_tree is not None:
                for idx in surf_tree.query(c_box):
                    st = surf_types[idx]
                    if st not in SURFACE_OFFSETS_C:
                        continue
                    try:
                        inter = surf_geoms[idx].intersection(c_box)
                        weight = inter.length if inter.geom_type in ("LineString", "MultiLineString") else math.sqrt(max(0.0, inter.area))
                    except Exception:
                        continue
                    if weight > 0.0:
                        surf_weights[st] = surf_weights.get(st, 0.0) + weight
                        surf_hits += 1
            surf_total = sum(surf_weights.values())
            dom_surf = max(surf_weights, key=surf_weights.get) if surf_weights else None
            surf_heat = 0.0
            if surf_total > 0:
                surf_heat = sum(w * SURFACE_OFFSETS_C[st] for st, w in surf_weights.items()) / surf_total

            cells_out.append(
                {
                    "i": i,
                    "j": j,
                    "latitude": cell_lat,
                    "longitude": cell_lon,
                    "building_coverage": round(b_cov, 4),
                    "mean_building_height_m": round(mean_bh, 2),
                    "building_count": b_count,
                    "dominant_landuse": dom_lu,
                    "landuse_heat_c": round(lu_heat, 3),
                    "vegetation_coverage": round(veg_cov, 4),
                    "tree_count": tree_count,
                    "water_coverage": round(water_cov, 4),
                    "dominant_surface": dom_surf,
                    "tagged_surface_ways": surf_hits,
                    "road_surface_heat_c": round(surf_heat, 3),
                }
            )

    return cells_out, counts


def get_osm_cell_features(
    bbox: List[float], grid_steps: int = 16
) -> Tuple[Optional[List[Dict[str, Any]]], Dict[str, int], str]:
    """Return cached or freshly fetched per-cell OSM thermal features.

    Returns (cells_list | None, feature_counts, 'CACHE' | 'LIVE' | 'UNAVAILABLE').
    """
    _CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = _cache_path(bbox, grid_steps)
    if path.exists():
        try:
            with path.open("r", encoding="utf-8") as f:
                payload = json.load(f)
            cells = payload.get("cells")
            counts = payload.get("feature_counts", {})
            if isinstance(cells, list) and len(cells) == grid_steps * grid_steps:
                return cells, counts, "CACHE"
        except Exception as exc:
            logger.warning("Failed to read OSM thermal cache %s: %s", path, exc)

    try:
        cells, counts = _extract_grid_features_from_osm(bbox, grid_steps=grid_steps)
        with path.open("w", encoding="utf-8") as f:
            json.dump({"bbox": bbox, "grid_steps": grid_steps, "feature_counts": counts, "cells": cells}, f)
        return cells, counts, "LIVE"
    except Exception as exc:
        logger.warning("OSM feature extraction failed for bbox=%s: %s", bbox, exc)
        return None, {}, "UNAVAILABLE"
