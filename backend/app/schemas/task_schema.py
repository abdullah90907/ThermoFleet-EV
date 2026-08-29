"""Pydantic schemas for asynchronous task submission and status polling."""

from typing import Any, Dict, Optional
from pydantic import BaseModel, Field


class TaskSubmissionResponse(BaseModel):
    """Schema for asynchronous task creation response."""

    task_id: str = Field(..., description="Unique identifier for the async processing task")
    status: str = Field(..., description="Current status of the task (e.g., 'queued', 'processing')")
    created_at: str = Field(..., description="ISO 8601 timestamp of task submission")


class TaskStatusResponse(BaseModel):
    """Schema for querying asynchronous task status and progress."""

    task_id: str = Field(..., description="Unique task identifier")
    status: str = Field(..., description="Task execution status ('pending', 'running', 'completed', 'failed')")
    progress: float = Field(..., description="Task progress percentage from 0.0 to 100.0", ge=0.0, le=100.0)
    data: Optional[Dict[str, Any]] = Field(default=None, description="Result payload if task is completed")
