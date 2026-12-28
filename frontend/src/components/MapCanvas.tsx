"use client";

import React, { useEffect, useRef, useCallback, useMemo, useState } from "react";
import {
  Map as MaplibreMap,
  Marker,
  NavigationControl,
  LngLatBounds,
  type IControl,
  type StyleSpecification,
} from "maplibre-gl";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import { H3HexagonLayer } from "@deck.gl/geo-layers";
import { PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import { latLngToCell } from "h3-js";
import type { PickingInfo } from "@deck.gl/core";
import "maplibre-gl/dist/maplibre-gl.css";
import { BatteryCharging, Box, Layers, Route as RouteIcon } from "lucide-react";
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
  heatwaveReplay?: boolean;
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
}

interface RouteSegmentDatum {
  path: [number, number][];
}

interface ChargerStation {
  id: string;
  name: string;
  powerKw: number;
  position: [number, number];
  status: string;
}

interface TooltipState {
  x: number;
  y: number;
  title: string;
  lines: string[];
  accent: string;
}

const CHARGER_STATIONS: ChargerStation[] = [
  { id: "ea-dtphx", name: "Electrify America · Downtown", powerKw: 150, position: [-112.0713, 33.4458], status: "Online" },
  { id: "evgo-phx", name: "EVgo · Sky Harbor Hub", powerKw: 150, position: [-112.0078, 33.4373], status: "Online" },
  { id: "cp-central", name: "ChargePoint · Central Corridor", powerKw: 62.5, position: [-112.0738, 33.4695], status: "Online" },
  { id: "ea-tempe", name: "Electrify America · Tempe Mill", powerKw: 150, position: [-111.9402, 33.4258], status: "Online" },
  { id: "evgo-scottsdale", name: "EVgo · Old Town Scottsdale", powerKw: 100, position: [-111.9261, 33.4942], status: "Online" },
];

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

const H3_RESOLUTION = 8;

/* ── Physical Temperature Color Scale ──────────────────────────── */
// Cool temps (<25°C) stay cool slate/blue; amber/red reserved strictly for >35°C.
function tempToRgba(temp: number): [number, number, number, number] {
  if (temp < 15) return [51, 65, 85, 165]; // Cool slate #334155
  if (temp < 25) {
    const k = (temp - 15) / 10;
    return [
      Math.round(51 + (59 - 51) * k),
      Math.round(65 + (130 - 65) * k),
      Math.round(85 + (200 - 85) * k),
      175,
    ];
  }
  if (temp < 35) {
    const k = (temp - 25) / 10;
    return [
      Math.round(59 + (16 - 59) * k),
      Math.round(130 + (185 - 130) * k),
      Math.round(200 + (129 - 200) * k),
      180,
    ];
  }
  if (temp < 40) {
    const k = (temp - 35) / 5;
    return [
      Math.round(245 + (249 - 245) * k),
      Math.round(158 + (115 - 158) * k),
      Math.round(11 + (22 - 11) * k),
      210,
    ];
  }
  if (temp < 45) {
    const k = (temp - 40) / 5;
    return [
      Math.round(249 + (239 - 249) * k),
      Math.round(115 + (68 - 115) * k),
      Math.round(22 + (68 - 22) * k),
      225,
    ];
  }
  return [220, 38, 38, 240]; // Extreme heat >=45°C
}

function estimateSolarWm2(hour: number, heatwaveReplay: boolean): number {
  if (heatwaveReplay) return 960;
  const rad = ((hour - 13) / 6) * (Math.PI / 2);
  if (Math.abs(rad) >= Math.PI / 2) return 0;
  return Math.round(880 * Math.cos(rad));
}

/* ── Build True Dashed Sub-segments for Shortest Path ──────────── */
function buildDashedSegments(coords: Coordinate[]): RouteSegmentDatum[] {
  if (coords.length < 2) return [];
  const segments: RouteSegmentDatum[] = [];
  const dashLenDeg = 0.00075;
  const gapLenDeg = 0.0005;
  let remaining = dashLenDeg;
  let drawing = true;
  let current: [number, number][] = [[coords[0].longitude, coords[0].latitude]];

  for (let i = 0; i < coords.length - 1; i++) {
    let ax = coords[i].longitude;
    let ay = coords[i].latitude;
    const bx = coords[i + 1].longitude;
    const by = coords[i + 1].latitude;
    let segDist = Math.hypot(bx - ax, by - ay);
    if (segDist < 1e-9) continue;

    while (segDist > 1e-9) {
      if (segDist <= remaining) {
        if (drawing) current.push([bx, by]);
        remaining -= segDist;
        segDist = 0;
      } else {
        const ratio = remaining / segDist;
        const nx = ax + (bx - ax) * ratio;
        const ny = ay + (by - ay) * ratio;
        if (drawing) {
          current.push([nx, ny]);
          if (current.length >= 2) segments.push({ path: current });
          current = [];
        } else {
          current = [[nx, ny]];
        }
        ax = nx;
        ay = ny;
        segDist -= remaining;
        drawing = !drawing;
        remaining = drawing ? dashLenDeg : gapLenDeg;
      }
    }
  }
  if (drawing && current.length >= 2) segments.push({ path: current });
  return segments;
}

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

/* ── Minimal Vehicle Dot Marker (Telemetry only on hover/select) ── */
function createVehicleDotElement(
  vehicle: FleetVehicle,
  isSelected: boolean,
  onClick: () => void,
  onHoverChange: (hovered: boolean, el: HTMLElement) => void,
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.style.cursor = "pointer";
  wrapper.style.display = "flex";
  wrapper.style.alignItems = "center";
  wrapper.style.justifyContent = "center";
  wrapper.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  wrapper.onmouseenter = () => onHoverChange(true, wrapper);
  wrapper.onmouseleave = () => onHoverChange(false, wrapper);

  const size = isSelected ? 14 : 11;
  const dotColor =
    vehicle.status === "charging"
      ? "#F59E0B"
      : vehicle.batteryTemp > 38
      ? "#EF4444"
      : "#10B981";
  const ring = isSelected ? "2.5px solid #F4F4F5" : "2px solid #09090B";

  const dot = document.createElement("div");
  dot.style.width = `${size}px`;
  dot.style.height = `${size}px`;
  dot.style.borderRadius = "9999px";
  dot.style.background = dotColor;
  dot.style.border = ring;
  dot.style.boxShadow = isSelected
    ? "0 0 0 3px rgba(244,244,245,0.22)"
    : "0 1px 4px rgba(0,0,0,0.65)";
  wrapper.appendChild(dot);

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
  heatwaveReplay = false,
  onMarkerDrag,
  onSelectVehicle,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MaplibreMap | null>(null);
  const overlayRef = useRef<MapLibreOverlay | null>(null);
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
  const [hoveredVehicleId, setHoveredVehicleId] = useState<string | null>(null);

  useEffect(() => {
    routeRef.current = routeData;
  }, [routeData]);

  useEffect(() => {
    fleetRef.current = fleetVehicles;
  }, [fleetVehicles]);

  /* ── Aggregate thermal points into H3 Res 8 Hex Bins ────────── */
  const hexBins = useMemo<H3ThermalBin[]>(() => {
    const baseSolar = estimateSolarWm2(timeOfDay, heatwaveReplay);
    const map = new Map<
      string,
      { sumTemp: number; maxTemp: number; sumPersist: number; exceedance: boolean; count: number }
    >();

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
        existing.exceedance = existing.exceedance || cell.temperature_c > 35;
        existing.count += 1;
      } else {
        map.set(hex, {
          sumTemp: cell.temperature_c,
          maxTemp: cell.temperature_c,
          sumPersist: cell.persistence_hours,
          exceedance: cell.temperature_c > 35,
          count: 1,
        });
      }
    }

    const bins: H3ThermalBin[] = [];
    map.forEach((v, hex) => {
      const avgTemp = parseFloat((v.sumTemp / v.count).toFixed(1));
      bins.push({
        hex,
        avgTemp,
        maxTemp: parseFloat(v.maxTemp.toFixed(1)),
        persistenceHours: parseFloat((v.sumPersist / v.count).toFixed(1)),
        exceedance: avgTemp > 35,
        solarLoadWm2: Math.max(0, Math.round(baseSolar + (avgTemp - 25) * 4)),
      });
    });
    return bins;
  }, [thermalCells, timeOfDay, heatwaveReplay]);

  /* ── Build dashed shortest-path + solid emerald optimal path ── */
  const { fastestDashed, coolLine } = useMemo(() => {
    const fastCoords = routeData?.fastest_route.path_coordinates ?? [];
    const coolCoords = routeData?.cool_route.path_coordinates ?? [];
    return {
      fastestDashed: buildDashedSegments(fastCoords),
      coolLine:
        coolCoords.length >= 2
          ? [{ path: coolCoords.map((c): [number, number] => [c.longitude, c.latitude]) }]
          : [],
    };
  }, [routeData]);

  /* ── Sync deck.gl Layers ────────────────────────────────────── */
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
          coverage: 0.86,
          elevationScale: 12,
          getHexagon: (d) => d.hex,
          getFillColor: (d) => tempToRgba(d.avgTemp),
          getElevation: (d) => Math.max(1.5, (d.avgTemp - 10) * 2.8),
          material: { ambient: 0.72, diffuse: 0.52, shininess: 18 },
          onHover: (info: PickingInfo<H3ThermalBin>) => {
            if (info.object) {
              const d = info.object;
              const maxW = (containerRef.current?.clientWidth ?? 900) - 210;
              setTooltip({
                x: Math.min(info.x + 14, maxW),
                y: Math.max(12, info.y - 12),
                title: `Cell ${d.hex.slice(-6).toUpperCase()}`,
                accent: d.avgTemp > 35 ? "#F59E0B" : "#10B981",
                lines: [
                  `Surface: ${d.avgTemp.toFixed(1)}°C (max ${d.maxTemp.toFixed(1)}°C)`,
                  `Solar Load: ${d.solarLoadWm2} W/m²`,
                  `Persistence: ${d.persistenceHours.toFixed(1)}h`,
                ],
              });
            } else {
              setTooltip(null);
            }
          },
        }),
      );
    }

    if (showRoutes && fastestDashed.length > 0) {
      layers.push(
        new PathLayer<RouteSegmentDatum>({
          id: "shortest-route-dashed",
          data: fastestDashed,
          getPath: (d) => d.path,
          getColor: [148, 163, 184, 225],
          getWidth: 3.5,
          widthUnits: "pixels",
          widthMinPixels: 3,
          capRounded: true,
          pickable: true,
        }),
      );
    }

    if (showRoutes && coolLine.length > 0) {
      layers.push(
        new PathLayer<RouteSegmentDatum>({
          id: "optimal-route-emerald",
          data: coolLine,
          getPath: (d) => d.path,
          getColor: [16, 185, 129, 255],
          getWidth: 5,
          widthUnits: "pixels",
          widthMinPixels: 5,
          jointRounded: true,
          capRounded: true,
          pickable: true,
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
          radiusMinPixels: 5,
          radiusMaxPixels: 9,
          getPosition: (d) => d.position,
          getRadius: 75,
          getFillColor: [244, 244, 245, 225],
          getLineColor: [9, 9, 11, 255],
          lineWidthMinPixels: 2,
          onHover: (info: PickingInfo<ChargerStation>) => {
            if (info.object) {
              const s = info.object;
              const maxW = (containerRef.current?.clientWidth ?? 900) - 210;
              setTooltip({
                x: Math.min(info.x + 14, maxW),
                y: Math.max(12, info.y - 12),
                title: s.name,
                accent: "#F4F4F5",
                lines: [`Power: ${s.powerKw} kW DCFC`, `Status: ${s.status}`],
              });
            } else {
              setTooltip(null);
            }
          },
        }),
      );
    }

    overlay.setProps({ layers });
  }, [hexBins, fastestDashed, coolLine, showHexes, showRoutes, showChargers]);

  /* ── Fit Bounds ONLY on Initial Load or City Change ─────────── */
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
        duration: 900,
      });
      hasFitInitialRef.current = true;
      lastFitCityRef.current = cityKey;
    } catch (e) {
      console.warn("fitBounds:", e);
    }
  }, [routeData, cityKey, is3D]);

  /* ── Minimal Draggable Origin/Destination Pins ──────────────── */
  const renderODMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map || !isMapLoaded.current) return;

    if (originMarkerRef.current) {
      originMarkerRef.current.setLngLat([origin.longitude, origin.latitude]);
    } else {
      const el = document.createElement("div");
      el.style.width = "14px";
      el.style.height = "14px";
      el.style.borderRadius = "9999px";
      el.style.background = "#10B981";
      el.style.border = "2.5px solid #09090B";
      el.style.boxShadow = "0 0 0 2px rgba(16,185,129,0.35)";
      el.style.cursor = "grab";
      el.title = "Origin (drag to move)";
      const marker = new Marker({ element: el, draggable: true })
        .setLngLat([origin.longitude, origin.latitude])
        .addTo(map);
      marker.on("dragend", () => {
        const ll = marker.getLngLat();
        onMarkerDrag("origin", { latitude: ll.lat, longitude: ll.lng });
      });
      originMarkerRef.current = marker;
    }

    if (destMarkerRef.current) {
      destMarkerRef.current.setLngLat([destination.longitude, destination.latitude]);
    } else {
      const el = document.createElement("div");
      el.style.width = "14px";
      el.style.height = "14px";
      el.style.borderRadius = "4px";
      el.style.background = "#F4F4F5";
      el.style.border = "2.5px solid #09090B";
      el.style.boxShadow = "0 0 0 2px rgba(244,244,245,0.28)";
      el.style.cursor = "grab";
      el.title = "Destination (drag to move)";
      const marker = new Marker({ element: el, draggable: true })
        .setLngLat([destination.longitude, destination.latitude])
        .addTo(map);
      marker.on("dragend", () => {
        const ll = marker.getLngLat();
        onMarkerDrag("destination", { latitude: ll.lat, longitude: ll.lng });
      });
      destMarkerRef.current = marker;
    }
  }, [origin, destination, onMarkerDrag]);

  /* ── Minimal Fleet Dots (zero permanent popup overlays) ─────── */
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
      const el = createVehicleDotElement(
        vehicle,
        isSelected,
        () => onSelectVehicle(vehicle.id),
        (hovered) => setHoveredVehicleId(hovered ? vehicle.id : null),
      );
      const existing = fleetMarkerRefs.current.get(vehicle.id);
      if (existing) {
        existing.getElement().replaceChildren(...el.children);
      } else {
        const marker = new Marker({ element: el })
          .setLngLat([vehicle.currentPosition.longitude, vehicle.currentPosition.latitude])
          .addTo(map);
        fleetMarkerRefs.current.set(vehicle.id, marker);
      }
    });
  }, [fleetVehicles, selectedVehicle, onSelectVehicle]);

  /* ── Animate EV Dots Along Computed Routes (Zero Re-renders) ── */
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

  /* ── Initialize MapLibre GL + deck.gl MapLibreOverlay ───────── */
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

    map.addControl(new NavigationControl({ showCompass: true }), "bottom-right");

    const overlay = new MapLibreOverlay({
      interleaved: false,
      layers: [],
    });
    map.addControl(overlay as unknown as IControl);
    overlayRef.current = overlay;

    map.on("load", () => {
      isMapLoaded.current = true;
      map.resize();
      syncDeckLayers();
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
          // disposed
        }
      }
    });
    ro.observe(containerRef.current);

    const handleResize = () => {
      if (mapRef.current) {
        try {
          mapRef.current.resize();
        } catch {
          // disposed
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

  useEffect(() => {
    syncDeckLayers();
  }, [syncDeckLayers]);

  useEffect(() => {
    maybeFitBounds();
  }, [maybeFitBounds]);

  useEffect(() => {
    renderODMarkers();
  }, [renderODMarkers]);

  useEffect(() => {
    renderFleetMarkers();
  }, [renderFleetMarkers]);

  const toggleCameraMode = () => {
    const map = mapRef.current;
    const next3D = !is3D;
    setIs3D(next3D);
    if (map) {
      map.easeTo({
        pitch: next3D ? 50 : 0,
        bearing: next3D ? -17 : 0,
        duration: 650,
      });
    }
  };

  const activeVehicle = fleetVehicles.find(
    (v) => v.id === (hoveredVehicleId ?? selectedVehicle),
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#09090B]">
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%", position: "absolute", inset: 0 }}
      />

      {/* ── Compact Vertical Map Toolbar (Top Right) ───────────── */}
      <div className="pointer-events-auto absolute right-3 top-3 z-10 flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#111114]/95 shadow-lg backdrop-blur-sm">
        <button
          type="button"
          onClick={toggleCameraMode}
          title={is3D ? "Switch to 2D" : "Switch to 3D"}
          className={`flex h-9 w-9 cursor-pointer items-center justify-center border-b border-white/[0.08] transition-colors ${
            is3D ? "bg-emerald-500/15 text-emerald-400" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
          }`}
        >
          <Box className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowHexes((v) => !v)}
          title="Toggle Thermal Hexes"
          className={`flex h-9 w-9 cursor-pointer items-center justify-center border-b border-white/[0.08] transition-colors ${
            showHexes ? "bg-white/[0.07] text-[#F4F4F5]" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
          }`}
        >
          <Layers className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowRoutes((v) => !v)}
          title="Toggle Routes"
          className={`flex h-9 w-9 cursor-pointer items-center justify-center border-b border-white/[0.08] transition-colors ${
            showRoutes ? "bg-white/[0.07] text-emerald-400" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
          }`}
        >
          <RouteIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setShowChargers((v) => !v)}
          title="Toggle Chargers"
          className={`flex h-9 w-9 cursor-pointer items-center justify-center transition-colors ${
            showChargers ? "bg-white/[0.07] text-[#F4F4F5]" : "text-[#A1A1AA] hover:text-[#F4F4F5]"
          }`}
        >
          <BatteryCharging className="h-4 w-4" />
        </button>
      </div>

      {/* ── Active Vehicle Telemetry Card (Only on Hover/Select) ── */}
      {activeVehicle && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 w-52 rounded-lg border border-white/[0.08] bg-[#111114]/95 px-3 py-2.5 shadow-lg backdrop-blur-sm">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[12px] font-semibold text-[#F4F4F5]">
              {activeVehicle.label}
            </span>
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#A1A1AA]">
              {activeVehicle.status}
            </span>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 font-mono text-[11px]">
            <div>
              <div className="text-[9px] uppercase text-[#A1A1AA]">Temp</div>
              <div
                className={
                  activeVehicle.batteryTemp > 38 ? "text-amber-400" : "text-[#F4F4F5]"
                }
              >
                {activeVehicle.batteryTemp.toFixed(1)}°
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase text-[#A1A1AA]">SoC</div>
              <div className="text-emerald-400">{activeVehicle.batterySoc.toFixed(0)}%</div>
            </div>
            <div>
              <div className="text-[9px] uppercase text-[#A1A1AA]">HVAC</div>
              <div className="text-[#F4F4F5]">{activeVehicle.hvacPowerKw.toFixed(1)}kW</div>
            </div>
          </div>
        </div>
      )}

      {/* ── Clean Bottom-Left Temperature & Route Legend ───────── */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 w-60 rounded-lg border border-white/[0.08] bg-[#111114]/95 px-3 py-2.5 shadow-lg backdrop-blur-sm">
        <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#A1A1AA]">
          <span>Surface Temp Scale</span>
          <span className="font-mono">H3 R{H3_RESOLUTION}</span>
        </div>
        <div
          className="h-2 w-full rounded-sm"
          style={{
            background:
              "linear-gradient(90deg, #334155 0%, #3b82c8 25%, #10b981 52%, #f59e0b 72%, #ef4444 100%)",
          }}
        />
        <div className="mt-1 flex justify-between font-mono text-[10px] text-[#A1A1AA]">
          <span>10°C</span>
          <span>25°C</span>
          <span className="text-amber-400">35°C</span>
          <span className="text-red-400">45°C+</span>
        </div>
        <div className="mt-2 flex items-center gap-3 border-t border-white/[0.08] pt-2 text-[10px] text-[#A1A1AA]">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-[2px] w-4 border-t-2 border-dashed border-[#94A3B8]" />
            Shortest
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4 rounded-full bg-[#10B981]" />
            Optimal
          </span>
        </div>
      </div>

      {/* ── Hover Tooltip ──────────────────────────────────────── */}
      {tooltip && (
        <div
          className="pointer-events-none absolute z-30 min-w-[180px] rounded-md border border-white/[0.12] bg-[#111114]/95 px-3 py-2 text-[11px] shadow-xl backdrop-blur-sm"
          style={{ left: tooltip.x, top: tooltip.y }}
        >
          <div className="font-semibold" style={{ color: tooltip.accent }}>
            {tooltip.title}
          </div>
          {tooltip.lines.map((line, i) => (
            <div key={i} className="font-mono text-[10px] text-[#F4F4F5]/90">
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
