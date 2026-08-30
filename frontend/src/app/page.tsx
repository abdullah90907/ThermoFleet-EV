"use client";

import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import dynamic from "next/dynamic";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import TelemetryPanel from "@/components/TelemetryPanel";
import RouteDetails from "@/components/RouteDetails";
import AgentChat from "@/components/AgentChat";
import {
  fetchHealth,
  fetchThermalGrid,
  calculateRoute,
} from "@/lib/api";
import type {
  Coordinate,
  ThermalCell,
  RouteComparisonResponse,
  FleetVehicle,
  DeliveryStop,
} from "@/types";

const MapCanvas = dynamic(() => import("@/components/MapCanvas"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-slate-950 text-cyan-400">
      <div className="flex items-center gap-2">
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-cyan-400 border-t-transparent" />
        <span>Initializing 20m Thermal Engine...</span>
      </div>
    </div>
  ),
});

/* ── Constants ─────────────────────────────────────────────────── */
const DEFAULT_PHOENIX_BBOX = [33.440, -112.085, 33.475, -112.045];
const DEFAULT_ORIGIN: Coordinate = { latitude: 33.4484, longitude: -112.0740 };
const DEFAULT_DESTINATION: Coordinate = { latitude: 33.4684, longitude: -112.0540 };

/* ── Solar Diurnal Curve ──────────────────────────────────────── */
function solarFactor(hour: number): number {
  // Realistic parabolic solar intensity: peak at 14:00, trough at 08:00/18:00
  // Returns multiplier 0.6 → 1.0 → 0.7
  const peakHour = 14;
  const x = (hour - peakHour) / 6; // normalise to -1..+0.67
  return Math.max(0.55, 1.0 - 0.45 * x * x);
}

function applyDiurnalShift(baseCells: ThermalCell[], hour: number): ThermalCell[] {
  const factor = solarFactor(hour);
  const baseline = solarFactor(13); // data was captured near noon
  const ratio = factor / baseline;
  return baseCells.map((c) => ({
    ...c,
    temperature_c: parseFloat((c.temperature_c * ratio).toFixed(1)),
  }));
}

/* ── Fleet Simulation ─────────────────────────────────────────── */
const INITIAL_FLEET: FleetVehicle[] = [
  {
    id: "van-401",
    label: "EV-401",
    batteryTemp: 36.2,
    batterySoc: 84,
    hvacPowerKw: 2.8,
    speed: 32,
    currentPosition: { latitude: 33.4510, longitude: -112.0720 },
    routeCoordinates: [],
    routeProgress: 0,
    deliveryStops: [
      { id: 1, label: "Depot A", coordinate: { latitude: 33.449, longitude: -112.073 }, completed: true },
      { id: 2, label: "MLK Blvd", coordinate: { latitude: 33.452, longitude: -112.068 }, completed: true },
      { id: 3, label: "Central Ave", coordinate: { latitude: 33.456, longitude: -112.063 }, completed: false },
      { id: 4, label: "Camelback", coordinate: { latitude: 33.462, longitude: -112.058 }, completed: false },
    ],
    status: "en-route",
    color: "#06b6d4",
  },
  {
    id: "van-402",
    label: "EV-402",
    batteryTemp: 41.7,
    batterySoc: 62,
    hvacPowerKw: 4.1,
    speed: 28,
    currentPosition: { latitude: 33.4580, longitude: -112.0600 },
    routeCoordinates: [],
    routeProgress: 0.4,
    deliveryStops: [
      { id: 1, label: "Tempe Hub", coordinate: { latitude: 33.455, longitude: -112.065 }, completed: true },
      { id: 2, label: "Mill Ave", coordinate: { latitude: 33.459, longitude: -112.058 }, completed: false },
      { id: 3, label: "Scottsdale", coordinate: { latitude: 33.465, longitude: -112.050 }, completed: false },
    ],
    status: "en-route",
    color: "#f43f5e",
  },
  {
    id: "van-403",
    label: "EV-403",
    batteryTemp: 33.5,
    batterySoc: 91,
    hvacPowerKw: 1.9,
    speed: 0,
    currentPosition: { latitude: 33.4450, longitude: -112.0780 },
    routeCoordinates: [],
    routeProgress: 0,
    deliveryStops: [
      { id: 1, label: "Depot C", coordinate: { latitude: 33.445, longitude: -112.078 }, completed: false },
      { id: 2, label: "Glendale", coordinate: { latitude: 33.448, longitude: -112.075 }, completed: false },
      { id: 3, label: "Peoria", coordinate: { latitude: 33.450, longitude: -112.072 }, completed: false },
      { id: 4, label: "Litchfield", coordinate: { latitude: 33.453, longitude: -112.070 }, completed: false },
      { id: 5, label: "Avondale", coordinate: { latitude: 33.455, longitude: -112.068 }, completed: false },
    ],
    status: "charging",
    color: "#f59e0b",
  },
];

/* ── Component ─────────────────────────────────────────────────── */
export default function Home() {
  /* ── Core State ──────────────────────────────────────────────── */
  const [mounted, setMounted] = useState(false);
  const [apiOnline, setApiOnline] = useState(false);
  const [baseThermalCells, setBaseThermalCells] = useState<ThermalCell[]>([]);
  const [routeData, setRouteData] = useState<RouteComparisonResponse | null>(null);
  const [origin, setOrigin] = useState<Coordinate>(DEFAULT_ORIGIN);
  const [destination, setDestination] = useState<Coordinate>(DEFAULT_DESTINATION);
  const [loading, setLoading] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [routeDrawerOpen, setRouteDrawerOpen] = useState(false);
  const hasInitialized = useRef(false);

  /* ── Fleet & Time State ──────────────────────────────────────── */
  const [fleetVehicles, setFleetVehicles] = useState<FleetVehicle[]>(INITIAL_FLEET);
  const [selectedVehicle, setSelectedVehicle] = useState<string | null>("van-401");
  const [timeOfDay, setTimeOfDay] = useState<number>(13.0); // 1 PM default

  /* ── Derived: apply diurnal shift to thermal cells ──────────── */
  const thermalCells = useMemo(
    () => applyDiurnalShift(baseThermalCells, timeOfDay),
    [baseThermalCells, timeOfDay],
  );

  useEffect(() => { setMounted(true); }, []);

  /* ── Health check poll ───────────────────────────────────────── */
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        await fetchHealth();
        if (active) setApiOnline(true);
      } catch {
        if (active) setApiOnline(false);
      }
    };
    check();
    const id = setInterval(check, 10000);
    return () => { active = false; clearInterval(id); };
  }, []);

  /* ── Route Calculation ───────────────────────────────────────── */
  const executeRouteCalculation = useCallback(
    async (startCoord: Coordinate, endCoord: Coordinate) => {
      setLoading(true);
      try {
        const result = await calculateRoute(startCoord, endCoord, 75.0, 35.0);
        if (result && result.fastest_route && result.cool_route) {
          setRouteData(result);
        }
      } catch (err) {
        console.warn("Route calculation failed:", err);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  /* ── Thermal Grid Fetch ──────────────────────────────────────── */
  const executeThermalGridFetch = useCallback(async (bbox: number[]) => {
    try {
      const grid = await fetchThermalGrid(bbox);
      if (grid && grid.cells && grid.cells.length > 0) {
        setBaseThermalCells(grid.cells);
      }
    } catch (err) {
      console.warn("Thermal grid fetch error:", err);
    }
  }, []);

  /* ── Auto-trigger on mount ──────────────────────────────────── */
  useEffect(() => {
    if (!mounted || hasInitialized.current) return;
    hasInitialized.current = true;
    executeThermalGridFetch(DEFAULT_PHOENIX_BBOX);
    executeRouteCalculation(DEFAULT_ORIGIN, DEFAULT_DESTINATION);
  }, [mounted, executeThermalGridFetch, executeRouteCalculation]);

  /* ── Fleet animation loop (60fps) ───────────────────────────── */
  useEffect(() => {
    if (!mounted) return;
    let raf: number;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTime) / 1000; // delta seconds
      lastTime = now;

      setFleetVehicles((prev) =>
        prev.map((v) => {
          if (v.status !== "en-route") return v;

          // Simulate movement: small positional drift
          const driftLng = (Math.sin(now / 2000 + v.id.charCodeAt(4)) * 0.00002 * dt * 60);
          const driftLat = (Math.cos(now / 3000 + v.id.charCodeAt(4)) * 0.000015 * dt * 60);

          // Battery temp fluctuation based on solar curve
          const tempDrift = Math.sin(now / 5000 + v.id.charCodeAt(4) * 0.5) * 0.02;
          const solarBoost = solarFactor(timeOfDay) * 0.3;

          return {
            ...v,
            currentPosition: {
              latitude: v.currentPosition.latitude + driftLat,
              longitude: v.currentPosition.longitude + driftLng,
            },
            batteryTemp: parseFloat(
              Math.max(28, Math.min(48, v.batteryTemp + tempDrift + solarBoost * dt)).toFixed(1)
            ),
            hvacPowerKw: parseFloat(
              Math.max(0.5, v.hvacPowerKw + Math.sin(now / 4000) * 0.01).toFixed(1)
            ),
            batterySoc: parseFloat(
              Math.max(10, v.batterySoc - dt * 0.005).toFixed(1)
            ),
          };
        })
      );

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mounted, timeOfDay]);

  /* ── Marker Drag ─────────────────────────────────────────────── */
  const handleMarkerDrag = useCallback(
    (type: "origin" | "destination", coord: Coordinate) => {
      if (type === "origin") {
        setOrigin(coord);
        executeRouteCalculation(coord, destination);
      } else {
        setDestination(coord);
        executeRouteCalculation(origin, coord);
      }
    },
    [origin, destination, executeRouteCalculation],
  );

  /* ── City Selector ───────────────────────────────────────────── */
  const handleSelectCity = useCallback(
    (lat: number, lng: number) => {
      const newOrigin = { latitude: lat, longitude: lng };
      const newDest = { latitude: lat + 0.020, longitude: lng + 0.020 };
      const newBbox = [lat - 0.025, lng - 0.025, lat + 0.025, lng + 0.025];
      setOrigin(newOrigin);
      setDestination(newDest);
      executeThermalGridFetch(newBbox);
      executeRouteCalculation(newOrigin, newDest);
    },
    [executeThermalGridFetch, executeRouteCalculation],
  );

  /* ── Time change handler (triggers re-route) ────────────────── */
  const handleTimeChange = useCallback(
    (hour: number) => {
      setTimeOfDay(hour);
      // Re-calculate route with thermal shift at new time
      executeRouteCalculation(origin, destination);
    },
    [origin, destination, executeRouteCalculation],
  );

  /* ── Vehicle Selection ───────────────────────────────────────── */
  const handleSelectVehicle = useCallback((id: string) => {
    setSelectedVehicle((prev) => (prev === id ? null : id));
  }, []);

  /* ── Hydration Guard ─────────────────────────────────────────── */
  if (!mounted) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950 text-cyan-400" suppressHydrationWarning>
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-cyan-400 border-t-transparent" />
          <span className="text-sm font-medium">Initializing ThermoFleet Command Center…</span>
          <span className="text-[10px] text-slate-500">Loading 20m thermal mesh · Fleet telemetry · Dispatch agent</span>
        </div>
      </div>
    );
  }

  /* ── Render ──────────────────────────────────────────────────── */
  return (
    <div
      className="relative flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100"
      suppressHydrationWarning
    >
      <Navbar apiOnline={apiOnline} onSelectCity={handleSelectCity} />

      <main className="relative flex-1 overflow-hidden" suppressHydrationWarning>
        {/* Map */}
        <MapCanvas
          thermalCells={thermalCells}
          routeData={routeData}
          origin={origin}
          destination={destination}
          fleetVehicles={fleetVehicles}
          selectedVehicle={selectedVehicle}
          onMarkerDrag={handleMarkerDrag}
          onSelectVehicle={handleSelectVehicle}
        />

        {/* Telemetry HUD */}
        <div className="pointer-events-none absolute left-4 top-4 z-10 w-80 animate-slide-right">
          <div className="pointer-events-auto">
            <TelemetryPanel
              routeData={routeData}
              loading={loading}
              fleetVehicles={fleetVehicles}
              selectedVehicle={selectedVehicle}
              onSelectVehicle={handleSelectVehicle}
              thermalCells={thermalCells}
              timeOfDay={timeOfDay}
              onTimeChange={handleTimeChange}
            />
          </div>
        </div>

        {/* Route Details Toggle */}
        <button
          onClick={() => setRouteDrawerOpen(!routeDrawerOpen)}
          className="glass-sm pointer-events-auto absolute right-4 top-4 z-10 cursor-pointer px-3 py-2 text-xs font-medium text-cyan-400 transition-all hover:border-cyan-500/40 hover:shadow-[0_0_12px_rgba(6,182,212,0.15)]"
        >
          {routeDrawerOpen ? "Close Details" : "Route Details"}
        </button>

        {routeDrawerOpen && routeData && (
          <div className="animate-slide-right pointer-events-auto absolute right-4 top-14 z-10 w-96">
            <RouteDetails routeData={routeData} />
          </div>
        )}

        {/* Agent Chat Toggle */}
        <button
          onClick={() => setChatOpen(!chatOpen)}
          className="glass-sm pointer-events-auto absolute bottom-20 right-4 z-10 cursor-pointer px-4 py-2.5 text-sm font-semibold text-cyan-400 transition-all hover:border-cyan-500/40 hover:shadow-[0_0_15px_rgba(6,182,212,0.2)]"
        >
          {chatOpen ? "✕ Close Terminal" : "⚡ Command Terminal"}
        </button>

        {chatOpen && (
          <div className="animate-slide-up pointer-events-auto absolute bottom-32 right-4 z-10 w-[440px]">
            <AgentChat origin={origin} destination={destination} />
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}
