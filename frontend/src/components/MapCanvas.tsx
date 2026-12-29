"use client";

import React, { useEffect, useRef, useCallback, useMemo, useState } from "react";
import {
  AttributionControl,
  Map as MaplibreMap,
  Marker,
  NavigationControl,
  LngLatBounds,
  setWorkerUrl,
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type MapMouseEvent,
} from "maplibre-gl";
import { cellToBoundary, latLngToCell } from "h3-js";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  BatteryCharging,
  Box,
  Building2,
  Flame,
  Hexagon,
  Plus,
  Route as RouteIcon,
} from "lucide-react";
import { evaluateVehicleState } from "@/lib/fleetSim";
import type {
  Coordinate,
  DispatchOptimizeResponse,
  LiveVehicleState,
  ManifestStop,
  ThermalCell,
} from "@/types";

export type ThermalMode = "heatmap" | "hex3d" | "off";

interface MapCanvasProps {
  thermalCells: ThermalCell[];
  dispatchPlan: DispatchOptimizeResponse | null;
  depot: Coordinate;
  manifestStops: ManifestStop[];
  liveStates: Record<string, LiveVehicleState>;
  selectedVehicleId: string | null;
  cityKey: string;
  simTimeRef: React.MutableRefObject<number>;
  addStopMode: boolean;
  followEv: boolean;
  onAddStopAt: (coord: Coordinate) => void;
  onSelectVehicle: (id: string) => void;
}

interface TooltipState {
  x: number;
  y: number;
  title: string;
  lines: string[];
  accent: string;
}

// Free OpenFreeMap dark vector style with real buildings, highways, parks & street names (no API key)
const OPENFREEMAP_DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";
const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const H3_RESOLUTION = 9;

function tempToHexColor(temp: number): string {
  if (temp < 15) return "#334155";
  if (temp < 25) return "#3b82f6";
  if (temp < 35) return "#10b981";
  if (temp < 40) return "#f59e0b";
  if (temp < 44) return "#f97316";
  return "#ef4444";
}

function tempToHeatWeight(temp: number): number {
  return Math.max(0.08, Math.min(1, (temp - 10) / 38));
}

function tempToHeightMeters(temp: number): number {
  return Math.round(Math.max(8, Math.min(85, (temp - 10) * 2.1)));
}

function buildDepotPin(): HTMLElement {
  const el = document.createElement("div");
  el.style.width = "26px";
  el.style.height = "26px";
  el.style.borderRadius = "7px";
  el.style.background = "#F4F4F5";
  el.style.color = "#09090B";
  el.style.border = "2.5px solid #09090B";
  el.style.boxShadow = "0 4px 14px rgba(0,0,0,0.7)";
  el.style.display = "flex";
  el.style.alignItems = "center";
  el.style.justifyContent = "center";
  el.style.fontFamily = "'JetBrains Mono', monospace";
  el.style.fontSize = "12px";
  el.style.fontWeight = "800";
  el.textContent = "D";
  el.setAttribute("aria-label", "Fleet Depot");
  el.title = "Fleet Depot (Start / Return)";
  return el;
}

/** Tune OpenFreeMap dark style so roads, parks, and labels stay crisp and legible. */
function enhanceBasemapContrast(map: MaplibreMap) {
  const updates: Array<[string, string, unknown]> = [
    ["background", "background-color", "#0c0f14"],
    ["water", "fill-color", "#142238"],
    ["landuse_park", "fill-color", "#13261d"],
    ["landcover_wood", "fill-color", "#13261d"],
    ["highway_minor", "line-color", "#2b3342"],
    ["highway_major_casing", "line-color", "#475569"],
    ["highway_major_inner", "line-color", "#1f2735"],
    ["highway_motorway_casing", "line-color", "#64748b"],
    ["highway_motorway_inner", "line-color", "#273244"],
    ["highway_name_other", "text-color", "#94a3b8"],
    ["highway_name_motorway", "text-color", "#cbd5e1"],
    ["place_suburb", "text-color", "#cbd5e1"],
    ["place_city", "text-color", "#e2e8f0"],
    ["place_city_large", "text-color", "#f1f5f9"],
    ["building", "fill-color", "#151a24"],
    ["building", "fill-outline-color", "#242c3c"],
  ];
  const dynamicMap = map as unknown as {
    setPaintProperty: (layer: string, name: string, value: unknown) => void;
  };
  for (const [layerId, prop, val] of updates) {
    if (map.getLayer(layerId)) {
      try {
        dynamicMap.setPaintProperty(layerId, prop, val);
      } catch {
        // Ignore if style layer doesn't expose property
      }
    }
  }
}

export default function MapCanvas({
  thermalCells,
  dispatchPlan,
  depot,
  manifestStops,
  liveStates,
  selectedVehicleId,
  cityKey,
  simTimeRef,
  addStopMode,
  followEv,
  onAddStopAt,
  onSelectVehicle,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const isMapLoaded = useRef(false);
  const depotMarkerRef = useRef<Marker | null>(null);
  const planRef = useRef<DispatchOptimizeResponse | null>(dispatchPlan);
  const selectedRef = useRef<string | null>(selectedVehicleId);
  const followRef = useRef<boolean>(followEv);
  const addStopModeRef = useRef(addStopMode);
  const onAddStopAtRef = useRef(onAddStopAt);
  const onSelectVehicleRef = useRef(onSelectVehicle);
  const lastFitCityRef = useRef<string | null>(null);
  const lastPanMsRef = useRef(0);

  const [is3D, setIs3D] = useState(true);
  const [thermalMode, setThermalMode] = useState<ThermalMode>("heatmap");
  const [showBuildings, setShowBuildings] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showChargers, setShowChargers] = useState(true);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [hoveredVehicleId, setHoveredVehicleId] = useState<string | null>(null);

  useEffect(() => { planRef.current = dispatchPlan; }, [dispatchPlan]);
  useEffect(() => { selectedRef.current = selectedVehicleId; }, [selectedVehicleId]);
  useEffect(() => { followRef.current = followEv; }, [followEv]);
  useEffect(() => { addStopModeRef.current = addStopMode; }, [addStopMode]);
  useEffect(() => { onAddStopAtRef.current = onAddStopAt; }, [onAddStopAt]);
  useEffect(() => { onSelectVehicleRef.current = onSelectVehicle; }, [onSelectVehicle]);

  /* ── Smooth Ground Heatmap Points GeoJSON ───────────────────── */
  const heatPointsFc = useMemo<GeoJSON.FeatureCollection>(() => ({
    type: "FeatureCollection",
    features: thermalCells.map((c) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [c.longitude, c.latitude] },
      properties: {
        temp: c.temperature_c,
        weight: tempToHeatWeight(c.temperature_c),
        persistenceHours: c.persistence_hours,
      },
    })),
  }), [thermalCells]);

  /* ── H3 Res-9 3D Thermal Hexes GeoJSON ──────────────────────── */
  const hexGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    const agg = new Map<string, { sum: number; max: number; persist: number; count: number }>();
    for (const c of thermalCells) {
      let hex: string;
      try {
        hex = latLngToCell(c.latitude, c.longitude, H3_RESOLUTION);
      } catch {
        continue;
      }
      const prev = agg.get(hex);
      if (prev) {
        prev.sum += c.temperature_c;
        prev.max = Math.max(prev.max, c.temperature_c);
        prev.persist += c.persistence_hours;
        prev.count += 1;
      } else {
        agg.set(hex, { sum: c.temperature_c, max: c.temperature_c, persist: c.persistence_hours, count: 1 });
      }
    }
    const features: GeoJSON.Feature[] = [];
    agg.forEach((v, hex) => {
      const avgTemp = parseFloat((v.sum / v.count).toFixed(1));
      let ring: [number, number][];
      try {
        ring = cellToBoundary(hex, true) as [number, number][];
      } catch {
        return;
      }
      if (ring.length > 0 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) {
        ring = [...ring, ring[0]];
      }
      features.push({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [ring] },
        properties: {
          hex,
          avgTemp,
          maxTemp: parseFloat(v.max.toFixed(1)),
          persistenceHours: parseFloat((v.persist / v.count).toFixed(1)),
          color: tempToHexColor(avgTemp),
          height: tempToHeightMeters(avgTemp),
        },
      });
    });
    return { type: "FeatureCollection", features };
  }, [thermalCells]);

  /* ── Multi-Vehicle Route, Stop & Charger GeoJSON ────────────── */
  const { optRoutesFc, baseRoutesFc, stopsFc, chargersFc } = useMemo(() => {
    const optFeatures: GeoJSON.Feature[] = [];
    const baseFeatures: GeoJSON.Feature[] = [];
    const stopFeatures: GeoJSON.Feature[] = [];
    const completedSet = new Set<string>();

    Object.values(liveStates).forEach((st) => {
      st.completedStopIds.forEach((id) => completedSet.add(id));
    });

    if (dispatchPlan && dispatchPlan.vehicle_plans.length > 0) {
      for (const plan of dispatchPlan.vehicle_plans) {
        const isSel = !selectedVehicleId || selectedVehicleId === plan.vehicle_id;
        if (plan.route_coordinates.length >= 2) {
          optFeatures.push({
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: plan.route_coordinates.map((c) => [c.longitude, c.latitude]),
            },
            properties: {
              vehicleId: plan.vehicle_id,
              color: plan.color,
              active: isSel ? 1 : 0,
            },
          });
        }
        if (selectedVehicleId === plan.vehicle_id && plan.baseline_route_coordinates.length >= 2) {
          baseFeatures.push({
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: plan.baseline_route_coordinates.map((c) => [c.longitude, c.latitude]),
            },
            properties: { vehicleId: plan.vehicle_id },
          });
        }
        for (const s of plan.stops_ordered) {
          if (s.kind === "depot_start" || s.kind === "depot_end") continue;
          const done = completedSet.has(s.id);
          stopFeatures.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [s.coordinate.longitude, s.coordinate.latitude] },
            properties: {
              id: s.id,
              label: s.label,
              seq: s.kind === "charger" ? "⚡" : done ? "✓" : String(s.sequence),
              kind: s.kind,
              done: done ? 1 : 0,
              color:
                s.kind === "charger"
                  ? s.throttled
                    ? "#F59E0B"
                    : "#10B981"
                  : done
                  ? "#10B981"
                  : plan.color,
              temp: s.surface_temp_c,
              power: s.charge_power_kw ?? 0,
              throttled: s.throttled ? 1 : 0,
            },
          });
        }
      }
    } else {
      manifestStops.forEach((s, i) => {
        stopFeatures.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [s.coordinate.longitude, s.coordinate.latitude] },
          properties: {
            id: s.id,
            label: s.label,
            seq: String(i + 1),
            kind: "delivery",
            done: 0,
            color: "#CBD5E1",
            temp: 0,
            power: 0,
            throttled: 0,
          },
        });
      });
    }

    const chargerFeatures: GeoJSON.Feature[] = (dispatchPlan?.available_chargers ?? []).map((ch) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [ch.longitude, ch.latitude] },
      properties: {
        title: ch.title,
        powerKw: ch.effective_power_kw,
        nominalKw: ch.power_kw,
        temp: ch.ground_temp_c,
        throttled: ch.throttled ? 1 : 0,
      },
    }));

    return {
      optRoutesFc: { type: "FeatureCollection", features: optFeatures } as GeoJSON.FeatureCollection,
      baseRoutesFc: { type: "FeatureCollection", features: baseFeatures } as GeoJSON.FeatureCollection,
      stopsFc: { type: "FeatureCollection", features: stopFeatures } as GeoJSON.FeatureCollection,
      chargersFc: { type: "FeatureCollection", features: chargerFeatures } as GeoJSON.FeatureCollection,
    };
  }, [dispatchPlan, manifestStops, liveStates, selectedVehicleId]);

  /* ── Sync GeoJSON Sources & Layer Visibilities ──────────────── */
  const syncSources = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;

    (map.getSource("heat-points-source") as GeoJSONSource | undefined)?.setData(heatPointsFc);
    (map.getSource("thermal-hex-source") as GeoJSONSource | undefined)?.setData(hexGeoJson);
    (map.getSource("optimal-routes-source") as GeoJSONSource | undefined)?.setData(optRoutesFc);
    (map.getSource("baseline-routes-source") as GeoJSONSource | undefined)?.setData(baseRoutesFc);
    (map.getSource("stops-source") as GeoJSONSource | undefined)?.setData(stopsFc);
    (map.getSource("chargers-source") as GeoJSONSource | undefined)?.setData(chargersFc);

    if (map.getLayer("thermal-heatmap")) {
      map.setLayoutProperty("thermal-heatmap", "visibility", thermalMode === "heatmap" ? "visible" : "none");
    }
    for (const id of ["thermal-hex-extrusion", "thermal-hex-outline"]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", thermalMode === "hex3d" ? "visible" : "none");
      }
    }
    if (map.getLayer("3d-buildings")) {
      map.setLayoutProperty("3d-buildings", "visibility", showBuildings && is3D ? "visible" : "none");
    }
    for (const id of ["baseline-routes-line", "optimal-routes-glow", "optimal-routes-casing", "optimal-routes-line"]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", showRoutes ? "visible" : "none");
      }
    }
    if (map.getLayer("chargers-circle")) {
      map.setLayoutProperty("chargers-circle", "visibility", showChargers ? "visible" : "none");
    }
  }, [
    heatPointsFc,
    hexGeoJson,
    optRoutesFc,
    baseRoutesFc,
    stopsFc,
    chargersFc,
    thermalMode,
    showBuildings,
    is3D,
    showRoutes,
    showChargers,
  ]);

  /* ── Sync Depot Pin ─────────────────────────────────────────── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;
    if (depotMarkerRef.current) {
      depotMarkerRef.current.setLngLat([depot.longitude, depot.latitude]);
    } else {
      depotMarkerRef.current = new Marker({ element: buildDepotPin() })
        .setLngLat([depot.longitude, depot.latitude])
        .addTo(map);
    }
  }, [depot]);

  /* ── Fit Bounds on Initial Load or City Change ──────────────── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current || lastFitCityRef.current === cityKey) return;
    const pts: Coordinate[] = [depot, ...manifestStops.map((s) => s.coordinate)];
    if (dispatchPlan) {
      for (const p of dispatchPlan.vehicle_plans) pts.push(...p.route_coordinates);
    }
    if (pts.length < 2) return;
    const bounds = new LngLatBounds();
    pts.forEach((c) => bounds.extend([c.longitude, c.latitude]));
    map.fitBounds(bounds, {
      padding: { top: 90, bottom: 130, left: 70, right: 70 },
      maxZoom: 14.2,
      pitch: is3D ? 52 : 0,
      bearing: is3D ? -18 : 0,
      duration: 850,
    });
    lastFitCityRef.current = cityKey;
  }, [cityKey, depot, manifestStops, dispatchPlan, is3D]);

  /* ── 60fps EV Dot Interpolation + Optional Follow Camera ────── */
  useEffect(() => {
    let rafId: number;
    const tick = (now: number) => {
      const map = mapRef.current;
      const evSrc = map?.getSource("ev-fleet-source") as GeoJSONSource | undefined;
      const plan = planRef.current;
      if (isMapLoaded.current && evSrc && plan && map) {
        const t = simTimeRef.current;
        const sel = selectedRef.current;
        let followPos: [number, number] | null = null;

        const features: GeoJSON.Feature[] = plan.vehicle_plans.map((vp) => {
          const st = evaluateVehicleState(vp, t);
          if (sel === vp.vehicle_id) followPos = [st.lng, st.lat];
          return {
            type: "Feature",
            geometry: { type: "Point", coordinates: [st.lng, st.lat] },
            properties: {
              id: vp.vehicle_id,
              label: vp.label,
              color: st.phase === "charging" ? "#F59E0B" : vp.color,
              selected: sel === vp.vehicle_id ? 1 : 0,
            },
          };
        });
        evSrc.setData({ type: "FeatureCollection", features });

        if (followRef.current && followPos && now - lastPanMsRef.current > 220) {
          lastPanMsRef.current = now;
          map.easeTo({ center: followPos, duration: 210, easing: (x) => x });
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [simTimeRef]);

  /* ── Init Native MapLibre GL 3D Vector City ─────────────────── */
  useEffect(() => {
    if (typeof window === "undefined" || !containerRef.current || mapRef.current) return;

    setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

    const map = new MaplibreMap({
      container: containerRef.current,
      style: OPENFREEMAP_DARK_STYLE,
      center: [depot.longitude, depot.latitude],
      zoom: 13.4,
      pitch: 52,
      bearing: -18,
      attributionControl: false,
      canvasContextAttributes: { antialias: true },
    });

    map.addControl(new AttributionControl({ compact: true }), "bottom-left");
    map.addControl(new NavigationControl({ showCompass: true }), "bottom-right");

    map.on("load", () => {
      isMapLoaded.current = true;
      map.resize();
      enhanceBasemapContrast(map);

      try {
        map.setLight({ anchor: "viewport", color: "#e2e8f0", intensity: 0.48, position: [1.5, 90, 60] });
      } catch {
        // optional lighting
      }

      map.addSource("heat-points-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("thermal-hex-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("baseline-routes-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("optimal-routes-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("chargers-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("stops-source", { type: "geojson", data: EMPTY_FC });
      map.addSource("ev-fleet-source", { type: "geojson", data: EMPTY_FC });

      // Insert ground heatmap UNDER road labels & 3D buildings when available
      const beforeBuildings = map.getLayer("building") ? "building" : undefined;

      // 1. Smooth ground-level thermal heatmap (never occludes streets or 3D buildings!)
      map.addLayer(
        {
          id: "thermal-heatmap",
          type: "heatmap",
          source: "heat-points-source",
          paint: {
            "heatmap-weight": ["get", "weight"],
            "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 10, 0.7, 15, 1.35],
            "heatmap-color": [
              "interpolate",
              ["linear"],
              ["heatmap-density"],
              0, "rgba(0,0,0,0)",
              0.2, "rgba(59,130,246,0.38)",
              0.42, "rgba(16,185,129,0.48)",
              0.65, "rgba(245,158,11,0.58)",
              0.84, "rgba(249,115,22,0.68)",
              1, "rgba(239,68,68,0.78)",
            ],
            "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 10, 26, 13, 46, 16, 72],
            "heatmap-opacity": 0.72,
          },
        },
        beforeBuildings,
      );

      // 2. Real 3D City Buildings from OpenFreeMap vector tiles
      if (map.getSource("openmaptiles")) {
        const beforeLabels = map.getLayer("highway_name_other") ? "highway_name_other" : undefined;
        map.addLayer(
          {
            id: "3d-buildings",
            type: "fill-extrusion",
            source: "openmaptiles",
            "source-layer": "building",
            minzoom: 12,
            filter: ["!=", ["get", "hide_3d"], true],
            paint: {
              "fill-extrusion-color": [
                "interpolate",
                ["linear"],
                ["coalesce", ["get", "render_height"], 10],
                0, "#181f2c",
                30, "#232c3d",
                80, "#334155",
              ],
              "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
              "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
              "fill-extrusion-opacity": 0.78,
            },
          },
          beforeLabels,
        );
      }

      // 3. Optional 3D H3 Hex Thermal Columns (when user selects "3D Hex" mode)
      map.addLayer({
        id: "thermal-hex-extrusion",
        type: "fill-extrusion",
        source: "thermal-hex-source",
        layout: { visibility: "none" },
        paint: {
          "fill-extrusion-color": ["get", "color"],
          "fill-extrusion-height": ["get", "height"],
          "fill-extrusion-base": 0,
          "fill-extrusion-opacity": 0.42,
        },
      });
      map.addLayer({
        id: "thermal-hex-outline",
        type: "line",
        source: "thermal-hex-source",
        layout: { visibility: "none" },
        paint: { "line-color": ["get", "color"], "line-width": 1.1, "line-opacity": 0.6 },
      });

      // 4. Baseline Shortest Path (dashed slate)
      map.addLayer({
        id: "baseline-routes-line",
        type: "line",
        source: "baseline-routes-source",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#CBD5E1",
          "line-width": 3,
          "line-dasharray": [2.2, 1.8],
          "line-opacity": 0.88,
        },
      });

      // 5. Optimal Multi-Vehicle Routes with soft glow + crisp casing
      map.addLayer({
        id: "optimal-routes-glow",
        type: "line",
        source: "optimal-routes-source",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "active"], 1], 13, 6],
          "line-opacity": ["case", ["==", ["get", "active"], 1], 0.22, 0.08],
        },
      });
      map.addLayer({
        id: "optimal-routes-casing",
        type: "line",
        source: "optimal-routes-source",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#09090B",
          "line-width": ["case", ["==", ["get", "active"], 1], 8, 5],
          "line-opacity": ["case", ["==", ["get", "active"], 1], 0.9, 0.45],
        },
      });
      map.addLayer({
        id: "optimal-routes-line",
        type: "line",
        source: "optimal-routes-source",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "active"], 1], 4.8, 2.5],
          "line-opacity": ["case", ["==", ["get", "active"], 1], 1, 0.5],
        },
      });

      // 6. Chargers
      map.addLayer({
        id: "chargers-circle",
        type: "circle",
        source: "chargers-source",
        paint: {
          "circle-radius": 5.5,
          "circle-color": ["case", ["==", ["get", "throttled"], 1], "#F59E0B", "#E4E4E7"],
          "circle-stroke-color": "#09090B",
          "circle-stroke-width": 2,
        },
      });

      // 7. Numbered Stops (turn green ✓ when completed; ⚡ for chargers)
      map.addLayer({
        id: "stops-circle",
        type: "circle",
        source: "stops-source",
        paint: {
          "circle-radius": ["case", ["==", ["get", "kind"], "charger"], 11.5, 9.5],
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#09090B",
          "circle-stroke-width": 2.2,
          "circle-opacity": ["case", ["==", ["get", "done"], 1], 0.85, 1],
        },
      });
      map.addLayer({
        id: "stops-label",
        type: "symbol",
        source: "stops-source",
        layout: {
          "text-field": ["get", "seq"],
          "text-size": 11,
          "text-font": ["Noto Sans Regular"],
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#09090B" },
      });

      // 8. Live EV Fleet Markers + crisp labels
      map.addLayer({
        id: "ev-fleet-circle",
        type: "circle",
        source: "ev-fleet-source",
        paint: {
          "circle-radius": ["case", ["==", ["get", "selected"], 1], 11, 8.5],
          "circle-color": ["get", "color"],
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": ["case", ["==", ["get", "selected"], 1], 3, 2],
        },
      });
      map.addLayer({
        id: "ev-fleet-label",
        type: "symbol",
        source: "ev-fleet-source",
        layout: {
          "text-field": ["get", "label"],
          "text-size": 11,
          "text-font": ["Noto Sans Regular"],
          "text-offset": [0, -1.65],
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": "#F4F4F5",
          "text-halo-color": "#09090B",
          "text-halo-width": 1.6,
        },
      });

      // Interactive hover tooltips
      map.on("mousemove", (e: MapMouseEvent) => {
        const maxW = (containerRef.current?.clientWidth ?? 900) - 220;
        const x = Math.min(e.point.x + 14, maxW);
        const y = Math.max(12, e.point.y - 12);

        const evHits = map.queryRenderedFeatures(e.point, { layers: ["ev-fleet-circle"] });
        if (evHits.length > 0) {
          setHoveredVehicleId(String(evHits[0].properties?.id ?? "") || null);
          setTooltip(null);
          map.getCanvas().style.cursor = "pointer";
          return;
        }
        setHoveredVehicleId(null);

        const stopHits = map.queryRenderedFeatures(e.point, { layers: ["stops-circle"] });
        if (stopHits.length > 0) {
          const p = stopHits[0].properties ?? {};
          const isCharger = p.kind === "charger";
          setTooltip({
            x,
            y,
            title: String(p.label ?? "Stop"),
            accent: isCharger ? (Number(p.throttled) === 1 ? "#F59E0B" : "#10B981") : "#F4F4F5",
            lines: isCharger
              ? [`${p.power} kW · ${Number(p.throttled) === 1 ? "Throttled (>40°C)" : "Full speed"}`, `Ground: ${Number(p.temp).toFixed(1)}°C`]
              : [`Road Surface: ${Number(p.temp).toFixed(1)}°C`, Number(p.done) === 1 ? "Delivered ✓" : "Pending delivery"],
          });
          map.getCanvas().style.cursor = "pointer";
          return;
        }

        const chgHits = map.queryRenderedFeatures(e.point, { layers: ["chargers-circle"] });
        if (chgHits.length > 0) {
          const p = chgHits[0].properties ?? {};
          setTooltip({
            x,
            y,
            title: String(p.title ?? "DCFC Station"),
            accent: Number(p.throttled) === 1 ? "#F59E0B" : "#10B981",
            lines: [`Rate: ${p.powerKw} kW (nom ${p.nominalKw} kW)`, `Ground: ${Number(p.temp).toFixed(1)}°C`],
          });
          map.getCanvas().style.cursor = "pointer";
          return;
        }

        if (map.getLayer("thermal-hex-extrusion")) {
          const hexHits = map.queryRenderedFeatures(e.point, { layers: ["thermal-hex-extrusion"] });
          if (hexHits.length > 0) {
            const p = hexHits[0].properties ?? {};
            const avg = Number(p.avgTemp ?? 0);
            setTooltip({
              x,
              y,
              title: `H3 Cell ${String(p.hex ?? "").slice(-6).toUpperCase()}`,
              accent: avg > 35 ? "#F59E0B" : "#10B981",
              lines: [`Surface: ${avg.toFixed(1)}°C`, `Persistence: ${Number(p.persistenceHours ?? 0).toFixed(1)}h`],
            });
            map.getCanvas().style.cursor = addStopModeRef.current ? "crosshair" : "grab";
            return;
          }
        }

        setTooltip(null);
        map.getCanvas().style.cursor = addStopModeRef.current ? "crosshair" : "grab";
      });

      map.on("click", "ev-fleet-circle", (e: MapLayerMouseEvent) => {
        const id = String(e.features?.[0]?.properties?.id ?? "");
        if (id) {
          onSelectVehicleRef.current(id);
          map.easeTo({ center: e.lngLat, duration: 500 });
        }
      });

      map.on("click", (e: MapMouseEvent) => {
        if (!addStopModeRef.current) return;
        const evHits = map.queryRenderedFeatures(e.point, { layers: ["ev-fleet-circle"] });
        if (evHits.length > 0) return;
        onAddStopAtRef.current({
          latitude: parseFloat(e.lngLat.lat.toFixed(6)),
          longitude: parseFloat(e.lngLat.lng.toFixed(6)),
        });
      });

      depotMarkerRef.current = new Marker({ element: buildDepotPin() })
        .setLngLat([depot.longitude, depot.latitude])
        .addTo(map);

      syncSources();
    });

    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      try { mapRef.current?.resize(); } catch { /* disposed */ }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      depotMarkerRef.current?.remove();
      depotMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
      isMapLoaded.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { syncSources(); }, [syncSources]);

  const toggleCameraMode = () => {
    const map = mapRef.current;
    const next3D = !is3D;
    setIs3D(next3D);
    map?.easeTo({ pitch: next3D ? 52 : 0, bearing: next3D ? -18 : 0, duration: 650 });
  };

  const activeVehId = hoveredVehicleId ?? selectedVehicleId;
  const activePlan = dispatchPlan?.vehicle_plans.find((p) => p.vehicle_id === activeVehId);
  const activeState = activeVehId ? liveStates[activeVehId] : undefined;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#09090B]">
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%", position: "absolute", inset: 0 }}
      />

      {/* Add-Stop Banner */}
      {addStopMode && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full border border-emerald-500/60 bg-[#111114]/95 px-4 py-1.5 text-[12px] font-medium text-emerald-300 shadow-xl">
            <Plus className="h-4 w-4" />
            <span>Click anywhere on the map to place a new delivery stop</span>
          </div>
        </div>
      )}

      {/* Labeled Accessible Layer Bar (Top Right) */}
      <div
        role="toolbar"
        aria-label="Map layer controls"
        className="pointer-events-auto absolute right-3 top-3 z-10 flex flex-col gap-1.5 rounded-xl border border-white/[0.12] bg-[#111114]/95 p-2 shadow-xl backdrop-blur-md"
      >
        {/* Thermal Layer Mode Segmented Control */}
        <div className="flex rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5 text-[11px] font-medium">
          <button
            type="button"
            onClick={() => setThermalMode("heatmap")}
            aria-pressed={thermalMode === "heatmap"}
            className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              thermalMode === "heatmap" ? "bg-amber-500/20 text-amber-300" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
            }`}
          >
            <Flame className="h-3 w-3" />
            <span>Heat</span>
          </button>
          <button
            type="button"
            onClick={() => setThermalMode("hex3d")}
            aria-pressed={thermalMode === "hex3d"}
            className={`flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              thermalMode === "hex3d" ? "bg-amber-500/20 text-amber-300" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
            }`}
          >
            <Hexagon className="h-3 w-3" />
            <span>H3 3D</span>
          </button>
          <button
            type="button"
            onClick={() => setThermalMode("off")}
            aria-pressed={thermalMode === "off"}
            className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${
              thermalMode === "off" ? "bg-white/[0.12] text-[#F4F4F5]" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
            }`}
          >
            Off
          </button>
        </div>

        {/* Toggle Chips with Clear Text Labels */}
        <div className="grid grid-cols-2 gap-1 text-[11px] font-medium">
          <button
            type="button"
            onClick={toggleCameraMode}
            aria-pressed={is3D}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors ${
              is3D ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" : "border-white/[0.08] bg-[#09090B] text-[#CBD5E1]"
            }`}
          >
            <Box className="h-3.5 w-3.5" />
            <span>{is3D ? "3D View" : "2D View"}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowBuildings((v) => !v)}
            aria-pressed={showBuildings}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors ${
              showBuildings ? "border-white/[0.2] bg-white/[0.08] text-[#F4F4F5]" : "border-white/[0.08] bg-[#09090B] text-[#A1A1AA]"
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            <span>Buildings</span>
          </button>
          <button
            type="button"
            onClick={() => setShowRoutes((v) => !v)}
            aria-pressed={showRoutes}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors ${
              showRoutes ? "border-white/[0.2] bg-white/[0.08] text-emerald-300" : "border-white/[0.08] bg-[#09090B] text-[#A1A1AA]"
            }`}
          >
            <RouteIcon className="h-3.5 w-3.5" />
            <span>Routes</span>
          </button>
          <button
            type="button"
            onClick={() => setShowChargers((v) => !v)}
            aria-pressed={showChargers}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors ${
              showChargers ? "border-white/[0.2] bg-white/[0.08] text-[#F4F4F5]" : "border-white/[0.08] bg-[#09090B] text-[#A1A1AA]"
            }`}
          >
            <BatteryCharging className="h-3.5 w-3.5" />
            <span>Chargers</span>
          </button>
        </div>
      </div>

      {/* Selected Vehicle Spotlight Card (Top Left) */}
      {activePlan && activeState && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 w-60 rounded-xl border border-white/[0.12] bg-[#111114]/95 px-3.5 py-3 shadow-xl backdrop-blur-md">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: activePlan.color }} />
              <span className="font-mono text-[13px] font-semibold text-[#F4F4F5]">
                {activePlan.label}
              </span>
            </div>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                activeState.phase === "charging"
                  ? "bg-amber-500/20 text-amber-300"
                  : activeState.phase === "completed"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-white/[0.08] text-[#CBD5E1]"
              }`}
            >
              {activeState.phase}
            </span>
          </div>
          <div className="mt-1 truncate text-[11px] text-[#CBD5E1]">
            {activeState.activeStopLabel}
          </div>
          <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-white/[0.08] pt-2 font-mono text-[12px]">
            <div>
              <div className="text-[10px] uppercase text-[#A1A1AA]">Pack</div>
              <div className={activeState.packTemp > 38 ? "text-amber-400" : "text-[#F4F4F5]"}>
                {activeState.packTemp.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[#A1A1AA]">SoC</div>
              <div className="text-emerald-400">{activeState.soc.toFixed(0)}%</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[#A1A1AA]">HVAC</div>
              <div className="text-[#F4F4F5]">{activeState.hvacKw.toFixed(1)}kW</div>
            </div>
          </div>
        </div>
      )}

      {/* Clean Bottom-Left Legend */}
      {thermalMode !== "off" && (
        <div className="pointer-events-none absolute bottom-4 left-3 z-10 w-44 rounded-xl border border-white/[0.1] bg-[#111114]/92 px-3 py-2 shadow-xl backdrop-blur-md">
          <div className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#CBD5E1]">
            <span>Surface Heat</span>
            <span className="font-mono text-[#A1A1AA]">
              {thermalMode === "heatmap" ? "Smooth" : `H3 R${H3_RESOLUTION}`}
            </span>
          </div>
          <div
            className="h-2 w-full rounded-sm"
            style={{
              background: "linear-gradient(90deg, #3b82f6 0%, #10b981 36%, #f59e0b 68%, #ef4444 100%)",
            }}
          />
          <div className="mt-1 flex justify-between font-mono text-[10px] text-[#CBD5E1]">
            <span>15°C</span>
            <span>30°C</span>
            <span className="text-amber-400">38°C</span>
            <span className="text-red-400">45°C+</span>
          </div>
        </div>
      )}

      {/* Hover Tooltip */}
      {tooltip && (
        <div
          className="pointer-events-none absolute z-30 min-w-[185px] rounded-lg border border-white/[0.15] bg-[#111114]/95 px-3 py-2 text-[11px] shadow-2xl backdrop-blur-md"
          style={{ left: tooltip.x, top: tooltip.y }}
        >
          <div className="font-semibold" style={{ color: tooltip.accent }}>
            {tooltip.title}
          </div>
          {tooltip.lines.map((line, i) => (
            <div key={i} className="font-mono text-[11px] text-[#E4E4E7]">
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
