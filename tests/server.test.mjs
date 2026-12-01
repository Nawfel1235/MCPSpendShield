import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function start(dbPath) {
  const client = new Client({ name: "mcp-budget-security-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/server.js")],
    env: { ...process.env, MCP_BUDGET_DB_PATH: dbPath, MCP_BUDGET_DAILY_USD: "10", MCP_BUDGET_CLIENT_USD: "10", MCP_BUDGET_MODE: "block" }
  });
  await client.connect(transport);
  return { client, transport };
}
function payload(result) {
  const item = result.content?.find(x => x.type === "text");
  if (!item) return null; try { return JSON.parse(item.text); } catch { return { error: item.text }; }
}

test("rejects prototype-sensitive identifiers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-budget-"));
  const { client, transport } = await start(join(dir, "ledger.sqlite"));
  try {
    const result = await client.callTool({ name: "budget_check", arguments: { tool: "__proto__", cost_usd: 1 } });
    assert.equal(result.isError, true);
    assert.match(payload(result).error ?? payload(result).message ?? itemText(result), /safe identifier|reserved property/i);
  } finally { await transport.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("block mode refuses unreserved over-limit cost records", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-budget-"));
  const { client, transport } = await start(join(dir, "ledger.sqlite"));
  try {
    const result = await client.callTool({ name: "budget_record_cost", arguments: { tool: "provider.call", cost_usd: 11 } });
    assert.equal(result.isError, true);
    const status = payload(await client.callTool({ name: "budget_status", arguments: {} }));
    assert.equal(status.daily_total, 0);
  } finally { await transport.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("reservations prevent concurrent overspend and settle atomically", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-budget-"));
  const { client, transport } = await start(join(dir, "ledger.sqlite"));
  try {
    const first = payload(await client.callTool({ name: "budget_reserve", arguments: { tool: "provider.call", cost_usd: 8 } }));
    assert.equal(first.reserved, true);
    const second = await client.callTool({ name: "budget_reserve", arguments: { tool: "provider.call", cost_usd: 3 } });
    assert.equal(second.isError, true);
    const settled = payload(await client.callTool({ name: "budget_settle", arguments: { reservation_id: first.reservation_id, actual_cost_usd: 7 } }));
    assert.equal(settled.settled, true);
    assert.equal(settled.daily_total, 7);
  } finally { await transport.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("ledger persists across server restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-budget-"));
  const dbPath = join(dir, "ledger.sqlite");
  const first = await start(dbPath);
  await first.client.callTool({ name: "budget_record_cost", arguments: { tool: "provider.call", cost_usd: 4 } });
  await first.transport.close();
  const second = await start(dbPath);
  try {
    const status = payload(await second.client.callTool({ name: "budget_status", arguments: {} }));
    assert.equal(status.daily_total, 4);
    assert.match(status.storage, /SQLite/);
  } finally { await second.transport.close(); rmSync(dir, { recursive: true, force: true }); }
});

function itemText(result) { return result.content?.find(x => x.type === "text")?.text ?? ""; }

test("rejects reserved client identifiers and null limits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-budget-"));
  const { client, transport } = await start(join(dir, "ledger.sqlite"));
  try {
    const badClient = await client.callTool({ name: "budget_check", arguments: { tool: "valid.tool", client_id: "constructor", cost_usd: 1 } });
    assert.equal(badClient.isError, true);
    assert.match(payload(badClient).error, /safe identifier|reserved property/i);
    const nullLimit = await client.callTool({ name: "budget_set_limits", arguments: { max_daily_usd: null } });
    assert.equal(nullLimit.isError, true);
    const profile = await client.callTool({ name: "budget_auto_configure", arguments: { profile: "__proto__" } });
    assert.equal(profile.isError, true);
  } finally { await transport.close(); rmSync(dir, { recursive: true, force: true }); }
});
