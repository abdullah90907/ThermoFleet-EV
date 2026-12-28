"use client";

import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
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
  const [currentBbox, setCurrentBbox] = useState<number[]>(DEFAULT_PHOENIX_BBOX);
  const [thermalCells, setThermalCells] = useState<ThermalCell[]>([]);
  const [routeData, setRouteData] = useState<RouteComparisonResponse | null>(null);
  const [forecast, setForecast] = useState<ThermalForecastResponse | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [origin, setOrigin] = useState<Coordinate>(DEFAULT_ORIGIN);
  const [destination, setDestination] = useState<Coordinate>(DEFAULT_DESTINATION);
  const [loading, setLoading] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [heatwaveReplay, setHeatwaveReplay] = useState(false);

  const hasInitialized = useRef(false);
  const hasAutoCheckedReplayRef = useRef(false);
  const timeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [fleetVehicles] = useState<FleetVehicle[]>(INITIAL_FLEET);
  const [selectedVehicle, setSelectedVehicle] = useState<string | null>(null);
  const [timeOfDay, setTimeOfDay] = useState<number>(13.0);

  /* ── Health Poll ─────────────────────────────────────────────── */
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const health = await fetchHealth();
        if (!active) return;
        setApiOnline(true);
        if (health.data_source && !heatwaveReplay) {
          setDataSource(health.data_source);
        }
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
  }, [heatwaveReplay]);

  useEffect(() => {
    return () => {
      if (timeDebounceRef.current) clearTimeout(timeDebounceRef.current);
    };
  }, []);

  /* ── Authentic Backend Route Calculation ─────────────────────── */
  const executeRouteCalculation = useCallback(
    async (
      startCoord: Coordinate,
      endCoord: Coordinate,
      hour?: number,
      replay = false,
    ) => {
      setLoading(true);
      try {
        const result = await calculateRoute(
          startCoord,
          endCoord,
          75.0,
          35.0,
          hour,
          replay,
        );
        if (result && result.fastest_route && result.cool_route) {
          setRouteData(result);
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

  /* ── Authentic Backend Thermal Grid Fetch ────────────────────── */
  const executeThermalGridFetch = useCallback(
    async (bbox: number[], city: string, replay = false) => {
      try {
        const grid = await fetchThermalGrid(bbox, city, replay);
        if (grid && grid.cells && grid.cells.length > 0) {
          setThermalCells(grid.cells);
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

  /* ── Initial Load (auto-enable backend Heatwave Replay if live ambient < 25°C) */
  useEffect(() => {
    if (!isClient || hasInitialized.current) return;
    hasInitialized.current = true;
    executeForecastFetch(DEFAULT_CITY);

    void (async () => {
      const liveCells = await executeThermalGridFetch(
        DEFAULT_PHOENIX_BBOX,
        DEFAULT_CITY,
        false,
      );
      let useReplay = false;
      if (!hasAutoCheckedReplayRef.current && liveCells.length > 0) {
        hasAutoCheckedReplayRef.current = true;
        const avgSurface =
          liveCells.reduce((s, c) => s + c.temperature_c, 0) / liveCells.length;
        const estAmbient = avgSurface - 4.5;
        if (estAmbient < 25) {
          useReplay = true;
          setHeatwaveReplay(true);
          setTimeOfDay(14);
          await executeThermalGridFetch(DEFAULT_PHOENIX_BBOX, DEFAULT_CITY, true);
        }
      }
      await executeRouteCalculation(
        DEFAULT_ORIGIN,
        DEFAULT_DESTINATION,
        useReplay ? 14 : 13,
        useReplay,
      );
    })();
  }, [isClient, executeThermalGridFetch, executeForecastFetch, executeRouteCalculation]);

  const handleMarkerDrag = useCallback(
    (type: "origin" | "destination", coord: Coordinate) => {
      if (type === "origin") {
        setOrigin(coord);
        executeRouteCalculation(coord, destination, Math.round(timeOfDay), heatwaveReplay);
      } else {
        setDestination(coord);
        executeRouteCalculation(origin, coord, Math.round(timeOfDay), heatwaveReplay);
      }
    },
    [origin, destination, timeOfDay, heatwaveReplay, executeRouteCalculation],
  );

  const handleCustomRoute = useCallback(
    (newOrigin: Coordinate, newDest: Coordinate) => {
      setOrigin(newOrigin);
      setDestination(newDest);
      executeRouteCalculation(newOrigin, newDest, Math.round(timeOfDay), heatwaveReplay);
    },
    [timeOfDay, heatwaveReplay, executeRouteCalculation],
  );

  const handleSelectCity = useCallback(
    async (lat: number, lng: number, label: string) => {
      const newOrigin = { latitude: lat, longitude: lng };
      const newDest = { latitude: lat + 0.02, longitude: lng + 0.02 };
      const newBbox = [lat - 0.025, lng - 0.025, lat + 0.025, lng + 0.025];
      setCityKey(label);
      setCurrentBbox(newBbox);
      setOrigin(newOrigin);
      setDestination(newDest);
      executeForecastFetch(label);
      await executeThermalGridFetch(newBbox, label, heatwaveReplay);
      await executeRouteCalculation(newOrigin, newDest, Math.round(timeOfDay), heatwaveReplay);
    },
    [executeThermalGridFetch, executeForecastFetch, executeRouteCalculation, timeOfDay, heatwaveReplay],
  );

  const handleToggleHeatwave = useCallback(
    async (enabled: boolean) => {
      setHeatwaveReplay(enabled);
      const targetHour = enabled ? 14 : Math.round(timeOfDay);
      if (enabled) setTimeOfDay(14);
      await executeThermalGridFetch(currentBbox, cityKey, enabled);
      await executeRouteCalculation(origin, destination, targetHour, enabled);
    },
    [origin, destination, currentBbox, cityKey, timeOfDay, executeThermalGridFetch, executeRouteCalculation],
  );

  const handleTimeChange = useCallback(
    (hour: number) => {
      setTimeOfDay(hour);
      if (timeDebounceRef.current) clearTimeout(timeDebounceRef.current);
      timeDebounceRef.current = setTimeout(() => {
        void executeRouteCalculation(origin, destination, Math.round(hour), heatwaveReplay);
      }, 350);
    },
    [origin, destination, heatwaveReplay, executeRouteCalculation],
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
            onCustomRoute={handleCustomRoute}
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
