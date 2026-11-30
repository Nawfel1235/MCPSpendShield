# MCP SpendShield

Daily cost tracking and budget enforcement middleware for [FastMCP 4.x](https://gofastmcp.com).

[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB)](https://www.python.org/) [![FastMCP](https://img.shields.io/badge/FastMCP-4.x-5B6CFF)](https://gofastmcp.com) [![License](https://img.shields.io/badge/License-MIT-20A464)](LICENSE)

## Installation

MCP SpendShield is not published on PyPI yet. The distribution name is reserved in this repository's project metadata; a public installation command will be added after the package is released.

For development, clone the repository and install the project with its development dependencies:

~~~bash
git clone https://github.com/Nawfel1235/MCPSpendShield.git
cd MCPSpendShield
python -m pip install -e ".[dev]"
~~~

## Quick start

~~~python
from fastmcp import FastMCP
from mcp_budget import MCPBudget

mcp = FastMCP("production-tools")
budget = MCPBudget()
mcp.add_middleware(budget)


@mcp.tool
async def search_documents(query: str) -> dict[str, object]:
    return {
        "matches": [],
        "usage": {"prompt_tokens": 120, "completion_tokens": 45},
    }


if __name__ == "__main__":
    mcp.run()
~~~

The middleware reads explicit USD cost fields (cost, cost_usd, total_cost_usd) and token usage from the result. If usage is missing, it calls the configured estimator or estimates from serialized result length.

## Budget configuration

~~~python
from fastmcp import FastMCP
from mcp_budget import MCPBudget, MCPBudgetConfig

mcp = FastMCP("production-tools")
budget = MCPBudget(
    MCPBudgetConfig(
        max_daily_usd=25.00,
        max_per_tool_usd={"deep_research": 5.00, "image_generation": 8.00},
        max_per_client_usd=10.00,
        mode="block",  # "warn" logs and allows; "block" returns an MCP error.
        estimated_usd_per_token=0.000002,
    )
)
mcp.add_middleware(budget)

# Use in an admin route or application code.
snapshot = await budget.status()
await budget.reset()
~~~

| Setting | Default | Description |
|---|---:|---|
| max_daily_usd | None | Global daily USD ceiling; None disables it. |
| max_per_tool_usd | {} | Daily ceiling for each named tool. |
| max_per_client_usd | None | Daily ceiling for each client. |
| mode | warn | warn logs a JSON warning; block raises an MCP error. |
| estimated_usd_per_token | 0.000001 | Price used for reported token usage and default output-size estimate. |
| cost_estimator | None | Optional callable receiving the result and returning its USD cost. |

Client identifiers are SHA-256 hashes of the HTTP Bearer API key. If no Bearer key is available, the middleware hashes FastMCP's client ID; non-HTTP transports without a client ID use a shared anonymous bucket. Raw credentials are never included in status or logs.

## Status and reset

await budget.status() returns a snapshot:

~~~
{
    "daily_total": 1.25,
    "per_tool": {"search_documents": 1.25},
    "per_client": {"<sha256-client-id>": 1.25},
    "remaining": 23.75,
}
~~~

remaining is None when no global daily cap is configured. await budget.reset() clears all counters. The accounting day uses UTC.

## Docker deployment

~~~dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY src ./src
RUN pip install --no-cache-dir .
COPY server.py .
CMD ["python", "server.py"]
~~~

~~~yaml
services:
  mcp-server:
    build: .
    environment:
      MCP_BUDGET_MAX_DAILY_USD: "25"
      MCP_BUDGET_MAX_PER_CLIENT_USD: "10"
      MCP_BUDGET_MODE: "block"
~~~

~~~python
import os
from fastmcp import FastMCP
from mcp_budget import MCPBudget, MCPBudgetConfig

mcp = FastMCP("budgeted-server")
mcp.add_middleware(
    MCPBudget(
        MCPBudgetConfig(
            max_daily_usd=float(os.getenv("MCP_BUDGET_MAX_DAILY_USD", "25")),
            max_per_client_usd=float(os.getenv("MCP_BUDGET_MAX_PER_CLIENT_USD", "10")),
            mode=os.getenv("MCP_BUDGET_MODE", "block"),
        )
    )
)
mcp.run()
~~~

Environment variables are application configuration; the library does not load them automatically.

## Why

MCP tools increasingly call paid APIs, hosted models, search providers, and compute services. A noisy client, retry loop, or unexpectedly expensive tool can create a bill that is difficult to attribute after the fact. Per-tool and per-client accounting makes spend visible, while daily thresholds provide an operational guardrail.

## Operational notes

- Cost is measured after a tool returns because provider usage is commonly included in the result. In block mode, the result is withheld and an MCP error is raised, but the tool has already executed and external side effects may already have occurred. Use provider-side quotas for hard pre-execution limits.
- Counters are in-memory and process-local. Multiple workers or replicas need a shared tracker implementation to enforce one fleet-wide budget.
- Costs and estimates are USD. Ensure provider usage and configured token pricing use the same pricing basis.
- Logs use the mcp_budget logger and exclude tool arguments, result bodies, and raw API keys.

## Development

~~~
python -m pip install -e ".[dev]"
pytest
ruff check .
mypy
python -m build
~~~

## License

MIT. See [LICENSE](LICENSE).
