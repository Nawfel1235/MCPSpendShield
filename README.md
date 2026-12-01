# MCP Budget

A standalone Model Context Protocol (MCP) server and TypeScript middleware for manually tracking tool/provider costs, checking proposed spend against budgets, estimating token costs, and reporting usage.

## What it does — and does not do

MCP Budget maintains an in-memory ledger for costs explicitly submitted to it. An agent or integration should call `budget_check` before a billable operation and `budget_record_cost` afterward with the actual cost when available.

**It does not automatically intercept other MCP servers, inspect provider invoices, reserve budget during a check, or enforce a provider-side spending cap.** A pre-flight check is advisory: another concurrent operation may spend budget before the next record arrives. The standalone `budget_record_cost` tool always records the supplied cost, even if it puts the account over budget. The `warn`/`block` enforcement mode applies to the embedded `wrapToolHandler` middleware; in `block` mode that middleware throws after a wrapped operation returns and the resulting cost breaches a limit. It cannot undo the already completed provider operation.

All amounts are USD. Daily counters use the UTC calendar day. Counters and event history exist only in process memory, are lost on restart, and are not a durable financial ledger. The event history retains at most the latest 5,000 events overall.

## Tool selection guide

| Goal | Tool | Changes local state? |
|---|---|---:|
| Inspect current totals, limits and remaining allowance | `budget_status` | No |
| Check whether a proposed cost fits current limits | `budget_check` | No |
| Record a completed operation's actual cost | `budget_record_cost` | Yes — appends an event |
| Change selected limits or enforcement mode | `budget_set_limits` | Yes — updates policy |
| Apply a preset or derive limits from a monthly budget | `budget_auto_configure` | Yes — replaces policy fields |
| Estimate a call from token counts and supplied rates | `budget_estimate_cost` | No |
| See ranked spend totals by tool and client | `budget_report` | No |
| Inspect built-in preset values | `budget_list_profiles` | No |
| Retrieve individual current-day events | `budget_export` | No |
| Clear local counters and retained events | `budget_reset` | Yes — destructive |

Recommended flow: `budget_estimate_cost` (when token pricing is known) → `budget_check` → perform the provider operation → `budget_record_cost` using actual spend → `budget_status` or `budget_report` to inspect.

## Tool contracts and parameter behavior

### `budget_status`
Read-only snapshot of current UTC-day spend, remaining global allowance, per-tool and per-client totals, active limits, mode and event count. Takes no arguments. Use `budget_report` for ranked aggregates or `budget_export` for individual events.

### `budget_check`
Read-only pre-flight check. Required:
- `tool`: non-empty billable tool/provider label, maximum 120 characters.
- `cost_usd`: proposed USD cost; finite and non-negative.

Optional:
- `client_id`: caller grouping key. Missing or blank values use `default`. Use the same key when recording the cost.

The result includes `allowed` and checks for global, matching tool and matching client limits. It does not reserve funds, record the proposal or call a provider. Treat it as advisory, especially when multiple operations may run concurrently.

### `budget_record_cost`
Appends a manually supplied cost and updates local totals. Required:
- `tool`: non-empty label, maximum 120 characters.
- `cost_usd`: finite, non-negative USD amount.

Optional:
- `client_id`: grouping key; missing/blank becomes `default`, trimmed and capped at 128 characters.
- `note`: explanation, truncated to 500 characters.

Returns `recorded`, `over_budget`, the active `mode` and updated state. It records the amount even when over budget; `block` does not reject this standalone logging call. It cannot verify whether the supplied amount matches provider billing.

### `budget_set_limits`
Partial policy update: supplied fields change and omitted fields remain unchanged.
- `max_daily_usd`: finite non-negative number, or `null` to disable the global daily cap.
- `max_per_client_usd`: finite non-negative number, or `null` to disable the per-client cap.
- `max_per_tool_usd`: object mapping tool labels to finite non-negative USD caps. Supplying this property replaces the entire map; pass `{}` to clear all per-tool caps. Omit it to preserve the map.
- `mode`: `warn` or `block`.

In embedded middleware, `warn` logs a violation and permits the wrapped call; `block` throws `BudgetExceededError` after the wrapped handler has completed and the cost is evaluated. This is not a pre-call provider-side block. The standalone `budget_record_cost` tool only reports over-budget state. Changes are immediate but process-local. Use `budget_auto_configure` for a preset or monthly-budget calculation.

### `budget_auto_configure`
Select one of two mutually exclusive paths:
- Preset path: set `profile` to `conservative`, `balanced` or `generous`. This takes precedence; any monthly/daily/mode arguments are ignored. Presets are:
  - conservative: $5/day global, $2/day per client, `block`
  - balanced: $25/day global, $10/day per client, `warn`
  - generous: $100/day global, $50/day per client, `warn`
- Calculated path: omit `profile` and provide required positive `monthly_budget_usd`. Optional positive `daily_budget_usd` defaults to monthly / 30. Applied global cap is min(daily, monthly); per-client cap is min(40% of daily, monthly). `mode` is `block` only when explicitly set to `block`; otherwise it is `warn`.

This operation replaces the global cap, per-client cap and mode, and clears all per-tool caps. It does not persist across restart. Use `budget_set_limits` when you need to preserve unspecified settings.

### `budget_estimate_cost`
Read-only estimate. All four fields are required:
- `input_tokens`, `output_tokens`: non-negative integers.
- `usd_per_1k_input_tokens`, `usd_per_1k_output_tokens`: finite non-negative USD rates per 1,000 tokens.

Formula: `input_tokens × input_rate / 1000 + output_tokens × output_rate / 1000`. It uses caller-supplied rates and does not fetch current provider pricing, record spend or check limits.

### `budget_report`
Read-only current-UTC-day aggregate grouped independently by tool and client. Optional `top` is an integer from 1 to 100 and defaults to 20. It limits the number of rows returned in **each** grouping; it is not a minimum-spend filter. Rows are ordered by USD spend descending. Use `budget_status` for active limits and remaining allowance, or `budget_export` for individual event records.

### `budget_list_profiles`
Read-only listing of built-in presets and their limits. Takes no arguments and does not apply a profile. Use `budget_auto_configure` to activate one.

### `budget_export`
Read-only JSON export of individual events recorded for the current UTC day in this process. Includes tool, client, cost, optional note and timestamp. It does not write a file. The event history is in memory, capped at 5,000 retained events overall, and lost on restart.

### `budget_reset`
Destructive local operation. Clears current in-memory spend counters and all retained event history. It does not change configured limits/mode, reverse charges, cancel provider work or delete provider billing records. Use `budget_export` before resetting if an event copy is needed.

## MCP tool annotations

Read-only tools (`budget_status`, `budget_check`, `budget_estimate_cost`, `budget_report`, `budget_list_profiles`, `budget_export`) are annotated with `readOnlyHint: true`. State-changing tools are annotated with `readOnlyHint: false`; `budget_reset` additionally has `destructiveHint: true`. These hints supplement — and do not replace — the descriptions and schemas.

## Install and run

Requires Node.js 20+.

```bash
git clone https://github.com/Nawfel1235/MCPSpendShield.git
cd MCPSpendShield
npm install
npm run build
npm test
npm start
```

MCP client STDIO command after building: `node /absolute/path/to/MCPSpendShield/dist/server.js`.

## MCP client configuration

```json
{
  "mcpServers": {
    "budget": {
      "command": "node",
      "args": ["/absolute/path/to/MCPSpendShield/dist/server.js"],
      "env": {
        "MCP_BUDGET_DAILY_USD": "25",
        "MCP_BUDGET_MODE": "warn"
      }
    }
  }
}
```

## Environment variables

| Variable | Default | Description |
|---|---:|---|
| `MCP_BUDGET_DAILY_USD` | `25` | Initial global daily USD cap |
| `MCP_BUDGET_CLIENT_USD` | unset | Optional initial per-client daily USD cap |
| `MCP_BUDGET_MODE` | `warn` | Initial middleware mode: `warn` or `block` |
| `MCP_BUDGET_USD_PER_TOKEN` | `0.000002` | Fallback embedded-middleware estimate per token |

## Library API

- `createMCPSpendShield(options)` / `new MCPSpendShield(options)`
- `spend.wrapToolHandler(handler, toolName)`
- `spend.status()` / `spend.reset()`
- `CostTracker`, `BudgetExceededError`

## Development

```bash
npm install
npm test
npm pack --dry-run
```

MIT · Node.js 20+ · TypeScript · MCP STDIO
