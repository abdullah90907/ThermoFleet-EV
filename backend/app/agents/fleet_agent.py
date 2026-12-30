"""Autonomous Fleet Dispatch AI Agent using LangChain v1 create_agent + InMemorySaver with Groq LLM."""

import inspect
import logging
import os
import re
from typing import Any, Dict, List, Optional

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

try:
    from langchain_groq import ChatGroq
except ImportError:
    ChatGroq = None

try:
    from langchain.agents import create_agent
    from langgraph.checkpoint.memory import InMemorySaver
except ImportError:
    InMemorySaver = None
    create_agent = None

from app.agents.agent_tools import (
    analyze_route_thermal_risk,
    check_driver_heat_strain,
    evaluate_depot_charging_safety,
    fetch_nearby_charging_stations,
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
1. analyze_route_thermal_risk: Compares standard fastest vs cool routes using live/simulated microclimate data.
2. evaluate_depot_charging_safety: Assesses DC fast charging heat risks with nearby Open Charge Map station data and recommends 150kW vs 50kW throttling.
3. check_driver_heat_strain: Computes occupational heat strain and mandates hydration/rest stops.

Always invoke appropriate tools before answering and provide an actionable, concise dispatch recommendation grounded strictly in the tool outputs.
"""


def _infer_workspace_actions(query: str) -> List[Dict[str, Any]]:
    """Derive safe, validated frontend workspace actions from the dispatcher's query.

    Safety guardrails:
      - Never auto-start simulation when the query flags critically low SoC (<20%) or emergency heat without pausing.
      - Restrict emitted action types strictly to the allowlisted UI control vocabulary.
    """
    q = query.lower()
    actions: List[Dict[str, Any]] = []

    low_soc_match = re.search(r"\b(\d{1,2})\s*%\s*(?:soc|battery|charge)?\b", q)
    critically_low_soc = bool(low_soc_match and int(low_soc_match.group(1)) < 20)

    if any(k in q for k in ("heatwave", "summer", "extreme heat", "44c", "44°c", "45c", "45°c")):
        actions.append({"type": "set_heatwave", "enabled": True})
    elif any(k in q for k in ("live weather", "real weather", "normal weather", "disable replay")):
        actions.append({"type": "set_heatwave", "enabled": False})

    for city_key, city_label in (
        ("tempe", "Tempe, AZ"),
        ("scottsdale", "Scottsdale, AZ"),
        ("phoenix", "Phoenix, AZ"),
    ):
        if city_key in q and any(w in q for w in ("switch", "city", "move", "go to", "show", "dispatch")):
            actions.append({"type": "set_city", "city": city_label})
            break

    if any(k in q for k in ("hex", "h3", "3d hex")):
        actions.append({"type": "set_thermal_mode", "mode": "hex3d"})
    elif "heatmap" in q:
        actions.append({"type": "set_thermal_mode", "mode": "heatmap"})

    veh_match = re.search(r"\bev[-\s]?(40[1-3])\b", q)
    if veh_match:
        actions.append({"type": "select_vehicle", "vehicle_id": f"ev-{veh_match.group(1)}"})

    if any(k in q for k in ("reroute", "re-route", "optimize", "reoptimize", "dispatch", "plan")):
        actions.append({"type": "reoptimize"})

    if any(k in q for k in ("play", "start sim", "run sim", "simulate")):
        if critically_low_soc:
            actions.append({"type": "sim_control", "action": "pause"})
        else:
            actions.append({"type": "sim_control", "action": "play", "speed": 15})
    elif "pause" in q:
        actions.append({"type": "sim_control", "action": "pause"})
    elif "reset sim" in q:
        actions.append({"type": "sim_control", "action": "reset"})

    return actions


def _extract_recommendation_from_logs(
    tool_logs: List[ToolExecutionLog],
    fallback_summary: str,
) -> DispatchRecommendation:
    """Build a structured DispatchRecommendation from actual tool execution outputs."""
    recommended_route = "Cool Route"
    energy_saved = 0.0
    driver_status = "Review driver heat exposure before dispatch."
    depot_status = "Verify charging station thermal status prior to plug-in."

    for log in tool_logs:
        out = log.tool_output
        if log.tool_name == "analyze_route_thermal_risk":
            saved_match = re.search(r"Energy Saved=([\d\.]+)\s*kWh", out)
            if saved_match:
                try:
                    energy_saved = float(saved_match.group(1))
                except ValueError:
                    pass
            if "Fastest Route is thermally acceptable" in out:
                recommended_route = "Fastest Route"
            elif "Cool Route" in out:
                recommended_route = "Cool Route"
        elif log.tool_name == "evaluate_depot_charging_safety":
            depot_status = out
        elif log.tool_name == "check_driver_heat_strain":
            driver_status = out

    return DispatchRecommendation(
        recommended_route_type=recommended_route,
        energy_savings_kwh=energy_saved,
        driver_safety_status=driver_status,
        charging_depot_status=depot_status,
        operational_summary=fallback_summary,
    )


def _extract_turn_tool_logs(messages: List[BaseMessage]) -> List[ToolExecutionLog]:
    """Extract tool execution logs only from the most recent user turn."""
    last_human_idx = -1
    for i, msg in enumerate(messages):
        if isinstance(msg, HumanMessage):
            last_human_idx = i

    turn_messages = messages[last_human_idx + 1 :] if last_human_idx >= 0 else messages
    pending_calls: Dict[str, Dict[str, Any]] = {}
    logs: List[ToolExecutionLog] = []

    for msg in turn_messages:
        if isinstance(msg, AIMessage) and getattr(msg, "tool_calls", None):
            for tc in msg.tool_calls:
                call_id = tc.get("id")
                if call_id:
                    pending_calls[call_id] = {
                        "name": tc.get("name", "unknown_tool"),
                        "args": tc.get("args", {}),
                    }
        elif isinstance(msg, ToolMessage):
            call_id = getattr(msg, "tool_call_id", None)
            meta = pending_calls.get(call_id, {}) if call_id else {}
            tool_name = meta.get("name") or getattr(msg, "name", None) or "unknown_tool"
            tool_input = meta.get("args", {})
            logs.append(
                ToolExecutionLog(
                    tool_name=tool_name,
                    tool_input=tool_input if isinstance(tool_input, dict) else {},
                    tool_output=str(msg.content),
                )
            )

    return logs


class FleetAgent:
    """Enterprise AI Agent for microclimate fleet dispatch using LangGraph ReAct + Groq."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
    ) -> None:
        """Initialize Groq LLM runtime and LangGraph ReAct agent with InMemorySaver."""
        self.api_key = api_key if api_key is not None else (settings.GROQ_API_KEY or os.getenv("GROQ_API_KEY"))
        self.model_name = model or settings.GROQ_MODEL
        self.tools = fleet_tools
        self.llm = None
        self.checkpointer = None
        self.agent = None

        has_real_key = (
            bool(self.api_key)
            and not str(self.api_key).startswith("mock")
            and len(str(self.api_key)) > 10
        )
        if has_real_key and ChatGroq and create_agent and InMemorySaver:
            try:
                self.llm = ChatGroq(
                    api_key=self.api_key,
                    model=self.model_name,
                    temperature=0.1,
                )
                self.checkpointer = InMemorySaver()
                sig = inspect.signature(create_agent)
                kwargs: Dict[str, Any] = {
                    "model": self.llm,
                    "tools": self.tools,
                    "checkpointer": self.checkpointer,
                }
                if "system_prompt" in sig.parameters:
                    kwargs["system_prompt"] = SYSTEM_PROMPT
                elif "prompt" in sig.parameters:
                    kwargs["prompt"] = SYSTEM_PROMPT

                self.agent = create_agent(**kwargs)
                logger.info(
                    "FleetAgent initialized with LangChain create_agent + Groq model: %s",
                    self.model_name,
                )
            except Exception as exc:
                logger.warning(
                    "Failed to initialize LangChain create_agent: %s. Heuristic fallback armed.",
                    exc,
                )

    @property
    def data_source(self) -> str:
        """Report whether the LLM ReAct agent is live or running in heuristic fallback mode."""
        return "LIVE" if self.agent is not None else "FALLBACK"

    def _heuristic_dispatch(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
    ) -> AgentChatResponse:
        """Deterministic reasoning engine executing tools directly when LLM is unavailable or raises."""
        tool_logs: List[ToolExecutionLog] = []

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

        # Resolve depot name from nearby charging stations instead of hardcoding
        stations, _ = fetch_nearby_charging_stations(latitude=o_lat, longitude=o_lng, max_results=1)
        depot_name = stations[0]["title"] if stations else "Nearest Fleet Depot"

        temp_match = re.search(r"\b(\d+(?:\.\d+)?)\s*°?C\b", query, re.IGNORECASE)
        ambient_temp = float(temp_match.group(1)) if temp_match else 42.5

        depot_tool_input = {
            "depot_name": depot_name,
            "ambient_ground_temp_c": ambient_temp,
            "latitude": o_lat,
            "longitude": o_lng,
        }
        depot_output = evaluate_depot_charging_safety.invoke(depot_tool_input)
        tool_logs.append(
            ToolExecutionLog(
                tool_name="evaluate_depot_charging_safety",
                tool_input=depot_tool_input,
                tool_output=depot_output,
            )
        )

        # Tool 3: Driver Heat Strain Assessment (strict word boundaries)
        hours_match = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b", query, re.IGNORECASE)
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

        recommendation = _extract_recommendation_from_logs(
            tool_logs=tool_logs,
            fallback_summary=(
                f"Heuristic dispatch fallback executed at {ambient_temp:.1f}°C "
                f"(shift {shift_hours:.1f}h). See tool assessments for route, charging, and OSHA guidance."
            ),
        )

        response_text = (
            f"### ThermoFleet Autonomous Dispatch Directive (Heuristic Fallback)\n\n"
            f"**Query**: \"{query}\"\n\n"
            f"#### 1. Electrothermal Route Strategy\n"
            f"- **Recommendation**: **{recommendation.recommended_route_type}**\n"
            f"- **Net Energy Saved**: `{recommendation.energy_savings_kwh} kWh`\n\n"
            f"#### 2. Depot Charging Thermal Safety\n"
            f"- **Depot**: `{depot_name}`\n"
            f"- **Directive**: {depot_output}\n\n"
            f"#### 3. Driver Occupational Heat Protection\n"
            f"- **Assessment**: {driver_output}"
        )

        return AgentChatResponse(
            response_text=response_text,
            recommendation=recommendation,
            tool_logs=tool_logs,
            workspace_actions=_infer_workspace_actions(query),
        )

    def _invoke_react_agent(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
        conversation_id: Optional[str] = None,
    ) -> AgentChatResponse:
        """Invoke the LangGraph ReAct agent with thread-scoped multi-turn memory."""
        thread_id = conversation_id or "default-dispatch"
        coord_context = ""
        if origin or destination:
            o_lat = origin.latitude if origin else 33.4484
            o_lng = origin.longitude if origin else -112.0740
            d_lat = destination.latitude if destination else 33.4584
            d_lng = destination.longitude if destination else -112.0640
            coord_context = (
                f"\n[Coordinates — Origin: ({o_lat}, {o_lng}), "
                f"Destination: ({d_lat}, {d_lng})]"
            )

        user_message = HumanMessage(content=f"{query}{coord_context}")
        result = self.agent.invoke(
            {"messages": [user_message]},
            config={"configurable": {"thread_id": thread_id}},
        )
        messages: List[BaseMessage] = result.get("messages", [])
        tool_logs = _extract_turn_tool_logs(messages)

        response_text = ""
        for msg in reversed(messages):
            if isinstance(msg, AIMessage) and msg.content:
                response_text = (
                    msg.content
                    if isinstance(msg.content, str)
                    else str(msg.content)
                )
                break

        recommendation = _extract_recommendation_from_logs(
            tool_logs=tool_logs,
            fallback_summary=response_text[:400] if response_text else "Dispatch analysis completed.",
        )

        return AgentChatResponse(
            response_text=response_text or "Dispatch analysis completed.",
            recommendation=recommendation,
            tool_logs=tool_logs,
            workspace_actions=_infer_workspace_actions(query),
        )

    def run_dispatch(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
        conversation_id: Optional[str] = None,
    ) -> AgentChatResponse:
        """Execute autonomous fleet dispatch via LangGraph ReAct agent, falling back only on error/unconfigured."""
        if self.agent is None:
            return self._heuristic_dispatch(query, origin, destination)

        try:
            return self._invoke_react_agent(
                query=query,
                origin=origin,
                destination=destination,
                conversation_id=conversation_id,
            )
        except Exception as exc:
            logger.warning(
                "LangGraph ReAct dispatch error (%s). Falling back to heuristic engine.",
                exc,
            )
            return self._heuristic_dispatch(query, origin, destination)

    def chat(
        self,
        query: str,
        origin: Optional[Coordinate] = None,
        destination: Optional[Coordinate] = None,
        conversation_id: Optional[str] = None,
    ) -> AgentChatResponse:
        """Interactive conversational interface with thread_id multi-turn memory."""
        return self.run_dispatch(
            query=query,
            origin=origin,
            destination=destination,
            conversation_id=conversation_id,
        )


fleet_agent = FleetAgent()
