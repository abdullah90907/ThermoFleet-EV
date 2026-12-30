const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000"
).replace(/\/+$/, "");

/* ── Generic fetcher ─────────────────────────────────────────── */

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const url = `${API_BASE}${path}`;
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API ${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

/* ── Endpoint wrappers ───────────────────────────────────────── */

import type {
  HealthResponse,
  ThermalGridResponse,
  ThermalForecastResponse,
  RouteComparisonResponse,
  DispatchOptimizeRequest,
  DispatchOptimizeResponse,
  BenchmarkResponse,
  AgentChatRequest,
  AgentChatResponse,
  Coordinate,
} from "@/types";

export async function fetchHealth(): Promise<HealthResponse> {
  return request("/api/v1/health");
}

export async function fetchThermalGrid(
  bbox?: number[],
  city?: string,
  heatwaveReplay = false,
): Promise<ThermalGridResponse> {
  const payload: Record<string, unknown> = {
    heatwave_replay: heatwaveReplay,
  };
  if (bbox) {
    payload.bbox = bbox;
    payload.resolution = "20m";
  }
  if (city) {
    payload.city = city;
  }
  return request("/api/v1/thermal/test-grid", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchThermalForecast(
  city = "Phoenix",
): Promise<ThermalForecastResponse> {
  const params = new URLSearchParams({ city });
  return request(`/api/v1/thermal/forecast?${params.toString()}`);
}

export async function calculateRoute(
  origin: Coordinate,
  destination: Coordinate,
  vehicleBattery = 75.0,
  maxThreshold = 35.0,
  hour?: number,
  heatwaveReplay = false,
): Promise<RouteComparisonResponse> {
  const body: Record<string, unknown> = {
    origin,
    destination,
    vehicle_battery_kwh: vehicleBattery,
    max_ambient_threshold_c: maxThreshold,
    heatwave_replay: heatwaveReplay,
  };
  if (typeof hour === "number" && Number.isFinite(hour)) {
    body.hour = Math.max(0, Math.min(23, Math.round(hour)));
  }
  return request("/api/v1/route/calculate", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function dispatchAgent(
  payload: AgentChatRequest,
): Promise<AgentChatResponse> {
  return request("/api/v1/agent/dispatch", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function chatAgent(
  payload: AgentChatRequest,
): Promise<AgentChatResponse> {
  return request("/api/v1/agent/chat", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function optimizeDispatch(
  payload: DispatchOptimizeRequest,
): Promise<DispatchOptimizeResponse> {
  return request("/api/v1/dispatch/optimize", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchBenchmark(
  city = "Phoenix, AZ",
  nTrips = 12,
  seed = 42,
  heatwaveReplay = true,
): Promise<BenchmarkResponse> {
  const q = new URLSearchParams({
    city,
    n_trips: String(nTrips),
    seed: String(seed),
    heatwave_replay: String(heatwaveReplay),
  });
  return request(`/api/v1/research/benchmark?${q.toString()}`);
}
