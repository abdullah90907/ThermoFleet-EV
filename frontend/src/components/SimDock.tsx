"use client";

import React from "react";
import { Pause, Play, RotateCcw, Navigation } from "lucide-react";
import { formatClock } from "@/lib/fleetSim";
import type { LiveVehicleState, VehicleDispatchPlan } from "@/types";

interface SimDockProps {
  disabled: boolean;
  simRunning: boolean;
  simSpeed: number;
  simTimeS: number;
  maxShiftS: number;
  activePlan: VehicleDispatchPlan | null;
  activeState: LiveVehicleState | undefined;
  followEv: boolean;
  onTogglePlay: () => void;
  onReset: () => void;
  onSetSpeed: (speed: number) => void;
  onScrub: (t: number) => void;
  onToggleFollow: () => void;
}

const SPEEDS = [1, 5, 15, 30];

export default function SimDock({
  disabled,
  simRunning,
  simSpeed,
  simTimeS,
  maxShiftS,
  activePlan,
  activeState,
  followEv,
  onTogglePlay,
  onReset,
  onSetSpeed,
  onScrub,
  onToggleFollow,
}: SimDockProps) {
  const isDone = maxShiftS > 0 && simTimeS >= maxShiftS - 0.5;
  const pct = maxShiftS > 0 ? Math.min(100, (simTimeS / maxShiftS) * 100) : 0;

  return (
    <div
      role="region"
      aria-label="Shift simulation controls"
      className="pointer-events-auto absolute bottom-4 left-1/2 z-20 w-[min(560px,calc(100%-400px))] min-w-[320px] -translate-x-1/2 rounded-xl border border-white/[0.12] bg-[#111114]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-md"
    >
      {/* Top row: transport controls + live plain-English status */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={disabled}
            aria-label={simRunning ? "Pause simulation" : "Play simulation"}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-emerald-500 text-[#09090B] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-emerald-400 disabled:opacity-35"
          >
            {simRunning ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
          </button>

          <button
            type="button"
            onClick={onReset}
            disabled={disabled}
            aria-label="Reset simulation"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/[0.12] bg-[#09090B] text-[#E4E4E7] transition-colors hover:border-white/[0.25] focus-visible:outline-2 focus-visible:outline-emerald-400 disabled:opacity-35"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Speed pills */}
        <div className="flex items-center rounded-lg border border-white/[0.1] bg-[#09090B] p-0.5">
          {SPEEDS.map((spd) => (
            <button
              key={spd}
              type="button"
              onClick={() => onSetSpeed(spd)}
              aria-pressed={simSpeed === spd}
              className={`cursor-pointer rounded-md px-2 py-1 font-mono text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
                simSpeed === spd
                  ? "bg-white/[0.14] text-[#F4F4F5]"
                  : "text-[#A1A1AA] hover:text-[#F4F4F5]"
              }`}
            >
              {spd}x
            </button>
          ))}
        </div>

        {/* Live event readout */}
        <div className="min-w-0 flex-1 text-[12px]">
          {activePlan && activeState ? (
            <div className="flex items-center gap-2 truncate">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: activePlan.color }}
              />
              <span className="font-mono font-semibold text-[#F4F4F5]">
                {activePlan.label}
              </span>
              <span className="truncate text-[#CBD5E1]">
                {activeState.phase === "completed"
                  ? "Shift complete · Returned to depot"
                  : activeState.phase === "charging"
                  ? `Charging (${activeState.activeStopLabel})`
                  : `→ ${activeState.activeStopLabel}`}
              </span>
            </div>
          ) : (
            <span className="text-[#A1A1AA]">Press Optimize to start shift simulation</span>
          )}
        </div>

        {/* Follow camera toggle */}
        <button
          type="button"
          onClick={onToggleFollow}
          aria-pressed={followEv}
          title="Follow selected vehicle in 3D"
          className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-emerald-400 ${
            followEv
              ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
              : "border-white/[0.1] bg-[#09090B] text-[#CBD5E1] hover:border-white/[0.22]"
          }`}
        >
          <Navigation className="h-3 w-3" />
          <span className="hidden sm:inline">Follow</span>
        </button>

        {/* Clock */}
        <div className="shrink-0 font-mono text-[12px] tabular-nums">
          <span className={isDone ? "font-semibold text-emerald-400" : "text-[#F4F4F5]"}>
            {formatClock(simTimeS)}
          </span>
          <span className="text-[#A1A1AA]"> / {formatClock(maxShiftS)}</span>
        </div>
      </div>

      {/* Scrubber */}
      <div className="mt-2.5 flex items-center gap-2">
        <input
          type="range"
          aria-label="Simulation timeline scrubber"
          min={0}
          max={Math.max(1, maxShiftS)}
          step={1}
          value={Math.min(simTimeS, Math.max(1, maxShiftS))}
          onChange={(e) => onScrub(parseFloat(e.target.value))}
          className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/[0.12] accent-[#10B981]"
        />
        <span className="w-9 text-right font-mono text-[10px] tabular-nums text-[#A1A1AA]">
          {pct.toFixed(0)}%
        </span>
      </div>
    </div>
  );
}
