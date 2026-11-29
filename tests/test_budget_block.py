import json
import logging

import pytest
from mcp import MCPError

from mcp_budget import MCPBudget, MCPBudgetConfig


@pytest.mark.asyncio
async def test_global_budget_blocks_and_logs_json(make_context, caplog):
    middleware = MCPBudget(MCPBudgetConfig(max_daily_usd=0.10, mode="block"))

    async def call_next(_context):
        return {"cost": 0.20}

    with caplog.at_level(logging.WARNING, logger="mcp_budget"):
        with pytest.raises(MCPError, match="Budget exceeded for global: spent 0.2/0.1"):
            await middleware.on_call_tool(make_context(), call_next)

    record = json.loads(caplog.records[0].message)
    assert record["scope"] == "global"
    assert record["action"] == "blocked"
    assert record["tool_name"] == "lookup"
    assert "timestamp" in record


@pytest.mark.asyncio
async def test_per_tool_budget_blocks(make_context):
    middleware = MCPBudget(MCPBudgetConfig(max_per_tool_usd={"lookup": 0.05}, mode="block"))

    async def call_next(_context):
        return {"cost": 0.06}

    with pytest.raises(MCPError, match="Budget exceeded for tool:lookup"):
        await middleware.on_call_tool(make_context(), call_next)


@pytest.mark.asyncio
async def test_per_client_budget_blocks(make_context):
    middleware = MCPBudget(MCPBudgetConfig(max_per_client_usd=0.05, mode="block"))

    async def call_next(_context):
        return {"cost": 0.06}

    with pytest.raises(MCPError, match="Budget exceeded for client:"):
        await middleware.on_call_tool(make_context(), call_next)
