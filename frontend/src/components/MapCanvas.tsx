"use client";

import React, { useEffect, useRef, useCallback, useMemo, useState } from "react";
import {
  Map as MaplibreMap,
  Marker,
  Popup,
  NavigationControl,
  LngLatBounds,
  type GeoJSONSource,
  type IControl,
  type StyleSpecification,
} from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { ScatterplotLayer } from "@deck.gl/layers";
import { latLngToCell } from "h3-js";
import type { PickingInfo } from "@deck.gl/core";
import "maplibre-gl/dist/maplibre-gl.css";
import { Box, Layers, Route as RouteIcon, BatteryCharging } from "lucide-react";
import type {
  Coordinate,
  ThermalCell,
  RouteComparisonResponse,
  FleetVehicle,
} from "@/types";

/* ── Props ─────────────────────────────────────────────────────── */
interface MapCanvasProps {
  thermalCells: ThermalCell[];
  routeData: RouteComparisonResponse | null;
  origin: Coordinate;
  destination: Coordinate;
  fleetVehicles: FleetVehicle[];
  selectedVehicle: string | null;
  cityKey?: string;
  timeOfDay?: number;
  onMarkerDrag: (type: "origin" | "destination", coord: Coordinate) => void;
  onSelectVehicle: (id: string) => void;
}

interface H3ThermalBin {
  hex: string;
  avgTemp: number;
  maxTemp: number;
  persistenceHours: number;
  exceedance: boolean;
  solarLoadWm2: number;
  sampleCount: number;
}

interface ChargerStation {
  id: string;
  name: string;
  powerKw: number;
  position: [number, number]; // [lng, lat]
  status: string;
}

interface TooltipState {
  x: number;
  y: number;
  title: string;
  lines: string[];
  accent: string;
}

/* ── Static Fallback DCFC Chargers ─────────────────────────────── */
const CHARGER_STATIONS: ChargerStation[] = [
  {
    id: "ea-dtphx",
    name: "Electrify America · Downtown",
    powerKw: 150,
    position: [-112.0713, 33.4458],
    status: "DCFC Online",
  },
  {
    id: "evgo-phx",
    name: "EVgo · Sky Harbor Hub",
    powerKw: 150,
    position: [-112.0078, 33.4373],
    status: "DCFC Online",
  },
  {
    id: "cp-central",
    name: "ChargePoint · Central Corridor",
    powerKw: 62.5,
    position: [-112.0738, 33.4695],
    status: "Nominal",
  },
  {
    id: "ea-tempe",
    name: "Electrify America · Tempe Mill",
    powerKw: 150,
    position: [-111.9402, 33.4258],
    status: "DCFC Online",
  },
  {
    id: "evgo-scottsdale",
    name: "EVgo · Old Town Scottsdale",
    powerKw: 100,
    position: [-111.9261, 33.4942],
    status: "Nominal",
  },
];

/* ── ESRI Dark Gray Canvas Inline Raster Style ─────────────────── */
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

const EMPTY_LINE = {
  type: "Feature" as const,
  geometry: { type: "LineString" as const, coordinates: [] as number[][] },
  properties: {},
};

const H3_RESOLUTION = 8;

/* ── Color ramp helper ─────────────────────────────────────────── */
function tempToRgba(temp: number, minT: number, maxT: number): [number, number, number, number] {
  const span = Math.max(1, maxT - minT);
  const t = Math.max(0, Math.min(1, (temp - minT) / span));
  // Cyan → Emerald → Amber → Orange → Crimson
  if (t < 0.25) {
    const k = t / 0.25;
    return [
      Math.round(6 + (16 - 6) * k),
      Math.round(182 + (185 - 182) * k),
      Math.round(212 + (129 - 212) * k),
      195,
    ];
  }
  if (t < 0.5) {
    const k = (t - 0.25) / 0.25;
    return [
      Math.round(16 + (245 - 16) * k),
      Math.round(185 + (158 - 185) * k),
      Math.round(129 + (11 - 129) * k),
      205,
    ];
  }
  if (t < 0.75) {
    const k = (t - 0.5) / 0.25;
    return [
      Math.round(245 + (255 - 245) * k),
      Math.round(158 + (107 - 158) * k),
      Math.round(11 + (0 - 11) * k),
      220,
    ];
  }
  const k = (t - 0.75) / 0.25;
  return [
    Math.round(255 + (239 - 255) * k),
    Math.round(107 + (68 - 107) * k),
    Math.round(0 + (68 - 0) * k),
    235,
  ];
}

function estimateSolarWm2(hour: number): number {
  const rad = ((hour - 13) / 6) * (Math.PI / 2);
  if (Math.abs(rad) >= Math.PI / 2) return 0;
  return Math.round(920 * Math.cos(rad));
}

/* ── Route Interpolation Helper ────────────────────────────────── */
function interpolateAlongPath(path: Coordinate[], progress: number): Coordinate {
  if (path.length === 0) return { latitude: 33.4484, longitude: -112.074 };
  if (path.length === 1) return path[0];
  const p = ((progress % 1) + 1) % 1;
  const scaled = p * (path.length - 1);
  const idx = Math.min(path.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = path[idx];
  const b = path[idx + 1];
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * frac,
    longitude: a.longitude + (b.longitude - a.longitude) * frac,
  };
}

/* ── Delivery Van SVG Icon ─────────────────────────────────────── */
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
      <div style="
        background:rgba(2,6,15,0.9);
        border:1px solid ${borderColor};
        border-radius:6px;
        padding:2px 6px;
        margin-bottom:4px;
        font-family:'JetBrains Mono',monospace;
        font-size:9px;
        color:${vehicle.batteryTemp > 42 ? "#ef4444" : vehicle.batteryTemp > 38 ? "#f59e0b" : "#10b981"};
        white-space:nowrap;
        box-shadow:0 0 8px ${glowColor};
      ">
        ${vehicle.batteryTemp.toFixed(1)}°C · ${vehicle.batterySoc.toFixed(0)}%
      </div>
      <div style="
        width:30px;height:30px;
        border-radius:8px;
        background:rgba(2,6,15,0.88);
        border:2px solid ${borderColor};
        display:flex;align-items:center;justify-content:center;
        box-shadow:0 0 12px ${glowColor};
        ${isSelected ? "animation: neon-breathe 2s ease-in-out infinite;" : ""}
      ">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${borderColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/>
          <path d="M15 18H9"/>
          <path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/>
          <circle cx="7" cy="18" r="2"/>
          <circle cx="17" cy="18" r="2"/>
        </svg>
      </div>
      <div style="
        margin-top:2px;
        font-family:'JetBrains Mono',monospace;
        font-size:8px;
        color:${borderColor};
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
  cityKey = "Phoenix, AZ",
  timeOfDay = 13.0,
  onMarkerDrag,
  onSelectVehicle,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const overlayRef = useRef<MapboxOverlay | null>(null);
  const isMapLoaded = useRef<boolean>(false);
  const originMarkerRef = useRef<Marker | null>(null);
  const destMarkerRef = useRef<Marker | null>(null);
  const fleetMarkerRefs = useRef<Map<string, Marker>>(new Map());
  const routeRef = useRef<RouteComparisonResponse | null>(routeData);
  const fleetRef = useRef<FleetVehicle[]>(fleetVehicles);
  const lastFitCityRef = useRef<string | null>(null);
  const hasFitInitialRef = useRef<boolean>(false);

  const [is3D, setIs3D] = useState(true);
  const [showHexes, setShowHexes] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showChargers, setShowChargers] = useState(true);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  useEffect(() => {
    routeRef.current = routeData;
  }, [routeData]);

  useEffect(() => {
    fleetRef.current = fleetVehicles;
  }, [fleetVehicles]);

  /* ── Aggregate thermal points into H3 Res 8 Hex Bins ────────── */
  const { hexBins, tempMin, tempMax } = useMemo(() => {
    const baseSolar = estimateSolarWm2(timeOfDay);
    const map = new Map<
      string,
      {
        sumTemp: number;
        maxTemp: number;
        sumPersist: number;
        exceedance: boolean;
        count: number;
      }
    >();

    let minT = Infinity;
    let maxT = -Infinity;

    for (const cell of thermalCells) {
      let hex: string;
      try {
        hex = latLngToCell(cell.latitude, cell.longitude, H3_RESOLUTION);
      } catch {
        continue;
      }
      const existing = map.get(hex);
      if (existing) {
        existing.sumTemp += cell.temperature_c;
        existing.maxTemp = Math.max(existing.maxTemp, cell.temperature_c);
        existing.sumPersist += cell.persistence_hours;
        existing.exceedance = existing.exceedance || cell.exceedance_flag;
        existing.count += 1;
      } else {
        map.set(hex, {
          sumTemp: cell.temperature_c,
          maxTemp: cell.temperature_c,
          sumPersist: cell.persistence_hours,
          exceedance: cell.exceedance_flag,
          count: 1,
        });
      }
    }

    const bins: H3ThermalBin[] = [];
    map.forEach((v, hex) => {
      const avgTemp = parseFloat((v.sumTemp / v.count).toFixed(1));
      minT = Math.min(minT, avgTemp);
      maxT = Math.max(maxT, avgTemp);
      bins.push({
        hex,
        avgTemp,
        maxTemp: parseFloat(v.maxTemp.toFixed(1)),
        persistenceHours: parseFloat((v.sumPersist / v.count).toFixed(1)),
        exceedance: v.exceedance,
        solarLoadWm2: Math.max(0, Math.round(baseSolar + (avgTemp - 25) * 6)),
        sampleCount: v.count,
      });
    });

    if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT - minT < 1) {
      minT = 20;
      maxT = 46;
    }
    return { hexBins: bins, tempMin: minT, tempMax: maxT };
  }, [thermalCells, timeOfDay]);

  /* ── 1. Update deck.gl Overlay Layers ───────────────────────── */
  const syncDeckLayers = useCallback(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;

    const layers = [];

    if (showHexes && hexBins.length > 0) {
      layers.push(
        new H3HexagonLayer<H3ThermalBin>({
          id: "thermal-h3-hex-layer",
          data: hexBins,
          pickable: true,
          filled: true,
          extruded: true,
          coverage: 0.88,
          elevationScale: 12,
          getHexagon: (d) => d.hex,
          getFillColor: (d) => tempToRgba(d.avgTemp, tempMin, tempMax),
          getElevation: (d) =>
            Math.max(2, (d.avgTemp - tempMin) * 4.5 + (d.exceedance ? 14 : 0)),
          material: {
            ambient: 0.65,
            diffuse: 0.6,
            shininess: 32,
          },
          updateTriggers: {
            getFillColor: [tempMin, tempMax],
            getElevation: [tempMin, tempMax],
          },
          onHover: (info: PickingInfo<H3ThermalBin>) => {
            if (info.object) {
              const d = info.object;
              const maxW = (containerRef.current?.clientWidth ?? 900) - 210;
              setTooltip({
                x: Math.min(info.x + 14, maxW),
                y: Math.max(12, info.y - 12),
                title: `H3 Cell · ${d.hex.slice(-6).toUpperCase()}`,
                accent: d.exceedance ? "#ef4444" : "#22d3ee",
                lines: [
                  `Temp: ${d.avgTemp.toFixed(1)}°C (max ${d.maxTemp.toFixed(1)}°C)`,
                  `Solar Load: ~${d.solarLoadWm2} W/m²`,
                  `Persistence: ${d.persistenceHours.toFixed(1)}h · ${d.exceedance ? "EXCEEDANCE" : "Nominal"}`,
                ],
              });
            } else {
              setTooltip(null);
            }
          },
        }),
      );
    }

    if (showChargers) {
      layers.push(
        new ScatterplotLayer<ChargerStation>({
          id: "ev-chargers-layer",
          data: CHARGER_STATIONS,
          pickable: true,
          stroked: true,
          filled: true,
          radiusMinPixels: 6,
          radiusMaxPixels: 14,
          getPosition: (d) => d.position,
          getRadius: (d) => Math.max(45, d.powerKw * 0.7),
          getFillColor: [16, 185, 129, 235],
          getLineColor: [255, 255, 255, 220],
          lineWidthMinPixels: 2,
          onHover: (info: PickingInfo<ChargerStation>) => {
            if (info.object) {
              const s = info.object;
              const maxW = (containerRef.current?.clientWidth ?? 900) - 210;
              setTooltip({
                x: Math.min(info.x + 14, maxW),
                y: Math.max(12, info.y - 12),
                title: s.name,
                accent: "#10b981",
                lines: [`Max Power: ${s.powerKw} kW`, `Status: ${s.status}`],
              });
            } else {
              setTooltip(null);
            }
          },
        }),
      );
    }

    overlay.setProps({ layers });
  }, [hexBins, tempMin, tempMax, showHexes, showChargers]);

  /* ── 2. Update MapLibre Route Sources ───────────────────────── */
  const syncRouteSources = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current || !map.isStyleLoaded()) return;

    const visibility = showRoutes ? "visible" : "none";
    for (const layerId of [
      "fastest-route-glow",
      "fastest-route-line",
      "cool-route-glow",
      "cool-route-line",
      "cool-route-dash",
    ]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", visibility);
      }
    }

    try {
      const fastSrc = map.getSource("fastest-route-source") as GeoJSONSource | undefined;
      if (fastSrc && routeData && routeData.fastest_route.path_coordinates.length > 0) {
        fastSrc.setData({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: routeData.fastest_route.path_coordinates.map((c) => [
              c.longitude,
              c.latitude,
            ]),
          },
          properties: {},
        });
      }
    } catch (e) {
      console.warn("Fastest route update:", e);
    }

    try {
      const coolSrc = map.getSource("cool-route-source") as GeoJSONSource | undefined;
      if (coolSrc && routeData && routeData.cool_route.path_coordinates.length > 0) {
        coolSrc.setData({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: routeData.cool_route.path_coordinates.map((c) => [
              c.longitude,
              c.latitude,
            ]),
          },
          properties: {},
        });
      }
    } catch (e) {
      console.warn("Cool route update:", e);
    }
  }, [routeData, showRoutes]);

  /* ── 3. Fit Bounds ONLY on Initial Load or City Change ──────── */
  const maybeFitBounds = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current || !routeData) return;
    if (hasFitInitialRef.current && lastFitCityRef.current === cityKey) return;

    try {
      const all = [
        ...routeData.fastest_route.path_coordinates,
        ...routeData.cool_route.path_coordinates,
      ];
      if (all.length === 0) return;
      const bounds = new LngLatBounds();
      all.forEach((c) => bounds.extend([c.longitude, c.latitude]));
      map.fitBounds(bounds, {
        padding: 90,
        pitch: is3D ? 50 : 0,
        bearing: is3D ? -17 : 0,
        duration: 1000,
      });
      hasFitInitialRef.current = true;
      lastFitCityRef.current = cityKey;
    } catch (e) {
      console.warn("fitBounds:", e);
    }
  }, [routeData, cityKey, is3D]);

  /* ── 4. Origin/Destination Draggable Markers ────────────────── */
  const renderODMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;

    try {
      if (originMarkerRef.current) {
        originMarkerRef.current.setLngLat([origin.longitude, origin.latitude]);
      } else {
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
      }

      if (destMarkerRef.current) {
        destMarkerRef.current.setLngLat([destination.longitude, destination.latitude]);
      } else {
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
      }
    } catch (e) {
      console.warn("OD Marker render:", e);
    }
  }, [origin, destination, onMarkerDrag]);

  /* ── 5. Fleet Markers (DOM upserted only on prop change) ─────── */
  const renderFleetMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;

    const currentIds = new Set(fleetVehicles.map((v) => v.id));
    fleetMarkerRefs.current.forEach((marker, id) => {
      if (!currentIds.has(id)) {
        marker.remove();
        fleetMarkerRefs.current.delete(id);
      }
    });

    fleetVehicles.forEach((vehicle) => {
      const isSelected = selectedVehicle === vehicle.id;
      const existing = fleetMarkerRefs.current.get(vehicle.id);
      if (existing) {
        const el = createVanMarkerElement(vehicle, isSelected, () =>
          onSelectVehicle(vehicle.id),
        );
        existing.getElement().replaceChildren(...el.children);
      } else {
        const el = createVanMarkerElement(vehicle, isSelected, () =>
          onSelectVehicle(vehicle.id),
        );
        const marker = new Marker({ element: el })
          .setLngLat([
            vehicle.currentPosition.longitude,
            vehicle.currentPosition.latitude,
          ])
          .addTo(map);
        fleetMarkerRefs.current.set(vehicle.id, marker);
      }
    });
  }, [fleetVehicles, selectedVehicle, onSelectVehicle]);

  /* ── 6. Smooth Route Animation (Zero React Re-renders) ──────── */
  useEffect(() => {
    let rafId: number;
    let lastNow = performance.now();
    const progressMap = new Map<string, number>();

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastNow) / 1000);
      lastNow = now;

      const currentRoute = routeRef.current;
      const vehicles = fleetRef.current;

      if (isMapLoaded.current && currentRoute) {
        const coolPath = currentRoute.cool_route.path_coordinates;
        const fastPath = currentRoute.fastest_route.path_coordinates;

        vehicles.forEach((v, idx) => {
          if (v.status !== "en-route") return;
          const path = idx % 2 === 0 ? coolPath : fastPath;
          if (!path || path.length < 2) return;

          const marker = fleetMarkerRefs.current.get(v.id);
          if (!marker) return;

          const speedFactor = 0.045 + idx * 0.01;
          const prev = progressMap.get(v.id) ?? v.routeProgress;
          const next = (prev + dt * speedFactor) % 1;
          progressMap.set(v.id, next);

          const pos = interpolateAlongPath(path, next);
          marker.setLngLat([pos.longitude, pos.latitude]);
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  /* ── 7. Initialize MapLibre GL (3D Camera + MapboxOverlay) ──── */
  useEffect(() => {
    if (typeof window === "undefined" || !containerRef.current || mapRef.current) return;

    const map = new MaplibreMap({
      container: containerRef.current,
      style: DARK_RASTER_STYLE,
      center: [-112.065, 33.455],
      zoom: 13.2,
      pitch: 50,
      bearing: -17,
      canvasContextAttributes: { antialias: true },
    });

    map.addControl(new NavigationControl({ showCompass: true }), "bottom-left");

    const overlay = new MapboxOverlay({
      interleaved: false,
      layers: [],
    });
    map.addControl(overlay as unknown as IControl);
    overlayRef.current = overlay;

    map.on("load", () => {
      isMapLoaded.current = true;
      map.resize();

      map.addSource("fastest-route-source", { type: "geojson", data: EMPTY_LINE });
      map.addSource("cool-route-source", { type: "geojson", data: EMPTY_LINE });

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
          "line-opacity": 0.92,
        },
      });

      // Cool route — electric cyan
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
          "line-opacity": 0.65,
          "line-dasharray": [2, 4],
        },
      });

      syncDeckLayers();
      syncRouteSources();
      renderODMarkers();
      renderFleetMarkers();
      maybeFitBounds();
    });

    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      if (mapRef.current) {
        try {
          mapRef.current.resize();
        } catch {
          // map disposed
        }
      }
    });
    ro.observe(containerRef.current);

    const handleResize = () => {
      if (mapRef.current) {
        try {
          mapRef.current.resize();
        } catch {
          // map disposed
        }
      }
    };
    window.addEventListener("resize", handleResize);
    const fleetMarkers = fleetMarkerRefs.current;

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", handleResize);
      fleetMarkers.forEach((m) => m.remove());
      fleetMarkers.clear();
      originMarkerRef.current?.remove();
      destMarkerRef.current?.remove();
      originMarkerRef.current = null;
      destMarkerRef.current = null;
      overlayRef.current?.finalize();
      overlayRef.current = null;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        isMapLoaded.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Reactive Sync ──────────────────────────────────────────── */
  useEffect(() => {
    syncDeckLayers();
  }, [syncDeckLayers]);

  useEffect(() => {
    syncRouteSources();
  }, [syncRouteSources]);

  useEffect(() => {
    maybeFitBounds();
  }, [maybeFitBounds]);

  useEffect(() => {
    renderODMarkers();
  }, [renderODMarkers]);

  useEffect(() => {
    renderFleetMarkers();
  }, [renderFleetMarkers]);

  /* ── 3D / 2D Camera Toggle ──────────────────────────────────── */
  const toggleCameraMode = () => {
    const map = mapRef.current;
    const next3D = !is3D;
    setIs3D(next3D);
    if (map) {
      map.easeTo({
        pitch: next3D ? 50 : 0,
        bearing: next3D ? -17 : 0,
        duration: 700,
      });
    }
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950">
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%", position: "absolute", inset: 0 }}
      />

      {/* ── Layer Controls & 3D/2D Toggle ──────────────────────── */}
      <div className="glass-sm pointer-events-auto absolute right-4 top-16 z-10 flex flex-col gap-1.5 p-2 text-[10px]">
        <button
          onClick={toggleCameraMode}
          className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 font-semibold transition-all ${
            is3D
              ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
              : "bg-slate-800/60 text-slate-300 border border-slate-700/60"
          }`}
        >
          <Box className="h-3 w-3" />
          <span>{is3D ? "3D View" : "2D View"}</span>
        </button>

        <button
          onClick={() => setShowHexes((v) => !v)}
          className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 transition-all ${
            showHexes
              ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
              : "bg-slate-800/40 text-slate-500 border border-slate-700/40"
          }`}
        >
          <Layers className="h-3 w-3" />
          <span>Thermal Hexes</span>
        </button>

        <button
          onClick={() => setShowRoutes((v) => !v)}
          className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 transition-all ${
            showRoutes
              ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
              : "bg-slate-800/40 text-slate-500 border border-slate-700/40"
          }`}
        >
          <RouteIcon className="h-3 w-3" />
          <span>Routes</span>
        </button>

        <button
          onClick={() => setShowChargers((v) => !v)}
          className={`flex cursor-pointer items-center gap-1.5 rounded px-2 py-1 transition-all ${
            showChargers
              ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
              : "bg-slate-800/40 text-slate-500 border border-slate-700/40"
          }`}
        >
          <BatteryCharging className="h-3 w-3" />
          <span>Chargers</span>
        </button>
      </div>

      {/* ── Compact Temperature Legend ─────────────────────────── */}
      <div className="glass-sm pointer-events-none absolute bottom-12 left-4 z-10 w-52 px-3 py-2">
        <div className="mb-1 flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider text-slate-400">
          <span>H3 Thermal Load</span>
          <span className="mono text-cyan-400">Res {H3_RESOLUTION}</span>
        </div>
        <div
          className="h-2 w-full rounded-full"
          style={{
            background:
              "linear-gradient(90deg, #06b6d4 0%, #10b981 25%, #f59e0b 50%, #ff6b00 75%, #ef4444 100%)",
          }}
        />
        <div className="mono mt-1 flex justify-between text-[9px] text-slate-300">
          <span>{tempMin.toFixed(1)}°C</span>
          <span>{((tempMin + tempMax) / 2).toFixed(1)}°C</span>
          <span>{tempMax.toFixed(1)}°C</span>
        </div>
      </div>

      {/* ── Hover Tooltip ──────────────────────────────────────── */}
      {tooltip && (
        <div
          className="glass-sm pointer-events-none absolute z-30 min-w-[180px] px-3 py-2 text-[10px] shadow-xl"
          style={{
            left: tooltip.x,
            top: tooltip.y,
            borderColor: `${tooltip.accent}66`,
          }}
        >
          <div className="font-bold" style={{ color: tooltip.accent }}>
            {tooltip.title}
          </div>
          {tooltip.lines.map((line, i) => (
            <div key={i} className="mono text-slate-300">
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
