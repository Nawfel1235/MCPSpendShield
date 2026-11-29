import pytest

from mcp_budget import MCPBudgetConfig


def test_rejects_unknown_mode() -> None:
    with pytest.raises(ValueError, match="mode"):
        MCPBudgetConfig(mode="deny")  # type: ignore[arg-type]


def test_rejects_negative_limits() -> None:
    with pytest.raises(ValueError, match="max_daily_usd"):
        MCPBudgetConfig(max_daily_usd=-1.0)


def test_accepts_unlimited_defaults() -> None:
    config = MCPBudgetConfig()
    assert config.max_daily_usd is None
    assert config.max_per_client_usd is None
    assert config.mode == "warn"
