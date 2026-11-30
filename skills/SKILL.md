---
name: mcp-budget
description: Add daily cost tracking and budget enforcement to Node.js MCP tool handlers.
---

# MCP SpendShield

Use this package when a Node.js MCP server needs per-tool, per-client, and global cost accounting.

## Setup

Install with `npm install mcp-spendshield`, then wrap registered tool handlers with `spend.wrapToolHandler(handler, toolName)`.

## Configuration

Set global, per-tool, and per-client daily USD limits. Choose `warn` to log structured warnings while allowing results, or `block` to withhold results and throw after the tool has executed.

## Integration guidance

- Prefer provider-reported USD cost or token usage in tool results.
- Configure `estimatedUsdPerToken` or provide `costEstimator` when usage is unavailable.
- Use `spend.status()` for an admin status endpoint and `spend.reset()` for manual reset.
- The built-in tracker is process-local and in-memory. Use a shared tracker for multi-worker deployments.
- Block mode is post-execution response enforcement; it cannot undo tool side effects or guarantee pre-execution spend caps.
- Provide a trusted `clientIdResolver` when transport context does not expose a stable client identity.
