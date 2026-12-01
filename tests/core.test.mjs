import test from "node:test";
import assert from "node:assert/strict";
import { createMCPSpendShield, BudgetExceededError } from "../dist/index.js";

test("tracks explicit USD costs", async () => {
  const spend = createMCPSpendShield({ maxDailyUsd: 10, logger: () => {} });
  const fn = spend.wrapToolHandler(async () => ({ cost_usd: 2.5 }), "search");
  await fn({});
  assert.equal(spend.status().daily_total, 2.5);
  assert.equal(spend.status().remaining, 7.5);
});
test("blocks after a budget is exceeded", async () => {
  const spend = createMCPSpendShield({ maxDailyUsd: 1, mode: "block", logger: () => {} });
  const fn = spend.wrapToolHandler(async () => ({ cost_usd: 1.2 }), "paid_tool");
  await assert.rejects(fn({}), BudgetExceededError);
  assert.equal(spend.status().daily_total, 1.2);
});
test("estimates cost from token usage", async () => {
  const spend = createMCPSpendShield({ estimatedUsdPerToken: 0.01, logger: () => {} });
  await spend.wrapToolHandler(async () => ({ usage: { prompt_tokens: 10, completion_tokens: 5 } }), "llm")({});
  assert.equal(spend.status().daily_total, 0.15);
});

test("middleware rejects prototype-sensitive tool and client identifiers before execution", async () => {
  const spend = createMCPSpendShield({ maxDailyUsd: 10, maxPerClientUsd: 10, clientIdResolver: () => "constructor" });
  let called = false;
  const fn = spend.wrapToolHandler(async () => { called = true; return { cost_usd: 1 }; }, "safe.tool");
  await assert.rejects(fn({}), /safe identifier/i);
  assert.equal(called, false);
  const badTool = spend.wrapToolHandler(async () => { called = true; }, "__proto__");
  await assert.rejects(badTool({}), /safe identifier/i);
  assert.equal(called, false);
});

test("middleware refuses null or unlimited budget caps", () => {
  assert.throws(() => createMCPSpendShield({ maxDailyUsd: null }), /null is not supported/i);
  assert.throws(() => createMCPSpendShield({ maxPerClientUsd: null }), /null is not supported/i);
});
