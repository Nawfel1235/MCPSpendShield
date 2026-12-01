import { randomUUID } from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

type Mode = "warn" | "block";
type Limits = { maxDailyUsd: number; maxPerClientUsd: number; maxPerToolUsd: Record<string, number>; mode: Mode };
type EventRow = { id: number; tool: string; client: string; cost_usd: number; note: string | null; timestamp: string };
const DAY = () => new Date().toISOString().slice(0, 10);
const DB_PATH = resolve(process.env.MCP_BUDGET_DB_PATH || ".mcp-budget/budget.sqlite");
mkdirSync(dirname(DB_PATH), { recursive: true, mode: 0o700 });
try { chmodSync(dirname(DB_PATH), 0o700); } catch {}
const db = new DatabaseSync(DB_PATH);
try { chmodSync(DB_PATH, 0o600); } catch {}
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, tool TEXT NOT NULL, client TEXT NOT NULL,
 cost_usd REAL NOT NULL CHECK(cost_usd >= 0), note TEXT, timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_timestamp_idx ON events(timestamp);
CREATE INDEX IF NOT EXISTS events_tool_idx ON events(tool);
CREATE INDEX IF NOT EXISTS events_client_idx ON events(client);
CREATE TABLE IF NOT EXISTS reservations (
 id TEXT PRIMARY KEY, tool TEXT NOT NULL, client TEXT NOT NULL,
 amount REAL NOT NULL CHECK(amount >= 0), created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reservations_expiry_idx ON reservations(expires_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
const DEFAULT_LIMITS: Limits = {
 maxDailyUsd: Number(process.env.MCP_BUDGET_DAILY_USD ?? 25),
 maxPerClientUsd: Number(process.env.MCP_BUDGET_CLIENT_USD ?? process.env.MCP_BUDGET_DAILY_USD ?? 25),
 maxPerToolUsd: {}, mode: process.env.MCP_BUDGET_MODE === "block" ? "block" : "warn"
};
function validateLimits(v: Limits): Limits {
 finite(v.maxDailyUsd, "maxDailyUsd"); finite(v.maxPerClientUsd, "maxPerClientUsd");
 if (!v.maxDailyUsd || !v.maxPerClientUsd) throw new Error("Daily and per-client limits must be greater than zero.");
 if (v.mode !== "warn" && v.mode !== "block") throw new Error("mode must be warn or block");
 const safe: Record<string, number> = Object.create(null);
 for (const [k, n] of Object.entries(v.maxPerToolUsd)) safe[identifier(k, "tool name")] = finite(n, "tool limit");
 return { ...v, maxPerToolUsd: safe };
}
const saved = db.prepare("SELECT value FROM settings WHERE key='limits'").get() as {value:string}|undefined;
let limits = validateLimits(saved ? JSON.parse(saved.value) as Limits : DEFAULT_LIMITS);
function saveLimits() { db.prepare("INSERT INTO settings(key,value) VALUES('limits',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(limits)); }
if (!saved) saveLimits();
function finite(v: unknown, name: string, min = 0): number {
 if (typeof v !== "number" || !Number.isFinite(v) || v < min) throw new Error(name + " must be a finite number >= " + min);
 return v;
}
const forbidden = new Set(["__proto__", "prototype", "constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"]);
function identifier(v: unknown, name: string, max = 120): string {
 if (typeof v !== "string") throw new Error(name + " must be a string");
 const s = v.trim();
 if (!s || s.length > max || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(s) || forbidden.has(s.toLowerCase()))
   throw new Error(name + " must match [A-Za-z0-9][A-Za-z0-9._:/-]{0," + (max-1) + "} and must not be a reserved property name");
 return s;
}
function clientId(v: unknown): string { return v === undefined || v === null || v === "" ? "default" : identifier(v, "client_id", 128); }
function text(v: unknown, name: string, max: number): string {
 if (typeof v !== "string" || v.length > max) throw new Error(name + " must be a string of at most " + max + " characters");
 return v;
}
function todayTotals(tool?: string, client?: string, includeReservations = true) {
 const day = DAY();
 const eventRows = db.prepare("SELECT COALESCE(SUM(cost_usd),0) AS total FROM events WHERE substr(timestamp,1,10)=?").get(day) as {total:number};
 const reservedRows = includeReservations
   ? db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM reservations WHERE substr(created_at,1,10)=? AND expires_at>?").get(day,new Date().toISOString()) as {total:number}
   : {total:0};
 const toolEvent = tool ? db.prepare("SELECT COALESCE(SUM(cost_usd),0) AS total FROM events WHERE substr(timestamp,1,10)=? AND tool=?").get(day,tool) as {total:number} : {total:0};
 const toolReserved = tool && includeReservations ? db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM reservations WHERE substr(created_at,1,10)=? AND tool=? AND expires_at>?").get(day,tool,new Date().toISOString()) as {total:number} : {total:0};
 const clientEvent = client ? db.prepare("SELECT COALESCE(SUM(cost_usd),0) AS total FROM events WHERE substr(timestamp,1,10)=? AND client=?").get(day,client) as {total:number} : {total:0};
 const clientReserved = client && includeReservations ? db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM reservations WHERE substr(created_at,1,10)=? AND client=? AND expires_at>?").get(day,client,new Date().toISOString()) as {total:number} : {total:0};
 return { daily: eventRows.total + reservedRows.total, tool: toolEvent.total + toolReserved.total, client: clientEvent.total + clientReserved.total, recorded: eventRows.total, reserved: reservedRows.total };
}
function expireReservations() { db.prepare("DELETE FROM reservations WHERE expires_at<=?").run(new Date().toISOString()); }
function evaluate(tool:string, client:string, cost:number, includeReservations=true) {
 const t=todayTotals(tool,client,includeReservations);
 const checks = [
  {scope:"global",current:t.daily,limit:limits.maxDailyUsd},
  {scope:"tool:"+tool,current:t.tool,limit:limits.maxPerToolUsd[tool] ?? null},
  {scope:"client:"+client,current:t.client,limit:limits.maxPerClientUsd}
 ].map(x=>({...x,proposed:cost,allowed:x.limit===null || x.current+cost<=x.limit}));
 return {allowed:checks.every(x=>x.allowed),checks,totals:t};
}
function state() {
 expireReservations();
 const t=todayTotals();
 const byTool = db.prepare("SELECT tool, SUM(cost_usd) AS usd FROM events WHERE substr(timestamp,1,10)=? GROUP BY tool").all(DAY()) as Array<{tool:string;usd:number}>;
 const byClient = db.prepare("SELECT client, SUM(cost_usd) AS usd FROM events WHERE substr(timestamp,1,10)=? GROUP BY client").all(DAY()) as Array<{client:string;usd:number}>;
 const tools:Record<string,number> = Object.create(null), clients:Record<string,number> = Object.create(null);
 for(const x of byTool) tools[x.tool]=x.usd;
 for(const x of byClient) clients[x.client]=x.usd;
 return {daily_total:t.recorded, reserved_total:t.reserved, committed_total:t.daily, per_tool:tools, per_client:clients,
  remaining:Math.max(0,limits.maxDailyUsd-t.daily), limits:structuredClone(limits),
  event_count:(db.prepare("SELECT COUNT(*) AS n FROM events WHERE substr(timestamp,1,10)=?").get(DAY()) as {n:number}).n,
  pending_reservations:(db.prepare("SELECT COUNT(*) AS n FROM reservations").get() as {n:number}).n,
  storage:"persistent SQLite database; daily accounting uses UTC"};
}
const profiles = {
 conservative:{maxDailyUsd:5,maxPerClientUsd:2,mode:"block" as const},
 balanced:{maxDailyUsd:25,maxPerClientUsd:10,mode:"warn" as const},
 generous:{maxDailyUsd:100,maxPerClientUsd:50,mode:"warn" as const}
};
const out=(v:unknown)=>({content:[{type:"text" as const,text:JSON.stringify(v,null,2)}]});
const server=new Server({name:"mcp-budget",version:"2.1.0"},{capabilities:{tools:{}}});
const props = {
 tool:{type:"string",minLength:1,maxLength:120,description:"Validated identifier: letters/numbers followed by letters, numbers, dot, underscore, colon, slash or hyphen. Reserved object property names are rejected."},
 cost_usd:{type:"number",minimum:0,description:"Finite non-negative USD amount."},
 client_id:{type:"string",maxLength:128,description:"Optional validated caller key; omitted values use default."}
};
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[
{name:"budget_status",description:"Read-only current UTC-day ledger snapshot. Shows recorded spend separately from pending reservations, committed total, remaining global budget, per-tool/client totals, active limits and pending reservation count. Reads persistent SQLite data; use budget_report for historical date ranges.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
{name:"budget_check",description:"Advisory read-only preflight check including active reservations. It does not reserve funds, so concurrent callers must use budget_reserve for an atomic hold before executing billable work. Required tool and cost_usd; optional client_id defaults to default. Checks global, per-tool and per-client caps.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:props,required:["tool","cost_usd"],additionalProperties:false}},
{name:"budget_reserve",description:"Atomically reserve a proposed USD amount against global, per-tool and per-client daily limits before calling a paid provider. The reservation is persisted and immediately reduces available budget; concurrent reservations are included in limit checks. Required tool and cost_usd; optional client_id defaults to default; optional ttl_seconds is 30–3600 (default 900). In block mode, over-limit requests are rejected and no reservation is created. In warn mode, over-limit reservations are created but returned with allowed=false and warning=true. Use budget_settle with the returned reservation_id after the operation, or budget_release if it is cancelled. Expired reservations are automatically removed.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{...props,ttl_seconds:{type:"integer",minimum:30,maximum:3600,description:"Reservation lifetime in seconds; default 900."}},required:["tool","cost_usd"],additionalProperties:false}},
{name:"budget_settle",description:"Finalize a prior reservation after provider execution. Required reservation_id and actual_cost_usd. Removes the reservation and persists the actual charge in one SQLite transaction. If actual cost exceeds the reserved amount or remaining limit, it still records the real charge and returns over_budget=true: a completed external provider charge cannot be undone. Use budget_reserve before work to prevent overspending; do not use this as a preflight tool.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{reservation_id:{type:"string",format:"uuid",description:"ID returned by budget_reserve."},actual_cost_usd:{type:"number",minimum:0,description:"Actual provider cost in USD; finite and non-negative."},note:{type:"string",maxLength:500,description:"Optional audit note."}},required:["reservation_id","actual_cost_usd"],additionalProperties:false}},
{name:"budget_release",description:"Release an unused pending reservation when the provider operation was cancelled or never started. This restores the reserved amount to available budget. Requires reservation_id. Does not delete historical cost events.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{reservation_id:{type:"string",format:"uuid"}},required:["reservation_id"],additionalProperties:false}},
{name:"budget_record_cost",description:"Record a completed provider cost without a reservation. Required tool and cost_usd; optional client_id and note. In block mode, refuses to add a cost that would exceed any configured cap and returns a limit error without writing an event. This cannot reverse a provider charge that already happened; for reliable pre-call enforcement use budget_reserve then budget_settle. In warn mode, records over-limit amounts and flags them.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{...props,note:{type:"string",maxLength:500,description:"Optional audit note, maximum 500 characters."}},required:["tool","cost_usd"],additionalProperties:false}},
{name:"budget_set_limits",description:"Persistently update budget policy. Daily global and per-client limits must be finite positive numbers; null is rejected and cannot disable protection. Omitted fields are preserved. max_per_tool_usd replaces the complete per-tool map; {} clears per-tool overrides but the mandatory global and client caps remain active. mode is warn or block. Settings survive restart. Use budget_auto_configure for a preset or monthly calculation.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{max_daily_usd:{type:"number",exclusiveMinimum:0,description:"Positive global daily USD cap; null is invalid."},max_per_client_usd:{type:"number",exclusiveMinimum:0,description:"Positive per-client daily USD cap; null is invalid."},max_per_tool_usd:{type:"object",description:"Replacement map of validated tool identifiers to positive USD caps.",additionalProperties:{type:"number",exclusiveMinimum:0}},mode:{type:"string",enum:["warn","block"]}},additionalProperties:false}},
{name:"budget_auto_configure",description:"Persistently apply a named preset or derive mandatory global and per-client caps from a monthly budget. Preset takes precedence over other inputs. Calculated mode requires positive monthly_budget_usd; daily defaults to monthly/30; per-client defaults to 40% of daily. Never removes the mandatory global or client cap. Use budget_set_limits for partial updates.",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{profile:{type:"string",enum:["conservative","balanced","generous"]},monthly_budget_usd:{type:"number",exclusiveMinimum:0},daily_budget_usd:{type:"number",exclusiveMinimum:0},mode:{type:"string",enum:["warn","block"]}},additionalProperties:false}},
{name:"budget_estimate_cost",description:"Calculate a non-authoritative estimate from caller-supplied token counts and rates. Rates are not verified or fetched from providers; the output is explicitly marked unverified. Does not record spend or enforce a cap. Use budget_check or budget_reserve separately before a paid call.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{input_tokens:{type:"integer",minimum:0},output_tokens:{type:"integer",minimum:0},usd_per_1k_input_tokens:{type:"number",minimum:0},usd_per_1k_output_tokens:{type:"number",minimum:0}},required:["input_tokens","output_tokens","usd_per_1k_input_tokens","usd_per_1k_output_tokens"],additionalProperties:false}},
{name:"budget_report",description:"Read-only historical aggregate grouped by tool and client. Optional from/to are UTC YYYY-MM-DD dates, inclusive; both default to today. Optional top is 1–100 rows per grouping (default 20), sorted by spend descending. Uses persisted SQLite event history, not provider invoices.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{from:{type:"string",pattern:"^\\d{4}-\\d{2}-\\d{2}$"},to:{type:"string",pattern:"^\\d{4}-\\d{2}-\\d{2}$"},top:{type:"integer",minimum:1,maximum:100}},additionalProperties:false}},
{name:"budget_list_profiles",description:"Read-only list of built-in presets. Does not modify current limits; use budget_auto_configure to apply one.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
{name:"budget_reset",description:"Destructive reset of all persisted cost events and pending reservations. Does not change saved limits or reverse provider charges. Cannot be undone; export historical records first if they must be retained.",annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false},inputSchema:{type:"object",properties:{confirm:{type:"boolean",const:true,description:"Must be true to confirm permanent deletion of local ledger events and reservations."}},required:["confirm"],additionalProperties:false}},
{name:"budget_export",description:"Read-only export of persisted individual cost events. Optional from/to UTC dates (inclusive), default today. Returns event rows as JSON; does not write a separate file or alter the ledger.",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{from:{type:"string",pattern:"^\\d{4}-\\d{2}-\\d{2}$"},to:{type:"string",pattern:"^\\d{4}-\\d{2}-\\d{2}$"}},additionalProperties:false}}
]}));
server.setRequestHandler(CallToolRequestSchema,async req=>{
 const a=req.params.arguments??{};
 try {
  expireReservations();
  switch(req.params.name) {
   case "budget_status": return out(state());
   case "budget_check": {
    const tool=identifier(a.tool,"tool"), cost=finite(a.cost_usd,"cost_usd"), who=clientId(a.client_id);
    const e=evaluate(tool,who,cost); return out({allowed:e.allowed,checks:e.checks,reservations_included:true,atomic:false});
   }
   case "budget_reserve": {
    const tool=identifier(a.tool,"tool"), cost=finite(a.cost_usd,"cost_usd"), who=clientId(a.client_id);
    const ttl=a.ttl_seconds===undefined?900:finite(a.ttl_seconds,"ttl_seconds",30);
    if(!Number.isInteger(ttl)||ttl>3600) throw new Error("ttl_seconds must be an integer from 30 to 3600");
    db.exec("BEGIN IMMEDIATE");
    try {
     expireReservations();
     const e=evaluate(tool,who,cost);
     if(!e.allowed && limits.mode==="block"){db.exec("ROLLBACK");return {isError:true,content:[{type:"text",text:JSON.stringify({error:"Budget limit exceeded; reservation rejected.",allowed:false,checks:e.checks})}]};}
     const id=randomUUID(), now=new Date(), expires=new Date(now.getTime()+ttl*1000);
     db.prepare("INSERT INTO reservations(id,tool,client,amount,created_at,expires_at) VALUES(?,?,?,?,?,?)").run(id,tool,who,cost,now.toISOString(),expires.toISOString());
     db.exec("COMMIT");
     return out({reserved:true,reservation_id:id,amount_usd:cost,expires_at:expires.toISOString(),allowed:e.allowed,warning:!e.allowed,checks:e.checks,...state()});
    } catch(err){try{db.exec("ROLLBACK")}catch{} throw err;}
   }
   case "budget_settle": {
    const id=text(a.reservation_id,"reservation_id",64), actual=finite(a.actual_cost_usd,"actual_cost_usd"), note=text(a.note??"","note",500);
    db.exec("BEGIN IMMEDIATE");
    try {
     const r=db.prepare("SELECT * FROM reservations WHERE id=?").get(id) as {id:string;tool:string;client:string;amount:number}|undefined;
     if(!r) throw new Error("Reservation not found or expired.");
     db.prepare("DELETE FROM reservations WHERE id=?").run(id);
     const e=evaluate(r.tool,r.client,actual);
     db.prepare("INSERT INTO events(tool,client,cost_usd,note,timestamp) VALUES(?,?,?,?,?)").run(r.tool,r.client,actual,note||null,new Date().toISOString());
     db.exec("COMMIT");
     return out({settled:true,reservation_id:id,reserved_usd:r.amount,actual_cost_usd:actual,over_budget:!e.allowed,checks:e.checks,...state()});
    } catch(err){try{db.exec("ROLLBACK")}catch{} throw err;}
   }
   case "budget_release": {
    const id=text(a.reservation_id,"reservation_id",64);
    const r=db.prepare("DELETE FROM reservations WHERE id=? RETURNING id").get(id) as {id:string}|undefined;
    if(!r) throw new Error("Reservation not found or already expired/released.");
    return out({released:true,reservation_id:id,...state()});
   }
   case "budget_record_cost": {
    const tool=identifier(a.tool,"tool"), cost=finite(a.cost_usd,"cost_usd"), who=clientId(a.client_id), note=text(a.note??"","note",500);
    const e=evaluate(tool,who,cost);
    if(!e.allowed && limits.mode==="block") return {isError:true,content:[{type:"text",text:JSON.stringify({recorded:false,error:"Budget limit exceeded; event not recorded in block mode.",allowed:false,checks:e.checks,required_workflow:"Use budget_reserve before provider execution, then budget_settle with the actual cost."})}]};
    db.prepare("INSERT INTO events(tool,client,cost_usd,note,timestamp) VALUES(?,?,?,?,?)").run(tool,who,cost,note||null,new Date().toISOString());
    return out({recorded:true,over_budget:!e.allowed,mode:limits.mode,...state()});
   }
   case "budget_set_limits": {
    const p={...limits};
    if("max_daily_usd" in a) p.maxDailyUsd=finite(a.max_daily_usd,"max_daily_usd",Number.MIN_VALUE);
    if("max_per_client_usd" in a) p.maxPerClientUsd=finite(a.max_per_client_usd,"max_per_client_usd",Number.MIN_VALUE);
    if("max_per_tool_usd" in a) {
     if(!a.max_per_tool_usd||typeof a.max_per_tool_usd!=="object"||Array.isArray(a.max_per_tool_usd)) throw new Error("max_per_tool_usd must be an object");
     const m:Record<string,number>=Object.create(null);
     for(const [k,v] of Object.entries(a.max_per_tool_usd)) m[identifier(k,"tool name")]=finite(v,"tool limit",Number.MIN_VALUE);
     p.maxPerToolUsd=m;
    }
    if("mode" in a){if(a.mode!=="warn"&&a.mode!=="block")throw new Error("mode must be warn or block");p.mode=a.mode;}
    limits=validateLimits(p);saveLimits();return out({updated:true,...state()});
   }
   case "budget_auto_configure": {
    let p:Limits;
    if(a.profile!==undefined) {
     if(typeof a.profile!=="string"||!Object.hasOwn(profiles,a.profile)) throw new Error("Unknown profile");
     p={...profiles[a.profile as keyof typeof profiles],maxPerToolUsd:{}};
    } else {
     const monthly=finite(a.monthly_budget_usd,"monthly_budget_usd",Number.MIN_VALUE);
     const daily=a.daily_budget_usd===undefined?monthly/30:finite(a.daily_budget_usd,"daily_budget_usd",Number.MIN_VALUE);
     p={maxDailyUsd:Math.min(daily,monthly),maxPerClientUsd:Math.min(daily*.4,monthly),maxPerToolUsd:{},mode:a.mode==="block"?"block":"warn"};
    }
    limits=validateLimits(p);saveLimits();return out({configured:true,applied:limits,...state()});
   }
   case "budget_estimate_cost": {
    const i=finite(a.input_tokens,"input_tokens"),o=finite(a.output_tokens,"output_tokens"),ir=finite(a.usd_per_1k_input_tokens,"usd_per_1k_input_tokens"),orate=finite(a.usd_per_1k_output_tokens,"usd_per_1k_output_tokens");
    if(!Number.isInteger(i)||!Number.isInteger(o))throw new Error("Token counts must be integers");
    return out({estimated_usd:i*ir/1000+o*orate/1000,currency:"USD",verified:false,pricing_source:"caller-supplied; not independently verified"});
   }
   case "budget_report":
   case "budget_export": {
    const from=text(a.from??DAY(),"from",10),to=text(a.to??DAY(),"to",10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)throw new Error("from/to must be valid ordered UTC dates in YYYY-MM-DD format");
    const rows=db.prepare("SELECT id,tool,client,cost_usd,note,timestamp FROM events WHERE substr(timestamp,1,10)>=? AND substr(timestamp,1,10)<=? ORDER BY timestamp ASC").all(from,to) as EventRow[];
    if(req.params.name==="budget_export")return out({from,to,events:rows});
    const top=a.top===undefined?20:finite(a.top,"top",1);
    if(!Number.isInteger(top)||top>100)throw new Error("top must be an integer from 1 to 100");
    const t:Record<string,number>=Object.create(null),c:Record<string,number>=Object.create(null);
    for(const row of rows){t[row.tool]=(t[row.tool]??0)+row.cost_usd;c[row.client]=(c[row.client]??0)+row.cost_usd;}
    const sort=(v:Record<string,number>)=>Object.entries(v).sort((x,y)=>y[1]-x[1]).slice(0,top).map(([name,usd])=>({name,usd}));
    return out({from,to,total_usd:rows.reduce((n,r)=>n+r.cost_usd,0),by_tool:sort(t),by_client:sort(c),event_count:rows.length});
   }
   case "budget_list_profiles": return out(profiles);
   case "budget_reset": {
    if(a.confirm!==true)throw new Error("Set confirm=true to permanently clear the local ledger.");
    db.exec("BEGIN IMMEDIATE");try{db.exec("DELETE FROM events; DELETE FROM reservations;");db.exec("COMMIT")}catch(e){db.exec("ROLLBACK");throw e;}
    return out({reset:true,...state()});
   }
   default:return {isError:true,content:[{type:"text",text:"Unknown tool: "+req.params.name}]};
  }
 } catch(e) { return {isError:true,content:[{type:"text",text:e instanceof Error?e.message:String(e)}]}; }
});
await server.connect(new StdioServerTransport());
