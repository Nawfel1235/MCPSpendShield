"""In-memory daily cost aggregation."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timezone
from typing import Any


class CostTracker:
    """Aggregate USD costs globally, by tool, and by hashed client ID."""

    def __init__(self) -> None:
        self._day: date = datetime.now(timezone.utc).date()
        self._daily_total = 0.0
        self._per_tool: dict[str, float] = {}
        self._per_client: dict[str, float] = {}
        self._lock = asyncio.Lock()

    async def record(self, tool_name: str, client_id: str, cost: float) -> None:
        if cost < 0:
            raise ValueError("cost cannot be negative")
        async with self._lock:
            self._rollover_if_needed()
            self._daily_total += cost
            self._per_tool[tool_name] = self._per_tool.get(tool_name, 0.0) + cost
            self._per_client[client_id] = self._per_client.get(client_id, 0.0) + cost

    async def status(self, daily_limit: float | None = None) -> dict[str, Any]:
        async with self._lock:
            self._rollover_if_needed()
            remaining = None if daily_limit is None else max(0.0, daily_limit - self._daily_total)
            return {
                "daily_total": self._daily_total,
                "per_tool": dict(self._per_tool),
                "per_client": dict(self._per_client),
                "remaining": remaining,
            }

    async def totals(self) -> tuple[float, dict[str, float], dict[str, float]]:
        async with self._lock:
            self._rollover_if_needed()
            return self._daily_total, dict(self._per_tool), dict(self._per_client)

    async def reset(self) -> None:
        async with self._lock:
            self._day = datetime.now(timezone.utc).date()
            self._daily_total = 0.0
            self._per_tool.clear()
            self._per_client.clear()

    def _rollover_if_needed(self) -> None:
        today = datetime.now(timezone.utc).date()
        if today != self._day:
            self._day = today
            self._daily_total = 0.0
            self._per_tool.clear()
            self._per_client.clear()
