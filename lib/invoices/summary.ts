// lib/invoices/summary.ts
//
// The daily supplier-invoice email (5pm, see vercel.json): what was
// receipted in the last day, and everything still waiting on a person with
// its reason. Nothing to report, no email. Goes to INVOICE_SUMMARY_TO
// (comma-separated; default sam@rasvertex.com.au).

import { getResend } from "@/lib/crm/email";
import { OUTREACH_FROM } from "@/lib/outreach/email";
import { listInvoices, type SupplierInvoice } from "./store";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rasvertex-2026.vercel.app";

const money = (n: number | null) =>
  n === null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n);

function line(i: SupplierInvoice): string {
  const what = `${i.supplier || i.fileName}${i.invoiceNo ? ` ${i.invoiceNo}` : ""}`;
  const po = i.poId ? `PO ${i.poId}${i.jobId ? ` (job ${i.jobId})` : ""}` : "no PO";
  return `• ${what}: ${money(i.exTax)} ex, ${po}`;
}

export async function sendInvoiceSummary(): Promise<{ sent: boolean; to?: string[] }> {
  const all = await listInvoices();
  const dayAgo = Date.now() - 86_400_000;
  const receipted = all.filter((i) => i.status === "receipted" && i.receiptedAt && Date.parse(i.receiptedAt) > dayAgo);
  const waiting = all.filter((i) => ["ready", "flagged", "failed"].includes(i.status));
  if (!receipted.length && !waiting.length) return { sent: false };

  const parts: string[] = [];
  if (receipted.length) {
    const total = receipted.reduce((s, i) => s + (i.exTax ?? 0), 0);
    parts.push(
      `Receipted in SimPRO today: ${receipted.length} (${money(total)} ex GST)`,
      ...receipted.map(line),
    );
  }
  if (waiting.length) {
    parts.push(
      "",
      `Waiting on you: ${waiting.length}`,
      ...waiting.map((i) => `${line(i)}\n   ${i.status === "ready" ? "Matched, ready to receipt." : i.reason ?? "Needs a look."}`),
    );
  }
  parts.push("", `Review: ${APP_URL}/invoices`);

  const to = (process.env.INVOICE_SUMMARY_TO ?? "sam@rasvertex.com.au")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const { error } = await getResend().emails.send({
    from: OUTREACH_FROM,
    to,
    subject: `Supplier invoices: ${receipted.length} receipted, ${waiting.length} waiting`,
    text: parts.join("\n"),
  });
  if (error) throw new Error(`Summary email failed: ${error.message}`);
  return { sent: true, to };
}
