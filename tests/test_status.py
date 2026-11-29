import pytest

from mcp_budget import MCPBudget, MCPBudgetConfig


@pytest.mark.asyncio
async def test_status_reports_remaining(make_context):
    middleware = MCPBudget(MCPBudgetConfig(max_daily_usd=1.0))

    async def call_next(_context):
        return {"cost": 0.25}

    await middleware.on_call_tool(make_context(), call_next)
    status = await middleware.status()
    assert status["daily_total"] == pytest.approx(0.25)
    assert status["per_tool"]["lookup"] == pytest.approx(0.25)
    assert len(status["per_client"]) == 1
    assert status["remaining"] == pytest.approx(0.75)


@pytest.mark.asyncio
async def test_reset_clears_counters(make_context):
    middleware = MCPBudget()

    async def call_next(_context):
        return {"cost": 0.25}

    await middleware.on_call_tool(make_context(), call_next)
    await middleware.reset()
    status = await middleware.status()
    assert status["daily_total"] == 0.0
    assert status["per_tool"] == {}
    assert status["per_client"] == {}
    assert status["remaining"] is None


@pytest.mark.asyncio
async def test_remaining_is_none_without_global_limit():
    assert (await MCPBudget().status())["remaining"] is None
