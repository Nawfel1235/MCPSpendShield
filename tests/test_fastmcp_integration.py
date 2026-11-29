from __future__ import annotations

import pytest
from fastmcp import Client, FastMCP

from mcp_budget import MCPBudget


@pytest.mark.asyncio
async def test_middleware_registers_and_tracks_real_fastmcp_tool() -> None:
    server = FastMCP("budget-integration")
    budget = MCPBudget()
    server.add_middleware(budget)

    @server.tool
    def billed_operation() -> dict[str, float]:
        return {"cost": 0.125}

    async with Client(server) as client:
        await client.call_tool("billed_operation", {})

    status = await budget.status()
    assert status["daily_total"] == pytest.approx(0.125)
    assert status["per_tool"]["billed_operation"] == pytest.approx(0.125)
