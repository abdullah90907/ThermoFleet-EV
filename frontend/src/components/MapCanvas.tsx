"use client";

import React, { useEffect, useRef, useCallback } from "react";
import {
  Map as MaplibreMap,
  Marker,
  Popup,
  NavigationControl,
  LngLatBounds,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Coordinate, ThermalCell, RouteComparisonResponse, FleetVehicle } from "@/types";

/* ── Props ─────────────────────────────────────────────────────── */
interface MapCanvasProps {
  thermalCells: ThermalCell[];
  routeData: RouteComparisonResponse | null;
  origin: Coordinate;
  destination: Coordinate;
  fleetVehicles: FleetVehicle[];
  selectedVehicle: string | null;
  onMarkerDrag: (type: "origin" | "destination", coord: Coordinate) => void;
  onSelectVehicle: (id: string) => void;
}

/* ── ESRI Dark Gray Canvas Inline Raster Style ──────────────── */
const DARK_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    "esri-dark-tiles": {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      attribution: "Esri, OpenStreetMap",
    },
  },
  layers: [
    {
      id: "esri-dark-layer",
      type: "raster",
      source: "esri-dark-tiles",
      minzoom: 0,
      maxzoom: 18,
    },
  ],
};

const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const EMPTY_LINE: GeoJSON.Feature = {
  type: "Feature",
  geometry: { type: "LineString", coordinates: [] },
  properties: {},
};

/* ── Delivery Van SVG Icon ──────────────────────────────────── */
function createVanMarkerElement(
  vehicle: FleetVehicle,
  isSelected: boolean,
  onClick: () => void,
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "fleet-van-marker";
  wrapper.style.cursor = "pointer";
  wrapper.onclick = onClick;

  const borderColor = isSelected ? "#00f0ff" : vehicle.color;
  const glowColor = isSelected ? "rgba(0,240,255,0.7)" : `${vehicle.color}88`;

  wrapper.innerHTML = `
    <div style="position:relative;display:flex;flex-direction:column;align-items:center;">
      <!-- Battery Temp Tag -->
      <div style="
        background:rgba(2,6,15,0.9);
        border:1px solid ${borderColor};
        border-radius:6px;
        padding:2px 6px;
        margin-bottom:4px;
        font-family:'JetBrains Mono',monospace;
        font-size:9px;
        color:${vehicle.batteryTemp > 42 ? '#ef4444' : vehicle.batteryTemp > 38 ? '#f59e0b' : '#10b981'};
        white-space:nowrap;
        box-shadow:0 0 8px ${glowColor};
        text-shadow:0 0 6px currentColor;
      ">
        ${vehicle.batteryTemp.toFixed(1)}°C · ${vehicle.batterySoc.toFixed(0)}%
      </div>
      <!-- Van Body -->
      <div style="
        width:32px;height:32px;
        border-radius:8px;
        background:rgba(2,6,15,0.85);
        border:2px solid ${borderColor};
        display:flex;align-items:center;justify-content:center;
        box-shadow:0 0 12px ${glowColor}, 0 0 24px ${glowColor};
        ${isSelected ? 'animation: neon-breathe 2s ease-in-out infinite;' : ''}
      ">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${borderColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/>
          <path d="M15 18H9"/>
          <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/>
          <circle cx="7" cy="18" r="2"/>
          <circle cx="17" cy="18" r="2"/>
        </svg>
      </div>
      <!-- Pulse ring -->
      <span style="
        position:absolute;bottom:0;left:50%;transform:translateX(-50%);
        width:32px;height:32px;border-radius:50%;
        border:1.5px solid ${borderColor};
        opacity:0;
        animation: pulse-ring 2.5s cubic-bezier(0,0,0.2,1) infinite;
      "></span>
      <!-- Label -->
      <div style="
        margin-top:2px;
        font-family:'JetBrains Mono',monospace;
        font-size:8px;
        color:${borderColor};
        text-shadow:0 0 6px ${glowColor};
        letter-spacing:0.5px;
      ">${vehicle.label}</div>
    </div>
  `;
  return wrapper;
}

/* ── Component ─────────────────────────────────────────────────── */
export default function MapCanvas({
  thermalCells,
  routeData,
  origin,
  destination,
  fleetVehicles,
  selectedVehicle,
  onMarkerDrag,
  onSelectVehicle,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const isMapLoaded = useRef<boolean>(false);
  const originMarkerRef = useRef<Marker | null>(null);
  const destMarkerRef = useRef<Marker | null>(null);
  const fleetMarkerRefs = useRef<Map<string, Marker>>(new Map());

  /* ── 1. Update GeoJSON sources ──────────────────────────────── */
  const updateMapData = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current || !map.isStyleLoaded()) return;

    // A. Thermal Grid
    try {
      const src = map.getSource("thermal-grid-source") as GeoJSONSource | undefined;
      if (src && thermalCells && thermalCells.length > 0) {
        const delta = 0.00045;
        const fc: GeoJSON.FeatureCollection = {
          type: "FeatureCollection",
          features: thermalCells.map((c) => ({
            type: "Feature" as const,
            geometry: {
              type: "Polygon" as const,
              coordinates: [[
                [c.longitude - delta, c.latitude - delta],
                [c.longitude + delta, c.latitude - delta],
                [c.longitude + delta, c.latitude + delta],
                [c.longitude - delta, c.latitude + delta],
                [c.longitude - delta, c.latitude - delta],
              ]],
            },
            properties: { temperature_c: c.temperature_c },
          })),
        };
        src.setData(fc);
      }
    } catch (e) { console.warn("Thermal grid update:", e); }

    // B. Fastest Route
    try {
      const src = map.getSource("fastest-route-source") as GeoJSONSource | undefined;
      if (src && routeData && routeData.fastest_route.path_coordinates.length > 0) {
        src.setData({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: routeData.fastest_route.path_coordinates.map(
              (c) => [c.longitude, c.latitude] as [number, number],
            ),
          },
          properties: {},
        });
      }
    } catch (e) { console.warn("Fastest route update:", e); }

    // C. Cool Route
    try {
      const src = map.getSource("cool-route-source") as GeoJSONSource | undefined;
      if (src && routeData && routeData.cool_route.path_coordinates.length > 0) {
        src.setData({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: routeData.cool_route.path_coordinates.map(
              (c) => [c.longitude, c.latitude] as [number, number],
            ),
          },
          properties: {},
        });
      }
    } catch (e) { console.warn("Cool route update:", e); }
  }, [thermalCells, routeData]);

  /* ── 2. Camera fit ──────────────────────────────────────────── */
  const fitRouteBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current || !routeData) return;
    try {
      const all = [
        ...routeData.fastest_route.path_coordinates,
        ...routeData.cool_route.path_coordinates,
      ];
      if (all.length === 0) return;
      const bounds = new LngLatBounds();
      all.forEach((c) => bounds.extend([c.longitude, c.latitude]));
      map.fitBounds(bounds, { padding: 80, duration: 1200 });
    } catch (e) { console.warn("fitBounds:", e); }
  }, [routeData]);

  /* ── 3. Origin/Destination Markers ──────────────────────────── */
  const renderMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;

    try {
      if (originMarkerRef.current) originMarkerRef.current.remove();
      const oEl = document.createElement("div");
      oEl.innerHTML = `
        <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;cursor:grab;">
          <span style="position:absolute;width:100%;height:100%;border-radius:50%;background:#10b981;opacity:0.6;animation:ping 2s cubic-bezier(0,0,0.2,1) infinite;"></span>
          <div style="width:14px;height:14px;border-radius:50%;background:#10b981;border:2.5px solid #fff;box-shadow:0 0 12px rgba(16,185,129,0.9);z-index:2;"></div>
        </div>`;
      const oMarker = new Marker({ element: oEl, draggable: true })
        .setLngLat([origin.longitude, origin.latitude])
        .setPopup(new Popup({ offset: 15 }).setHTML("<b style='color:#10b981'>Trip Origin</b>"))
        .addTo(map);
      oMarker.on("dragend", () => {
        const ll = oMarker.getLngLat();
        onMarkerDrag("origin", { latitude: ll.lat, longitude: ll.lng });
      });
      originMarkerRef.current = oMarker;

      if (destMarkerRef.current) destMarkerRef.current.remove();
      const dEl = document.createElement("div");
      dEl.innerHTML = `
        <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;cursor:grab;">
          <span style="position:absolute;width:100%;height:100%;border-radius:50%;background:#ef4444;opacity:0.6;animation:ping 2s cubic-bezier(0,0,0.2,1) infinite;"></span>
          <div style="width:14px;height:14px;border-radius:50%;background:#ef4444;border:2.5px solid #fff;box-shadow:0 0 12px rgba(239,68,68,0.9);z-index:2;"></div>
        </div>`;
      const dMarker = new Marker({ element: dEl, draggable: true })
        .setLngLat([destination.longitude, destination.latitude])
        .setPopup(new Popup({ offset: 15 }).setHTML("<b style='color:#ef4444'>Trip Destination</b>"))
        .addTo(map);
      dMarker.on("dragend", () => {
        const ll = dMarker.getLngLat();
        onMarkerDrag("destination", { latitude: ll.lat, longitude: ll.lng });
      });
      destMarkerRef.current = dMarker;
    } catch (e) { console.warn("Marker render:", e); }
  }, [origin, destination, onMarkerDrag]);

  /* ── 4. Fleet Vehicle Markers ───────────────────────────────── */
  const renderFleetMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;

    // Remove stale markers
    const currentIds = new Set(fleetVehicles.map((v) => v.id));
    fleetMarkerRefs.current.forEach((marker, id) => {
      if (!currentIds.has(id)) {
        marker.remove();
        fleetMarkerRefs.current.delete(id);
      }
    });

    // Upsert markers
    fleetVehicles.forEach((vehicle) => {
      const existing = fleetMarkerRefs.current.get(vehicle.id);
      const isSelected = selectedVehicle === vehicle.id;

      if (existing) {
        // Smoothly move existing marker
        existing.setLngLat([vehicle.currentPosition.longitude, vehicle.currentPosition.latitude]);
        // Re-create element if selection state changed — cheap check
        const el = createVanMarkerElement(vehicle, isSelected, () => onSelectVehicle(vehicle.id));
        existing.getElement().replaceChildren(...el.children);
      } else {
        const el = createVanMarkerElement(vehicle, isSelected, () => onSelectVehicle(vehicle.id));
        const marker = new Marker({ element: el })
          .setLngLat([vehicle.currentPosition.longitude, vehicle.currentPosition.latitude])
          .addTo(map);
        fleetMarkerRefs.current.set(vehicle.id, marker);
      }
    });
  }, [fleetVehicles, selectedVehicle, onSelectVehicle]);

  /* ── 5. Initialize Map ──────────────────────────────────────── */
  useEffect(() => {
    if (typeof window === "undefined" || !containerRef.current || mapRef.current) return;

    let map: MaplibreMap;
    try {
      map = new MaplibreMap({
        container: containerRef.current,
        style: DARK_RASTER_STYLE,
        center: [-112.065, 33.455],
        zoom: 13,
        pitch: 0,
      });

      map.addControl(new NavigationControl({ showCompass: false }), "top-right");

      map.on("load", () => {
        isMapLoaded.current = true;
        map.resize();

        // Register empty sources
        map.addSource("thermal-grid-source", { type: "geojson", data: EMPTY_FC });
        map.addSource("fastest-route-source", { type: "geojson", data: EMPTY_LINE });
        map.addSource("cool-route-source", { type: "geojson", data: EMPTY_LINE });

        // Thermal cells — interpolated color ramp 30°C→49°C
        map.addLayer({
          id: "thermal-cells-fill",
          type: "fill",
          source: "thermal-grid-source",
          paint: {
            "fill-color": [
              "interpolate", ["linear"], ["get", "temperature_c"],
              30, "#06b6d4",
              34, "#10b981",
              38, "#22d3ee",
              41, "#f59e0b",
              44, "#ff6b00",
              47, "#e040fb",
              49, "#ef4444",
            ],
            "fill-opacity": 0.5,
          },
        });

        map.addLayer({
          id: "thermal-cells-border",
          type: "line",
          source: "thermal-grid-source",
          paint: {
            "line-color": "#ef4444",
            "line-width": 0.5,
            "line-opacity": 0.25,
          },
        });

        // Fastest route — crimson beam
        map.addLayer({
          id: "fastest-route-glow",
          type: "line",
          source: "fastest-route-source",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#f43f5e",
            "line-width": 14,
            "line-blur": 6,
            "line-opacity": 0.35,
          },
        });

        map.addLayer({
          id: "fastest-route-line",
          type: "line",
          source: "fastest-route-source",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#f43f5e",
            "line-width": 5,
            "line-opacity": 0.9,
          },
        });

        // Cool route — electric cyan with animated glow
        map.addLayer({
          id: "cool-route-glow",
          type: "line",
          source: "cool-route-source",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#00f0ff",
            "line-width": 16,
            "line-blur": 6,
            "line-opacity": 0.4,
          },
        });

        map.addLayer({
          id: "cool-route-line",
          type: "line",
          source: "cool-route-source",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#00f0ff",
            "line-width": 4,
            "line-opacity": 1.0,
          },
        });

        map.addLayer({
          id: "cool-route-dash",
          type: "line",
          source: "cool-route-source",
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": 2,
            "line-opacity": 0.6,
            "line-dasharray": [2, 4],
          },
        });

        // Push any data that already arrived
        updateMapData();
        renderMarkers();
        renderFleetMarkers();
        fitRouteBounds();
      });

      mapRef.current = map;
    } catch (err) {
      console.error("Map init failed:", err);
    }

    // Responsive resize
    const ro = new ResizeObserver(() => {
      if (mapRef.current) try { mapRef.current.resize(); } catch (_) {}
    });
    if (containerRef.current) ro.observe(containerRef.current);
    const handleResize = () => { if (mapRef.current) try { mapRef.current.resize(); } catch (_) {} };
    window.addEventListener("resize", handleResize);

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", handleResize);
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        isMapLoaded.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Reactive data sync ─────────────────────────────────────── */
  useEffect(() => { updateMapData(); }, [updateMapData]);
  useEffect(() => { fitRouteBounds(); }, [fitRouteBounds]);
  useEffect(() => { if (isMapLoaded.current) renderMarkers(); }, [renderMarkers]);
  useEffect(() => { renderFleetMarkers(); }, [renderFleetMarkers]);

  return (
    <div
      ref={containerRef}
      style={{ width: "100%", height: "100%", position: "absolute", inset: 0 }}
      className="relative h-full w-full overflow-hidden bg-slate-950"
    />
  );
}
