"use client";

import React from "react";
import {
  Route,
  Thermometer,
  Clock,
  Ruler,
  BatteryCharging,
  ChevronDown,
} from "lucide-react";
import type { RouteComparisonResponse } from "@/types";

interface RouteDetailsProps {
  routeData: RouteComparisonResponse;
}

function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m.toFixed(0)} m`;
}

function formatTime(s: number): string {
  const min = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

function RouteSummaryCard({
  title,
  color,
  route,
}: {
  title: string;
  color: "red" | "cyan";
  route: RouteComparisonResponse["fastest_route"];
}) {
  const accent = color === "red" ? "text-red-400" : "text-cyan-400";
  const border =
    color === "red"
      ? "border-red-500/20"
      : "border-cyan-500/20 glow-border-cyan";

  return (
    <div className={`glass-sm p-3 ${border}`}>
      <div className="mb-2 flex items-center gap-2">
        <Route className={`h-3.5 w-3.5 ${accent}`} />
        <span className={`text-xs font-bold uppercase tracking-wider ${accent}`}>
          {title}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-[11px]">
        <div className="flex items-center gap-1.5 text-slate-400">
          <Ruler className="h-3 w-3" />
          <span>Distance</span>
        </div>
        <span className="mono text-right font-semibold text-slate-200">
          {formatDistance(route.total_distance_meters)}
        </span>

        <div className="flex items-center gap-1.5 text-slate-400">
          <Clock className="h-3 w-3" />
          <span>Time</span>
        </div>
        <span className="mono text-right font-semibold text-slate-200">
          {formatTime(route.total_time_seconds)}
        </span>

        <div className="flex items-center gap-1.5 text-slate-400">
          <Thermometer className="h-3 w-3" />
          <span>Avg Temp</span>
        </div>
        <span className="mono text-right font-semibold text-slate-200">
          {route.average_temperature_c}°C
        </span>

        <div className="flex items-center gap-1.5 text-slate-400">
          <Thermometer className="h-3 w-3 text-red-400" />
          <span>Max Temp</span>
        </div>
        <span className="mono text-right font-semibold text-red-300">
          {route.max_temperature_c}°C
        </span>

        <div className="flex items-center gap-1.5 text-slate-400">
          <BatteryCharging className="h-3 w-3" />
          <span>Cooling</span>
        </div>
        <span className="mono text-right font-semibold text-amber-300">
          {route.battery_cooling_energy_kwh} kWh
        </span>
      </div>
    </div>
  );
}

export default function RouteDetails({ routeData }: RouteDetailsProps) {
  return (
    <div className="glass flex max-h-[70vh] flex-col gap-3 overflow-y-auto p-3">
      {/* Header */}
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-500">
          Route Comparison
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-600" />
      </div>

      {/* Route cards */}
      <RouteSummaryCard
        title="🔴 Fastest Route"
        color="red"
        route={routeData.fastest_route}
      />
      <RouteSummaryCard
        title="🔵 Cool Route"
        color="cyan"
        route={routeData.cool_route}
      />

      {/* Recommendation */}
      <div className="glass-sm glow-border-cyan p-3">
        <span className="text-[10px] font-bold uppercase tracking-widest text-cyan-500">
          ⚡ Recommendation
        </span>
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
          {routeData.recommendation}
        </p>
      </div>
    </div>
  );
}
