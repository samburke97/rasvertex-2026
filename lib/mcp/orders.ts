// lib/mcp/orders.ts
// ─────────────────────────────────────────────────────────────────────────────
// simpro_create_po: a purchase order on a job cost centre in live SimPRO, or
// more items on an existing PO.
//
// Two kinds, as in SimPRO:
//   Catalogue   — catalogue items with quantities and prices (found by part
//                 number or name; several matches are listed to ask which)
//   Description — a text description and one amount ex GST (hire, a shop
//                 run, a subbie bill)
//
// Verified against the live API (Dec 2026): POST /vendorOrders/ takes
// {Vendor, AssignedTo: job cost centre ID, Type, Description, Amount,
// Reference, PrivateNotes, VendorNotes}; Amount is write-only and sets a
// description PO's total ex GST (Totals can't be sent). Items go to
// POST /vendorOrders/{id}/catalogs/ {Catalog, Price, Allocations}. A failed
// PATCH leaves the PO "currently opened" for a while, so this tool only POSTs.
//
// Same two steps as the other write tools: a preview with a code, then the
// create only on a second call with it. Logged to mcp_actions.
// ─────────────────────────────────────────────────────────────────────────────

import { codeFor, explain, html, id, log, previewText, str } from "./actions";
import { jobHead, pickCentre, today } from "./schedule";
import { like, simproCreate, simproRead, toText } from "./simpro";
import type { Tool } from "./tools";

type Args = Record<string, unknown>;

interface Vendor {
  ID: number;
  Name: string;
}

interface CatalogItem {
  ID: number;
  PartNo?: string;
  Name: string;
  TradePrice?: number;
}

interface Line {
  item: string;
  catalog_id: number;
  quantity: number;
  unit_price_ex: number | null;
}

const rows = <T>(page: { data: unknown } | null) => (Array.isArray(page?.data) ? (page!.data as T[]) : []);
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const round2 = (n: number) => Math.round(n * 100) / 100;
const aud = (n: number) => `$${n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(typeof v === "string" ? v.replace(/[$,\s]/g, "") : v);
  return Number.isFinite(n) ? round2(n) : null;
};

/** A supplier by name: the one match, or an error listing the candidates. */
async function vendor(name: string): Promise<Vendor> {
  if (!name) throw new Error("Say which supplier: give vendor (a name).");
  const found = rows<Vendor>(await simproRead("/vendors/", { Name: like(name), columns: "ID,Name", pageSize: 30 }));
  const exact = found.filter((v) => squash(v.Name) === squash(name));
  if (exact.length === 1) return { ID: exact[0].ID, Name: exact[0].Name.trim() };
  if (found.length === 1) return { ID: found[0].ID, Name: found[0].Name.trim() };
  if (!found.length) {
    throw new Error(`No supplier matching "${name}" in SimPRO. Ask the person which supplier (it may be under another name), or add it in SimPRO first.`);
  }
  throw new Error(`"${name}" matches several suppliers: ${found.map((v) => `${v.Name.trim()} (${v.ID})`).join(", ")}. Ask which one.`);
}

/** A catalogue item by ID, part number or name; several matches are listed to ask which. */
async function catalogItem(l: Line): Promise<CatalogItem> {
  const cols = { columns: "ID,PartNo,Name,TradePrice", pageSize: 20 };
  if (l.catalog_id) {
    const one = (await simproRead(`/catalogs/${l.catalog_id}`, { columns: cols.columns }).catch(() => null))?.data as CatalogItem | undefined;
    if (!one?.ID) throw new Error(`No catalogue item with ID ${l.catalog_id}.`);
    return one;
  }
  const q = l.item;
  let found = rows<CatalogItem>(await simproRead("/catalogs/", { PartNo: q, ...cols }).catch(() => null));
  if (!found.length) found = rows<CatalogItem>(await simproRead("/catalogs/", { PartNo: like(q), ...cols }).catch(() => null));
  if (!found.length) {
    const words = q.split(/\s+/).filter((w) => w.length > 1).slice(0, 4);
    found = rows<CatalogItem>(await simproRead("/catalogs/", { Name: `%${words.join("%")}%`, ...cols }).catch(() => null));
  }
  const exact = found.filter((c) => squash(c.Name) === squash(q) || squash(c.PartNo ?? "") === squash(q));
  if (exact.length === 1) return exact[0];
  if (found.length === 1) return found[0];
  if (!found.length) {
    throw new Error(
      `"${q}" isn't in the SimPRO catalogue. Ask the person for the part number, or make it a description PO ` +
        "(description and amount_ex) instead.",
    );
  }
  throw new Error(
    `"${q}" matches ${found.length}${found.length === 20 ? "+" : ""} catalogue items: ` +
      found.slice(0, 10).map((c) => `${c.Name} [${c.PartNo ?? ""}] $${c.TradePrice ?? "?"} (catalog_id ${c.ID})`).join("; ") +
      ". Ask which one, then call again with its catalog_id.",
  );
}

function readLines(a: Args): Line[] {
  const list = (Array.isArray(a.items) ? a.items : []).map((x) => x as Args);
  const lines = list.map((x) => ({
    item: str(x.item).slice(0, 200),
    catalog_id: id(x.catalog_id),
    quantity: Number(x.quantity ?? 1),
    unit_price_ex: money(x.unit_price_ex),
  }));
  for (const l of lines) {
    if (!l.item && !l.catalog_id) throw new Error("Each item needs item (part number or name) or catalog_id");
    if (!(l.quantity > 0) || l.quantity > 100000) throw new Error(`${l.item || l.catalog_id}: quantity must be above 0`);
    if (l.unit_price_ex !== null && l.unit_price_ex < 0) throw new Error(`${l.item || l.catalog_id}: unit_price_ex can't be negative`);
  }
  return lines;
}

interface Order {
  ID: number;
  Type?: string;
  Stage?: string;
  Vendor?: Vendor;
  AssignedTo?: { ID: number; Name?: string; Job?: number };
  StorageDevice?: { ID: number };
  Totals?: { ExTax?: number; IncTax?: number };
}

const totals = (poId: number) =>
  simproRead(`/vendorOrders/${poId}`, { columns: "ID,Totals" })
    .then((r) => (r.data as Order).Totals)
    .catch(() => undefined);

/** Adds the priced items to a PO. Returns what failed, if anything. */
async function addItems(poId: number, cc: number, storage: number, priced: { line: Line; item: CatalogItem; price: number }[]) {
  const problems: string[] = [];
  for (const p of priced) {
    await simproCreate(`/vendorOrders/${poId}/catalogs/`, {
      Catalog: p.item.ID,
      Price: p.price,
      Allocations: [{ StorageDevice: storage, AssignedTo: cc, Quantity: p.line.quantity }],
    }).catch((e) => problems.push(`${p.item.Name}: ${explain(e)}`));
  }
  return problems;
}

export const ORDER_TOOLS: Tool[] = [
  {
    name: "simpro_create_po",
    readOnly: false,
    description:
      "Raise a purchase order in RAS-VERTEX's live SimPRO for a supplier, on a job cost centre, or add catalogue " +
      "items to an existing PO (give po_id). Either catalogue items (items: part number or name, quantity, price) or a " +
      "description PO (description + amount_ex, e.g. a hire or a one-off purchase). Find the job first " +
      "(simpro_search_jobs); if it has more than one cost centre, ask which (simpro_job_cost_centres). Items are found " +
      "in the catalogue by part number or name; when several match, ask which and pass catalog_id. Prices default to " +
      "the catalogue trade price. Two steps: call without confirm_code for a preview, show it to the person, and only " +
      "after they confirm call again with the same details plus confirm_code. Receipting a supplier invoice against a " +
      "PO is the invoices tools, not this.",
    inputSchema: {
      type: "object",
      properties: {
        vendor: { type: "string", description: "Supplier name as the person said it, e.g. Dulux, Bunnings, Coates" },
        job_id: { type: "number", description: "Job number the PO is for" },
        cost_centre_id: { type: "number", description: "Job cost centre ID from simpro_job_cost_centres. Needed when the job has more than one." },
        items: {
          type: "array",
          description: "Catalogue items. Leave out for a description PO.",
          items: {
            type: "object",
            properties: {
              item: { type: "string", description: "Part number or name as given" },
              catalog_id: { type: "number", description: "Catalogue item ID, once the person has picked one of several matches" },
              quantity: { type: "number", description: "Default 1" },
              unit_price_ex: { type: "number", description: "Price each ex GST. Default: the catalogue trade price" },
            },
          },
        },
        description: { type: "string", description: "What's being bought (a description PO's text, or a note on a catalogue PO)" },
        amount_ex: { type: "number", description: "Description PO only: the total ex GST" },
        reference: { type: "string", description: "Optional. Default: SimPRO's 'Job No. … - job name'" },
        notes: { type: "string", description: "Optional private notes on the PO" },
        notes_to_supplier: { type: "string", description: "Optional notes printed for the supplier" },
        po_id: { type: "number", description: "Add the items to this existing PO instead of raising a new one" },
        confirm_code: { type: "string", description: "Only on the second call, from the preview" },
      },
    },
    run: async (a: Args) => {
      const lines = readLines(a);
      const poId = id(a.po_id);
      const description = str(a.description).slice(0, 2000);
      const amount = money(a.amount_ex);

      // Who, where and what kind.
      let existing: Order | null = null;
      let jobId = id(a.job_id);
      let ccId = id(a.cost_centre_id);
      if (poId) {
        existing = (await simproRead(`/vendorOrders/${poId}`, { columns: "ID,Type,Stage,Vendor,AssignedTo,StorageDevice" }).catch(() => null))
          ?.data as Order | null;
        if (!existing?.ID) throw new Error(`No PO ${poId}.`);
        if (!lines.length) throw new Error("Give the items to add to the PO");
        if (existing.Type && existing.Type !== "Catalogue") throw new Error(`PO ${poId} is a ${existing.Type} PO, so it doesn't take catalogue items.`);
        if (!existing.AssignedTo?.ID) throw new Error(`PO ${poId} isn't on a job cost centre.`);
        jobId = existing.AssignedTo.Job ?? jobId;
        ccId = existing.AssignedTo.ID;
      } else {
        if (!jobId) throw new Error("Give the job_id the PO is for (search for the job first)");
        if (lines.length && amount !== null) throw new Error("Give either catalogue items or amount_ex for a description PO, not both");
        if (!lines.length && amount === null) throw new Error("Give the items, or a description and amount_ex for a description PO");
        if (!lines.length && !description) throw new Error("A description PO needs a description of what's being bought");
        if (amount !== null && !(amount > 0)) throw new Error("amount_ex must be above 0");
      }
      const [supplier, head, cc] = await Promise.all([
        existing?.Vendor ? Promise.resolve({ ID: existing.Vendor.ID, Name: existing.Vendor.Name.trim() }) : vendor(str(a.vendor)),
        jobHead(jobId),
        pickCentre(jobId, ccId),
      ]);

      // Items and prices.
      const priced: { line: Line; item: CatalogItem; price: number }[] = [];
      for (const line of lines) {
        const item = await catalogItem(line);
        const price = line.unit_price_ex ?? round2(Number(item.TradePrice ?? 0));
        if (!(price > 0)) throw new Error(`${item.Name} has no trade price in SimPRO. Ask the person the price each, then pass unit_price_ex.`);
        priced.push({ line, item, price });
      }
      // SimPRO takes each catalogue item once per PO.
      const ids = priced.map((p) => p.item.ID);
      if (new Set(ids).size !== ids.length) throw new Error("List each catalogue item once, with the total quantity");
      if (poId) {
        const onPo = rows<{ Catalog: { ID: number; Name: string } }>(
          await simproRead(`/vendorOrders/${poId}/catalogs/`, { pageSize: 250 }),
        );
        const already = onPo.filter((x) => ids.includes(x.Catalog.ID));
        if (already.length) {
          throw new Error(
            `Already on PO ${poId}: ${already.map((x) => `${x.Catalog.Name} (catalog_id ${x.Catalog.ID})`).join(", ")}. ` +
              `To change the quantity, use simpro_change on /vendorOrders/${poId}/catalogs/{catalog_id} (read it first).`,
          );
        }
      }
      const totalEx = lines.length ? round2(priced.reduce((t, p) => t + p.price * p.line.quantity, 0)) : amount!;

      const details = {
        po_id: poId,
        vendor: supplier.ID,
        job: jobId,
        cost_centre: cc.cost_centre_id,
        type: lines.length ? "Catalogue" : "Description",
        items: priced.map((p) => ({ catalog: p.item.ID, quantity: p.line.quantity, price: p.price })),
        description,
        amount_ex: lines.length ? null : amount,
        reference: str(a.reference).slice(0, 200),
        notes: str(a.notes),
        notes_to_supplier: str(a.notes_to_supplier),
      };
      const code = codeFor("simpro_create_po", details);
      const given = str(a.confirm_code);

      if (given !== code) {
        const warnings: string[] = [];
        if (given) warnings.push("The confirm_code didn't match these details, so this is a fresh preview.");
        if (!/progress|pending/i.test(head.stage)) warnings.push(`Job ${jobId} is at stage "${head.stage}".`);
        for (const p of priced) {
          const trade = Number(p.item.TradePrice ?? 0);
          if (trade > 0 && (p.price / trade > 1.5 || p.price / trade < 0.5)) {
            warnings.push(`${p.item.Name}: ${aud(p.price)} each, but the catalogue trade price is ${aud(trade)}. Check the units.`);
          }
        }
        if (!poId) {
          const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
          const recent = rows<Order>(
            await simproRead("/vendorOrders/", {
              "Vendor.ID": supplier.ID,
              DateIssued: `ge(${since})`,
              columns: "ID,AssignedTo,Totals",
              pageSize: 50,
            }).catch(() => null),
          ).filter((o) => o.AssignedTo?.ID === cc.cost_centre_id);
          if (recent.length) {
            warnings.push(
              `${supplier.Name} already has PO(s) on this cost centre this week: ` +
                recent.map((o) => `${o.ID}${o.Totals?.ExTax != null ? ` (${aud(o.Totals.ExTax)} ex)` : ""}`).join(", ") +
                ". Check this isn't a duplicate, or add to that PO with po_id.",
            );
          }
        }
        return previewText(
          {
            record: poId ? `ITEMS ON PO ${poId}` : `PURCHASE ORDER (${details.type})`,
            supplier: supplier.Name,
            job: `${jobId}: ${head.name}`,
            site: head.site,
            cost_centre: cc.name,
            items: priced.length
              ? priced.map((p) => `${p.line.quantity} × ${p.item.Name}${p.item.PartNo ? ` [${p.item.PartNo}]` : ""} @ ${aud(p.price)} = ${aud(round2(p.price * p.line.quantity))} ex`)
              : undefined,
            description: description || undefined,
            total_ex_gst: aud(totalEx),
            total_inc_gst: aud(round2(totalEx * 1.1)),
            reference: poId ? undefined : details.reference || `Job No. ${jobId} - ${head.name}`,
            notes: details.notes || undefined,
            notes_to_supplier: details.notes_to_supplier || undefined,
            date_issued: poId ? undefined : today(),
          },
          code,
          warnings,
        );
      }

      // Raise the PO (unless adding to one).
      let orderId = poId;
      if (!orderId) {
        try {
          const made = await simproCreate<{ ID: number }>("/vendorOrders/", {
            Vendor: supplier.ID,
            AssignedTo: cc.cost_centre_id,
            Type: details.type,
            ...(description ? { Description: description } : {}),
            ...(details.amount_ex !== null ? { Amount: details.amount_ex } : {}),
            ...(details.reference ? { Reference: details.reference } : {}),
            ...(details.notes ? { PrivateNotes: html(details.notes) } : {}),
            ...(details.notes_to_supplier ? { VendorNotes: html(details.notes_to_supplier) } : {}),
          });
          if (!made?.ID) throw new Error("SimPRO didn't return the new PO's ID");
          orderId = made.ID;
        } catch (err) {
          const m = explain(err);
          const e = new Error(
            /HTTP 4\d\d/.test(m)
              ? `SimPRO turned the PO down, so nothing was created. Its answer: ${m}. Tell the person in plain words what it needs.`
              : m,
          );
          await log("simpro_create_po", details, { ok: false, error: e.message });
          throw e;
        }
      }
      // The PO exists from here on: a failed item is reported, not thrown,
      // so Claude doesn't raise a second PO.
      const problems = await addItems(orderId, cc.cost_centre_id, existing?.StorageDevice?.ID ?? 1, priced);
      const total = await totals(orderId);
      await log("simpro_create_po", details, { ok: !problems.length, record: orderId, error: problems.length ? problems.join(" | ") : undefined });
      return toText({
        status: problems.length
          ? `${poId ? "SOME ITEMS FAILED" : "PO CREATED, BUT SOME ITEMS FAILED"} — do not raise it again`
          : poId ? "ITEMS ADDED" : "PO CREATED",
        po_id: orderId,
        supplier: supplier.Name,
        job: jobId,
        cost_centre: cc.name,
        total_ex_gst: total?.ExTax != null ? aud(total.ExTax) : undefined,
        total_inc_gst: total?.IncTax != null ? aud(total.IncTax) : undefined,
        problems: problems.length ? problems : undefined,
      });
    },
  },
];
