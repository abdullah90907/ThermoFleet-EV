"use client";

import React from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Loader2, Sun } from "lucide-react";
import type {
  FleetVehicle,
  RouteComparisonResponse,
  ThermalCell,
  ThermalForecastResponse,
} from "@/types";

interface TelemetryPanelProps {
  routeData: RouteComparisonResponse | null;
  loading: boolean;
  fleetVehicles: FleetVehicle[];
  selectedVehicle: string | null;
  onSelectVehicle: (id: string) => void;
  thermalCells: ThermalCell[];
  timeOfDay: number;
  onTimeChange: (hour: number) => void;
  forecast: ThermalForecastResponse | null;
  forecastLoading: boolean;
  heatwaveReplay: boolean;
}

function formatHour(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}`;
}

function formatTime(s: number): string {
  const min = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

interface ForecastChartDatum {
  hour: string;
  p10: number;
  p50: number;
  band: number;
  p90: number;
}

export default function TelemetryPanel({
  routeData,
  loading,
  fleetVehicles,
  selectedVehicle,
  onSelectVehicle,
  thermalCells,
  timeOfDay,
  onTimeChange,
  forecast,
  forecastLoading,
  heatwaveReplay,
}: TelemetryPanelProps) {
  const avgSurfaceTemp =
    thermalCells.length > 0
      ? thermalCells.reduce((s, c) => s + c.temperature_c, 0) / thermalCells.length
      : 0;
  const maxSurfaceTemp =
    thermalCells.length > 0
      ? Math.max(...thermalCells.map((c) => c.temperature_c))
      : 0;
  const ambientTemp = avgSurfaceTemp > 0 ? Math.max(-5, avgSurfaceTemp - 4.5) : 0;

  const energySaved = routeData?.energy_saved_kwh ?? 0;
  const stressReduction = routeData?.degradation_reduction_percent ?? 0;
  const highStress = maxSurfaceTemp > 35;

  const chartData: ForecastChartDatum[] = (forecast?.forecast ?? []).map((pt, idx, arr) => {
    // In Heatwave Replay, align forecast median curve with the 44°C summer replay peak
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

  const chartMin =
    chartData.length > 0 ? Math.floor(Math.min(...chartData.map((d) => d.p10)) - 2) : 0;
  const chartMax =
    chartData.length > 0 ? Math.ceil(Math.max(...chartData.map((d) => d.p90)) + 2) : 50;

  return (
    <aside className="flex h-full w-[340px] shrink-0 flex-col gap-3 overflow-y-auto border-r border-white/[0.08] bg-[#111114] p-3.5 pb-20 text-[#F4F4F5]">
      {/* Section: KPI Metrics */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Thermal Telemetry
          </h2>
          {heatwaveReplay && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-400">
              44°C Replay
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#A1A1AA]">
              Ambient
            </div>
            <div
              className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                ambientTemp > 35 ? "text-amber-400" : "text-[#F4F4F5]"
              }`}
            >
              {ambientTemp.toFixed(1)}°C
            </div>
          </div>

          <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#A1A1AA]">
              Peak Surface
            </div>
            <div
              className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                maxSurfaceTemp >= 40
                  ? "text-red-400"
                  : maxSurfaceTemp > 35
                  ? "text-amber-400"
                  : "text-[#F4F4F5]"
              }`}
            >
              {maxSurfaceTemp.toFixed(1)}°C
            </div>
          </div>

          <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#A1A1AA]">
              Energy Saved
            </div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-400">
              {energySaved.toFixed(3)}
              <span className="ml-1 text-[11px] font-normal text-[#A1A1AA]">kWh</span>
            </div>
          </div>

          <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
            <div className="text-[10px] uppercase tracking-wider text-[#A1A1AA]">
              Battery Stress
            </div>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono text-xl font-semibold tabular-nums">
              <span className={stressReduction > 0 ? "text-emerald-400" : "text-[#F4F4F5]"}>
                -{stressReduction.toFixed(1)}%
              </span>
            </div>
            <div
              className={`mt-0.5 text-[10px] ${
                highStress ? "text-amber-400" : "text-[#A1A1AA]"
              }`}
            >
              {highStress ? "High load (>35°C)" : "Nominal range"}
            </div>
          </div>
        </div>
      </div>

      {/* Section: Solar Time Scrubber */}
      <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#A1A1AA]">
            <Sun className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span>Solar Hour</span>
          </div>
          <span className="font-mono text-[12px] font-semibold tabular-nums text-[#F4F4F5]">
            {formatHour(timeOfDay)}
          </span>
        </div>
        <input
          type="range"
          min="8"
          max="18"
          step="0.5"
          value={timeOfDay}
          onChange={(e) => onTimeChange(parseFloat(e.target.value))}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.1] accent-[#10B981]"
        />
        <div className="mt-1.5 flex justify-between font-mono text-[10px] text-[#A1A1AA]">
          <span>08:00</span>
          <span>13:00</span>
          <span>18:00</span>
        </div>
      </div>

      {/* Section: 12h Chronos-2 Forecast */}
      <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
            12h Forecast
          </span>
          <span className="font-mono text-[10px] text-[#A1A1AA]">
            {heatwaveReplay ? "44°C replay · p10–p90" : `${forecast?.forecast_source ?? "SIM"} · p10–p90`}
          </span>
        </div>

        {forecastLoading ? (
          <div className="flex h-36 items-center justify-center gap-2 text-[11px] text-[#A1A1AA]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            <span>Loading forecast…</span>
          </div>
        ) : chartData.length > 0 ? (
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis
                  dataKey="hour"
                  tick={{ fill: "#A1A1AA", fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  interval={2}
                />
                <YAxis
                  width={34}
                  tick={{ fill: "#A1A1AA", fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => `${Math.round(v)}°`}
                  domain={[chartMin, chartMax]}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#111114",
                    border: "1px solid rgba(255,255,255,0.12)",
                    borderRadius: "6px",
                    fontSize: "11px",
                    color: "#F4F4F5",
                  }}
                  formatter={(val, name) => {
                    const num = typeof val === "number" ? val.toFixed(1) : String(val);
                    if (name === "p50") return [`${num}°C`, "Median (p50)"];
                    if (name === "p90") return [`${num}°C`, "Upper (p90)"];
                    if (name === "p10") return [`${num}°C`, "Lower (p10)"];
                    return [`${num}°C`, String(name)];
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="p10"
                  stackId="ci"
                  stroke="none"
                  fill="transparent"
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="band"
                  stackId="ci"
                  stroke="none"
                  fill="#10B981"
                  fillOpacity={0.14}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="p50"
                  stroke="#10B981"
                  strokeWidth={2}
                  fill="none"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="flex h-28 items-center justify-center text-[11px] text-[#A1A1AA]">
            Forecast unavailable
          </div>
        )}
      </div>

      {/* Section: Route Comparison */}
      <div className="rounded-md border border-white/[0.08] bg-[#09090B] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Route Delta
          </span>
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />}
        </div>

        {routeData ? (
          <div className="space-y-1.5 font-mono text-[11px]">
            <div className="flex items-center justify-between text-[#A1A1AA]">
              <span>Shortest</span>
              <span>
                {formatTime(routeData.fastest_route.total_time_seconds)} ·{" "}
                <span
                  className={
                    routeData.fastest_route.average_temperature_c > 35
                      ? "text-amber-400"
                      : "text-[#F4F4F5]"
                  }
                >
                  {routeData.fastest_route.average_temperature_c.toFixed(1)}°C
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between text-[#F4F4F5]">
              <span className="text-emerald-400">Optimal</span>
              <span>
                {formatTime(routeData.cool_route.total_time_seconds)} ·{" "}
                <span className="text-emerald-400">
                  {routeData.cool_route.average_temperature_c.toFixed(1)}°C
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-white/[0.08] pt-1.5 text-[#A1A1AA]">
              <span>Time Delta</span>
              <span className="text-[#F4F4F5]">
                {routeData.time_difference_seconds >= 0 ? "+" : ""}
                {Math.round(routeData.time_difference_seconds)}s
              </span>
            </div>
            <p className="border-t border-white/[0.06] pt-2 font-sans text-[11px] leading-relaxed text-[#A1A1AA]">
              {routeData.recommendation}
            </p>
          </div>
        ) : (
          <div className="text-[11px] text-[#A1A1AA]">Calculating routes…</div>
        )}
      </div>

      {/* Section: Fleet Units */}
      <div>
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
          Fleet Units ({fleetVehicles.length})
        </div>
        <div className="space-y-1.5">
          {fleetVehicles.map((v) => {
            const selected = selectedVehicle === v.id;
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => onSelectVehicle(v.id)}
                className={`flex w-full cursor-pointer items-center justify-between rounded-md border px-3 py-2 text-left transition-colors ${
                  selected
                    ? "border-emerald-500/40 bg-emerald-500/10"
                    : "border-white/[0.08] bg-[#09090B] hover:border-white/[0.16]"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      v.status === "charging"
                        ? "bg-amber-400"
                        : v.batteryTemp > 38
                        ? "bg-red-400"
                        : "bg-emerald-400"
                    }`}
                  />
                  <div>
                    <div className="font-mono text-[12px] font-medium text-[#F4F4F5]">
                      {v.label}
                    </div>
                    <div className="text-[10px] uppercase text-[#A1A1AA]">{v.status}</div>
                  </div>
                </div>
                <div className="text-right font-mono text-[11px] tabular-nums">
                  <div className="text-[#F4F4F5]">{v.batterySoc.toFixed(0)}%</div>
                  <div className={v.batteryTemp > 38 ? "text-amber-400" : "text-[#A1A1AA]"}>
                    {v.batteryTemp.toFixed(1)}°C
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
