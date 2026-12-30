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
  forecast_source?: DataSource;
  charger_source?: DataSource;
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

export interface ForecastBacktest {
  status: string;
  method?: string;
  n_origins: number;
  n_points: number;
  mae_c: number | null;
  rmse_c: number | null;
  picp_80: number | null;
}

export interface ThermalForecastResponse {
  city: string;
  model: string;
  data_source: DataSource;
  forecast_source: DataSource;
  horizon_hours: number;
  forecast: ThermalForecastPoint[];
  backtest?: ForecastBacktest | null;
}

export interface BenchmarkSummary {
  n_trips: number;
  hybrid_diverge_rate_pct: number;
  uniform_live_diverge_rate_pct: number;
  mean_avg_temp_reduction_c: number;
  max_avg_temp_reduction_c: number;
  mean_peak_temp_reduction_c: number;
  mean_energy_saved_kwh: number;
  mean_time_delta_s: number;
  mean_arrhenius_stress_reduction_pct: number;
  mean_shortest_avg_temp_c: number;
  mean_cool_avg_temp_c: number;
  mean_shortest_max_temp_c: number;
  mean_cool_max_temp_c: number;
}

export interface BenchmarkResponse {
  city: string;
  seed: number;
  heatwave_replay: boolean;
  data_source: DataSource;
  generated_at: string;
  parameters: Record<string, number>;
  summary: BenchmarkSummary;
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

export interface WorkspaceAction {
  type: "set_heatwave" | "set_city" | "reoptimize" | "select_vehicle" | "sim_control" | "set_thermal_mode";
  enabled?: boolean;
  city?: string;
  vehicle_id?: string;
  action?: "play" | "pause" | "reset";
  speed?: number;
  mode?: "heatmap" | "hex3d" | "off";
}

export interface AgentChatResponse {
  response_text: string;
  recommendation: DispatchRecommendation | null;
  tool_logs: ToolExecutionLog[];
  workspace_actions?: WorkspaceAction[];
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

/* ── Multi-Stop Dispatch & Trip Simulation Types ────────────────── */

export interface ManifestStop {
  id: string;
  label: string;
  coordinate: Coordinate;
  priority: "normal" | "high";
}

export interface VehicleConfig {
  id: string;
  label: string;
  battery_kwh: number;
  initial_soc: number;
  max_pack_temp_c: number;
  color: string;
}

export interface PlannedStop {
  id: string;
  label: string;
  coordinate: Coordinate;
  kind: "depot_start" | "delivery" | "charger" | "depot_end";
  sequence: number;
  eta_seconds: number;
  surface_temp_c: number;
  pack_temp_c: number;
  soc_percent: number;
  charge_power_kw: number | null;
  throttled: boolean;
  dwell_seconds: number;
  reason: string | null;
}

export interface TelemetrySample {
  t_seconds: number;
  distance_m: number;
  soc_percent: number;
  pack_temp_c: number;
  surface_temp_c: number;
  baseline_pack_temp_c: number;
  baseline_surface_temp_c: number;
  hvac_kw: number;
  speed_kph: number;
  phase: "en-route" | "charging" | "completed";
}

export interface VehicleDispatchPlan {
  vehicle_id: string;
  label: string;
  color: string;
  battery_kwh: number;
  initial_soc: number;
  final_soc: number;
  max_pack_temp_c: number;
  peak_pack_temp_c: number;
  baseline_peak_pack_temp_c: number;
  avg_surface_temp_c: number;
  baseline_avg_surface_temp_c: number;
  total_distance_m: number;
  total_time_s: number;
  baseline_distance_m: number;
  baseline_time_s: number;
  traction_kwh: number;
  hvac_kwh: number;
  total_kwh: number;
  baseline_total_kwh: number;
  energy_delta_kwh: number;
  stress_reduction_pct: number;
  charge_stops_count: number;
  throttled_stops_count: number;
  driver_alert: string;
  stops_ordered: PlannedStop[];
  route_coordinates: Coordinate[];
  route_timestamps_s: number[];
  baseline_route_coordinates: Coordinate[];
  timeline: TelemetrySample[];
}

export interface FleetDispatchSummary {
  total_stops: number;
  active_vehicles: number;
  charge_stops_inserted: number;
  throttled_chargers: number;
  total_distance_km: number;
  total_hvac_kwh: number;
  baseline_hvac_kwh: number;
  fleet_net_energy_saved_kwh: number;
  fleet_stress_reduction_pct: number;
  peak_pack_temp_reduction_c: number;
  estimated_shift_savings_usd: number;
}

export interface EnrichedCharger {
  title: string;
  address: string;
  power_kw: number;
  effective_power_kw: number;
  ground_temp_c: number;
  throttled: boolean;
  latitude: number;
  longitude: number;
  source?: string;
}

export interface DispatchOptimizeRequest {
  depot: Coordinate;
  stops: ManifestStop[];
  vehicles: VehicleConfig[];
  hour?: number;
  heatwave_replay?: boolean;
  max_ambient_threshold_c?: number;
  city?: string;
}

export interface DispatchOptimizeResponse {
  depot: Coordinate;
  summary: FleetDispatchSummary;
  vehicle_plans: VehicleDispatchPlan[];
  available_chargers: EnrichedCharger[];
  data_source: DataSource;
}

export interface LiveVehicleState {
  vehicleId: string;
  lng: number;
  lat: number;
  progress: number;
  soc: number;
  packTemp: number;
  surfaceTemp: number;
  hvacKw: number;
  speedKph: number;
  phase: "en-route" | "charging" | "completed" | "idle";
  completedStopIds: string[];
  activeStopLabel: string;
}
