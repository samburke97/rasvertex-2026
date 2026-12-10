// lib/invoices/simpro.ts
//
// SimPRO purchase orders (vendor orders) for supplier invoice matching.
// Read side verified against live data (Dec 2026):
//   GET /vendorOrders/{id}            Type 'Description', Description 'Paint ',
//                                     Vendor {ID, Name}, Status {ID 23 Created |
//                                     26 Completed}, AssignedTo {ID (cost centre
//                                     on the job), CostCenter, Job, Section},
//                                     Totals {ExTax, IncTax} ($0 until receipted)
//   GET /vendorOrders/{id}/receipts/  [{ID, VendorInvoiceNo, DateIssued, DueDate}]
//   POST /vendorOrders/{id}/receipts/ allowed; receipt lines can't be posted
//                                     separately, so they go in the same body.
// New POs are 'Catalogue' type with no items, and SimPRO refuses a receipt on
// them ("does not have any items on backorder"). By hand the team switches the
// PO to a 'Description' PO, but the API can't change Type ("This API Column
// does not allow PATCH requests"). So createReceipt adds the invoice's real
// catalogue items to the PO and receipts those.

import { getSimproConfig, simproFetch } from "@/lib/server/simpro";

export interface VendorOrder {
  ID: number;
  Type?: string;
  Description?: string;
  Reference?: string;
  Stage?: string;
  Status?: { ID: number; Name: string };
  Vendor: { ID: number; Name: string };
  StorageDevice?: { ID: number; Name: string };
  AssignedTo?: {
    ID: number;
    CostCenter?: { ID: number; Name: string };
    Name?: string;
    Job?: number;
    Section?: number;
  };
  Totals?: { ExTax: number; IncTax: number };
}

export interface ReceiptSummary {
  ID: number;
  VendorInvoiceNo: string;
  DateIssued?: string;
}

const COMPLETED = 26;

function url(path: string): string {
  return `${getSimproConfig().baseUrl}/api/v1.0/companies/0/${path}`;
}

async function retry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries || !/HTTP 429/.test(String(err))) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** (i - 1)));
    }
  }
}

/** The PO, or null when SimPRO has no PO with that number. */
export async function getVendorOrder(id: number): Promise<VendorOrder | null> {
  try {
    return await retry(() => simproFetch<VendorOrder>(url(`vendorOrders/${id}`)));
  } catch (err) {
    if (/HTTP 404/.test(String(err))) return null;
    throw err;
  }
}

export async function listReceipts(poId: number): Promise<ReceiptSummary[]> {
  try {
    return await retry(() => simproFetch<ReceiptSummary[]>(url(`vendorOrders/${poId}/receipts/?pageSize=250`)));
  } catch (err) {
    if (/HTTP 404/.test(String(err))) return [];
    throw err;
  }
}

/** The newest 1,000 POs (completed ones too, so a re-sent invoice is still
 *  recognised), for invoices that print the PO or job number without a label. */
export async function recentOrders(): Promise<VendorOrder[]> {
  const cols = "ID,Description,Reference,Status,Vendor,AssignedTo,Totals";
  const out: VendorOrder[] = [];
  for (let page = 1; page <= 4; page++) {
    const rows = await retry(() =>
      simproFetch<VendorOrder[]>(
        url(`vendorOrders/?pageSize=250&page=${page}&orderby=-ID&columns=${cols}`),
      ),
    );
    out.push(...rows);
    if (rows.length < 250) break;
  }
  return out;
}

export function isCompleted(po: VendorOrder): boolean {
  return po.Status?.ID === COMPLETED;
}

// ── Supplier names ─────────────────────────────────────────────────────────
// "Haymes Paint" on the invoice vs "Paint Right - Haymes Paint Shop" in
// SimPRO: the same supplier when they share a distinctive word. The invoice
// side may be its whole text, so our own name and address (printed on every
// invoice) and common place words never count.

const GENERIC = new Set(
  (
    "pty ltd limited group the and for from with co company australia aust qld queensland trading trust " +
    "services service supplies supply solutions paint paints shop store hardware hire building products " +
    "centre center sales wholesale invoice tax total amount gst date page phone email customer order " +
    // us, and places around us
    "rope access vertex ras kunda park kessling avenue lysaght coolum beach sunshine coast north south " +
    "east west road street drive unit maroochydore noosa caloundra buderim brisbane"
  ).split(" "),
);

function words(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !GENERIC.has(w));
}

export function sameSupplier(a: string, b: string): boolean {
  const wa = words(a);
  const wb = new Set(words(b));
  if (!wa.length || !wb.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return wa.some((w) => wb.has(w));
}

// ── Receipting ─────────────────────────────────────────────────────────────

// ── Catalogue items ────────────────────────────────────────────────────────
// Each invoice line is receipted as the real catalogue item, found by the
// supplier's part number or exact name. Anything less than one sure match
// leaves the invoice for a person.

export interface CatalogItem {
  ID: number;
  PartNo: string;
  Name: string;
  TradePrice?: number | null;
  Archived?: boolean;
}

export interface LineMatch {
  line: { description: string; quantity: number; amount_ex_gst: number; code?: string };
  item: CatalogItem;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

async function searchCatalog(field: "PartNo" | "Name", value: string): Promise<CatalogItem[]> {
  const q = new URLSearchParams({ [field]: value, columns: "ID,PartNo,Name,TradePrice,Archived", pageSize: "20" });
  const rows = await retry(() => simproFetch<CatalogItem[]>(url(`catalogs/?${q}`)));
  return rows.filter((r) => !r.Archived);
}

/** The one catalogue item for an invoice line, or why there isn't one. */
export async function findCatalogItem(line: LineMatch["line"]): Promise<CatalogItem | string> {
  const label = line.code ? `${line.code} ${line.description}` : line.description;
  let found: CatalogItem[] = [];
  if (line.code?.trim()) {
    const code = line.code.trim();
    found = (await searchCatalog("PartNo", code)).filter((c) => squash(c.PartNo) === squash(code));
  }
  if (!found.length && line.description.trim()) {
    // Exact name, ignoring case, spacing and punctuation.
    const name = line.description.trim().replace(/\s+/g, " ");
    const words = name.split(" ").filter((w) => w.length > 2).slice(0, 3);
    const pool = words.length ? await searchCatalog("Name", `%${words.join("%")}%`) : [];
    found = pool.filter((c) => squash(c.Name) === squash(name));
  }
  if (found.length === 0) return `"${label}" isn't in the catalogue`;
  if (found.length > 1)
    return `"${label}" matches ${found.length} catalogue items (${found.map((c) => c.ID).join(", ")})`;
  const item = found[0];
  const unit = line.quantity ? line.amount_ex_gst / line.quantity : line.amount_ex_gst;
  const cost = Number(item.TradePrice ?? 0);
  if (cost > 0 && unit > 0 && (unit / cost > 1.5 || unit / cost < 0.5))
    return `"${label}" is $${unit.toFixed(2)} each on the invoice but $${cost.toFixed(2)} in the catalogue (#${item.ID}): check the units`;
  return item;
}

/** Every line matched to a catalogue item, or the problems. */
export async function matchLines(
  lines: LineMatch["line"][],
  exTax: number,
): Promise<{ matches: LineMatch[]; problems: string[] }> {
  if (!lines.length) return { matches: [], problems: ["The invoice's line items weren't read."] };
  const problems: string[] = [];
  const sum = lines.reduce((t, l) => t + l.amount_ex_gst, 0);
  if (Math.abs(sum - exTax) > 0.05)
    problems.push(`The lines add up to $${sum.toFixed(2)}, not the invoice's $${exTax.toFixed(2)} ex GST`);
  const matches: LineMatch[] = [];
  for (const line of lines) {
    const r = await findCatalogItem(line);
    if (typeof r === "string") problems.push(r);
    else matches.push({ line, item: r });
  }
  return { matches, problems };
}

export interface ReceiptInput {
  po: VendorOrder;
  invoiceNo: string;
  invoiceDate: string; // YYYY-MM-DD
  dueDate: string | null;
  matches: LineMatch[];
  notes: string;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function notesHtml(text: string): string {
  return text
    .split("\n")
    .map((l) => `<div style="font-size: 10pt;">${esc(l) || "&nbsp;"}</div>`)
    .join("");
}

const cents = (n: number) => Math.round(n * 100) / 100;

interface PoItem {
  Catalog: { ID: number };
}

/** Receipts the invoice's catalogue items on the PO, adding them to the PO
 *  first (at the invoice's quantities and prices, allocated to the PO's job
 *  cost centre). Items already on the PO from an earlier attempt aren't
 *  added again. Returns the new receipt's ID. */
export async function createReceipt(r: ReceiptInput): Promise<number> {
  const cc = r.po.AssignedTo?.ID;
  if (!cc) throw new Error(`PO ${r.po.ID} isn't assigned to a job cost centre.`);
  const storage = r.po.StorageDevice?.ID ?? 1;
  const allocation = (qty: number) => [{ StorageDevice: storage, AssignedTo: cc, Quantity: qty }];

  const onPo = new Set(
    (await retry(() => simproFetch<PoItem[]>(url(`vendorOrders/${r.po.ID}/catalogs/`)))).map((i) => i.Catalog.ID),
  );
  for (const { line, item } of r.matches) {
    if (onPo.has(item.ID)) continue;
    await simproFetch(url(`vendorOrders/${r.po.ID}/catalogs/`), {
      method: "POST",
      body: JSON.stringify({
        Catalog: item.ID,
        Price: cents(line.amount_ex_gst / (line.quantity || 1)),
        Allocations: allocation(line.quantity || 1),
      }),
    });
    onPo.add(item.ID);
  }

  // A new receipt takes in everything still outstanding on the PO (its line
  // items can't be sent), so outstanding must be exactly this invoice.
  const outstanding = new Map<number, number>();
  for (const id of onPo) {
    const it = await retry(() => simproFetch<PoItemDetail>(url(`vendorOrders/${r.po.ID}/catalogs/${id}`)));
    const left = (it.Allocations ?? []).reduce((t, a) => t + (a.Quantity?.Total ?? 0) - (a.Quantity?.Received ?? 0), 0);
    if (left > 0) outstanding.set(id, left);
  }
  const wanted = new Map<number, number>();
  for (const { line, item } of r.matches) wanted.set(item.ID, (wanted.get(item.ID) ?? 0) + (line.quantity || 1));
  const same =
    outstanding.size === wanted.size &&
    [...wanted].every(([id, q]) => Math.abs((outstanding.get(id) ?? 0) - q) < 0.001);
  if (!same)
    throw new Error(
      `PO ${r.po.ID} has other items still to receive, so receipting it would take those in too. Receipt it in SimPRO.`,
    );

  const res = await simproFetch<{ ID: number }>(url(`vendorOrders/${r.po.ID}/receipts/`), {
    method: "POST",
    body: JSON.stringify({
      VendorInvoiceNo: r.invoiceNo,
      DateIssued: r.invoiceDate,
      Notes: notesHtml(r.notes),
    }),
  });
  // SimPRO sets the receipt's due date itself (DueDate can't be POSTed or
  // PATCHed); the real one travels with the bill to Xero instead.
  return res.ID;
}

interface PoItemDetail {
  Allocations?: { Quantity?: { Received?: number; Total?: number } }[];
}

/** Puts the supplier's invoice PDF on the PO, beside its receipt. */
export async function attachToOrder(poId: number, fileName: string, pdf: Buffer): Promise<void> {
  const name = /\.pdf$/i.test(fileName) ? fileName : `${fileName || "invoice"}.pdf`;
  await retry(() =>
    simproFetch(url(`vendorOrders/${poId}/attachments/files/`), {
      method: "POST",
      body: JSON.stringify({ Filename: name, Base64Data: pdf.toString("base64"), Public: false, Email: false }),
    }),
  );
}
