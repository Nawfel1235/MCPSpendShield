import json
import logging

import pytest

from mcp_budget import MCPBudget, MCPBudgetConfig


@pytest.mark.asyncio
async def test_warn_logs_json_and_allows_result(make_context, caplog):
    middleware = MCPBudget(MCPBudgetConfig(max_daily_usd=0.05, mode="warn"))

    async def call_next(_context):
        return {"cost": 0.10}

    with caplog.at_level(logging.WARNING, logger="mcp_budget"):
        result = await middleware.on_call_tool(make_context(), call_next)
    assert result == {"cost": 0.10}
    record = json.loads(caplog.records[0].message)
    assert record["scope"] == "global"
    assert record["spent"] == pytest.approx(0.10)
    assert record["limit"] == pytest.approx(0.05)
    assert record["tool_name"] == "lookup"
    assert record["action"] == "warning"
    assert "timestamp" in record
