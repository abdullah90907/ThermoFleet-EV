"""Pydantic schemas for autonomous fleet dispatch AI agent and tool logs."""

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field

from app.schemas.route_schema import Coordinate


class AgentChatRequest(BaseModel):
    """Payload for autonomous fleet dispatch conversational interaction."""

    message: str = Field(..., description="User or dispatcher natural language query")
    origin: Optional[Coordinate] = Field(
        default=None, description="Optional pickup or trip origin coordinate"
    )
    destination: Optional[Coordinate] = Field(
        default=None, description="Optional delivery or destination coordinate"
    )
    conversation_id: Optional[str] = Field(
        default=None, description="Optional session or conversation tracking ID"
    )


class ToolExecutionLog(BaseModel):
    """Audit log of an individual LangChain tool execution step."""

    tool_name: str = Field(..., description="Name of the invoked LangChain tool")
    tool_input: Dict[str, Any] = Field(
        default_factory=dict, description="Input parameters passed to the tool"
    )
    tool_output: str = Field(..., description="Result or textual response from the tool")


class DispatchRecommendation(BaseModel):
    """Structured decision matrix produced by the autonomous dispatch agent."""

    recommended_route_type: str = Field(
        ..., description="Recommended routing strategy (e.g. 'Cool Route', 'Fastest Route')"
    )
    energy_savings_kwh: float = Field(
        ..., description="Projected auxiliary energy saved by following the thermal recommendation"
    )
    driver_safety_status: str = Field(
        ..., description="Occupational heat index and driver rest recommendation"
    )
    charging_depot_status: str = Field(
        ..., description="Depot thermal condition and charging rate recommendation (150kW vs 50kW)"
    )
    operational_summary: str = Field(
        ..., description="Comprehensive dispatcher guidance summarizing route, heat, and safety"
    )


class AgentChatResponse(BaseModel):
    """Response payload returned by the fleet dispatch AI agent."""

    response_text: str = Field(
        ..., description="Natural language reasoning and response from the dispatch agent"
    )
    recommendation: Optional[DispatchRecommendation] = Field(
        default=None, description="Optional structured dispatch recommendation matrix"
    )
    tool_logs: List[ToolExecutionLog] = Field(
        default_factory=list,
        description="Audit trace of tools called during agent reasoning",
    )
    workspace_actions: List[Dict[str, Any]] = Field(
        default_factory=list,
        description="Executable workspace actions returned for the live dispatch map and simulator",
    )
