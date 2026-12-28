/* ── ThermoFleet EV API Response Types ───────────────────────────── */

export type DataSource = "LIVE" | "SIM" | "FALLBACK" | "OFFLINE";

export interface GeoJsonFeature {
  type: "Feature";
  geometry: {
    type: string;
    coordinates: number[][] | number[];
  };
  properties: Record<string, unknown>;
}

export interface HealthResponse {
  status: string;
  version: string;
  service: string;
  data_source?: DataSource;
  provider?: string;
  agent_source?: DataSource;
}

export interface Coordinate {
  latitude: number;
  longitude: number;
}

export interface ThermalCell {
  latitude: number;
  longitude: number;
  temperature_c: number;
  persistence_hours: number;
  exceedance_flag: boolean;
}

export interface ThermalGridResponse {
  location: string;
  resolution: string;
  total_cells: number;
  cells: ThermalCell[];
  data_source?: DataSource;
}

export interface ThermalForecastPoint {
  hour: string;
  timestamp: string;
  p10: number;
  p50: number;
  p90: number;
}

export interface ThermalForecastResponse {
  city: string;
  model: string;
  data_source: DataSource;
  forecast_source: DataSource;
  horizon_hours: number;
  forecast: ThermalForecastPoint[];
}

export interface RoutePathSummary {
  total_distance_meters: number;
  total_time_seconds: number;
  average_temperature_c: number;
  max_temperature_c: number;
  battery_cooling_energy_kwh: number;
  thermal_exposure_score: number;
  path_coordinates: Coordinate[];
  geojson: GeoJsonFeature;
}

export interface RouteComparisonResponse {
  fastest_route: RoutePathSummary;
  cool_route: RoutePathSummary;
  energy_saved_kwh: number;
  degradation_reduction_percent: number;
  time_difference_seconds: number;
  recommendation: string;
  data_source?: DataSource;
}

export interface ToolExecutionLog {
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_output: string;
}

export interface DispatchRecommendation {
  recommended_route_type: string;
  energy_savings_kwh: number;
  driver_safety_status: string;
  charging_depot_status: string;
  operational_summary: string;
}

export interface AgentChatResponse {
  response_text: string;
  recommendation: DispatchRecommendation | null;
  tool_logs: ToolExecutionLog[];
}

export interface AgentChatRequest {
  message: string;
  origin?: Coordinate;
  destination?: Coordinate;
  conversation_id?: string;
}

/* ── Fleet Simulation Types ─────────────────────────────────────── */

export interface DeliveryStop {
  id: number;
  label: string;
  coordinate: Coordinate;
  completed: boolean;
}

export interface FleetVehicle {
  id: string;
  label: string;
  batteryTemp: number;
  batterySoc: number;
  hvacPowerKw: number;
  speed: number;
  currentPosition: Coordinate;
  routeCoordinates: Coordinate[];
  routeProgress: number; // 0–1 interpolation factor
  deliveryStops: DeliveryStop[];
  status: "en-route" | "charging" | "idle";
  color: string;
}
