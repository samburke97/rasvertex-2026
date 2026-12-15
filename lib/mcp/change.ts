// lib/mcp/change.ts
// ─────────────────────────────────────────────────────────────────────────────
// simpro_change: any create, edit or delete SimPRO's API allows, for the
// requests the dedicated tools don't cover (editing a PO or a maintenance
// plan, locking a booking, a job's stage, a line on a quote…).
//
// Same two steps as the other write tools: the first call checks the path
// takes that method (SimPRO's OPTIONS answer), shows the record as it is now
// for an edit or delete, and answers with a code; only a second call with
// that code, for exactly the same change, sends it. Every change, and every
// failed one, is written to mcp_actions.
//
// Some areas stay closed because a mistake there is hard to undo or moves
// money: company setup, staff records, customer invoices and payments, and
// deleting whole jobs, quotes, customers, sites, POs and the like (archive
// them or change their stage instead).
// ─────────────────────────────────────────────────────────────────────────────

import { codeFor, explain, log, previewText, str } from "./actions";
import { normalisePath, simproAllowed, simproRead, simproSend, toText } from "./simpro";
import type { Tool } from "./tools";

type Method = "POST" | "PATCH" | "DELETE";

/** Why a change is refused here, or null. */
function blocked(method: Method, path: string): string | null {
  if (/^\/setup\//i.test(path)) return "Company setup (rates, cost centres, settings) is changed in SimPRO itself, not here.";
  if (/^\/employees\b/i.test(path)) return "Staff records are changed in SimPRO itself, not here.";
  if (/^\/(invoices|customerInvoices|creditNotes)\b/i.test(path) || /payment/i.test(path))
    return "Customer invoices, credit notes and payments are changed in SimPRO itself, not here.";
  if (
    method === "DELETE" &&
    /^\/(jobs|quotes|leads|invoices|sites|vendorOrders|contractors|catalogs|prebuilds|customers\/(companies|individuals))\/\d+\/?$/i.test(path)
  )
    return "Whole jobs, quotes, customers, sites, POs and the like aren't deleted from here. Archive them or change their stage instead, or delete in SimPRO.";
  return null;
}

/** A record's fields, trimmed for a preview. */
function brief(rec: unknown, keys?: string[]): unknown {
  if (!rec || typeof rec !== "object") return rec;
  const r = rec as Record<string, unknown>;
  const pick = keys?.length ? keys.filter((k) => k in r) : Object.keys(r).slice(0, 25);
  return Object.fromEntries(pick.map((k) => [k, r[k]]));
}

export const CHANGE_TOOLS: Tool[] = [
  {
    name: "simpro_change",
    readOnly: false,
    description:
      "Make any other change in RAS-VERTEX's live SimPRO through its API: create (POST), edit (PATCH) or delete (DELETE) " +
      "a record or a child record, e.g. a PO's details, a job's stage, a booking's lock, a quote's lines, a " +
      "maintenance plan's dates or frequency (/recurringJobs/{id}). Use the dedicated tools when one fits (jobs, " +
      "quotes, maintenance plans, purchase orders, notes, customers, sites, contacts, schedule). Before building a body, fetch an existing record of the same kind with simpro_query (display=all) " +
      "and copy its field names and shapes; for a link to another record send its ID. Two steps: call without " +
      "confirm_code for a preview (it checks SimPRO takes that method on that path and shows the record as it is " +
      "now), show it to the person in plain words, and only after they confirm call again with the same method, path " +
      "and body plus confirm_code. One change per confirmation. Company setup, staff records, customer invoices and " +
      "payments, and deleting whole jobs, quotes, customers, sites or POs are refused.",
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["POST", "PATCH", "DELETE"] },
        path: {
          type: "string",
          description: "Path under the company, e.g. /vendorOrders/ (create), /jobs/11471 (edit) or /jobs/11471/sections/36712/costCenters/14059/schedules/99145",
        },
        body: { type: "object", description: "Fields to send for POST or PATCH (only the fields to change, for PATCH)" },
        summary: { type: "string", description: "One plain sentence of what this does, as you'll tell the person" },
        confirm_code: { type: "string", description: "Only on the second call, from the preview" },
      },
      required: ["method", "path", "summary"],
    },
    run: async (a) => {
      const method = str(a.method).toUpperCase() as Method;
      if (!["POST", "PATCH", "DELETE"].includes(method)) throw new Error("method must be POST, PATCH or DELETE");
      const path = normalisePath(str(a.path));
      const body = method === "DELETE" ? undefined : a.body && typeof a.body === "object" ? (a.body as Record<string, unknown>) : {};
      if (method === "PATCH" && !Object.keys(body ?? {}).length) throw new Error("Give the fields to change in body");
      const why = blocked(method, path);
      if (why) throw new Error(`Not allowed: ${why} Tell the person.`);

      const details = { method, path, body };
      const code = codeFor("simpro_change", details);
      const given = str(a.confirm_code);

      if (given !== code) {
        const allowed = await simproAllowed(path);
        if (!allowed.includes(method)) {
          throw new Error(
            `SimPRO doesn't take ${method} on ${path} (it allows ${allowed.join(", ") || "nothing"}). ` +
              (method === "POST" ? "Creates go to a list path ending in a slash." : "Edits and deletes go to one record's path, ending in its ID."),
          );
        }
        let now: unknown;
        if (method !== "POST") {
          now = (await simproRead(path).catch(() => null))?.data;
          if (now == null) throw new Error(`Couldn't read ${path} to show it as it is now. Check the path.`);
        }
        return previewText(
          {
            what: str(a.summary),
            method,
            path,
            ...(method === "PATCH" ? { now: brief(now, Object.keys(body!)), change_to: body } : {}),
            ...(method === "DELETE" ? { deletes: brief(now) } : {}),
            ...(method === "POST" ? { creates: body } : {}),
          },
          code,
          given ? ["The confirm_code didn't match this change, so this is a fresh preview."] : [],
          "change",
        );
      }

      try {
        const res = await simproSend(method, path, body);
        const made = (res as { ID?: number })?.ID;
        await log("simpro_change", { ...details, summary: str(a.summary) }, { ok: true, record: made });
        return toText({ status: "DONE", method, path, result: res });
      } catch (err) {
        const m = explain(err);
        await log("simpro_change", { ...details, summary: str(a.summary) }, { ok: false, error: m });
        if (!/HTTP 4\d\d/.test(m)) throw new Error(m);
        throw new Error(
          `SimPRO turned it down, so nothing changed. Its answer: ${m}. If it names a field, fix the body (compare with ` +
            "an existing record) and preview again; tell the person in plain words if it needs something from them.",
        );
      }
    },
  },
];
