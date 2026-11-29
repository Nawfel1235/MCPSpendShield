"""Configuration for mcp-budget."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

CostEstimator = Callable[[Any], float]


@dataclass(slots=True)
class MCPBudgetConfig:
    """Daily USD limits and result-cost estimation settings."""

    max_daily_usd: float | None = None
    max_per_tool_usd: dict[str, float] = field(default_factory=dict)
    max_per_client_usd: float | None = None
    mode: Literal["warn", "block"] = "warn"
    estimated_usd_per_token: float = 0.000001
    cost_estimator: CostEstimator | None = None

    def __post_init__(self) -> None:
        if self.mode not in ("warn", "block"):
            raise ValueError("mode must be either 'warn' or 'block'")
        self._validate_limit("max_daily_usd", self.max_daily_usd)
        self._validate_limit("max_per_client_usd", self.max_per_client_usd)
        for name, limit in self.max_per_tool_usd.items():
            if not name:
                raise ValueError("tool names cannot be empty")
            self._validate_limit(f"max_per_tool_usd[{name!r}]", limit)
        if self.estimated_usd_per_token < 0:
            raise ValueError("estimated_usd_per_token cannot be negative")

    @staticmethod
    def _validate_limit(name: str, value: float | None) -> None:
        if value is not None and value < 0:
            raise ValueError(f"{name} cannot be negative")
