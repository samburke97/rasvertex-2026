// lib/mcp/invoices.ts
// ─────────────────────────────────────────────────────────────────────────────
// Supplier invoice tools for the Claude connector. With the Microsoft 365
// connector alongside, Claude scans team@ for supplier invoices, reads each
// PDF, and hands the details here; the app matches the invoice to its SimPRO
// purchase order and receipts it (lib/invoices/process.ts). Nothing here
// costs anything: the reading is done by the person's own Claude plan.
//
//   invoices_seen     which emails are already handled (skip them)
//   invoices_submit   one invoice (or a non-invoice to skip) from an email
//   invoices_waiting  invoices that need a person, with the reason
// ─────────────────────────────────────────────────────────────────────────────

import type { Tool } from "./tools";
import { submitInvoice } from "@/lib/invoices/process";
import { listInvoices, markSourceRef, seenSourceRef } from "@/lib/invoices/store";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v));
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : null);

const STATUS_TEXT: Record<string, string> = {
  receipted: "Receipted in SimPRO",
  ready: "Matched, waiting for a person to click Receipt (automatic receipting is off)",
  flagged: "Needs a person",
  existing: "Already receipted in SimPRO; nothing done",
  dismissed: "Not an invoice; nothing done",
  failed: "Couldn't be read",
};

export const INVOICE_TOOLS: Tool[] = [
  {
    name: "invoices_seen",
    description:
      "Supplier invoices: which of these team@ emails have already been handled. Call it with the message IDs from an Outlook search before reading any attachments, and skip the ones it lists.",
    inputSchema: {
      type: "object",
      properties: {
        email_ids: { type: "array", items: { type: "string" }, description: "Outlook message IDs" },
      },
      required: ["email_ids"],
    },
    run: async (a) => {
      const ids = (Array.isArray(a.email_ids) ? a.email_ids : []).map(str).filter(Boolean).slice(0, 200);
      const seen: string[] = [];
      for (const id of ids) if (await seenSourceRef(id)) seen.push(id);
      return JSON.stringify({ already_handled: seen, new: ids.filter((i) => !seen.includes(i)) });
    },
  },
  {
    name: "invoices_submit",
    readOnly: false,
    description:
      "Supplier invoices: submit one supplier tax invoice read from a team@ email. The app finds its SimPRO purchase order " +
      "(by the order/PO number, or the job number), checks the supplier matches the PO, the invoice isn't already in SimPRO, " +
      "the PO has no other receipt, and GST is 10%; when all pass it receipts the invoice on the PO at its ex-GST total, " +
      "otherwise it's left for a person with the reason. The same invoice is never receipted twice. " +
      "Copy the numbers exactly as printed; never guess. Always pass the attachment's full text as pdf_text. " +
      "For an email that isn't a supplier invoice (statement, remittance, receipt for a payment, quote, customer email), " +
      "call with is_invoice false so it's skipped next time. Invoices we send to customers are not supplier invoices.",
    inputSchema: {
      type: "object",
      properties: {
        email_id: { type: "string", description: "Outlook message ID the invoice came from" },
        is_invoice: { type: "boolean", description: "false to mark the email handled without recording anything" },
        file_name: { type: "string", description: "The PDF attachment's name" },
        supplier: { type: "string", description: "Supplier's trading name as printed" },
        invoice_number: { type: "string" },
        invoice_date: { type: "string", description: "YYYY-MM-DD" },
        due_date: { type: "string", description: "YYYY-MM-DD, or empty" },
        order_references: {
          type: "array",
          items: { type: "string" },
          description: "Every customer order / PO / job / reference value printed on the invoice, as printed",
        },
        total_ex_gst: { type: "number" },
        total_inc_gst: { type: "number" },
        is_credit_note: { type: "boolean" },
        lines: {
          type: "array",
          description:
            "Every line item, including freight or delivery. Copy product codes and descriptions exactly as printed: they're matched to the SimPRO catalogue.",
          items: {
            type: "object",
            properties: {
              code: { type: "string", description: "The supplier's product code / part number, exactly as printed, or empty" },
              description: { type: "string" },
              quantity: { type: "number" },
              amount_ex_gst: { type: "number" },
            },
            required: ["description", "quantity", "amount_ex_gst"],
          },
        },
        pdf_text: { type: "string", description: "The attachment's full text, exactly as read" },
      },
      required: ["email_id", "is_invoice"],
    },
    run: async (a) => {
      const emailId = str(a.email_id);
      if (!emailId) throw new Error("email_id is required.");
      if (a.is_invoice === false) {
        await markSourceRef(emailId);
        return JSON.stringify({ ok: true, status: "skipped" });
      }
      const invoiceNo = str(a.invoice_number);
      if (!invoiceNo) throw new Error("invoice_number is required for an invoice.");
      const lines = Array.isArray(a.lines)
        ? (a.lines as Record<string, unknown>[]).map((l) => ({
            code: str(l.code) || undefined,
            description: str(l.description),
            quantity: Number(l.quantity) || 1,
            amount_ex_gst: Number(l.amount_ex_gst) || 0,
          }))
        : [];
      const { invoice, duplicate } = await submitInvoice({
        source: "email",
        sourceRef: emailId,
        fileName: str(a.file_name) || `${invoiceNo}.pdf`,
        supplier: str(a.supplier),
        invoiceNo,
        invoiceDate: date(a.invoice_date),
        dueDate: date(a.due_date),
        orderRefs: (Array.isArray(a.order_references) ? a.order_references : []).map(str).filter(Boolean),
        exTax: num(a.total_ex_gst),
        incTax: num(a.total_inc_gst),
        isCredit: a.is_credit_note === true,
        lines,
        text: str(a.pdf_text).replace(/\s+/g, " "),
      });
      await markSourceRef(emailId);
      return JSON.stringify({
        status: duplicate ? "duplicate" : invoice.status,
        meaning: duplicate ? "Already came in earlier; nothing done" : STATUS_TEXT[invoice.status],
        reason: invoice.reason,
        po: invoice.poId,
        job: invoice.jobId,
        supplier_in_simpro: invoice.vendor,
        receipt_id: invoice.receiptId,
        ex_gst: invoice.exTax,
      });
    },
  },
  {
    name: "invoices_waiting",
    description:
      "Supplier invoices that need a person (no PO found, supplier mismatch, amount or GST off, already part-receipted), with the reason for each. They're reviewed at /invoices.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const list = (await listInvoices()).filter((i) => ["ready", "flagged", "failed"].includes(i.status));
      return JSON.stringify(
        list.map((i) => ({
          supplier: i.supplier,
          invoice: i.invoiceNo,
          ex_gst: i.exTax,
          order_refs: i.orderRefs,
          po: i.poId,
          status: i.status,
          reason: i.reason,
        })),
      );
    },
  },
];
