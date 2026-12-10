// lib/invoices/store.ts
//
// Neon storage for supplier invoices (/invoices). The tables are created on
// first use. dedupe_key is the normalised invoice number: an invoice with the
// same number from the same supplier (emailed and dropped in, or re-sent) is
// recognised and never processed, or receipted, twice.

import { neon } from "@neondatabase/serverless";

function db() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

let ready: Promise<unknown> | null = null;
function ensure() {
  ready ??= (async () => {
    const sql = db();
    await sql`CREATE TABLE IF NOT EXISTS supplier_invoices (
      id            SERIAL PRIMARY KEY,
      dedupe_key    TEXT,                       -- invoice number, normalised
      source        TEXT NOT NULL,              -- 'upload' | 'email'
      source_ref    TEXT,                       -- email message id
      file_name     TEXT NOT NULL,
      pdf_url       TEXT,
      supplier      TEXT NOT NULL DEFAULT '',
      invoice_no    TEXT NOT NULL DEFAULT '',
      invoice_date  DATE,
      due_date      DATE,
      order_refs    TEXT[] NOT NULL DEFAULT '{}',
      body_text     TEXT NOT NULL DEFAULT '',   -- the invoice's text, for matching
      ex_tax        NUMERIC,
      inc_tax       NUMERIC,
      lines         JSONB NOT NULL DEFAULT '[]',
      po_id         INTEGER,
      job_id        INTEGER,
      vendor        TEXT,
      cost_centre   TEXT,
      status        TEXT NOT NULL,              -- see InvoiceStatus
      reason        TEXT,
      receipt_id    INTEGER,
      receipted_at  TIMESTAMPTZ,
      receipted_by  TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS supplier_invoices_status ON supplier_invoices (status)`;
    await sql`CREATE INDEX IF NOT EXISTS supplier_invoices_key ON supplier_invoices (dedupe_key)`;
    // Every email already handled (including duplicates and non-invoices),
    // so a scan of team@ never reads one twice.
    await sql`CREATE TABLE IF NOT EXISTS supplier_invoice_refs (
      ref        TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

/** ready: matched, waiting to receipt (auto-receipt off, or it failed).
 *  flagged: needs a person. receipted: done by us. existing: SimPRO already
 *  had this invoice. dismissed: not for SimPRO. failed: couldn't read it. */
export type InvoiceStatus = "ready" | "flagged" | "receipting" | "receipted" | "existing" | "dismissed" | "failed";

export interface InvoiceLine {
  description: string;
  quantity: number;
  amount_ex_gst: number;
  /** The supplier's product code / part number, when printed. */
  code?: string;
}

export interface SupplierInvoice {
  id: number;
  source: "upload" | "email";
  fileName: string;
  pdfUrl: string | null;
  supplier: string;
  invoiceNo: string;
  invoiceDate: string | null;
  dueDate: string | null;
  orderRefs: string[];
  /** The invoice's text (left out of lists sent to the browser). */
  text: string;
  exTax: number | null;
  incTax: number | null;
  lines: InvoiceLine[];
  poId: number | null;
  jobId: number | null;
  vendor: string | null;
  costCentre: string | null;
  status: InvoiceStatus;
  reason: string | null;
  receiptId: number | null;
  receiptedAt: string | null;
  receiptedBy: string | null;
  createdAt: string;
}

type Row = Record<string, unknown>;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "string" ? v.slice(0, 10) : null;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

function toInvoice(r: Row): SupplierInvoice {
  return {
    id: Number(r.id),
    source: r.source as SupplierInvoice["source"],
    fileName: String(r.file_name),
    pdfUrl: (r.pdf_url as string) ?? null,
    supplier: String(r.supplier ?? ""),
    invoiceNo: String(r.invoice_no ?? ""),
    invoiceDate: day(r.invoice_date),
    dueDate: day(r.due_date),
    orderRefs: (r.order_refs as string[]) ?? [],
    text: String(r.body_text ?? ""),
    exTax: num(r.ex_tax),
    incTax: num(r.inc_tax),
    lines: (r.lines as InvoiceLine[]) ?? [],
    poId: num(r.po_id),
    jobId: num(r.job_id),
    vendor: (r.vendor as string) ?? null,
    costCentre: (r.cost_centre as string) ?? null,
    status: r.status as InvoiceStatus,
    reason: (r.reason as string) ?? null,
    receiptId: num(r.receipt_id),
    receiptedAt: iso(r.receipted_at),
    receiptedBy: (r.receipted_by as string) ?? null,
    createdAt: iso(r.created_at) ?? "",
  };
}

/** Earlier invoices with this (normalised) invoice number. */
export async function findByKey(key: string): Promise<SupplierInvoice[]> {
  await ensure();
  const rows = await db()`SELECT * FROM supplier_invoices WHERE dedupe_key = ${key} ORDER BY id`;
  return rows.map(toInvoice);
}

export async function seenSourceRef(ref: string): Promise<boolean> {
  await ensure();
  const rows = await db()`SELECT 1 FROM supplier_invoice_refs WHERE ref = ${ref}`;
  return rows.length > 0;
}

export async function markSourceRef(ref: string): Promise<void> {
  await ensure();
  await db()`INSERT INTO supplier_invoice_refs (ref) VALUES (${ref}) ON CONFLICT DO NOTHING`;
}

export interface NewInvoice {
  dedupeKey: string | null;
  source: "upload" | "email";
  sourceRef: string | null;
  fileName: string;
  pdfUrl: string | null;
  supplier: string;
  invoiceNo: string;
  invoiceDate: string | null;
  dueDate: string | null;
  orderRefs: string[];
  text: string;
  exTax: number | null;
  incTax: number | null;
  lines: InvoiceLine[];
  status: InvoiceStatus;
  reason: string | null;
}

export async function insertInvoice(n: NewInvoice): Promise<SupplierInvoice> {
  await ensure();
  const rows = await db()`
    INSERT INTO supplier_invoices
      (dedupe_key, source, source_ref, file_name, pdf_url, supplier, invoice_no, invoice_date,
       due_date, order_refs, body_text, ex_tax, inc_tax, lines, status, reason)
    VALUES
      (${n.dedupeKey}, ${n.source}, ${n.sourceRef}, ${n.fileName}, ${n.pdfUrl}, ${n.supplier},
       ${n.invoiceNo}, ${n.invoiceDate}, ${n.dueDate}, ${n.orderRefs}, ${n.text}, ${n.exTax}, ${n.incTax},
       ${JSON.stringify(n.lines)}::jsonb, ${n.status}, ${n.reason})
    RETURNING *`;
  return toInvoice(rows[0]);
}

export interface MatchFields {
  poId: number | null;
  jobId: number | null;
  vendor: string | null;
  costCentre: string | null;
  status: InvoiceStatus;
  reason: string | null;
}

export async function setMatch(id: number, m: MatchFields): Promise<SupplierInvoice> {
  await ensure();
  const rows = await db()`
    UPDATE supplier_invoices SET
      po_id = ${m.poId}, job_id = ${m.jobId}, vendor = ${m.vendor}, cost_centre = ${m.costCentre},
      status = ${m.status}, reason = ${m.reason}, updated_at = NOW()
    WHERE id = ${id} RETURNING *`;
  return toInvoice(rows[0]);
}

/** Claims the invoice for receipting: only one caller wins, so an invoice
 *  can't be receipted twice by two clicks or a click and the cron. */
export async function claimForReceipt(id: number): Promise<boolean> {
  await ensure();
  const rows = await db()`
    UPDATE supplier_invoices SET status = 'receipting', updated_at = NOW()
    WHERE id = ${id} AND status IN ('ready', 'flagged') AND receipt_id IS NULL
    RETURNING id`;
  return rows.length > 0;
}

export async function markReceipted(id: number, receiptId: number, by: string): Promise<SupplierInvoice> {
  await ensure();
  const rows = await db()`
    UPDATE supplier_invoices SET status = 'receipted', receipt_id = ${receiptId},
      receipted_at = NOW(), receipted_by = ${by}, reason = NULL, updated_at = NOW()
    WHERE id = ${id} RETURNING *`;
  return toInvoice(rows[0]);
}

export async function setStatus(id: number, status: InvoiceStatus, reason: string | null): Promise<SupplierInvoice> {
  await ensure();
  const rows = await db()`
    UPDATE supplier_invoices SET status = ${status}, reason = ${reason}, updated_at = NOW()
    WHERE id = ${id} RETURNING *`;
  return toInvoice(rows[0]);
}

export async function getInvoice(id: number): Promise<SupplierInvoice | null> {
  await ensure();
  const rows = await db()`SELECT * FROM supplier_invoices WHERE id = ${id}`;
  return rows[0] ? toInvoice(rows[0]) : null;
}

export async function listInvoices(): Promise<SupplierInvoice[]> {
  await ensure();
  const rows = await db()`
    SELECT * FROM supplier_invoices
    WHERE status NOT IN ('receipted', 'existing', 'dismissed') OR created_at > NOW() - INTERVAL '120 days'
    ORDER BY created_at DESC LIMIT 1000`;
  return rows.map(toInvoice);
}
