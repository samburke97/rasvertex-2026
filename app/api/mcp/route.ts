// app/api/mcp/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// Claude connector (remote MCP server) for RAS-VERTEX's SimPRO.
//
// Add it in Claude as a custom connector with the URL
//   https://<your-domain>/api/mcp?key=<MCP_SECRET>
// or the URL https://<your-domain>/api/mcp plus the request header
//   Authorization: Bearer <MCP_SECRET>
//
// Stateless Streamable HTTP: each POST carries one JSON-RPC message (or a
// batch) and gets a plain JSON answer. Tools live in lib/mcp/tools.ts; all
// read except the create tools (lib/mcp/actions.ts: jobs, quotes,
// maintenance plans, notes; lib/mcp/clients.ts: customers, sites, contacts;
// lib/mcp/orders.ts: purchase orders) and the schedule changes
// (lib/mcp/schedule.ts: book, move, remove) and simpro_change (any other
// create, edit or delete, lib/mcp/change.ts), which preview first and change
// SimPRO only on a confirmed second call.
// ─────────────────────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { TOOLS } from "@/lib/mcp/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SERVER = { name: "ras-vertex-simpro", version: "1.2.0" };
const LATEST = "2025-06-18";

const INSTRUCTIONS =
  "Access to RAS-VERTEX's live SimPRO (jobs, quotes, customers, sites, schedules, invoices). " +
  "Use the search tools for quick lookups and simpro_get_record for detail. For counts, date ranges, " +
  "totals and reports, read simpro_api_guide and then use simpro_query. Amounts are AUD. " +
  "The simpro_create_* tools and simpro_add_note change the live system: look up the real customer, " +
  "site or job first, ask the person about anything missing or unclear (never guess customers, sites, prices or " +
  "staff), call once for a preview, show it to the person, and only call with confirm_code after they say yes. " +
  "Never confirm on the person's behalf, and never create several records without asking about each. " +
  "If SimPRO turns a create down, tell the person what it needs, ask them for it, and preview again with it; " +
  "don't switch to the browser instead unless they ask. New jobs and quotes are due 14 days after entry unless " +
  "the person says otherwise. Ask who the salesperson and project manager are unless the person said. When a " +
  "contact person is mentioned, check simpro_find_contact first: use an exact match on that customer, ask " +
  "'Did you mean …?' for a close one, and ask which when several match. Before creating a customer, site or contact, search for it; if it " +
  "already exists use it, and if it's new, offer to create it rather than leaving it out. " +
  "Schedule: for requests like 'move Adam Taylor to the waterproofing job at Caprice', work out who, which job, " +
  "which cost centre and which day(s) from what the person said. Find the person by name; find the job with " +
  "simpro_search_jobs (site names, customers and suburbs in SimPRO may not match how people say them, so if " +
  "what you find differs, e.g. a different suburb, say what you found and ask). Prefer open jobs; if several fit, " +
  "list them and ask. Use simpro_job_cost_centres and ask which cost centre when there is more than one, unless " +
  "the person named it (e.g. 'the waterproofing'). When no day is given, ask (offer today or their next booking); " +
  "when moving, look up their bookings with simpro_schedule_view and, if several could be meant, ask which. Then " +
  "preview with simpro_schedule_move, _book or _remove, show it, and confirm only after they say yes. Mention any " +
  "clash the preview warns about. For several days, preview each change and confirm them together only if the " +
  "person agrees to all. " +
  "Purchase orders: use simpro_create_po. Work out the supplier, the job and its cost centre (ask which when there " +
  "are several), and either catalogue items (ask which when an item matches several) or a description and amount " +
  "for things like hire. To add items to an existing PO pass po_id. " +
  "Maintenance plans are SimPRO recurring jobs: simpro_maintenance_plans to see them (by site, customer or next run " +
  "date), simpro_create_maintenance_plan to set one up (ask how often and when it starts if not said), and " +
  "simpro_change PATCH /recurringJobs/{id} to change one. " +
  "For any other change (locking a booking, a job's stage, quote lines and so on) use " +
  "simpro_change: read a similar existing record first to copy its field shapes, preview, explain the change in " +
  "plain words, and confirm each change separately. If it refuses an area (setup, staff records, customer " +
  "invoices, payments, deleting whole records), tell the person it's done in SimPRO. " +
  "Supplier invoices: to scan team@rasvertex.com.au, search that mailbox with the Microsoft 365 connector for emails " +
  "with attachments, pass their message IDs to invoices_seen, and for each new one read the PDF attachment and call " +
  "invoices_submit once per email (is_invoice false for anything that isn't a supplier's tax invoice to us). " +
  "invoices_submit does its own checks and receipts automatically, so no preview or confirm_code is needed; report " +
  "what was receipted and what needs a person.";

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function authorised(req: NextRequest): boolean {
  const secret = process.env.MCP_SECRET;
  if (!secret || secret.length < 24) return false;
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : req.nextUrl.searchParams.get("key") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const result = (id: RpcMessage["id"], value: unknown) => ({ jsonrpc: "2.0", id, result: value });
const failure = (id: RpcMessage["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function handle(msg: RpcMessage) {
  const { id, method, params = {} } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST;
      return result(id, {
        protocolVersion: asked,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, {
        tools: TOOLS.map(({ name, description, inputSchema, readOnly = true }) => ({
          name,
          description,
          inputSchema,
          annotations: readOnly
            ? { readOnlyHint: true, openWorldHint: false }
            : { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return failure(id, -32602, `Unknown tool: ${String(params.name)}`);
      try {
        const text = await tool.run((params.arguments as Record<string, unknown>) ?? {});
        return result(id, { content: [{ type: "text", text }] });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[MCP ${tool.name}]`, message);
        // Tool errors go back to Claude as results, so it can correct the query.
        return result(id, { content: [{ type: "text", text: `Error: ${message}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null; // notifications/initialized etc.
      return failure(id, -32601, `Method not found: ${String(method)}`);
  }
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  let body: RpcMessage | RpcMessage[];
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(failure(null, -32700, "Parse error"), { status: 400 });
  }

  if (Array.isArray(body)) {
    const answers = (await Promise.all(body.map(handle))).filter(Boolean);
    return answers.length ? NextResponse.json(answers) : new NextResponse(null, { status: 202 });
  }
  const answer = await handle(body);
  return answer ? NextResponse.json(answer) : new NextResponse(null, { status: 202 });
}

// No server-sent event stream and no sessions: this server only answers POSTs.
export async function GET() {
  return new NextResponse("Method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
