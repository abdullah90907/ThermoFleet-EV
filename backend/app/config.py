"""Configuration module for ThermoFleet EV backend.

Loads environment variables using Pydantic Settings with support for .env files.
"""

from typing import List, Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings and environment variables configuration."""

    # FortyGuard API
    FORTYGUARD_API_KEY: str = "mock_fortyguard_api_key"
    FORTYGUARD_BASE_URL: str = "https://api.fortyguard.com/v1"

    # Groq / LLM Configuration
    GROQ_API_KEY: Optional[str] = None
    GROQ_MODEL: str = "llama-3.3-70b-versatile"

    # Optional Open Charge Map API key for higher rate limits
    OPENCHARGEMAP_API_KEY: Optional[str] = None

    # CORS Origins (comma-separated URLs, or "*" to allow all without credentials)
    ALLOWED_ORIGINS: str = "*"

    # Microclimate & Fleet Defaults
    DEFAULT_CITY: str = "Phoenix, AZ"
    DEFAULT_BBOX: List[float] = [33.4484, -112.0740, 33.4684, -112.0540]

    # Asynchronous Polling Settings
    POLLING_INTERVAL_SECONDS: float = 1.0
    POLLING_MAX_RETRIES: int = 30

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
    )


settings = Settings()
