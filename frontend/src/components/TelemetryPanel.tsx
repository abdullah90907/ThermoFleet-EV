"use client";

import React, { useEffect, useState, useRef, useSyncExternalStore } from "react";
import {
  Thermometer,
  BatteryCharging,
  Timer,
  ShieldCheck,
  TrendingDown,
  Loader2,
  Truck,
  Sun,
  Gauge,
  Activity,
  Snowflake,
  MapPin,
} from "lucide-react";
import type { RouteComparisonResponse, FleetVehicle, ThermalCell } from "@/types";

/* ── Props ─────────────────────────────────────────────────────── */
interface TelemetryPanelProps {
  routeData: RouteComparisonResponse | null;
  loading: boolean;
  fleetVehicles: FleetVehicle[];
  selectedVehicle: string | null;
  onSelectVehicle: (id: string) => void;
  thermalCells: ThermalCell[];
  timeOfDay: number; // 8–18 float
  onTimeChange: (hour: number) => void;
}

const emptySubscribe = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

/* ── Animated Value ────────────────────────────────────────────── */
function AnimatedValue({
  value,
  decimals = 1,
  suffix = "",
  prefix = "",
}: {
  value: number;
  decimals?: number;
  suffix?: string;
  prefix?: string;
}) {
  const [display, setDisplay] = useState(value);
  const currentRef = useRef(value);
  const raf = useRef<number | null>(null);
  const isClient = useIsClient();

  useEffect(() => {
    if (!isClient) return;
    const start = currentRef.current;
    const diff = value - start;
    if (Math.abs(diff) < 1e-6) return;
    const duration = 500;
    const t0 = performance.now();
    const tick = (now: number) => {
      const elapsed = now - t0;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = start + diff * eased;
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [value, isClient]);

  return (
    <span className="mono animate-count" suppressHydrationWarning>
      {prefix}
      {display.toFixed(decimals)}
      {suffix}
    </span>
  );
}

/* ── Metric Card ──────────────────────────────────────────────── */
function MetricCard({
  icon,
  label,
  children,
  accent = "cyan",
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
  accent?: "cyan" | "emerald" | "amber" | "red" | "magenta";
}) {
  const borderMap: Record<string, string> = {
    cyan: "hover:border-cyan-500/40",
    emerald: "hover:border-emerald-500/40",
    amber: "hover:border-amber-500/40",
    red: "hover:border-red-500/40",
    magenta: "hover:border-fuchsia-500/40",
  };
  const glowMap: Record<string, string> = {
    cyan: "hover:shadow-[0_0_12px_rgba(6,182,212,0.12)]",
    emerald: "hover:shadow-[0_0_12px_rgba(16,185,129,0.12)]",
    amber: "hover:shadow-[0_0_12px_rgba(245,158,11,0.12)]",
    red: "hover:shadow-[0_0_12px_rgba(239,68,68,0.12)]",
    magenta: "hover:shadow-[0_0_12px_rgba(224,64,251,0.12)]",
  };

  return (
    <div className={`glass-sm flex items-center gap-3 px-3 py-2.5 transition-all ${borderMap[accent]} ${glowMap[accent]}`}>
      <div className="flex-shrink-0 text-slate-500">{icon}</div>
      <div className="flex flex-col">
        <span className="text-[9px] font-medium uppercase tracking-wider text-slate-500">{label}</span>
        <span className="text-sm font-bold text-white">{children}</span>
      </div>
    </div>
  );
}

/* ── Mini Gauge Arc (SVG) ─────────────────────────────────────── */
function GaugeArc({ value, max, label, color }: { value: number; max: number; label: string; color: string }) {
  const pct = Math.min(value / max, 1);
  const circumference = Math.PI * 50;
  const offset = circumference * (1 - pct);

  return (
    <div className="flex flex-col items-center gap-1">
      <svg width="56" height="32" viewBox="0 0 100 55">
        <path
          d="M 5 50 A 45 45 0 0 1 95 50"
          fill="none"
          stroke="rgba(51,65,85,0.4)"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path
          d="M 5 50 A 45 45 0 0 1 95 50"
          fill="none"
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${circumference}`}
          strokeDashoffset={offset}
          className="gauge-arc"
          style={{ filter: `drop-shadow(0 0 4px ${color})` }}
        />
      </svg>
      <span className="mono text-[10px] font-bold" style={{ color }}>{value.toFixed(1)}°C</span>
      <span className="text-[8px] text-slate-500">{label}</span>
    </div>
  );
}

/* ── Solar Curve Factor ───────────────────────────────────────── */
function solarLabel(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

/* ── Main Panel ───────────────────────────────────────────────── */
export default function TelemetryPanel({
  routeData,
  loading,
  fleetVehicles,
  selectedVehicle,
  onSelectVehicle,
  thermalCells,
  timeOfDay,
  onTimeChange,
}: TelemetryPanelProps) {
  const isClient = useIsClient();

  if (!isClient) {
    return (
      <div className="glass px-4 py-6 text-center">
        <div className="flex items-center justify-center gap-2 text-cyan-400 text-xs font-medium">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Synchronizing Telemetry HUD…</span>
        </div>
      </div>
    );
  }

  // Computed values
  const avgGroundTemp = thermalCells.length > 0
    ? thermalCells.reduce((s, c) => s + c.temperature_c, 0) / thermalCells.length
    : 0;
  const maxGroundTemp = thermalCells.length > 0
    ? Math.max(...thermalCells.map((c) => c.temperature_c))
    : 0;
  const ambientRooftop = avgGroundTemp > 0 ? avgGroundTemp - 6.5 : 0;
  const activeVans = fleetVehicles.filter((v) => v.status === "en-route").length;
  const totalHvacSaved = routeData ? routeData.energy_saved_kwh * fleetVehicles.length : 0;

  const selectedVan = fleetVehicles.find((v) => v.id === selectedVehicle) || null;

  return (
    <div className="glass flex flex-col gap-1.5 p-3 max-h-[calc(100vh-140px)] overflow-y-auto" suppressHydrationWarning>
      {/* Header */}
      <div className="mb-0.5 flex items-center justify-between px-1">
        <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-500">
          Telemetry HUD
        </span>
        <span className="glass-sm px-2 py-0.5 text-[9px] font-semibold text-emerald-400 pulse-live">
          LIVE
        </span>
      </div>

      {/* ── Time of Day Slider ──────────────────────────────────── */}
      <div className="glass-sm px-3 py-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sun className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-[9px] font-medium uppercase tracking-wider text-slate-500">
              Solar Time
            </span>
          </div>
          <span className="mono text-xs font-bold text-amber-400" style={{ textShadow: "0 0 8px rgba(245,158,11,0.5)" }}>
            {solarLabel(timeOfDay)}
          </span>
        </div>
        <input
          type="range"
          min="8"
          max="18"
          step="0.25"
          value={timeOfDay}
          onChange={(e) => onTimeChange(parseFloat(e.target.value))}
          className="neon-slider w-full"
        />
        <div className="flex justify-between mt-1">
          <span className="text-[8px] text-slate-600">08:00</span>
          <span className="text-[8px] text-amber-500/60">Peak 14:00</span>
          <span className="text-[8px] text-slate-600">18:00</span>
        </div>
      </div>

      {/* ── Fleet Overview Card ─────────────────────────────────── */}
      <div className="glass-sm px-3 py-2.5">
        <div className="flex items-center gap-1.5 mb-2">
          <Truck className="h-3.5 w-3.5 text-cyan-400" />
          <span className="text-[9px] font-medium uppercase tracking-wider text-slate-500">Fleet Overview</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div className="flex flex-col items-center">
            <span className="mono text-lg font-bold text-cyan-400" style={{ textShadow: "0 0 10px rgba(0,240,255,0.4)" }}>
              {activeVans}
            </span>
            <span className="text-[8px] text-slate-500">Active</span>
          </div>
          <div className="flex flex-col items-center">
            <span className="mono text-lg font-bold text-emerald-400" style={{ textShadow: "0 0 10px rgba(16,185,129,0.4)" }}>
              <AnimatedValue value={totalHvacSaved} decimals={2} />
            </span>
            <span className="text-[8px] text-slate-500">kWh Saved</span>
          </div>
          <div className="flex flex-col items-center">
            <span className="mono text-lg font-bold text-fuchsia-400" style={{ textShadow: "0 0 10px rgba(224,64,251,0.4)" }}>
              <AnimatedValue value={routeData ? routeData.degradation_reduction_percent : 0} decimals={1} suffix="%" />
            </span>
            <span className="text-[8px] text-slate-500">Life Ext.</span>
          </div>
        </div>
      </div>

      {/* ── Environment Gauge ───────────────────────────────────── */}
      {thermalCells.length > 0 && (
        <div className="glass-sm px-3 py-2.5">
          <div className="flex items-center gap-1.5 mb-2">
            <Gauge className="h-3.5 w-3.5 text-red-400" />
            <span className="text-[9px] font-medium uppercase tracking-wider text-slate-500">
              Ground vs Ambient
            </span>
          </div>
          <div className="flex items-center justify-around">
            <GaugeArc value={avgGroundTemp} max={52} label="Ground 20m" color="#ef4444" />
            <GaugeArc value={ambientRooftop} max={52} label="Rooftop" color="#06b6d4" />
            <GaugeArc value={maxGroundTemp} max={52} label="Max Cell" color="#e040fb" />
          </div>
        </div>
      )}

      {/* ── Vehicle Fleet Selector ──────────────────────────────── */}
      <div className="glass-sm px-3 py-2">
        <div className="flex items-center gap-1.5 mb-1.5">
          <Activity className="h-3.5 w-3.5 text-cyan-400" />
          <span className="text-[9px] font-medium uppercase tracking-wider text-slate-500">
            Vehicle Inspector
          </span>
        </div>
        <div className="flex gap-1.5">
          {fleetVehicles.map((v) => (
            <button
              key={v.id}
              onClick={() => onSelectVehicle(v.id)}
              className={`flex-1 cursor-pointer rounded-md px-2 py-1.5 text-center text-[10px] font-medium transition-all ${
                selectedVehicle === v.id
                  ? "border border-cyan-500/60 bg-cyan-500/10 text-cyan-400 shadow-[0_0_10px_rgba(0,240,255,0.15)]"
                  : "border border-slate-700/50 bg-slate-800/40 text-slate-400 hover:border-slate-600 hover:text-slate-300"
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {/* ── Selected Vehicle Detail ─────────────────────────────── */}
      {selectedVan && (
        <div className="glass-sm animate-slide-down px-3 py-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold text-cyan-400">{selectedVan.label}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[8px] font-semibold ${
                selectedVan.status === "en-route"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : selectedVan.status === "charging"
                  ? "bg-amber-500/15 text-amber-400"
                  : "bg-slate-500/15 text-slate-400"
              }`}
            >
              {selectedVan.status.toUpperCase()}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <div className="flex items-center gap-1.5 rounded-md bg-slate-800/30 px-2 py-1.5">
              <Thermometer className="h-3 w-3 text-red-400" />
              <div className="flex flex-col">
                <span className="text-[8px] text-slate-500">Battery Core</span>
                <span className="mono text-[11px] font-bold" style={{ color: selectedVan.batteryTemp > 42 ? '#ef4444' : selectedVan.batteryTemp > 38 ? '#f59e0b' : '#10b981' }}>
                  {selectedVan.batteryTemp.toFixed(1)}°C
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-md bg-slate-800/30 px-2 py-1.5">
              <BatteryCharging className="h-3 w-3 text-emerald-400" />
              <div className="flex flex-col">
                <span className="text-[8px] text-slate-500">SoC</span>
                <span className="mono text-[11px] font-bold text-emerald-400">{selectedVan.batterySoc.toFixed(0)}%</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-md bg-slate-800/30 px-2 py-1.5">
              <Snowflake className="h-3 w-3 text-cyan-400" />
              <div className="flex flex-col">
                <span className="text-[8px] text-slate-500">HVAC Draw</span>
                <span className="mono text-[11px] font-bold text-cyan-400">{selectedVan.hvacPowerKw.toFixed(1)} kW</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-md bg-slate-800/30 px-2 py-1.5">
              <MapPin className="h-3 w-3 text-fuchsia-400" />
              <div className="flex flex-col">
                <span className="text-[8px] text-slate-500">Stops</span>
                <span className="mono text-[11px] font-bold text-fuchsia-400">
                  {selectedVan.deliveryStops.filter((s) => s.completed).length}/{selectedVan.deliveryStops.length}
                </span>
              </div>
            </div>
          </div>

          {/* Delivery Stop Sequence */}
          <div className="flex flex-wrap gap-1">
            {selectedVan.deliveryStops.map((stop) => (
              <span
                key={stop.id}
                className={`rounded-full px-2 py-0.5 text-[8px] font-medium transition-all ${
                  stop.completed
                    ? "bg-emerald-500/15 text-emerald-400 line-through"
                    : "bg-slate-700/30 text-slate-400"
                }`}
              >
                #{stop.id} {stop.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* ── Route Metrics ───────────────────────────────────────── */}
      {loading && (
        <div className="glass-sm flex items-center justify-center gap-2 px-4 py-4">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
          <span className="text-sm text-slate-400">Computing electrothermal routes…</span>
        </div>
      )}

      {routeData && !loading && (
        <>
          <MetricCard
            icon={<BatteryCharging className="h-4 w-4 text-emerald-400" />}
            label="Cooling Energy Saved"
            accent="emerald"
          >
            <AnimatedValue value={routeData.energy_saved_kwh} decimals={3} suffix=" kWh" />
          </MetricCard>

          <MetricCard
            icon={<TrendingDown className="h-4 w-4 text-cyan-400" />}
            label="Degradation Reduction"
            accent="cyan"
          >
            <AnimatedValue value={routeData.degradation_reduction_percent} decimals={1} suffix="%" />
          </MetricCard>

          <MetricCard
            icon={<Timer className="h-4 w-4 text-amber-400" />}
            label="Time Delta (Cool vs Fast)"
            accent="amber"
          >
            <span className="mono">
              +{Math.floor(Math.abs(routeData.time_difference_seconds) / 60)}m{" "}
              {Math.round(Math.abs(routeData.time_difference_seconds) % 60)}s
            </span>
          </MetricCard>

          <MetricCard
            icon={<Thermometer className="h-4 w-4 text-red-400" />}
            label="Temp · Fastest → Cool"
            accent="red"
          >
            <span className="mono">
              <span className="text-red-400">
                <AnimatedValue value={routeData.fastest_route.average_temperature_c} suffix="°C" />
              </span>
              {" → "}
              <span className="text-cyan-400">
                <AnimatedValue value={routeData.cool_route.average_temperature_c} suffix="°C" />
              </span>
            </span>
          </MetricCard>

          <MetricCard
            icon={<ShieldCheck className="h-4 w-4" />}
            label="Driver Heat Safety"
            accent={routeData.fastest_route.max_temperature_c >= 42 ? "red" : routeData.fastest_route.max_temperature_c >= 38 ? "amber" : "emerald"}
          >
            <span className={`font-bold ${
              routeData.fastest_route.max_temperature_c >= 42 ? "text-red-400" :
              routeData.fastest_route.max_temperature_c >= 38 ? "text-amber-400" : "text-emerald-400"
            }`}>
              {routeData.fastest_route.max_temperature_c >= 42 ? "HIGH RISK" :
               routeData.fastest_route.max_temperature_c >= 38 ? "ELEVATED" : "NOMINAL"}
            </span>
          </MetricCard>
        </>
      )}
    </div>
  );
}
