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
import DispatchPanel from "@/components/DispatchPanel";
import SimDock from "@/components/SimDock";
import AgentChat from "@/components/AgentChat";
import {
  fetchHealth,
  fetchThermalForecast,
  fetchThermalGrid,
  optimizeDispatch,
} from "@/lib/api";
import {
  CITY_MANIFESTS,
  DEFAULT_VEHICLES,
  evaluateVehicleState,
  getMaxShiftDuration,
} from "@/lib/fleetSim";
import type {
  Coordinate,
  DataSource,
  DispatchOptimizeResponse,
  LiveVehicleState,
  ManifestStop,
  ThermalCell,
  ThermalForecastResponse,
  VehicleConfig,
  WorkspaceAction,
} from "@/types";

const MapCanvas = dynamic(() => import("@/components/MapCanvas"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#09090B] text-[#A1A1AA]">
      <div className="flex items-center gap-2 text-[12px]">
        <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
        <span>Loading dispatch workspace…</span>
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

const DEFAULT_CITY = "Phoenix, AZ";

export default function Home() {
  const isClient = useIsClient();

  const [apiOnline, setApiOnline] = useState(false);
  const [dataSource, setDataSource] = useState<DataSource>("OFFLINE");
  const [agentSource, setAgentSource] = useState<DataSource>("OFFLINE");
  const [forecastSource, setForecastSource] = useState<DataSource>("FALLBACK");
  const [cityKey, setCityKey] = useState(DEFAULT_CITY);
  const [heatwaveReplay, setHeatwaveReplay] = useState(false);

  const [depot, setDepot] = useState<Coordinate>(CITY_MANIFESTS[DEFAULT_CITY].depot);
  const [currentBbox, setCurrentBbox] = useState<number[]>(CITY_MANIFESTS[DEFAULT_CITY].bbox);
  const [manifestStops, setManifestStops] = useState<ManifestStop[]>(
    CITY_MANIFESTS[DEFAULT_CITY].stops,
  );
  const [vehicleConfigs, setVehicleConfigs] = useState<VehicleConfig[]>(DEFAULT_VEHICLES);

  const [thermalCells, setThermalCells] = useState<ThermalCell[]>([]);
  const [dispatchPlan, setDispatchPlan] = useState<DispatchOptimizeResponse | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [forecast, setForecast] = useState<ThermalForecastResponse | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);

  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>("ev-401");
  const [followEv, setFollowEv] = useState(false);
  const [addStopMode, setAddStopMode] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);

  // Finite Trip Simulator Clock
  const [simRunning, setSimRunning] = useState(false);
  const [simSpeed, setSimSpeed] = useState(5);
  const [simTimeS, setSimTimeS] = useState(0);
  const simTimeRef = useRef(0);
  const hasInitialized = useRef(false);

  const maxShiftS = useMemo(
    () => getMaxShiftDuration(dispatchPlan?.vehicle_plans ?? []),
    [dispatchPlan],
  );

  // Live evaluated state snapshot for sidebar checkmarks, SoC bars, and map hover card
  const liveStates = useMemo<Record<string, LiveVehicleState>>(() => {
    const out: Record<string, LiveVehicleState> = {};
    for (const vp of dispatchPlan?.vehicle_plans ?? []) {
      out[vp.vehicle_id] = evaluateVehicleState(vp, simTimeS);
    }
    return out;
  }, [dispatchPlan, simTimeS]);

  // Finite simulation tick loop (stops cleanly when shift completes!)
  useEffect(() => {
    if (!simRunning || maxShiftS <= 0) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const next = Math.min(maxShiftS, simTimeRef.current + dt * simSpeed);
      simTimeRef.current = next;
      setSimTimeS(next);
      if (next >= maxShiftS) {
        setSimRunning(false);
      }
    }, 100);
    return () => clearInterval(id);
  }, [simRunning, simSpeed, maxShiftS]);

  /* ── Health Poll ─────────────────────────────────────────────── */
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const health = await fetchHealth();
        if (!active) return;
        setApiOnline(true);
        if (health.data_source && !heatwaveReplay) setDataSource(health.data_source);
        if (health.agent_source) setAgentSource(health.agent_source);
        if (health.forecast_source) setForecastSource(health.forecast_source);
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

  const runOptimize = useCallback(
    async (
      targetDepot: Coordinate,
      stops: ManifestStop[],
      vehicles: VehicleConfig[],
      city: string,
      replay: boolean,
    ) => {
      if (stops.length === 0) return;
      setOptimizing(true);
      try {
        const result = await optimizeDispatch({
          depot: targetDepot,
          stops,
          vehicles,
          hour: replay ? 14 : 13,
          heatwave_replay: replay,
          max_ambient_threshold_c: 35.0,
          city,
        });
        setDispatchPlan(result);
        setDataSource(result.data_source);
        if (result.vehicle_plans.length > 0) {
          setSelectedVehicleId(result.vehicle_plans[0].vehicle_id);
        }
        simTimeRef.current = 0;
        setSimTimeS(0);
        setSimRunning(true);
      } catch (err) {
        console.warn("Dispatch optimization failed:", err);
      } finally {
        setOptimizing(false);
      }
    },
    [],
  );

  const loadGrid = useCallback(async (bbox: number[], city: string, replay: boolean) => {
    try {
      const grid = await fetchThermalGrid(bbox, city, replay);
      if (grid?.cells?.length) {
        setThermalCells(grid.cells);
        if (grid.data_source) setDataSource(grid.data_source);
        return grid.cells;
      }
    } catch (err) {
      console.warn("Grid fetch error:", err);
    }
    return [];
  }, []);

  const loadForecast = useCallback(async (city: string) => {
    setForecastLoading(true);
    try {
      setForecast(await fetchThermalForecast(city));
    } catch (err) {
      console.warn("Forecast fetch error:", err);
    } finally {
      setForecastLoading(false);
    }
  }, []);

  /* ── Initial Boot (Auto-enable Heatwave Replay if winter ambient < 25°C) */
  useEffect(() => {
    if (!isClient || hasInitialized.current) return;
    hasInitialized.current = true;
    const preset = CITY_MANIFESTS[DEFAULT_CITY];
    void loadForecast(DEFAULT_CITY);

    void (async () => {
      const liveCells = await loadGrid(preset.bbox, DEFAULT_CITY, false);
      let replay = false;
      if (liveCells.length > 0) {
        const avg = liveCells.reduce((s, c) => s + c.temperature_c, 0) / liveCells.length;
        if (avg - 4.5 < 25) {
          replay = true;
          setHeatwaveReplay(true);
          await loadGrid(preset.bbox, DEFAULT_CITY, true);
        }
      }
      await runOptimize(preset.depot, preset.stops, DEFAULT_VEHICLES, DEFAULT_CITY, replay);
    })();
  }, [isClient, loadForecast, loadGrid, runOptimize]);

  /* ── Handlers ────────────────────────────────────────────────── */
  const handleSelectCity = useCallback(
    async (_lat: number, _lng: number, label: string) => {
      const preset = CITY_MANIFESTS[label] ?? CITY_MANIFESTS[DEFAULT_CITY];
      setCityKey(preset.city);
      setDepot(preset.depot);
      setCurrentBbox(preset.bbox);
      setManifestStops(preset.stops);
      setAddStopMode(false);
      void loadForecast(preset.city);
      await loadGrid(preset.bbox, preset.city, heatwaveReplay);
      await runOptimize(preset.depot, preset.stops, vehicleConfigs, preset.city, heatwaveReplay);
    },
    [heatwaveReplay, vehicleConfigs, loadForecast, loadGrid, runOptimize],
  );

  const handleToggleHeatwave = useCallback(
    async (enabled: boolean) => {
      setHeatwaveReplay(enabled);
      await loadGrid(currentBbox, cityKey, enabled);
      await runOptimize(depot, manifestStops, vehicleConfigs, cityKey, enabled);
    },
    [currentBbox, cityKey, depot, manifestStops, vehicleConfigs, loadGrid, runOptimize],
  );

  const handleAddStopAt = useCallback((coord: Coordinate) => {
    setManifestStops((prev) => [
      ...prev,
      {
        id: `custom-${Date.now()}`,
        label: `Custom Stop ${prev.length + 1}`,
        coordinate: coord,
        priority: "normal",
      },
    ]);
    setAddStopMode(false);
  }, []);

  const handleRemoveStop = useCallback((id: string) => {
    setManifestStops((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const handleResetStops = useCallback(() => {
    const preset = CITY_MANIFESTS[cityKey] ?? CITY_MANIFESTS[DEFAULT_CITY];
    setManifestStops(preset.stops);
  }, [cityKey]);

  const handleUpdateVehicleConfig = useCallback((id: string, patch: Partial<VehicleConfig>) => {
    setVehicleConfigs((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  }, []);

  const handleScrubTime = useCallback((t: number) => {
    simTimeRef.current = t;
    setSimTimeS(t);
  }, []);

  const handleResetSim = useCallback(() => {
    simTimeRef.current = 0;
    setSimTimeS(0);
    setSimRunning(true);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (maxShiftS > 0 && simTimeRef.current >= maxShiftS - 0.5) {
      simTimeRef.current = 0;
      setSimTimeS(0);
      setSimRunning(true);
      return;
    }
    setSimRunning((r) => !r);
  }, [maxShiftS]);

  const handleExecuteAgentActions = useCallback(
    (actions: WorkspaceAction[]) => {
      let nextCity = cityKey;
      let nextReplay = heatwaveReplay;
      let shouldOptimize = false;

      for (const act of actions) {
        if (act.type === "set_heatwave" && typeof act.enabled === "boolean") {
          nextReplay = act.enabled;
          setHeatwaveReplay(act.enabled);
          shouldOptimize = true;
        } else if (act.type === "set_city" && act.city && CITY_MANIFESTS[act.city]) {
          nextCity = act.city;
          const preset = CITY_MANIFESTS[act.city];
          setCityKey(preset.city);
          setDepot(preset.depot);
          setCurrentBbox(preset.bbox);
          setManifestStops(preset.stops);
          void loadForecast(preset.city);
          shouldOptimize = true;
        } else if (act.type === "select_vehicle" && act.vehicle_id) {
          setSelectedVehicleId(act.vehicle_id);
        } else if (act.type === "reoptimize") {
          shouldOptimize = true;
        } else if (act.type === "sim_control") {
          if (act.speed) setSimSpeed(act.speed);
          if (act.action === "play") setSimRunning(true);
          else if (act.action === "pause") setSimRunning(false);
          else if (act.action === "reset") {
            simTimeRef.current = 0;
            setSimTimeS(0);
          }
        }
      }

      if (shouldOptimize) {
        const preset = CITY_MANIFESTS[nextCity] ?? CITY_MANIFESTS[DEFAULT_CITY];
        const useDepot = nextCity === cityKey ? depot : preset.depot;
        const useStops = nextCity === cityKey ? manifestStops : preset.stops;
        const useBbox = nextCity === cityKey ? currentBbox : preset.bbox;
        void (async () => {
          await loadGrid(useBbox, nextCity, nextReplay);
          await runOptimize(useDepot, useStops, vehicleConfigs, nextCity, nextReplay);
        })();
      }
    },
    [cityKey, heatwaveReplay, depot, manifestStops, currentBbox, vehicleConfigs, loadForecast, loadGrid, runOptimize],
  );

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
        agentSource={agentSource}
        forecastSource={forecastSource}
        heatwaveReplay={heatwaveReplay}
        onToggleHeatwave={handleToggleHeatwave}
        onSelectCity={handleSelectCity}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <DispatchPanel
          dispatchPlan={dispatchPlan}
          optimizing={optimizing}
          liveStates={liveStates}
          selectedVehicleId={selectedVehicleId}
          onSelectVehicle={(id) => setSelectedVehicleId((prev) => (prev === id ? null : id))}
          manifestStops={manifestStops}
          addStopMode={addStopMode}
          onToggleAddStopMode={() => setAddStopMode((m) => !m)}
          onRemoveStop={handleRemoveStop}
          onResetStops={handleResetStops}
          onOptimize={() => runOptimize(depot, manifestStops, vehicleConfigs, cityKey, heatwaveReplay)}
          vehicleConfigs={vehicleConfigs}
          onUpdateVehicleConfig={handleUpdateVehicleConfig}
          thermalCells={thermalCells}
          forecast={forecast}
          forecastLoading={forecastLoading}
          heatwaveReplay={heatwaveReplay}
        />

        <main className="relative min-w-0 flex-1 overflow-hidden">
          <MapCanvas
            thermalCells={thermalCells}
            dispatchPlan={dispatchPlan}
            depot={depot}
            manifestStops={manifestStops}
            liveStates={liveStates}
            selectedVehicleId={selectedVehicleId}
            cityKey={cityKey}
            simTimeRef={simTimeRef}
            addStopMode={addStopMode}
            followEv={followEv}
            onAddStopAt={handleAddStopAt}
            onSelectVehicle={(id) => setSelectedVehicleId((prev) => (prev === id ? null : id))}
          />

          <SimDock
            disabled={!dispatchPlan || optimizing}
            simRunning={simRunning}
            simSpeed={simSpeed}
            simTimeS={simTimeS}
            maxShiftS={maxShiftS}
            activePlan={
              dispatchPlan?.vehicle_plans.find((p) => p.vehicle_id === selectedVehicleId) ??
              dispatchPlan?.vehicle_plans[0] ??
              null
            }
            activeState={
              selectedVehicleId
                ? liveStates[selectedVehicleId]
                : dispatchPlan?.vehicle_plans[0]
                ? liveStates[dispatchPlan.vehicle_plans[0].vehicle_id]
                : undefined
            }
            followEv={followEv}
            onTogglePlay={handleTogglePlay}
            onReset={handleResetSim}
            onSetSpeed={setSimSpeed}
            onScrub={handleScrubTime}
            onToggleFollow={() => setFollowEv((f) => !f)}
          />

          <button
            type="button"
            onClick={() => setChatOpen((v) => !v)}
            className="pointer-events-auto absolute bottom-4 right-14 z-20 flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#111114]/95 px-3.5 py-2 text-[12px] font-medium text-[#F4F4F5] shadow-xl backdrop-blur-md transition-colors hover:border-emerald-500/40"
          >
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            <span>{chatOpen ? "Close" : "AI Agent"}</span>
          </button>

          {chatOpen && (
            <div className="pointer-events-auto absolute bottom-16 right-14 z-20 w-[400px]">
              <AgentChat
                origin={depot}
                destination={manifestStops[0]?.coordinate ?? depot}
                onExecuteActions={handleExecuteAgentActions}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
