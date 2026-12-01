# MCP Budget

A standalone MCP server and TypeScript middleware for budget-aware tool execution, persistent spend accounting, atomic reservations and historical reporting.

## Security model

MCP Budget is a local accounting and policy component. It does not intercept unrelated MCP servers automatically, read provider invoices, or impose a provider-side hard cap. Integrations must use the reservation workflow around paid operations:

1. Call `budget_reserve` before the provider call. It atomically checks and reserves global, per-client and optional per-tool budget.
2. Execute the provider operation only when the reservation succeeds (or when a warn-mode result is explicitly accepted).
3. Call `budget_settle` with the actual cost. This removes the reservation and writes the actual charge in one SQLite transaction.
4. If the operation is cancelled before execution, call `budget_release`.

`budget_check` is informational only and does not reserve funds. Multiple callers can all pass a check; use `budget_reserve` to avoid that race.

A completed provider call cannot be undone. If actual cost exceeds the reservation, `budget_settle` always records the actual cost and flags the overrun. In `block` mode, new reservations that exceed a configured cap are rejected. Direct `budget_record_cost` calls that exceed a cap are rejected in block mode, but this cannot reverse a cost already incurred externally.

## Protections

- Strict identifier validation for tool and client names; rejects prototype-sensitive names such as `__proto__`, `constructor`, and `prototype`.
- Identifier character allow-pattern prevents control characters, whitespace, and arbitrary object/property names.
- Mandatory positive global and per-client daily limits. `null` and zero limits are rejected; there is no unlimited mode.
- Atomic SQLite transactions for reservations and settlement, including concurrent callers sharing the same database.
- Persistent SQLite event history and policy settings across process restarts.
- UTC daily accounting; historical reports and exports accept inclusive date ranges.
- Database file is created under `.mcp-budget/budget.sqlite` by default. Keep this file on a persistent, access-controlled volume and back it up.
- Caller-supplied token prices are explicitly marked unverified; the estimator never claims to validate provider pricing.

## Tool reference

| Tool | Purpose |
|---|---|
| `budget_status` | Current-day recorded spend, reserved amount, remaining allowance, limits and reservation count |
| `budget_check` | Non-atomic preflight check; does not reserve |
| `budget_reserve` | Atomically reserve a proposed amount before paid work |
| `budget_settle` | Replace a reservation with the actual recorded cost |
| `budget_release` | Release an unused reservation |
| `budget_record_cost` | Record a cost without reservation; block mode rejects over-limit records |
| `budget_set_limits` | Persistently update policy; null/zero caps are rejected |
| `budget_auto_configure` | Apply a built-in preset or derive caps from monthly budget |
| `budget_estimate_cost` | Calculate an estimate from caller-supplied token prices, marked unverified |
| `budget_report` | Aggregate historical spend by tool/client for a date range |
| `budget_export` | Export individual historical events for a date range |
| `budget_list_profiles` | List built-in presets |
| `budget_reset` | Destructive clear of all events and reservations; requires confirm=true |

### Reservation behavior

- `budget_reserve`: required `tool`, `cost_usd`; optional `client_id` and `ttl_seconds` (30–3600 seconds, default 900).
- `budget_settle`: required `reservation_id` and `actual_cost_usd`; optional `note`.
- `budget_release`: required `reservation_id`.
- Reservations are included in global, per-tool and per-client availability checks and expire automatically.
- In `block` mode an over-limit reservation is rejected. In `warn` mode it is created with `warning: true`; the caller decides whether to proceed.

### Limits

Daily global and per-client caps must always be finite positive USD values. Omitting a field from `budget_set_limits` preserves it. Setting a cap to `null` is invalid. The per-tool map is optional; when supplied it replaces the full map, while the mandatory global and per-client caps remain in force.

Modes:
- `warn`: allows over-limit reservations/records but marks them as warnings.
- `block`: rejects over-limit reservations and direct over-limit records. Use reservations before executing provider work.

### Historical reporting

`budget_report` and `budget_export` accept optional `from` and `to` dates in UTC `YYYY-MM-DD` format, inclusive. Both default to today. `budget_report.top` is an integer from 1 to 100 and defaults to 20 rows per grouping.

## Built-in profiles

| Profile | Global daily | Per-client daily | Mode |
|---|---:|---:|---|
| conservative | $5 | $2 | block |
| balanced | $25 | $10 | warn |
| generous | $100 | $50 | warn |

Profiles always retain both global and per-client caps.

## Requirements and installation

Node.js 24 or newer is required for the built-in `node:sqlite` database.

```bash
git clone https://github.com/Nawfel1235/MCPSpendShield.git
cd MCPSpendShield
npm ci
npm test
npm start
```

## MCP client configuration

```json
{
  "mcpServers": {
    "budget": {
      "command": "node",
      "args": ["/absolute/path/to/MCPSpendShield/dist/server.js"],
      "env": {
        "MCP_BUDGET_DAILY_USD": "25",
        "MCP_BUDGET_CLIENT_USD": "10",
        "MCP_BUDGET_MODE": "block",
        "MCP_BUDGET_DB_PATH": "/absolute/path/to/data/budget.sqlite"
      }
    }
  }
}
```

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `MCP_BUDGET_DAILY_USD` | `25` | Initial positive global daily cap |
| `MCP_BUDGET_CLIENT_USD` | Same as global | Initial positive per-client daily cap |
| `MCP_BUDGET_MODE` | `warn` | `warn` or `block` |
| `MCP_BUDGET_DB_PATH` | `.mcp-budget/budget.sqlite` | Persistent SQLite database location |

The initial environment settings are written to the database on first launch. Once the database exists, saved settings take precedence; change them with `budget_set_limits` or `budget_auto_configure`.

## Middleware API

The package also exports `createMCPSpendShield`, `MCPSpendShield`, `CostTracker` and `BudgetExceededError` for embedding. The wrapper can report/throw after it has observed a completed handler result; it cannot prevent the underlying provider call unless the integration performs a preflight reservation before calling that provider.

MIT · TypeScript · MCP STDIO · SQLite
