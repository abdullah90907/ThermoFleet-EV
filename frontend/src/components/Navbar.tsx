"use client";

import React from "react";
import { Flame, MapPin, Zap } from "lucide-react";
import type { DataSource } from "@/types";

interface NavbarProps {
  apiOnline: boolean;
  dataSource?: DataSource;
  heatwaveReplay: boolean;
  onToggleHeatwave: (enabled: boolean) => void;
  onSelectCity?: (lat: number, lng: number, label: string) => void;
}

const CITY_PRESETS = [
  { label: "Phoenix, AZ", lat: 33.4484, lng: -112.074 },
  { label: "Tempe, AZ", lat: 33.4255, lng: -111.94 },
  { label: "Scottsdale, AZ", lat: 33.4942, lng: -111.9261 },
];

export default function Navbar({
  apiOnline,
  dataSource = "OFFLINE",
  heatwaveReplay,
  onToggleHeatwave,
  onSelectCity,
}: NavbarProps) {
  const effectiveSource: DataSource = apiOnline ? dataSource : "OFFLINE";

  const statusMeta =
    effectiveSource === "LIVE"
      ? { dot: "bg-emerald-500", text: "text-emerald-400", label: "LIVE" }
      : effectiveSource === "SIM"
      ? { dot: "bg-amber-500", text: "text-amber-400", label: "SIM" }
      : effectiveSource === "FALLBACK"
      ? { dot: "bg-amber-500", text: "text-amber-400", label: "FALLBACK" }
      : { dot: "bg-red-500", text: "text-red-400", label: "OFFLINE" };

  return (
    <header className="relative z-40 flex h-[52px] shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0B0D11] px-4">
      {/* Brand */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
          <Zap className="h-4 w-4" strokeWidth={2.2} />
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-[14px] font-semibold tracking-tight text-[#F4F4F5]">
            ThermoFleet EV
          </span>
          <span className="hidden text-[11px] text-[#A1A1AA] sm:inline">
            Thermal Routing
          </span>
        </div>
      </div>

      {/* Center Controls: City + Mode Toggle */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111114] px-2.5 py-1">
          <MapPin className="h-3.5 w-3.5 text-[#A1A1AA]" />
          <select
            aria-label="Select city"
            defaultValue={0}
            onChange={(e) => {
              const city = CITY_PRESETS[parseInt(e.target.value, 10)];
              if (city && onSelectCity) {
                onSelectCity(city.lat, city.lng, city.label);
              }
            }}
            className="cursor-pointer bg-transparent text-[12px] font-medium text-[#F4F4F5] outline-none"
          >
            {CITY_PRESETS.map((city, i) => (
              <option key={city.label} value={i} className="bg-[#111114] text-[#F4F4F5]">
                {city.label}
              </option>
            ))}
          </select>
        </div>

        {/* Live Weather vs Heatwave Replay Segmented Pill */}
        <div className="flex items-center rounded-md border border-white/[0.08] bg-[#111114] p-0.5 text-[11px] font-medium">
          <button
            type="button"
            onClick={() => onToggleHeatwave(false)}
            className={`cursor-pointer rounded px-2.5 py-1 transition-colors ${
              !heatwaveReplay
                ? "bg-emerald-500/15 text-emerald-400"
                : "text-[#A1A1AA] hover:text-[#F4F4F5]"
            }`}
          >
            Live Weather
          </button>
          <button
            type="button"
            onClick={() => onToggleHeatwave(true)}
            className={`flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 transition-colors ${
              heatwaveReplay
                ? "bg-amber-500/15 text-amber-400"
                : "text-[#A1A1AA] hover:text-[#F4F4F5]"
            }`}
          >
            <Flame className="h-3 w-3" />
            <span>Heatwave Replay (44°C)</span>
          </button>
        </div>
      </div>

      {/* Right Status Dot */}
      <div className="flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#111114] px-2.5 py-1">
        <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
        <span className={`font-mono text-[11px] font-semibold tracking-wider ${statusMeta.text}`}>
          {statusMeta.label}
        </span>
      </div>
    </header>
  );
}
