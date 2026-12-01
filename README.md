# MCP Budget

Standalone Model Context Protocol server for cost tracking, pre-flight budget checks, spend reports and agent-assisted budget configuration.

## Tools

| Tool | Purpose |
|---|---|
| `budget_status` | Current totals, remaining daily allowance and limits |
| `budget_record_cost` | Record actual USD cost after a provider/tool call |
| `budget_check` | Check proposed spend before starting work |
| `budget_set_limits` | Change global, per-client and per-tool limits; select warn/block mode |
| `budget_auto_configure` | Apply a preset or derive limits from a monthly budget |
| `budget_estimate_cost` | Estimate cost from input/output tokens and supplied rates |
| `budget_report` | Aggregate spend by tool and client |
| `budget_list_profiles` | List built-in presets |
| `budget_reset` | Clear local counters and event history |
| `budget_export` | Export event history as JSON |

## Important behavior

MCP Budget does **not** intercept other MCP servers automatically. The agent/integration calls `budget_check` before an operation and `budget_record_cost` after it, ideally using actual provider usage data. The original middleware API remains exported for applications embedding it into their own server.

Counters and event history are process-local memory, reset on restart and daily at UTC midnight. This is not a durable ledger or provider-side hard spending cap. Reset cannot reverse charges already incurred.

## Install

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
      "env": { "MCP_BUDGET_DAILY_USD": "25", "MCP_BUDGET_MODE": "warn" }
    }
  }
}
```

## Automatic setup

Call `budget_auto_configure` with `profile`: `conservative` (5 USD/day, block), `balanced` (25 USD/day, warn), or `generous` (100 USD/day, warn). Or provide `monthly_budget_usd`, optional `daily_budget_usd`, and `mode`. The chosen values are applied to the running server. For real spending, an agent should obtain user approval for the budget first.

## Environment

| Variable | Default | Description |
|---|---:|---|
| `MCP_BUDGET_DAILY_USD` | 25 | Initial daily global limit |
| `MCP_BUDGET_CLIENT_USD` | unset | Initial per-client daily limit |
| `MCP_BUDGET_MODE` | warn | Embedded middleware behavior |
| `MCP_BUDGET_USD_PER_TOKEN` | 0.000002 | Fallback middleware estimate |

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
