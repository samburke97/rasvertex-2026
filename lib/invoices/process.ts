// lib/invoices/process.ts
//
// One supplier invoice, start to finish: find its SimPRO PO, check nothing
// looks off, and receipt it. Invoices arrive two ways, both free:
//   processPdf     a PDF dropped onto /invoices, read by lib/invoices/read.ts
//   submitInvoice  fields Claude read from team@ through the Outlook
//                  connector, sent in by the invoices_submit MCP tool
// Clean matches are receipted straight away unless INVOICE_AUTORECEIPT is
// "false"; then they wait as "Ready" for one click.

import { put } from "@vercel/blob";
import { matchInvoice, normNo } from "./match";
import { parseInvoiceText, pdfText, standaloneNumbers } from "./read";
import { attachToOrder, createReceipt, getVendorOrder, listReceipts, matchLines, sameSupplier, type VendorOrder } from "./simpro";
import {
  claimForReceipt,
  findByKey,
  getInvoice,
  insertInvoice,
  markReceipted,
  setMatch,
  setStatus,
  type InvoiceLine,
  type SupplierInvoice,
} from "./store";

export function isAutoReceipt(): boolean {
  return process.env.INVOICE_AUTORECEIPT !== "false";
}

export interface ProcessResult {
  invoice: SupplierInvoice;
  /** True when this invoice had already come in before. */
  duplicate: boolean;
}

export interface InvoiceFields {
  source: "upload" | "email";
  sourceRef?: string | null;
  fileName: string;
  pdfUrl?: string | null;
  supplier: string;
  invoiceNo: string;
  invoiceDate: string | null;
  dueDate: string | null;
  orderRefs: string[];
  exTax: number | null;
  incTax: number | null;
  lines?: InvoiceLine[];
  isCredit?: boolean;
  /** The invoice's text, when we have it: used to recognise the supplier and
   *  find a PO or job number printed without a label. */
  text?: string;
}

async function savePdf(buffer: Buffer, fileName: string): Promise<string | null> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  try {
    const safe = fileName.replace(/[^\w.\-]+/g, "_").slice(-80) || "invoice.pdf";
    const blob = await put(`supplier-invoices/${safe}`, buffer, {
      access: "public",
      addRandomSuffix: true,
      contentType: "application/pdf",
    });
    return blob.url;
  } catch (err) {
    console.error("[Invoices] PDF upload failed:", err);
    return null;
  }
}

function matchFields(po: VendorOrder | null) {
  return {
    poId: po?.ID ?? null,
    jobId: po?.AssignedTo?.Job ?? null,
    vendor: po?.Vendor.Name ?? null,
    costCentre: po?.AssignedTo?.Name ?? null,
  };
}

/** What the supplier check compares against the PO's supplier. */
const supplierText = (i: { supplier: string; text: string }) => `${i.supplier} ${i.text}`.trim();

/** A PDF dropped onto the page: read for free, then submitted. */
export async function processPdf(input: { buffer: Buffer; fileName: string }): Promise<ProcessResult> {
  const pdfUrl = await savePdf(input.buffer, input.fileName);
  let raw = "";
  try {
    raw = await pdfText(input.buffer);
  } catch (err) {
    console.error("[Invoices] PDF text failed:", err);
  }
  const base = { source: "upload" as const, fileName: input.fileName, pdfUrl };
  if (raw.replace(/\s/g, "").length < 40) {
    const invoice = await insertInvoice({
      ...base,
      sourceRef: null,
      dedupeKey: null,
      supplier: "",
      invoiceNo: "",
      invoiceDate: null,
      dueDate: null,
      orderRefs: [],
      text: "",
      exTax: null,
      incTax: null,
      lines: [],
      status: "failed",
      reason: "No text in this PDF (scanned or a photo?). Receipt it by hand.",
    });
    return { invoice, duplicate: false };
  }
  const r = parseInvoiceText(raw);
  return submitInvoice({
    ...base,
    supplier: input.fileName.replace(/\.pdf$/i, ""),
    invoiceNo: r.invoiceNo,
    invoiceDate: r.invoiceDate,
    dueDate: r.dueDate,
    orderRefs: r.orderRefs,
    exTax: r.exTax,
    incTax: r.incTax,
    isCredit: r.isCredit,
    text: r.isInvoice ? r.text : "",
  }, r.isInvoice);
}

/** Records an invoice, matches it and (when clean) receipts it. */
export async function submitInvoice(f: InvoiceFields, isInvoice = true): Promise<ProcessResult> {
  const text = f.text ?? "";
  const key = f.invoiceNo ? normNo(f.invoiceNo) || null : null;
  if (key) {
    const who = supplierText({ supplier: f.supplier, text });
    const seen = (await findByKey(key)).find(
      (i) => i.status !== "failed" && sameSupplier(i.vendor || i.supplier, who),
    );
    if (seen) return { invoice: seen, duplicate: true };
  }

  const invoice = await insertInvoice({
    dedupeKey: key,
    source: f.source,
    sourceRef: f.sourceRef ?? null,
    fileName: f.fileName,
    pdfUrl: f.pdfUrl ?? null,
    supplier: f.supplier,
    invoiceNo: f.invoiceNo,
    invoiceDate: f.invoiceDate,
    dueDate: f.dueDate,
    orderRefs: f.orderRefs,
    text,
    exTax: f.exTax,
    incTax: f.incTax,
    lines: f.lines ?? [],
    status: isInvoice ? "flagged" : "dismissed",
    reason: isInvoice ? "Matching…" : "Not an invoice (statement, quote or similar).",
  });
  if (!isInvoice) return { invoice, duplicate: false };

  let out = await rematch(invoice.id, null, f.isCredit);
  if (out.status === "ready" && isAutoReceipt()) out = await receipt(out.id, "auto");
  return { invoice: out, duplicate: false };
}

/** Matches (again) against SimPRO; forcedPo is a person's choice of PO. */
export async function rematch(id: number, forcedPo: number | null, isCredit = false): Promise<SupplierInvoice> {
  const inv = await getInvoice(id);
  if (!inv) throw new Error("Invoice not found");
  if (inv.status === "receipted" || inv.status === "receipting") return inv;
  try {
    const m = await matchInvoice(
      {
        supplier: supplierText(inv),
        invoiceNo: inv.invoiceNo,
        orderRefs: inv.orderRefs,
        exTax: inv.exTax,
        incTax: inv.incTax,
        isCredit,
        numbers: [...standaloneNumbers(inv.text)],
      },
      forcedPo,
    );
    if (m.status === "ready" && inv.exTax !== null) {
      // Receipts use real catalogue items, so every line has to match one.
      const { problems } = await matchLines(inv.lines, inv.exTax);
      if (problems.length)
        return setMatch(id, { ...matchFields(m.po), status: "flagged", reason: linesReason(problems) });
    }
    return setMatch(id, { ...matchFields(m.po), status: m.status, reason: m.reason });
  } catch (err) {
    console.error("[Invoices] match failed:", err);
    return setMatch(id, {
      ...matchFields(null),
      status: "flagged",
      reason: `Couldn't check SimPRO: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`,
    });
  }
}

function linesReason(problems: string[]): string {
  return `Lines don't match the catalogue: ${problems.join("; ")}.`;
}

/** SimPRO's JSON errors, as a sentence. */
function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const json = msg.indexOf("{");
  if (json >= 0) {
    try {
      const body = JSON.parse(msg.slice(json)) as { errors?: { message?: string; path?: string }[] };
      const parts = (body.errors ?? [])
        .map((e) => (e.path ? `${e.message} (${e.path.replace(/\\?\//g, " ").trim()})` : e.message))
        .filter(Boolean);
      if (parts.length) return `SimPRO said: ${parts.join(" ")}`;
    } catch {}
  }
  return msg.slice(0, 220);
}

function receiptNotes(inv: SupplierInvoice, by: string): string {
  const lines = inv.lines.map((l) => `${l.quantity} × ${l.description} — $${l.amount_ex_gst.toFixed(2)}`);
  return [
    `${inv.vendor || inv.supplier} invoice ${inv.invoiceNo}`,
    ...lines,
    by === "auto" ? "Receipted automatically from the supplier invoice." : `Receipted by ${by} from the supplier invoice.`,
  ].join("\n");
}

/** Receipts a matched invoice in SimPRO. `by` is "auto" or a staff name.
 *  A person may receipt a flagged invoice once they've checked it. */
export async function receipt(id: number, by: string): Promise<SupplierInvoice> {
  if (!(await claimForReceipt(id))) {
    const inv = await getInvoice(id);
    if (!inv) throw new Error("Invoice not found");
    if (inv.status === "receipted") return inv;
    throw new Error("This invoice can't be receipted from its current state.");
  }
  const inv = (await getInvoice(id))!;
  const fail = (reason: string) => setStatus(id, "flagged", reason);
  try {
    if (!inv.poId || inv.exTax === null) return await fail("Choose a PO first.");
    const po = await getVendorOrder(inv.poId);
    if (!po) return await fail(`SimPRO has no PO ${inv.poId}.`);
    // Last check against SimPRO itself, right before writing.
    const existing = (await listReceipts(po.ID)).find(
      (r) => normNo(r.VendorInvoiceNo ?? "") === normNo(inv.invoiceNo),
    );
    if (existing) return await setStatus(id, "existing", `Already receipted on PO ${po.ID}.`);
    const { matches, problems } = await matchLines(inv.lines, inv.exTax);
    if (problems.length) return await fail(linesReason(problems));
    const receiptId = await createReceipt({
      po,
      invoiceNo: inv.invoiceNo,
      invoiceDate: inv.invoiceDate ?? new Date().toISOString().slice(0, 10),
      dueDate: inv.dueDate,
      matches,
      notes: receiptNotes(inv, by),
    });
    const done = await markReceipted(id, receiptId, by);
    // The receipt stands even if the attachment doesn't go through.
    if (inv.pdfUrl) {
      try {
        const res = await fetch(inv.pdfUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await attachToOrder(po.ID, `${inv.vendor || inv.supplier} ${inv.invoiceNo}`.trim(), Buffer.from(await res.arrayBuffer()));
      } catch (err) {
        console.error("[Invoices] attach failed:", err);
      }
    }
    return done;
  } catch (err) {
    console.error("[Invoices] receipt failed:", err);
    return fail(`Receipt failed. ${friendly(err)}`);
  }
}
