import type {
  Coordinate,
  LiveVehicleState,
  ManifestStop,
  TelemetrySample,
  VehicleConfig,
  VehicleDispatchPlan,
} from "@/types";

/* ── Default Vehicle Fleet Configurations ───────────────────────── */
export const DEFAULT_VEHICLES: VehicleConfig[] = [
  {
    id: "ev-401",
    label: "EV-401",
    battery_kwh: 75,
    initial_soc: 86,
    max_pack_temp_c: 42,
    color: "#10B981", // Emerald
  },
  {
    id: "ev-402",
    label: "EV-402",
    battery_kwh: 68,
    initial_soc: 74,
    max_pack_temp_c: 41,
    color: "#38BDF8", // Sky blue
  },
  {
    id: "ev-403",
    label: "EV-403",
    battery_kwh: 82,
    initial_soc: 90,
    max_pack_temp_c: 43,
    color: "#A78BFA", // Soft violet
  },
];

/* ── Realistic City Presets (Depot + Multi-Stop Manifests) ──────── */
export interface CityManifestPreset {
  city: string;
  depot: Coordinate;
  bbox: number[];
  stops: ManifestStop[];
}

export const CITY_MANIFESTS: Record<string, CityManifestPreset> = {
  "Phoenix, AZ": {
    city: "Phoenix, AZ",
    depot: { latitude: 33.4484, longitude: -112.074 },
    bbox: [33.428, -112.098, 33.485, -112.036],
    stops: [
      { id: "stop-1", label: "Roosevelt Row", coordinate: { latitude: 33.4589, longitude: -112.0706 }, priority: "high" },
      { id: "stop-2", label: "Encanto Park", coordinate: { latitude: 33.4712, longitude: -112.0844 }, priority: "normal" },
      { id: "stop-3", label: "Midtown Tower", coordinate: { latitude: 33.4775, longitude: -112.0672 }, priority: "normal" },
      { id: "stop-4", label: "Coronado Hub", coordinate: { latitude: 33.4678, longitude: -112.0548 }, priority: "high" },
      { id: "stop-5", label: "Eastlake Med", coordinate: { latitude: 33.4535, longitude: -112.0521 }, priority: "normal" },
      { id: "stop-6", label: "Warehouse South", coordinate: { latitude: 33.4392, longitude: -112.0635 }, priority: "normal" },
    ],
  },
  "Tempe, AZ": {
    city: "Tempe, AZ",
    depot: { latitude: 33.4255, longitude: -111.94 },
    bbox: [33.404, -111.964, 33.448, -111.912],
    stops: [
      { id: "stop-1", label: "Mill Ave North", coordinate: { latitude: 33.4312, longitude: -111.9396 }, priority: "high" },
      { id: "stop-2", label: "ASU Research", coordinate: { latitude: 33.4182, longitude: -111.9228 }, priority: "normal" },
      { id: "stop-3", label: "Tempe Beach", coordinate: { latitude: 33.4326, longitude: -111.9488 }, priority: "normal" },
      { id: "stop-4", label: "University Ctr", coordinate: { latitude: 33.4222, longitude: -111.9545 }, priority: "high" },
      { id: "stop-5", label: "Broadway East", coordinate: { latitude: 33.4078, longitude: -111.9295 }, priority: "normal" },
      { id: "stop-6", label: "Rural Corridor", coordinate: { latitude: 33.4342, longitude: -111.9254 }, priority: "normal" },
    ],
  },
  "Scottsdale, AZ": {
    city: "Scottsdale, AZ",
    depot: { latitude: 33.4942, longitude: -111.9261 },
    bbox: [33.472, -111.95, 33.516, -111.9],
    stops: [
      { id: "stop-1", label: "Fashion Square", coordinate: { latitude: 33.5021, longitude: -111.9288 }, priority: "high" },
      { id: "stop-2", label: "Civic Center", coordinate: { latitude: 33.4932, longitude: -111.9195 }, priority: "normal" },
      { id: "stop-3", label: "Old Town South", coordinate: { latitude: 33.4855, longitude: -111.9262 }, priority: "normal" },
      { id: "stop-4", label: "Indian Bend", coordinate: { latitude: 33.5095, longitude: -111.9142 }, priority: "high" },
      { id: "stop-5", label: "Thomas Plaza", coordinate: { latitude: 33.4801, longitude: -111.9378 }, priority: "normal" },
      { id: "stop-6", label: "Hayden Park", coordinate: { latitude: 33.4978, longitude: -111.9089 }, priority: "normal" },
    ],
  },
};

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m.toString().padStart(2, "0")}:${rem.toString().padStart(2, "0")}`;
}

export function getMaxShiftDuration(plans: VehicleDispatchPlan[]): number {
  if (plans.length === 0) return 0;
  return Math.max(...plans.map((p) => p.total_time_s), 0);
}

/* ── Binary-Search Interpolation Along Route Timestamps ─────────── */
function interpolatePosition(
  coords: Coordinate[],
  timestamps: number[],
  t: number,
): [number, number] {
  if (coords.length === 0) return [-112.074, 33.4484];
  if (coords.length === 1 || timestamps.length !== coords.length) {
    return [coords[0].longitude, coords[0].latitude];
  }
  if (t <= timestamps[0]) return [coords[0].longitude, coords[0].latitude];
  const last = coords.length - 1;
  if (t >= timestamps[last]) return [coords[last].longitude, coords[last].latitude];

  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timestamps[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = Math.max(1e-6, timestamps[hi] - timestamps[lo]);
  const frac = (t - timestamps[lo]) / span;
  const a = coords[lo];
  const b = coords[hi];
  return [
    a.longitude + (b.longitude - a.longitude) * frac,
    a.latitude + (b.latitude - a.latitude) * frac,
  ];
}

function interpolateTelemetry(
  timeline: TelemetrySample[],
  t: number,
): TelemetrySample {
  if (timeline.length === 0) {
    return {
      t_seconds: 0,
      distance_m: 0,
      soc_percent: 85,
      pack_temp_c: 32,
      surface_temp_c: 35,
      baseline_pack_temp_c: 32,
      baseline_surface_temp_c: 35,
      hvac_kw: 0,
      speed_kph: 0,
      phase: "idle" as TelemetrySample["phase"],
    };
  }
  if (t <= timeline[0].t_seconds) return timeline[0];
  const last = timeline[timeline.length - 1];
  if (t >= last.t_seconds) return { ...last, phase: "completed", speed_kph: 0, hvac_kw: 0 };

  let lo = 0;
  let hi = timeline.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t_seconds <= t) lo = mid;
    else hi = mid;
  }
  const a = timeline[lo];
  const b = timeline[hi];
  const span = Math.max(1e-6, b.t_seconds - a.t_seconds);
  const f = (t - a.t_seconds) / span;
  const lerp = (x: number, y: number) => parseFloat((x + (y - x) * f).toFixed(1));
  return {
    t_seconds: t,
    distance_m: lerp(a.distance_m, b.distance_m),
    soc_percent: lerp(a.soc_percent, b.soc_percent),
    pack_temp_c: lerp(a.pack_temp_c, b.pack_temp_c),
    surface_temp_c: lerp(a.surface_temp_c, b.surface_temp_c),
    baseline_pack_temp_c: lerp(a.baseline_pack_temp_c, b.baseline_pack_temp_c),
    baseline_surface_temp_c: lerp(a.baseline_surface_temp_c, b.baseline_surface_temp_c),
    hvac_kw: lerp(a.hvac_kw, b.hvac_kw),
    speed_kph: lerp(a.speed_kph, b.speed_kph),
    phase: b.phase,
  };
}

/* ── Finite Trip State Evaluator (No Infinite % 1 Loop) ─────────── */
export function evaluateVehicleState(
  plan: VehicleDispatchPlan,
  simTimeS: number,
): LiveVehicleState {
  const duration = Math.max(1, plan.total_time_s);
  const clampedT = Math.max(0, Math.min(duration, simTimeS));
  const [lng, lat] = interpolatePosition(
    plan.route_coordinates,
    plan.route_timestamps_s,
    clampedT,
  );
  const sample = interpolateTelemetry(plan.timeline, clampedT);

  const completedStopIds: string[] = [];
  let activeStopLabel = "Depot Start";
  for (const s of plan.stops_ordered) {
    if (s.kind === "depot_start") continue;
    if (clampedT >= s.eta_seconds - 0.5) {
      completedStopIds.push(s.id);
    } else if (activeStopLabel === "Depot Start") {
      activeStopLabel = s.kind === "charger" ? `Charging · ${s.label}` : s.label;
    }
  }
  const done = clampedT >= duration - 0.5;
  if (done) activeStopLabel = "Returned to Depot";

  return {
    vehicleId: plan.vehicle_id,
    lng,
    lat,
    progress: clampedT / duration,
    soc: sample.soc_percent,
    packTemp: sample.pack_temp_c,
    surfaceTemp: sample.surface_temp_c,
    hvacKw: sample.hvac_kw,
    speedKph: done ? 0 : sample.speed_kph,
    phase: done ? "completed" : sample.phase,
    completedStopIds,
    activeStopLabel,
  };
}
