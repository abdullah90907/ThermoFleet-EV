"use client";

import React, { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Download,
  Loader2,
  Plus,
  SlidersHorizontal,
  Trash2,
  Zap,
} from "lucide-react";
import { fetchBenchmark } from "@/lib/api";
import { formatClock } from "@/lib/fleetSim";
import type {
  BenchmarkResponse,
  DispatchOptimizeResponse,
  LiveVehicleState,
  ManifestStop,
  ThermalCell,
  ThermalForecastResponse,
  VehicleConfig,
} from "@/types";

interface DispatchPanelProps {
  dispatchPlan: DispatchOptimizeResponse | null;
  optimizing: boolean;
  liveStates: Record<string, LiveVehicleState>;
  selectedVehicleId: string | null;
  onSelectVehicle: (id: string) => void;
  manifestStops: ManifestStop[];
  addStopMode: boolean;
  onToggleAddStopMode: () => void;
  onRemoveStop: (id: string) => void;
  onResetStops: () => void;
  onOptimize: () => void;
  vehicleConfigs: VehicleConfig[];
  onUpdateVehicleConfig: (id: string, patch: Partial<VehicleConfig>) => void;
  thermalCells: ThermalCell[];
  forecast: ThermalForecastResponse | null;
  forecastLoading: boolean;
  heatwaveReplay: boolean;
}

type TabId = "plan" | "charts" | "settings";

export default function DispatchPanel({
  dispatchPlan,
  optimizing,
  liveStates,
  selectedVehicleId,
  onSelectVehicle,
  manifestStops,
  addStopMode,
  onToggleAddStopMode,
  onRemoveStop,
  onResetStops,
  onOptimize,
  vehicleConfigs,
  onUpdateVehicleConfig,
  thermalCells,
  forecast,
  forecastLoading,
  heatwaveReplay,
}: DispatchPanelProps) {
  const [tab, setTab] = useState<TabId>("plan");
  const [benchmark, setBenchmark] = useState<BenchmarkResponse | null>(null);
  const [benchLoading, setBenchLoading] = useState(false);

  const handleRunBenchmark = async () => {
    setBenchLoading(true);
    try {
      const res = await fetchBenchmark("Phoenix, AZ", 12, 42, heatwaveReplay);
      setBenchmark(res);
    } catch {
      setBenchmark(null);
    } finally {
      setBenchLoading(false);
    }
  };

  const summary = dispatchPlan?.summary;
  const plans = dispatchPlan?.vehicle_plans ?? [];
  const activePlan =
    plans.find((p) => p.vehicle_id === selectedVehicleId) ?? plans[0] ?? null;

  const avgSurface =
    thermalCells.length > 0
      ? thermalCells.reduce((s, c) => s + c.temperature_c, 0) / thermalCells.length
      : 0;
  const maxSurface =
    thermalCells.length > 0 ? Math.max(...thermalCells.map((c) => c.temperature_c)) : 0;

  const forecastData = (forecast?.forecast ?? []).map((pt, idx, arr) => {
    const rawMax = Math.max(...arr.map((a) => a.p50));
    const offset = heatwaveReplay ? Math.max(0, 44.0 - rawMax) : 0;
    const p10 = parseFloat((pt.p10 + offset).toFixed(1));
    const p50 = parseFloat((pt.p50 + offset).toFixed(1));
    const p90 = parseFloat((pt.p90 + offset).toFixed(1));
    return {
      hour: pt.hour || `+${idx + 1}h`,
      p10,
      p50,
      band: parseFloat(Math.max(0, p90 - p10).toFixed(1)),
      p90,
    };
  });
  const fcMin =
    forecastData.length > 0 ? Math.floor(Math.min(...forecastData.map((d) => d.p10)) - 2) : 0;
  const fcMax =
    forecastData.length > 0 ? Math.ceil(Math.max(...forecastData.map((d) => d.p90)) + 2) : 50;

  const odeData = (activePlan?.timeline ?? []).map((s) => ({
    tLabel: formatClock(s.t_seconds),
    pack: s.pack_temp_c,
    baselinePack: s.baseline_pack_temp_c,
    surface: s.surface_temp_c,
  }));
  const odeMin =
    odeData.length > 0
      ? Math.floor(Math.min(...odeData.flatMap((d) => [d.pack, d.baselinePack, d.surface])) - 2)
      : 20;
  const odeMax =
    odeData.length > 0
      ? Math.ceil(Math.max(...odeData.flatMap((d) => [d.pack, d.baselinePack, d.surface])) + 2)
      : 50;

  return (
    <aside
      aria-label="Fleet dispatch sidebar"
      className="flex h-full w-[356px] shrink-0 flex-col border-r border-white/[0.08] bg-[#111114] text-[#F4F4F5]"
    >
      {/* Plain-English Context Header */}
      <div className="shrink-0 border-b border-white/[0.08] bg-[#0B0D11] px-4 pt-3 pb-0">
        <p className="text-[12px] text-[#CBD5E1]">
          {heatwaveReplay ? "44°C Summer Replay" : "Live Weather"} ·{" "}
          <span className="font-semibold text-[#F4F4F5]">
            {summary?.total_stops ?? manifestStops.length} stops
          </span>{" "}
          across{" "}
          <span className="font-semibold text-[#F4F4F5]">
            {summary?.active_vehicles ?? plans.length} EVs
          </span>
        </p>

        <div role="tablist" className="mt-2.5 flex gap-1">
          {(
            [
              ["plan", "Plan"],
              ["charts", "Charts"],
              ["settings", "Fleet"],
            ] as [TabId, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`cursor-pointer border-b-2 px-3 py-2 text-[12px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                tab === id
                  ? "border-emerald-500 text-[#F4F4F5]"
                  : "border-transparent text-[#A1A1AA] hover:text-[#F4F4F5]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Single Clean Scroll Context */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-20">
        {tab === "plan" && (
          <>
            {/* Crisp KPI Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
                <div className="text-[11px] text-[#A1A1AA]">Peak Road Heat</div>
                <div
                  className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                    maxSurface >= 40
                      ? "text-red-400"
                      : maxSurface > 35
                      ? "text-amber-400"
                      : "text-[#F4F4F5]"
                  }`}
                >
                  {maxSurface.toFixed(1)}°
                </div>
                <div className="text-[11px] text-[#A1A1AA]">Avg {avgSurface.toFixed(1)}°C</div>
              </div>

              <div className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
                <div className="text-[11px] text-[#A1A1AA]">Thermal Stress</div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
                  -{(summary?.fleet_stress_reduction_pct ?? 0).toFixed(1)}%
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {(summary?.charge_stops_inserted ?? 0)} charge stop
                  {(summary?.charge_stops_inserted ?? 0) === 1 ? "" : "s"}
                </div>
              </div>
            </div>

            {/* Active Vehicles */}
            <section aria-label="Vehicle dispatch plans">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Active Vehicles
                </h2>
                {optimizing && (
                  <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Routing…
                  </span>
                )}
              </div>

              <div className="space-y-2.5">
                {plans.map((plan) => {
                  const st = liveStates[plan.vehicle_id];
                  const selected = activePlan?.vehicle_id === plan.vehicle_id;
                  const doneIds = new Set(st?.completedStopIds ?? []);
                  const phase = st?.phase ?? "idle";
                  const soc = st?.soc ?? plan.initial_soc;
                  const pack = st?.packTemp ?? plan.peak_pack_temp_c;

                  return (
                    <button
                      key={plan.vehicle_id}
                      type="button"
                      onClick={() => onSelectVehicle(plan.vehicle_id)}
                      className={`w-full cursor-pointer rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                        selected
                          ? "border-white/[0.24] bg-[#09090B]"
                          : "border-white/[0.08] bg-[#09090B]/60 hover:border-white/[0.16]"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: plan.color }}
                          />
                          <span className="font-mono text-[13px] font-semibold text-[#F4F4F5]">
                            {plan.label}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                              phase === "completed"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : phase === "charging"
                                ? "bg-amber-500/15 text-amber-300"
                                : "bg-white/[0.06] text-[#CBD5E1]"
                            }`}
                          >
                            {phase}
                          </span>
                        </div>
                        <span className="font-mono text-[12px] tabular-nums text-[#F4F4F5]">
                          {soc.toFixed(0)}% ·{" "}
                          <span className={pack > 38 ? "text-amber-400" : "text-[#CBD5E1]"}>
                            {pack.toFixed(1)}°C
                          </span>
                        </span>
                      </div>

                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, Math.min(100, soc))}%`,
                            backgroundColor: soc < 30 ? "#F59E0B" : plan.color,
                          }}
                        />
                      </div>

                      <div className="mt-2.5 space-y-1.5">
                        {plan.stops_ordered
                          .filter((s) => s.kind !== "depot_start")
                          .map((stop) => {
                            const done = doneIds.has(stop.id);
                            return (
                              <div
                                key={stop.id}
                                className="flex items-center justify-between text-[12px]"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  {stop.kind === "charger" ? (
                                    <Zap
                                      className={`h-3.5 w-3.5 shrink-0 ${
                                        stop.throttled ? "text-amber-400" : "text-emerald-400"
                                      }`}
                                    />
                                  ) : done ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                  ) : (
                                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-white/[0.22] font-mono text-[10px] text-[#CBD5E1]">
                                      {stop.sequence}
                                    </span>
                                  )}
                                  <span
                                    className={`truncate ${
                                      done ? "text-[#A1A1AA] line-through" : "text-[#E4E4E7]"
                                    }`}
                                  >
                                    {stop.label}
                                  </span>
                                  {stop.kind === "charger" && (
                                    <span
                                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                        stop.throttled
                                          ? "bg-amber-500/15 text-amber-300"
                                          : "bg-emerald-500/15 text-emerald-300"
                                      }`}
                                    >
                                      {stop.charge_power_kw?.toFixed(0)}kW
                                    </span>
                                  )}
                                </div>
                                <span className="ml-2 shrink-0 font-mono text-[11px] text-[#A1A1AA]">
                                  {formatClock(stop.eta_seconds)}
                                </span>
                              </div>
                            );
                          })}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Stop Manifest (No Nested Scroll!) */}
            <section className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Delivery Stops ({manifestStops.length})
                </h2>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onToggleAddStopMode}
                    aria-pressed={addStopMode}
                    className={`flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                      addStopMode
                        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                        : "border-white/[0.12] bg-[#111114] text-[#CBD5E1] hover:text-[#F4F4F5]"
                    }`}
                  >
                    <Plus className="h-3 w-3" />
                    <span>{addStopMode ? "Pick on map" : "Add"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onResetStops}
                    className="cursor-pointer rounded-md border border-white/[0.12] bg-[#111114] px-2 py-1 text-[11px] text-[#A1A1AA] hover:text-[#F4F4F5]"
                  >
                    Reset
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                {manifestStops.map((s, idx) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between rounded-md bg-[#111114] px-2.5 py-1.5 text-[12px]"
                  >
                    <span className="truncate text-[#F4F4F5]">
                      <span className="mr-2 font-mono text-[11px] text-[#A1A1AA]">
                        {idx + 1}.
                      </span>
                      {s.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveStop(s.id)}
                      disabled={manifestStops.length <= 1}
                      aria-label={`Remove ${s.label}`}
                      className="cursor-pointer p-1 text-[#A1A1AA] hover:text-red-400 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={onOptimize}
                disabled={optimizing || manifestStops.length === 0}
                className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2.5 text-[13px] font-semibold text-[#09090B] transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {optimizing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <BatteryCharging className="h-4 w-4" />
                )}
                <span>{optimizing ? "Optimizing Routes…" : "Optimize Dispatch"}</span>
              </button>

              <button
                type="button"
                disabled={!dispatchPlan}
                onClick={() => {
                  if (!dispatchPlan) return;
                  const blob = new Blob([JSON.stringify(dispatchPlan, null, 2)], {
                    type: "application/json",
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `thermofleet-dispatch-${new Date().toISOString().slice(0, 10)}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#111114] px-3 py-2 text-[12px] font-medium text-[#CBD5E1] transition-colors hover:border-white/[0.24] hover:text-[#F4F4F5] disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export Shift Plan (JSON)</span>
              </button>
            </section>
          </>
        )}

        {tab === "charts" && (
          <>
            <section className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Battery Heat · {activePlan?.label ?? "EV"}
                </h2>
                <span className="font-mono text-[11px] text-emerald-400">Optimal vs Base</span>
              </div>
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={odeData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis
                      dataKey="tLabel"
                      tick={{ fill: "#A1A1AA", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      width={34}
                      tick={{ fill: "#A1A1AA", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v: number) => `${Math.round(v)}°`}
                      domain={[odeMin, odeMax]}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#111114",
                        border: "1px solid rgba(255,255,255,0.14)",
                        borderRadius: "8px",
                        fontSize: "12px",
                        color: "#F4F4F5",
                      }}
                    />
                    <Line type="monotone" dataKey="baselinePack" name="Shortest Pack" stroke="#94A3B8" strokeDasharray="4 3" strokeWidth={1.8} dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="pack" name="Optimal Pack" stroke="#10B981" strokeWidth={2.4} dot={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="surface" name="Road Surface" stroke="#F59E0B" strokeWidth={1.4} strokeOpacity={0.75} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </section>

            {activePlan && (
              <section className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3 text-[12px]">
                <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Shift Summary · {activePlan.label}
                </h2>
                <div className="space-y-1.5 font-mono">
                  <div className="flex justify-between">
                    <span className="text-[#A1A1AA]">Distance</span>
                    <span>{(activePlan.total_distance_m / 1000).toFixed(2)} km</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#A1A1AA]">Traction / HVAC</span>
                    <span>
                      {activePlan.traction_kwh.toFixed(2)} /{" "}
                      <span className="text-amber-400">{activePlan.hvac_kwh.toFixed(2)}</span> kWh
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#A1A1AA]">Peak Pack</span>
                    <span>{activePlan.peak_pack_temp_c.toFixed(1)}°C</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#A1A1AA]">SoC</span>
                    <span className="text-emerald-400">
                      {activePlan.initial_soc.toFixed(0)}% → {activePlan.final_soc.toFixed(0)}%
                    </span>
                  </div>
                </div>
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>{activePlan.driver_alert}</span>
                </div>
              </section>
            )}

            <section className="rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  12h Temperature Forecast
                </h2>
                <span className="font-mono text-[10px] text-[#A1A1AA]">
                  {heatwaveReplay ? "SIM 44°C · " : ""}
                  {forecast?.forecast_source ?? "FALLBACK"}
                  {forecast?.backtest?.mae_c != null
                    ? ` · MAE ${forecast.backtest.mae_c}°C`
                    : ""}
                </span>
              </div>
              {forecastLoading ? (
                <div className="flex h-36 items-center justify-center gap-2 text-[12px] text-[#A1A1AA]">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  <span>Loading…</span>
                </div>
              ) : (
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={forecastData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                      <XAxis dataKey="hour" tick={{ fill: "#A1A1AA", fontSize: 10 }} axisLine={false} tickLine={false} interval={2} />
                      <YAxis width={34} tick={{ fill: "#A1A1AA", fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${Math.round(v)}°`} domain={[fcMin, fcMax]} />
                      <Tooltip contentStyle={{ backgroundColor: "#111114", border: "1px solid rgba(255,255,255,0.14)", borderRadius: "8px", fontSize: "12px", color: "#F4F4F5" }} />
                      <Area type="monotone" dataKey="p10" stackId="ci" stroke="none" fill="transparent" isAnimationActive={false} />
                      <Area type="monotone" dataKey="band" stackId="ci" stroke="none" fill="#10B981" fillOpacity={0.16} isAnimationActive={false} />
                      <Area type="monotone" dataKey="p50" stroke="#10B981" strokeWidth={2.2} fill="none" isAnimationActive={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
              {forecast?.backtest?.mae_c != null && (
                <div className="mt-2 flex items-center justify-between border-t border-white/[0.06] pt-2 font-mono text-[10px] text-[#A1A1AA]">
                  <span>RMSE {forecast.backtest.rmse_c}°C</span>
                  <span>
                    80% cov: {forecast.backtest.picp_80 != null ? `${Math.round(forecast.backtest.picp_80 * 100)}%` : "—"}
                  </span>
                  <span>n={forecast.backtest.n_points}</span>
                </div>
              )}
            </section>

            {/* 1-Minute Reproducible Benchmark Card */}
            <section className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Cooler vs Shortest (Seed 42)
                </h2>
                <button
                  type="button"
                  onClick={() => void handleRunBenchmark()}
                  disabled={benchLoading}
                  className="cursor-pointer rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-40"
                >
                  {benchLoading ? "Running…" : benchmark ? "Re-run" : "Run 12 Trips"}
                </button>
              </div>
              {benchmark ? (
                <>
                  <div className="h-28 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={[
                          {
                            label: "Avg °C",
                            Shortest: Number(benchmark.summary.mean_shortest_avg_temp_c.toFixed(2)),
                            Cooler: Number(benchmark.summary.mean_cool_avg_temp_c.toFixed(2)),
                          },
                          {
                            label: "Peak °C",
                            Shortest: Number(benchmark.summary.mean_shortest_max_temp_c.toFixed(2)),
                            Cooler: Number(benchmark.summary.mean_cool_max_temp_c.toFixed(2)),
                          },
                        ]}
                        margin={{ top: 4, right: 4, left: -12, bottom: 0 }}
                      >
                        <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                        <XAxis dataKey="label" tick={{ fill: "#A1A1AA", fontSize: 10 }} axisLine={false} tickLine={false} />
                        <YAxis domain={[35, 50]} tick={{ fill: "#A1A1AA", fontSize: 10 }} axisLine={false} tickLine={false} />
                        <Tooltip contentStyle={{ backgroundColor: "#111114", border: "1px solid rgba(255,255,255,0.14)", borderRadius: "8px", fontSize: "11px", color: "#F4F4F5" }} />
                        <Bar dataKey="Shortest" fill="#F59E0B" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                        <Bar dataKey="Cooler" fill="#10B981" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px] text-[#CBD5E1]">
                    <div>Δ Avg: <span className="text-emerald-400">-{benchmark.summary.mean_avg_temp_reduction_c.toFixed(2)}°C</span></div>
                    <div>Aging: <span className="text-emerald-400">-{benchmark.summary.mean_arrhenius_stress_reduction_pct.toFixed(1)}%</span></div>
                    <div>Hybrid div: <span className="text-[#F4F4F5]">{benchmark.summary.hybrid_diverge_rate_pct}%</span></div>
                    <div>Pure live div: <span className="text-amber-400">{benchmark.summary.uniform_live_diverge_rate_pct}%</span></div>
                  </div>
                </>
              ) : (
                <p className="text-[11px] leading-relaxed text-[#A1A1AA]">
                  Runs 12 seeded Phoenix OD trips comparing Shortest Path, pure Open-Meteo (<span className="font-mono">uniform_live</span>), and hybrid corridor routing.
                </p>
              )}
            </section>
          </>
        )}

        {tab === "settings" && (
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Vehicle Pack Settings</span>
            </div>
            {vehicleConfigs.map((v) => (
              <div key={v.id} className="space-y-3 rounded-lg border border-white/[0.08] bg-[#09090B] p-3">
                <div className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: v.color }} />
                  <span className="font-mono text-[13px] font-semibold text-[#F4F4F5]">{v.label}</span>
                </div>
                <label className="block text-[12px] text-[#CBD5E1]">
                  <div className="mb-1 flex justify-between">
                    <span>Battery Capacity</span>
                    <span className="font-mono text-[#F4F4F5]">{v.battery_kwh} kWh</span>
                  </div>
                  <input type="range" min={45} max={130} step={5} value={v.battery_kwh} onChange={(e) => onUpdateVehicleConfig(v.id, { battery_kwh: Number(e.target.value) })} className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.12] accent-[#10B981]" />
                </label>
                <label className="block text-[12px] text-[#CBD5E1]">
                  <div className="mb-1 flex justify-between">
                    <span>Starting SoC</span>
                    <span className="font-mono text-emerald-400">{v.initial_soc}%</span>
                  </div>
                  <input type="range" min={25} max={100} step={1} value={v.initial_soc} onChange={(e) => onUpdateVehicleConfig(v.id, { initial_soc: Number(e.target.value) })} className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.12] accent-[#10B981]" />
                </label>
                <label className="block text-[12px] text-[#CBD5E1]">
                  <div className="mb-1 flex justify-between">
                    <span>Max Pack Temp Limit</span>
                    <span className="font-mono text-amber-400">{v.max_pack_temp_c}°C</span>
                  </div>
                  <input type="range" min={34} max={48} step={1} value={v.max_pack_temp_c} onChange={(e) => onUpdateVehicleConfig(v.id, { max_pack_temp_c: Number(e.target.value) })} className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.12] accent-[#F59E0B]" />
                </label>
              </div>
            ))}
            <button
              type="button"
              onClick={onOptimize}
              disabled={optimizing}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2.5 text-[13px] font-semibold text-[#09090B] hover:opacity-90 disabled:opacity-40"
            >
              {optimizing && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Apply &amp; Re-Optimize</span>
            </button>
          </div>
        )}
      </div>

      {/* Subtle Author & Live Deployment Footer */}
      <footer className="flex shrink-0 items-center justify-between border-t border-white/[0.08] bg-[#0B0D11] px-4 py-2 text-[11px] text-[#71717A]">
        <a
          href="https://abdullahsiddique.cv/"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-[#A1A1AA] transition-colors hover:text-[#F4F4F5]"
        >
          Abdullah Siddique
        </a>
        <div className="flex items-center gap-2.5">
          <a
            href="https://thermofleet-ev-production.up.railway.app/"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-emerald-400"
          >
            Live
          </a>
          <a
            href="https://github.com/abdullah90907"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[#F4F4F5]"
          >
            GitHub
          </a>
          <a
            href="https://www.linkedin.com/in/mr-abdullah-siddique/"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-[#F4F4F5]"
          >
            LinkedIn
          </a>
        </div>
      </footer>
    </aside>
  );
}
