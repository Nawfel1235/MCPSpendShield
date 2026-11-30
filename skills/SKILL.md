---
name: mcp-budget
description: Add daily cost tracking and budget enforcement to FastMCP 4.x servers.
---

# mcp-budget

Use this repository's middleware when a FastMCP server needs per-tool, per-client, and global cost accounting.

## Setup

MCP SpendShield is not published on PyPI yet. Make the repository's source checkout available locally and follow its development setup; do not install the unrelated `mcp-budget` distribution from PyPI.

## Configuration

Use MCPBudgetConfig to set global, per-tool, and per-client daily USD limits. Choose warn to log JSON warnings while allowing calls, or block to withhold results and return an MCP error after the call completes.

## Integration guidance

- Prefer provider-reported USD cost or token usage in tool results.
- Configure estimated_usd_per_token or provide a cost_estimator when usage is unavailable.
- Use await budget.status() for an admin status endpoint and await budget.reset() for manual reset.
- The built-in tracker is process-local and in-memory. Use a shared tracker for multi-worker deployments.
- Block mode is post-execution response enforcement; it cannot undo tool side effects or guarantee pre-execution spend caps.
