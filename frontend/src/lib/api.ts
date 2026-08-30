const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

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
  ThermalGridResponse,
  RouteComparisonResponse,
  AgentChatRequest,
  AgentChatResponse,
  Coordinate,
} from "@/types";

export async function fetchHealth(): Promise<{
  status: string;
  version: string;
  service: string;
}> {
  return request("/api/v1/health");
}

export async function fetchThermalGrid(
  bbox?: number[],
): Promise<ThermalGridResponse> {
  return request("/api/v1/thermal/test-grid", {
    method: "POST",
    body: JSON.stringify(bbox ? { bbox, resolution: "20m" } : {}),
  });
}

export async function calculateRoute(
  origin: Coordinate,
  destination: Coordinate,
  vehicleBattery = 75.0,
  maxThreshold = 35.0,
): Promise<RouteComparisonResponse> {
  return request("/api/v1/route/calculate", {
    method: "POST",
    body: JSON.stringify({
      origin,
      destination,
      vehicle_battery_kwh: vehicleBattery,
      max_ambient_threshold_c: maxThreshold,
    }),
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
