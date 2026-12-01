import { createHash } from "node:crypto";

export type BudgetMode = "warn" | "block";const RESERVED_IDENTIFIERS = new Set(["__proto__", "prototype", "constructor", "tostring", "valueof", "hasownproperty", "isprototypeof", "propertyisenumerable"]);
export function validateBudgetIdentifier(value: string, label = "identifier", maxLength = 120): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(normalized) || RESERVED_IDENTIFIERS.has(normalized.toLowerCase())) throw new TypeError(label + " is not a safe identifier");
  return normalized;
}
export interface MCPBudgetOptions {
  maxDailyUsd?: number;
  maxPerToolUsd?: Record<string, number>;
  maxPerClientUsd?: number;
  mode?: BudgetMode;
  estimatedUsdPerToken?: number;
  costEstimator?: (result: unknown) => number;
  clientIdResolver?: (context: BudgetContext) => string | null | undefined;
  logger?: (record: BudgetLogRecord) => void;
}
export interface BudgetContext { headers?: Headers | Record<string, string | undefined>; clientId?: string | null; }
export interface BudgetLogRecord { scope: string; spent: number; limit: number; tool_name: string; timestamp: string; action: "blocked" | "warning"; }
export interface BudgetStatus { daily_total: number; per_tool: Record<string, number>; per_client: Record<string, number>; remaining: number | null; }
export type BudgetHandler<A = unknown, R = unknown, C extends BudgetContext = BudgetContext> = (args: A, context?: C) => R | Promise<R>;
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
function header(headers: BudgetContext["headers"], name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function finiteNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) if (typeof record[key] === "number" && Number.isFinite(record[key])) return record[key] as number;
  return undefined;
}
export class BudgetExceededError extends Error {
  constructor(public readonly scope: string, public readonly spent: number, public readonly limit: number) {
    super(`Budget exceeded for ${scope}: spent ${spent}/${limit}`); this.name = "BudgetExceededError";
  }
}
export class CostTracker {
  private day = new Date().toISOString().slice(0, 10);
  private daily = 0;
  private tools = new Map<string, number>();
  private clients = new Map<string, number>();
  private rollover(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.daily = 0; this.tools.clear(); this.clients.clear(); }
  }
  record(tool: string, client: string, cost: number): void {
    if (cost < 0 || !Number.isFinite(cost)) throw new RangeError("cost must be a finite non-negative number");
    this.rollover(); this.daily += cost;
    this.tools.set(tool, (this.tools.get(tool) ?? 0) + cost);
    this.clients.set(client, (this.clients.get(client) ?? 0) + cost);
  }
  totals(): { daily: number; tools: Map<string, number>; clients: Map<string, number> } {
    this.rollover(); return { daily: this.daily, tools: new Map(this.tools), clients: new Map(this.clients) };
  }
  status(limit: number | null): BudgetStatus {
    const t = this.totals();
    return { daily_total: t.daily, per_tool: Object.fromEntries(t.tools), per_client: Object.fromEntries(t.clients), remaining: limit === null ? null : Math.max(0, limit - t.daily) };
  }
  reset(): void { this.day = new Date().toISOString().slice(0, 10); this.daily = 0; this.tools.clear(); this.clients.clear(); }
}
export class MCPSpendShield {
  readonly tracker = new CostTracker();
  readonly options: Required<Pick<MCPBudgetOptions, "mode" | "estimatedUsdPerToken">> & MCPBudgetOptions;
  constructor(options: MCPBudgetOptions = {}) {
    this.options = { maxDailyUsd: 25, maxPerClientUsd: 25, mode: options.mode ?? "warn", estimatedUsdPerToken: options.estimatedUsdPerToken ?? 0.000001, ...options };
    if (!["warn", "block"].includes(this.options.mode)) throw new RangeError("mode must be 'warn' or 'block'");
    for (const [key, limit] of Object.entries({ global: this.options.maxDailyUsd, client: this.options.maxPerClientUsd, ...options.maxPerToolUsd })) {
      if (limit === null || limit === undefined || !(limit >= 0) || !Number.isFinite(limit)) throw new RangeError(key + " limit must be finite and non-negative; null is not supported");
    }
    const safeToolLimits: Record<string, number> = Object.create(null);
    for (const [key, value] of Object.entries(this.options.maxPerToolUsd ?? {})) safeToolLimits[validateBudgetIdentifier(key, "tool name")] = value;
    this.options.maxPerToolUsd = safeToolLimits;
    if (this.options.estimatedUsdPerToken < 0) throw new RangeError("estimatedUsdPerToken cannot be negative");
  }
  wrapToolHandler<A, R, C extends BudgetContext = BudgetContext>(
    handler: BudgetHandler<A, R, C>,
    toolName: string | ((args: A, context?: C) => string) = "unknown"
  ): BudgetHandler<A, R, C> {
    return async (args, context) => {
      const name = validateBudgetIdentifier(typeof toolName === "function" ? toolName(args, context) : toolName, "tool name");
      const rawClient = this.options.clientIdResolver?.(context ?? {}) ?? this.getClientId(context);
      const client = hash(validateBudgetIdentifier(rawClient || "anonymous", "client identifier", 128));
      const result = await handler(args, context);
      const cost = this.extractCost(result);
      this.tracker.record(name, client, cost);
      const totals = this.tracker.totals();
      const violations: Array<[string, number, number]> = [];
      const globalLimit = this.options.maxDailyUsd!;
      if (globalLimit !== null && totals.daily > globalLimit) violations.push(["global", totals.daily, globalLimit]);
      const toolLimit = this.options.maxPerToolUsd?.[name];
      const toolSpent = totals.tools.get(name) ?? 0;
      if (toolLimit !== undefined && toolSpent > toolLimit) violations.push([`tool:${name}`, toolSpent, toolLimit]);
      const clientLimit = this.options.maxPerClientUsd!
      const clientSpent = totals.clients.get(client) ?? 0;
      if (clientLimit !== null && clientSpent > clientLimit) violations.push([`client:${client.slice(0, 12)}`, clientSpent, clientLimit]);
      for (const [scope, spent, limit] of violations) {
        const record: BudgetLogRecord = { scope, spent, limit, tool_name: name, timestamp: new Date().toISOString(), action: this.options.mode === "block" ? "blocked" : "warning" };
        (this.options.logger ?? (r => console.warn(JSON.stringify(r))))(record);
      }
      if (violations.length && this.options.mode === "block") {
        const [scope, spent, limit] = violations[0]!;
        throw new BudgetExceededError(scope, spent, limit);
      }
      return result as R;
    };
  }
  status(): BudgetStatus { return this.tracker.status(this.options.maxDailyUsd!); }
  reset(): void { this.tracker.reset(); }
  private getClientId(context?: BudgetContext): string {
    const authorization = header(context?.headers, "authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    return match?.[1]?.trim() || context?.clientId || "anonymous";
  }
  private extractCost(result: unknown): number {
    const root = asRecord(result);
    const payloads = [root, asRecord(root?.structuredContent), asRecord(root?.structured_content), asRecord(root?.meta)].filter((v): v is Record<string, unknown> => v !== null);
    for (const payload of payloads) {
      const explicit = finiteNumber(payload, ["cost_usd", "total_cost_usd", "cost"]);
      if (explicit !== undefined) return Math.max(0, explicit);
      const usage = asRecord(payload.usage);
      if (usage) {
        const usageCost = finiteNumber(usage, ["cost_usd", "total_cost_usd", "cost"]);
        if (usageCost !== undefined) return Math.max(0, usageCost);
        const total = finiteNumber(usage, ["total_tokens", "totalTokens", "tokens"]);
        const prompt = finiteNumber(usage, ["prompt_tokens", "input_tokens", "inputTokens"]) ?? 0;
        const completion = finiteNumber(usage, ["completion_tokens", "output_tokens", "outputTokens"]) ?? 0;
        const tokens = total ?? prompt + completion;
        if (tokens > 0) return tokens * this.options.estimatedUsdPerToken;
      }
    }
    const estimate = this.options.costEstimator ? this.options.costEstimator(result) : (JSON.stringify(result ?? null) ?? "null").length * this.options.estimatedUsdPerToken;
    if (!(estimate >= 0) || !Number.isFinite(estimate)) throw new RangeError("cost estimator must return a finite non-negative value");
    return estimate;
  }
}
export function createMCPSpendShield(options: MCPBudgetOptions = {}): MCPSpendShield { return new MCPSpendShield(options); }
