"use client";

import React from "react";
import {
  Zap,
  Globe,
  Wifi,
  WifiOff,
  MapPin,
} from "lucide-react";

interface NavbarProps {
  apiOnline: boolean;
  onSelectCity?: (lat: number, lng: number) => void;
}

/* ── Brand SVG Icons ──────────────────────────────────────────── */
function GithubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
    </svg>
  );
}

function LinkedinIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
    </svg>
  );
}

const cityPresets = [
  { label: "Phoenix, AZ", lat: 33.4484, lng: -112.074 },
  { label: "Tempe, AZ", lat: 33.4255, lng: -111.9400 },
  { label: "Scottsdale, AZ", lat: 33.4942, lng: -111.9261 },
];

export default function Navbar({ apiOnline, onSelectCity }: NavbarProps) {
  return (
    <nav className="glass relative z-50 flex items-center justify-between border-b border-slate-800/80 px-5 py-2.5"
         style={{ borderRadius: 0 }}>
      {/* Left — Logo */}
      <div className="flex items-center gap-3">
        <div className="relative flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-500 to-cyan-600 shadow-lg shadow-cyan-500/20">
          <Zap className="h-5 w-5 text-white" strokeWidth={2.5} />
          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 pulse-dot" />
        </div>
        <div className="flex flex-col">
          <span className="text-sm font-bold tracking-tight text-white">
            Thermo<span className="text-cyan-400">Fleet</span>{" "}
            <span className="text-amber-400">EV</span>
          </span>
          <span className="text-[10px] font-medium tracking-wider text-slate-500 uppercase">
            Microclimate Navigation Engine
          </span>
        </div>
      </div>

      {/* Center — City Selector + API Status */}
      <div className="flex items-center gap-4">
        {/* City Selector */}
        <div className="flex items-center gap-1.5">
          <MapPin className="h-3.5 w-3.5 text-slate-500" />
          <select
            className="glass-sm cursor-pointer border-0 bg-transparent px-2 py-1 text-xs font-medium text-slate-300 outline-none focus:ring-1 focus:ring-cyan-500/40"
            defaultValue={0}
            onChange={(e) => {
              const idx = parseInt(e.target.value, 10);
              const city = cityPresets[idx];
              if (city && onSelectCity) {
                onSelectCity(city.lat, city.lng);
              }
            }}
          >
            {cityPresets.map((city, i) => (
              <option key={i} value={i} className="bg-slate-900 text-slate-200">
                {city.label}
              </option>
            ))}
          </select>
        </div>

        {/* API Status */}
        <div className="flex items-center gap-2">
          {apiOnline ? (
            <>
              <div className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 pulse-dot" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </div>
              <Wifi className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-[11px] font-medium text-emerald-400">
                FortyGuard LIVE
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex h-2 w-2 rounded-full bg-red-500" />
              <WifiOff className="h-3.5 w-3.5 text-red-400" />
              <span className="text-[11px] font-medium text-red-400">
                Offline
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right — Developer Profile */}
      <div className="flex items-center gap-3">
        <div className="mr-1 hidden flex-col items-end sm:flex">
          <span className="text-[11px] font-semibold text-slate-300">
            Abdullah Siddique
          </span>
          <span className="text-[9px] font-medium tracking-wider text-slate-500 uppercase">
            FortyGuard Hackathon 2026
          </span>
        </div>
        <a
          href="https://abdullah-siddique-dev.netlify.app/"
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-800/80 text-slate-400 transition-all hover:bg-cyan-500/20 hover:text-cyan-400"
          title="Portfolio"
        >
          <Globe className="h-3.5 w-3.5" />
        </a>
        <a
          href="https://github.com/abdullah90907/ThermoFleet-EV"
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-800/80 text-slate-400 transition-all hover:bg-cyan-500/20 hover:text-cyan-400"
          title="GitHub"
        >
          <GithubIcon className="h-3.5 w-3.5" />
        </a>
        <a
          href="https://www.linkedin.com/in/mr-abdullah-siddique/"
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-800/80 text-slate-400 transition-all hover:bg-cyan-500/20 hover:text-cyan-400"
          title="LinkedIn"
        >
          <LinkedinIcon className="h-3.5 w-3.5" />
        </a>
      </div>
    </nav>
  );
}
