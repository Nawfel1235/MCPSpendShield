"""FastMCP middleware for cost tracking and daily budget enforcement."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from typing import Any

from fastmcp.server.middleware import Middleware, MiddlewareContext
from mcp import MCPError

from mcp_budget.config import MCPBudgetConfig
from mcp_budget.tracker import CostTracker

logger = logging.getLogger("mcp_budget")


class MCPBudget(Middleware):
    """Track tool costs and warn or block when a daily budget is crossed.

    Cost is learned from the result. Block mode therefore withholds the result
    after execution; it cannot undo side effects or guarantee a pre-call cap.
    """

    def __init__(
        self,
        config: MCPBudgetConfig | None = None,
        *,
        tracker: CostTracker | None = None,
        client_id_resolver: Callable[[MiddlewareContext[Any]], str | None] | None = None,
    ) -> None:
        self.config = config or MCPBudgetConfig()
        self.tracker = tracker or CostTracker()
        self._client_id_resolver = client_id_resolver

    async def on_call_tool(
        self,
        context: MiddlewareContext[Any],
        call_next: Callable[[MiddlewareContext[Any]], Any],
    ) -> Any:
        result = await call_next(context)
        tool_name = self._tool_name(context)
        client_id = self._client_id(context)
        cost = self._extract_cost(result)
        await self.tracker.record(tool_name, client_id, cost)

        violations = await self._violations(tool_name, client_id)
        for scope, spent, limit in violations:
            self._log_budget_event(
                scope=scope,
                spent=spent,
                limit=limit,
                tool_name=tool_name,
                action="blocked" if self.config.mode == "block" else "warning",
            )
        if violations and self.config.mode == "block":
            scope, spent, limit = violations[0]
            raise MCPError(
                code=-32000, message=f"Budget exceeded for {scope}: spent {spent}/{limit}"
            )
        return result

    async def status(self) -> dict[str, Any]:
        """Return current daily totals and remaining global budget."""
        return await self.tracker.status(self.config.max_daily_usd)

    async def reset(self) -> None:
        """Reset global, per-tool, and per-client counters."""
        await self.tracker.reset()

    def _client_id(self, context: MiddlewareContext[Any]) -> str:
        if self._client_id_resolver is not None:
            resolved = self._client_id_resolver(context)
            if resolved:
                return self._hash_client_id(resolved)
        raw_key = self._authorization_key()
        if raw_key:
            return self._hash_client_id(raw_key)
        fallback = getattr(context.fastmcp_context, "client_id", None)
        return self._hash_client_id(str(fallback) if fallback else "anonymous")

    @staticmethod
    def _hash_client_id(identifier: str) -> str:
        return hashlib.sha256(identifier.encode("utf-8")).hexdigest()

    @staticmethod
    def _authorization_key() -> str | None:
        try:
            from fastmcp.server.dependencies import get_http_request

            authorization = get_http_request().headers.get("authorization", "")
        except (ImportError, RuntimeError, LookupError):
            return None
        scheme, separator, credential = authorization.partition(" ")
        return (
            credential.strip()
            if separator and scheme.lower() == "bearer" and credential.strip()
            else None
        )

    @staticmethod
    def _tool_name(context: MiddlewareContext[Any]) -> str:
        message = context.message
        params = getattr(message, "params", None)
        name = getattr(params, "name", None)
        if name is None and isinstance(params, Mapping):
            name = params.get("name")
        if name is None:
            name = getattr(message, "name", None)
        return str(name or "unknown")

    def _extract_cost(self, result: Any) -> float:
        """Read explicit USD cost or token usage; otherwise estimate from output."""
        for payload in self._result_payloads(result):
            explicit = self._number_from(payload, ("cost_usd", "total_cost_usd", "cost"))
            if explicit is not None:
                return max(0.0, explicit)
            usage = payload.get("usage")
            if isinstance(usage, Mapping):
                usage_cost = self._number_from(usage, ("cost_usd", "total_cost_usd", "cost"))
                if usage_cost is not None:
                    return max(0.0, usage_cost)
                tokens = self._number_from(usage, ("total_tokens", "totalTokens", "tokens"))
                if tokens is None:
                    prompt = (
                        self._number_from(usage, ("prompt_tokens", "input_tokens", "inputTokens"))
                        or 0.0
                    )
                    completion = (
                        self._number_from(
                            usage, ("completion_tokens", "output_tokens", "outputTokens")
                        )
                        or 0.0
                    )
                    tokens = prompt + completion
                if tokens > 0:
                    return tokens * self.config.estimated_usd_per_token

        if self.config.cost_estimator is not None:
            estimate = float(self.config.cost_estimator(result))
        else:
            estimate = len(self._serializable_result(result)) * self.config.estimated_usd_per_token
        if estimate < 0:
            raise ValueError("cost estimator returned a negative value")
        return estimate

    @staticmethod
    def _result_payloads(result: Any) -> list[Mapping[str, Any]]:
        payloads: list[Mapping[str, Any]] = [result] if isinstance(result, Mapping) else []
        for attribute in ("structured_content", "meta", "model_dump"):
            value = getattr(result, attribute, None)
            if callable(value):
                try:
                    value = value()
                except TypeError:
                    value = None
            if isinstance(value, Mapping):
                payloads.append(value)
        return payloads

    @staticmethod
    def _number_from(payload: Mapping[str, Any], keys: tuple[str, ...]) -> float | None:
        for key in keys:
            value = payload.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return float(value)
        return None

    @staticmethod
    def _serializable_result(result: Any) -> str:
        try:
            return json.dumps(result, default=str, ensure_ascii=False)
        except (TypeError, ValueError):
            return str(result)

    async def _violations(self, tool_name: str, client_id: str) -> list[tuple[str, float, float]]:
        daily, per_tool, per_client = await self.tracker.totals()
        violations: list[tuple[str, float, float]] = []
        if self.config.max_daily_usd is not None and daily > self.config.max_daily_usd:
            violations.append(("global", daily, self.config.max_daily_usd))
        tool_limit = self.config.max_per_tool_usd.get(tool_name)
        tool_spent = per_tool.get(tool_name, 0.0)
        if tool_limit is not None and tool_spent > tool_limit:
            violations.append((f"tool:{tool_name}", tool_spent, tool_limit))
        if self.config.max_per_client_usd is not None:
            client_spent = per_client.get(client_id, 0.0)
            if client_spent > self.config.max_per_client_usd:
                violations.append(
                    (f"client:{client_id[:12]}", client_spent, self.config.max_per_client_usd)
                )
        return violations

    @staticmethod
    def _log_budget_event(
        *, scope: str, spent: float, limit: float, tool_name: str, action: str
    ) -> None:
        record = {
            "scope": scope,
            "spent": spent,
            "limit": limit,
            "tool_name": tool_name,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "action": action,
        }
        logger.warning(json.dumps(record, separators=(",", ":"), sort_keys=True))
