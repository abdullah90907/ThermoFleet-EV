"use client";

import React from "react";
import { Flame, Globe, MapPin, Zap } from "lucide-react";
import type { DataSource } from "@/types";

interface NavbarProps {
  apiOnline: boolean;
  dataSource?: DataSource;
  agentSource?: DataSource;
  forecastSource?: DataSource;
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
  agentSource = "OFFLINE",
  forecastSource = "FALLBACK",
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

      {/* Right Links + Status Dot */}
      <div className="flex items-center gap-2">
        <div className="hidden items-center gap-1 rounded-md border border-white/[0.08] bg-[#111114] px-1.5 py-1 lg:flex">
          <a
            href="https://github.com/abdullah90907"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub profile"
            title="GitHub — abdullah90907"
            className="rounded p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
          </a>
          <a
            href="https://www.linkedin.com/in/mr-abdullah-siddique/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="LinkedIn profile"
            title="LinkedIn — Abdullah Siddique"
            className="rounded p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
              <path d="M19 3A2 2 0 0 1 21 5v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77Z" />
            </svg>
          </a>
          <a
            href="https://abdullahsiddique.cv/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Portfolio website"
            title="Portfolio — abdullahsiddique.cv"
            className="rounded p-1 text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            <Globe className="h-3.5 w-3.5" />
          </a>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            title={`Weather/grid source: ${statusMeta.label}`}
            className="flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#111114] px-2 py-1"
          >
            <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
            <span className={`font-mono text-[10px] font-semibold tracking-wider ${statusMeta.text}`}>
              {statusMeta.label}
            </span>
          </div>
          {apiOnline && (
            <div
              title={`AI Agent: ${agentSource} | 12h Forecast: ${forecastSource}`}
              className="hidden items-center gap-1 rounded-md border border-white/[0.08] bg-[#111114] px-2 py-1 font-mono text-[10px] xl:flex"
            >
              <span className={agentSource === "LIVE" ? "text-emerald-400" : "text-amber-400"}>
                AI:{agentSource === "LIVE" ? "LIVE" : "FB"}
              </span>
              <span className="text-white/20">·</span>
              <span className={forecastSource === "LIVE" ? "text-emerald-400" : "text-amber-400"}>
                FC:{forecastSource === "LIVE" ? "LIVE" : "FB"}
              </span>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
