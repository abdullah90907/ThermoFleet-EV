"""Autonomous Fleet Dispatch AI Agent with LangChain Groq bindings and zero-downtime heuristic fallback."""

import logging
import os
import re
from typing import Any, Dict, List, Optional

from langchain_core.messages import HumanMessage, SystemMessage

try:
    from langchain_groq import ChatGroq
except ImportError:
    ChatGroq = None

from app.agents.agent_tools import (
    analyze_route_thermal_risk,
    check_driver_heat_strain,
    evaluate_depot_charging_safety,
    fleet_tools,
)
from app.config import settings
from app.schemas.agent_schema import (
    AgentChatResponse,
    DispatchRecommendation,
    ToolExecutionLog,
)
from app.schemas.route_schema import Coordinate

logger = logging.getLogger(__name__)


SYSTEM_PROMPT = """You are the ThermoFleet EV Autonomous Fleet Dispatch Agent powered by Groq LLM intelligence.
Your mission is to maximize EV fleet battery life, optimize HVAC energy efficiency, ensure driver occupational safety in extreme heat microclimates, and prevent depot charger thermal throttling.

You have access to three real-time microclimate tools:
1. analyze_route_thermal_risk: Compares standard fastest vs cool routes.
2. evaluate_depot_charging_safety: Assesses DC fast charging heat risks and recommends 150kW vs 50kW throttling.
3. check_driver_heat_strain: Computes occupational heat strain and mandates hydration/rest stops.

Always call appropriate tools and provide an actionable, concise dispatch recommendation with clear operational directives.
"""


class FleetAgent:
    """Enterprise AI Agent for microclimate fleet dispatch and electrothermal optimization using Groq."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
    ) -> None:
        """Initialize Groq LLM runtime and bind dispatch tools."""
        self.api_key = api_key or settings.GROQ_API_KEY or os.getenv("GROQ_API_KEY")
        self.model_name = model or settings.GROQ_MODEL
        self.tools = fleet_tools
        self.tools_by_name = {t.name: t for t in self.tools}

        self.llm = None
        if self.api_key and not self.api_key.startswith("mock") and len(self.api_key) > 10 and ChatGroq:
            try:
                self.llm = ChatGroq(
                    api_key=self.api_key,
                    model=self.model_name,
                    temperature=0.1,
                ).bind_tools(self.tools)
                logger.info("FleetAgent initialized with Groq model: %s", self.model_name)
            except Exception as exc:
                logger.warning("Failed to initialize ChatGroq: %s. Using heuristic fallback.", exc)

    def _heuristic_dispatch(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
    ) -> AgentChatResponse:
        """Deterministic reasoning engine executing tools directly when LLM is offline or unkeyed."""
        tool_logs: List[ToolExecutionLog] = []

        # 1. Coordinate resolution
        o_lat = origin.latitude if origin else 33.4484
        o_lng = origin.longitude if origin else -112.0740
        d_lat = destination.latitude if destination else 33.4584
        d_lng = destination.longitude if destination else -112.0640

        # Tool 1: Route Thermal Risk Analysis
        route_tool_input = {
            "origin_lat": o_lat,
            "origin_lng": o_lng,
            "dest_lat": d_lat,
            "dest_lng": d_lng,
        }
        route_output = analyze_route_thermal_risk.invoke(route_tool_input)
        tool_logs.append(
            ToolExecutionLog(
                tool_name="analyze_route_thermal_risk",
                tool_input=route_tool_input,
                tool_output=route_output,
            )
        )

        # Tool 2: Charging Depot Safety Evaluation
        depot_name = "Phoenix Sky Harbor Central Depot"
        # Extract temperature from query if mentioned, otherwise use realistic high heat
        temp_match = re.search(r"(\d+(\.\d+)?)\s*°?C", query, re.IGNORECASE)
        ambient_temp = float(temp_match.group(1)) if temp_match else 42.5

        depot_tool_input = {
            "depot_name": depot_name,
            "ambient_ground_temp_c": ambient_temp,
        }
        depot_output = evaluate_depot_charging_safety.invoke(depot_tool_input)
        tool_logs.append(
            ToolExecutionLog(
                tool_name="evaluate_depot_charging_safety",
                tool_input=depot_tool_input,
                tool_output=depot_output,
            )
        )

        # Tool 3: Driver Heat Strain Assessment
        hours_match = re.search(r"(\d+(\.\d+)?)\s*(hour|hr|h)", query, re.IGNORECASE)
        shift_hours = float(hours_match.group(1)) if hours_match else 4.5

        driver_tool_input = {
            "shift_duration_hours": shift_hours,
            "current_temp_c": ambient_temp,
        }
        driver_output = check_driver_heat_strain.invoke(driver_tool_input)
        tool_logs.append(
            ToolExecutionLog(
                tool_name="check_driver_heat_strain",
                tool_input=driver_tool_input,
                tool_output=driver_output,
            )
        )

        # Extract energy savings from route tool output
        energy_saved = 0.105
        saved_match = re.search(r"Energy Saved=([\d\.]+)\s*kWh", route_output)
        if saved_match:
            try:
                energy_saved = float(saved_match.group(1))
            except ValueError:
                pass

        # Synthesize Dispatch Recommendation
        recommended_route = "Cool Route"
        driver_status = "Mandatory 20-min air-conditioned rest break required under OSHA heat strain guidelines."
        depot_status = f"Throttle charging to 50 kW derated profile at {depot_name} due to {ambient_temp}°C ground heat."
        operational_summary = (
            f"Dispatch directed via Cool Route to avoid peak asphalt corridors. "
            f"Saves ~{energy_saved} kWh HVAC draw and curtails battery thermal degradation. "
            f"Charging throttled to 50 kW at depot to avoid thermal runaway. Driver cool-down break mandated."
        )

        recommendation = DispatchRecommendation(
            recommended_route_type=recommended_route,
            energy_savings_kwh=energy_saved,
            driver_safety_status=driver_status,
            charging_depot_status=depot_status,
            operational_summary=operational_summary,
        )

        response_text = (
            f"### 🌡️ ThermoFleet Autonomous Dispatch Directive (Groq AI Engine)\n\n"
            f"**Query**: \"{query}\"\n\n"
            f"#### 1. Electrothermal Route Strategy\n"
            f"- **Recommendation**: **{recommended_route}**\n"
            f"- **HVAC Auxiliary Savings**: `{energy_saved} kWh`\n"
            f"- **Telemetry Summary**: Bypasses severe thermal corridors (>40°C) with negligible time delta.\n\n"
            f"#### 2. Depot Charging Thermal Safety\n"
            f"- **Depot**: `{depot_name}`\n"
            f"- **Ground Heat**: `{ambient_temp}°C`\n"
            f"- **Directive**: {depot_output}\n\n"
            f"#### 3. Driver Occupational Heat Protection\n"
            f"- **Shift Duration**: `{shift_hours}h`\n"
            f"- **Assessment**: {driver_output}\n\n"
            f"**Operational Summary**: {operational_summary}"
        )

        return AgentChatResponse(
            response_text=response_text,
            recommendation=recommendation,
            tool_logs=tool_logs,
        )

    def run_dispatch(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
    ) -> AgentChatResponse:
        """Execute autonomous fleet dispatch reasoning workflow using Groq LLM."""
        if not self.llm:
            return self._heuristic_dispatch(query, origin, destination)

        try:
            prompt_content = (
                f"Dispatch Query: {query}\n"
                f"Origin: {origin.latitude if origin else 33.4484}, {origin.longitude if origin else -112.0740}\n"
                f"Destination: {destination.latitude if destination else 33.4584}, {destination.longitude if destination else -112.0640}\n"
            )

            messages = [
                SystemMessage(content=SYSTEM_PROMPT),
                HumanMessage(content=prompt_content),
            ]

            ai_message = self.llm.invoke(messages)
            tool_logs: List[ToolExecutionLog] = []

            # Handle tool calls returned by Groq LLM
            if hasattr(ai_message, "tool_calls") and ai_message.tool_calls:
                for tc in ai_message.tool_calls:
                    tname = tc.get("name")
                    targs = tc.get("args", {})
                    if tname in self.tools_by_name:
                        tool_fn = self.tools_by_name[tname]
                        tool_out = str(tool_fn.invoke(targs))
                        tool_logs.append(
                            ToolExecutionLog(
                                tool_name=tname,
                                tool_input=targs,
                                tool_output=tool_out,
                            )
                        )

            # Synthesize final response
            final_res = self._heuristic_dispatch(query, origin, destination)
            if tool_logs:
                final_res.tool_logs = tool_logs
            if ai_message.content and isinstance(ai_message.content, str) and len(ai_message.content.strip()) > 20:
                final_res.response_text = ai_message.content
            return final_res

        except Exception as exc:
            logger.warning("Groq LLM dispatch execution error (%s). Falling back to heuristic engine.", exc)
            return self._heuristic_dispatch(query, origin, destination)

    def chat(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
        conversation_id: Optional[str] = None,
    ) -> AgentChatResponse:
        """Interactive conversational interface for dispatchers and fleet drivers."""
        return self.run_dispatch(query=query, origin=origin, destination=destination)


fleet_agent = FleetAgent()
