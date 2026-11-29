import pytest

from mcp_budget import MCPBudget, MCPBudgetConfig


@pytest.mark.asyncio
async def test_tracks_cost_per_tool_and_client(make_context):
    middleware = MCPBudget()

    async def call_next(_context):
        return {"cost": 0.25}

    await middleware.on_call_tool(make_context(), call_next)
    status = await middleware.status()
    assert status["daily_total"] == pytest.approx(0.25)
    assert status["per_tool"]["lookup"] == pytest.approx(0.25)
    assert next(iter(status["per_client"].values())) == pytest.approx(0.25)


@pytest.mark.asyncio
async def test_usage_tokens_are_priced(make_context):
    middleware = MCPBudget(MCPBudgetConfig(estimated_usd_per_token=0.002))

    async def call_next(_context):
        return {"usage": {"prompt_tokens": 10, "completion_tokens": 5}}

    await middleware.on_call_tool(make_context(), call_next)
    assert (await middleware.status())["daily_total"] == pytest.approx(0.03)


@pytest.mark.asyncio
async def test_estimates_when_usage_is_absent(make_context):
    middleware = MCPBudget(MCPBudgetConfig(estimated_usd_per_token=0.01))

    async def call_next(_context):
        return "123456"

    await middleware.on_call_tool(make_context(), call_next)
    assert (await middleware.status())["daily_total"] == pytest.approx(0.08)


@pytest.mark.asyncio
async def test_custom_estimator(make_context):
    middleware = MCPBudget(MCPBudgetConfig(cost_estimator=lambda _result: 0.42))

    async def call_next(_context):
        return {"result": "ok"}

    await middleware.on_call_tool(make_context(), call_next)
    assert (await middleware.status())["daily_total"] == pytest.approx(0.42)


@pytest.mark.asyncio
async def test_client_identifier_is_hashed(make_context):
    middleware = MCPBudget()

    async def call_next(_context):
        return {"cost": 0.1}

    await middleware.on_call_tool(make_context(client_id="secret-client-id"), call_next)
    key = next(iter((await middleware.status())["per_client"]))
    assert key != "secret-client-id"
    assert len(key) == 64
