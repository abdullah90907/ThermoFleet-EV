"use client";

import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import { Terminal } from "lucide-react";
import Navbar from "@/components/Navbar";
import TelemetryPanel from "@/components/TelemetryPanel";
import AgentChat from "@/components/AgentChat";
import {
  fetchHealth,
  fetchThermalGrid,
  fetchThermalForecast,
  calculateRoute,
} from "@/lib/api";
import type {
  Coordinate,
  DataSource,
  ThermalCell,
  ThermalForecastResponse,
  RouteComparisonResponse,
  FleetVehicle,
} from "@/types";

const MapCanvas = dynamic(() => import("@/components/MapCanvas"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#09090B] text-[#A1A1AA]">
      <div className="flex items-center gap-2 text-[12px]">
        <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
        <span>Loading map workspace…</span>
      </div>
    </div>
  ),
});

const emptySubscribe = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

/* ── Constants ─────────────────────────────────────────────────── */
const DEFAULT_CITY = "Phoenix, AZ";
const DEFAULT_PHOENIX_BBOX = [33.44, -112.085, 33.475, -112.045];
const DEFAULT_ORIGIN: Coordinate = { latitude: 33.4484, longitude: -112.074 };
const DEFAULT_DESTINATION: Coordinate = { latitude: 33.4684, longitude: -112.054 };
const HEATWAVE_TARGET_AMBIENT_C = 44.0;

function solarOffsetForHour(hour: number): number {
  const peak = Math.cos(((13 - 14) * 15 * Math.PI) / 180);
  const curr = Math.cos(((hour - 14) * 15 * Math.PI) / 180);
  return 5.5 * (curr - peak);
}

function applyThermalMode(
  baseCells: ThermalCell[],
  hour: number,
  heatwaveReplay: boolean,
): { cells: ThermalCell[]; replayOffset: number } {
  if (baseCells.length === 0) return { cells: [], replayOffset: 0 };

  const hourOffset = solarOffsetForHour(hour);
  let replayOffset = 0;

  if (heatwaveReplay) {
    const avgBase =
      baseCells.reduce((sum, c) => sum + c.temperature_c, 0) / baseCells.length;
    replayOffset = Math.max(0, HEATWAVE_TARGET_AMBIENT_C - avgBase);
  }

  const cells = baseCells.map((c) => {
    const temp = parseFloat((c.temperature_c + hourOffset + replayOffset).toFixed(1));
    return {
      ...c,
      temperature_c: temp,
      exceedance_flag: temp >= 40.0,
    };
  });
  return { cells, replayOffset };
}

/* ── Fleet Baseline ───────────────────────────────────────────── */
const INITIAL_FLEET: FleetVehicle[] = [
  {
    id: "van-401",
    label: "EV-401",
    batteryTemp: 34.2,
    batterySoc: 84,
    hvacPowerKw: 2.6,
    speed: 32,
    currentPosition: { latitude: 33.451, longitude: -112.072 },
    routeCoordinates: [],
    routeProgress: 0,
    deliveryStops: [
      { id: 1, label: "Depot A", coordinate: { latitude: 33.449, longitude: -112.073 }, completed: true },
      { id: 2, label: "MLK Blvd", coordinate: { latitude: 33.452, longitude: -112.068 }, completed: true },
      { id: 3, label: "Central Ave", coordinate: { latitude: 33.456, longitude: -112.063 }, completed: false },
      { id: 4, label: "Camelback", coordinate: { latitude: 33.462, longitude: -112.058 }, completed: false },
    ],
    status: "en-route",
    color: "#10B981",
  },
  {
    id: "van-402",
    label: "EV-402",
    batteryTemp: 39.4,
    batterySoc: 62,
    hvacPowerKw: 4.1,
    speed: 28,
    currentPosition: { latitude: 33.458, longitude: -112.06 },
    routeCoordinates: [],
    routeProgress: 0.4,
    deliveryStops: [
      { id: 1, label: "Tempe Hub", coordinate: { latitude: 33.455, longitude: -112.065 }, completed: true },
      { id: 2, label: "Mill Ave", coordinate: { latitude: 33.459, longitude: -112.058 }, completed: false },
      { id: 3, label: "Scottsdale", coordinate: { latitude: 33.465, longitude: -112.05 }, completed: false },
    ],
    status: "en-route",
    color: "#94A3B8",
  },
  {
    id: "van-403",
    label: "EV-403",
    batteryTemp: 31.8,
    batterySoc: 91,
    hvacPowerKw: 1.8,
    speed: 0,
    currentPosition: { latitude: 33.445, longitude: -112.078 },
    routeCoordinates: [],
    routeProgress: 0,
    deliveryStops: [
      { id: 1, label: "Depot C", coordinate: { latitude: 33.445, longitude: -112.078 }, completed: false },
      { id: 2, label: "Glendale", coordinate: { latitude: 33.448, longitude: -112.075 }, completed: false },
    ],
    status: "charging",
    color: "#F59E0B",
  },
];

export default function Home() {
  const isClient = useIsClient();

  const [apiOnline, setApiOnline] = useState(false);
  const [dataSource, setDataSource] = useState<DataSource>("OFFLINE");
  const [cityKey, setCityKey] = useState<string>(DEFAULT_CITY);
  const [baseThermalCells, setBaseThermalCells] = useState<ThermalCell[]>([]);
  const [rawRouteData, setRawRouteData] = useState<RouteComparisonResponse | null>(null);
  const [forecast, setForecast] = useState<ThermalForecastResponse | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [origin, setOrigin] = useState<Coordinate>(DEFAULT_ORIGIN);
  const [destination, setDestination] = useState<Coordinate>(DEFAULT_DESTINATION);
  const [loading, setLoading] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [heatwaveReplay, setHeatwaveReplay] = useState(false);

  const hasInitialized = useRef(false);
  const timeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [fleetVehicles] = useState<FleetVehicle[]>(INITIAL_FLEET);
  const [selectedVehicle, setSelectedVehicle] = useState<string | null>(null);
  const [timeOfDay, setTimeOfDay] = useState<number>(13.0);

  const { cells: thermalCells, replayOffset } = useMemo(
    () => applyThermalMode(baseThermalCells, timeOfDay, heatwaveReplay),
    [baseThermalCells, timeOfDay, heatwaveReplay],
  );

  // Reflect Heatwave Replay offset cleanly onto route telemetry when replay is active
  const routeData = useMemo<RouteComparisonResponse | null>(() => {
    if (!rawRouteData) return null;
    if (!heatwaveReplay || replayOffset <= 0) return rawRouteData;

    const shiftRoute = (r: RouteComparisonResponse["fastest_route"]) => {
      const avg = parseFloat((r.average_temperature_c + replayOffset).toFixed(1));
      const max = parseFloat((r.max_temperature_c + replayOffset).toFixed(1));
      const excessHrs =
        avg > 35 ? (r.total_time_seconds / 3600) * Math.min(6, 1.5 + 0.35 * (avg - 35)) : 0;
      const exposure = avg > 35 ? parseFloat(((r.total_time_seconds * (avg - 35)) / 60).toFixed(2)) : 0;
      return {
        ...r,
        average_temperature_c: avg,
        max_temperature_c: max,
        battery_cooling_energy_kwh: parseFloat(excessHrs.toFixed(3)),
        thermal_exposure_score: exposure,
      };
    };

    const fast = shiftRoute(rawRouteData.fastest_route);
    const cool = shiftRoute(rawRouteData.cool_route);
    const energySaved = parseFloat(
      Math.max(0, fast.battery_cooling_energy_kwh - cool.battery_cooling_energy_kwh).toFixed(3),
    );
    const degPct =
      fast.thermal_exposure_score > 0
        ? parseFloat(
            Math.max(
              0,
              Math.min(
                100,
                ((fast.thermal_exposure_score - cool.thermal_exposure_score) /
                  fast.thermal_exposure_score) *
                  100,
              ),
            ).toFixed(1),
          )
        : 0;

    return {
      ...rawRouteData,
      fastest_route: fast,
      cool_route: cool,
      energy_saved_kwh: energySaved,
      degradation_reduction_percent: degPct,
    };
  }, [rawRouteData, heatwaveReplay, replayOffset]);

  /* ── Health Poll ─────────────────────────────────────────────── */
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const health = await fetchHealth();
        if (!active) return;
        setApiOnline(true);
        if (health.data_source) setDataSource(health.data_source);
      } catch {
        if (!active) return;
        setApiOnline(false);
        setDataSource("OFFLINE");
      }
    };
    check();
    const id = setInterval(check, 15000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (timeDebounceRef.current) clearTimeout(timeDebounceRef.current);
    };
  }, []);

  /* ── Route Calculation ───────────────────────────────────────── */
  const executeRouteCalculation = useCallback(
    async (
      startCoord: Coordinate,
      endCoord: Coordinate,
      hour?: number,
      replay = false,
      baseCellsForThreshold?: ThermalCell[],
    ) => {
      setLoading(true);
      try {
        // In Heatwave Replay, lower backend threshold to base median so routing actively avoids urban core heat
        let threshold = 35.0;
        if (replay && baseCellsForThreshold && baseCellsForThreshold.length > 0) {
          const avg =
            baseCellsForThreshold.reduce((s, c) => s + c.temperature_c, 0) /
            baseCellsForThreshold.length;
          threshold = Math.max(0, parseFloat((avg - 1.5).toFixed(1)));
        }
        const result = await calculateRoute(startCoord, endCoord, 75.0, threshold, hour);
        if (result && result.fastest_route && result.cool_route) {
          setRawRouteData(result);
          if (result.data_source) setDataSource(result.data_source);
        }
      } catch (err) {
        console.warn("Route calculation failed:", err);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  /* ── Thermal Grid + Forecast Fetch ───────────────────────────── */
  const executeThermalGridFetch = useCallback(
    async (bbox: number[], city: string) => {
      try {
        const grid = await fetchThermalGrid(bbox, city);
        if (grid && grid.cells && grid.cells.length > 0) {
          setBaseThermalCells(grid.cells);
          if (grid.data_source) setDataSource(grid.data_source);
          return grid.cells;
        }
      } catch (err) {
        console.warn("Thermal grid fetch error:", err);
      }
      return [];
    },
    [],
  );

  const executeForecastFetch = useCallback(async (city: string) => {
    setForecastLoading(true);
    try {
      const data = await fetchThermalForecast(city);
      setForecast(data);
    } catch (err) {
      console.warn("Thermal forecast fetch error:", err);
    } finally {
      setForecastLoading(false);
    }
  }, []);

  /* ── Initial Load ────────────────────────────────────────────── */
  useEffect(() => {
    if (!isClient || hasInitialized.current) return;
    hasInitialized.current = true;
    executeThermalGridFetch(DEFAULT_PHOENIX_BBOX, DEFAULT_CITY);
    executeForecastFetch(DEFAULT_CITY);
    executeRouteCalculation(DEFAULT_ORIGIN, DEFAULT_DESTINATION, 13, false);
  }, [isClient, executeThermalGridFetch, executeForecastFetch, executeRouteCalculation]);

  const handleMarkerDrag = useCallback(
    (type: "origin" | "destination", coord: Coordinate) => {
      if (type === "origin") {
        setOrigin(coord);
        executeRouteCalculation(coord, destination, Math.round(timeOfDay), heatwaveReplay, baseThermalCells);
      } else {
        setDestination(coord);
        executeRouteCalculation(origin, coord, Math.round(timeOfDay), heatwaveReplay, baseThermalCells);
      }
    },
    [origin, destination, timeOfDay, heatwaveReplay, baseThermalCells, executeRouteCalculation],
  );

  const handleSelectCity = useCallback(
    async (lat: number, lng: number, label: string) => {
      const newOrigin = { latitude: lat, longitude: lng };
      const newDest = { latitude: lat + 0.02, longitude: lng + 0.02 };
      const newBbox = [lat - 0.025, lng - 0.025, lat + 0.025, lng + 0.025];
      setCityKey(label);
      setOrigin(newOrigin);
      setDestination(newDest);
      executeForecastFetch(label);
      const cells = await executeThermalGridFetch(newBbox, label);
      executeRouteCalculation(newOrigin, newDest, Math.round(timeOfDay), heatwaveReplay, cells);
    },
    [executeThermalGridFetch, executeForecastFetch, executeRouteCalculation, timeOfDay, heatwaveReplay],
  );

  const handleToggleHeatwave = useCallback(
    (enabled: boolean) => {
      setHeatwaveReplay(enabled);
      const targetHour = enabled ? 14 : Math.round(timeOfDay);
      if (enabled) setTimeOfDay(14);
      executeRouteCalculation(origin, destination, targetHour, enabled, baseThermalCells);
    },
    [origin, destination, timeOfDay, baseThermalCells, executeRouteCalculation],
  );

  const handleTimeChange = useCallback(
    (hour: number) => {
      setTimeOfDay(hour);
      if (timeDebounceRef.current) clearTimeout(timeDebounceRef.current);
      timeDebounceRef.current = setTimeout(() => {
        executeRouteCalculation(origin, destination, Math.round(hour), heatwaveReplay, baseThermalCells);
      }, 350);
    },
    [origin, destination, heatwaveReplay, baseThermalCells, executeRouteCalculation],
  );

  const handleSelectVehicle = useCallback((id: string) => {
    setSelectedVehicle((prev) => (prev === id ? null : id));
  }, []);

  if (!isClient) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#09090B] text-[#A1A1AA]">
        <div className="flex items-center gap-2 text-[12px]">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          <span>Loading ThermoFleet EV…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#09090B] text-[#F4F4F5]">
      <Navbar
        apiOnline={apiOnline}
        dataSource={dataSource}
        heatwaveReplay={heatwaveReplay}
        onToggleHeatwave={handleToggleHeatwave}
        onSelectCity={handleSelectCity}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Docked Left Sidebar */}
        <TelemetryPanel
          routeData={routeData}
          loading={loading}
          fleetVehicles={fleetVehicles}
          selectedVehicle={selectedVehicle}
          onSelectVehicle={handleSelectVehicle}
          thermalCells={thermalCells}
          timeOfDay={timeOfDay}
          onTimeChange={handleTimeChange}
          forecast={forecast}
          forecastLoading={forecastLoading}
          heatwaveReplay={heatwaveReplay}
        />

        {/* Full-Height Map Workspace */}
        <main className="relative min-w-0 flex-1 overflow-hidden">
          <MapCanvas
            thermalCells={thermalCells}
            routeData={routeData}
            origin={origin}
            destination={destination}
            fleetVehicles={fleetVehicles}
            selectedVehicle={selectedVehicle}
            cityKey={cityKey}
            timeOfDay={timeOfDay}
            heatwaveReplay={heatwaveReplay}
            onMarkerDrag={handleMarkerDrag}
            onSelectVehicle={handleSelectVehicle}
          />

          {/* Dispatch Agent Toggle */}
          <button
            type="button"
            onClick={() => setChatOpen((v) => !v)}
            className="pointer-events-auto absolute bottom-3 right-12 z-20 flex cursor-pointer items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#111114]/95 px-3 py-2 text-[12px] font-medium text-[#F4F4F5] shadow-lg backdrop-blur-sm transition-colors hover:border-emerald-500/40"
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            <span>{chatOpen ? "Close Agent" : "Dispatch Agent"}</span>
          </button>

          {chatOpen && (
            <div className="pointer-events-auto absolute bottom-14 right-3 z-20 w-[400px]">
              <AgentChat origin={origin} destination={destination} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
