// lib/invoices/match.ts
//
// Finds the SimPRO purchase order a supplier invoice belongs to, and decides
// whether it's safe to receipt without a person looking. Anything unusual is
// flagged with a plain reason instead.

import {
  getVendorOrder,
  isCompleted,
  listReceipts,
  recentOrders,
  sameSupplier,
  type VendorOrder,
} from "./simpro";
import type { InvoiceStatus } from "./store";

/** Above this (ex GST) a person checks it, even when everything matches. */
const LARGE_INVOICE = 10_000;

export interface MatchSubject {
  /** Who it's from: a name, or the invoice's whole text (see sameSupplier). */
  supplier: string;
  invoiceNo: string;
  orderRefs: string[];
  exTax: number | null;
  incTax: number | null;
  isCredit?: boolean;
  /** Whole numbers printed anywhere on the invoice, for a PO or job number
   *  that has no label next to it. */
  numbers?: number[];
}

export interface MatchResult {
  po: VendorOrder | null;
  status: InvoiceStatus;
  reason: string | null;
}

/** Invoice numbers compared loosely: "0912658925" and "912658925" match. */
export const normNo = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^0+/, "");
const money = (n: number) => `$${n.toFixed(2)}`;

/** Every number on the order references, in the order printed. */
function refNumbers(refs: string[]): number[] {
  const out: number[] = [];
  for (const ref of refs) {
    for (const m of ref.match(/\d{3,6}/g) ?? []) {
      const n = Number(m);
      if (!out.includes(n)) out.push(n);
    }
  }
  return out;
}

async function findOrder(
  s: MatchSubject,
  forcedPo: number | null,
): Promise<{ po: VendorOrder | null; via: string; problem: string | null }> {
  if (forcedPo) {
    const po = await getVendorOrder(forcedPo);
    return po
      ? { po, via: "chosen", problem: null }
      : { po: null, via: "", problem: `SimPRO has no PO ${forcedPo}.` };
  }

  const nums = refNumbers(s.orderRefs);

  // 1. A labelled reference is the PO number (the usual case).
  const otherSupplier: VendorOrder[] = [];
  for (const n of nums) {
    const po = await getVendorOrder(n);
    if (!po) continue;
    if (sameSupplier(po.Vendor.Name, s.supplier)) return { po, via: "po", problem: null };
    otherSupplier.push(po);
  }

  // 2. This supplier's POs, found by a PO number printed anywhere on the
  //    invoice, then by a job number (open POs only).
  const printed = new Set([...nums, ...(s.numbers ?? [])]);
  if (printed.size) {
    const mine = (await recentOrders()).filter((o) => sameSupplier(o.Vendor.Name, s.supplier));
    const byPo = mine.filter((o) => printed.has(o.ID));
    if (byPo.length === 1) return { po: byPo[0], via: "po", problem: null };
    const byJob = byPo.length
      ? []
      : mine.filter((o) => !isCompleted(o) && o.AssignedTo?.Job && printed.has(o.AssignedTo.Job));
    if (byJob.length === 1) return { po: byJob[0], via: "job", problem: null };
    const several = byPo.length > 1 ? byPo : byJob;
    if (several.length > 1)
      return {
        po: null,
        via: "",
        problem: `Could be PO ${several.map((o) => o.ID).join(", ")}${byJob.length > 1 ? ` (all on job ${byJob[0].AssignedTo?.Job})` : ""}. Pick one.`,
      };
  }

  if (otherSupplier.length) {
    const po = otherSupplier[0];
    return {
      po: null,
      via: "",
      problem: `PO ${po.ID} is for ${po.Vendor.Name}, not this supplier.`,
    };
  }
  return {
    po: null,
    via: "",
    problem: s.orderRefs.length
      ? `No open PO from this supplier for "${s.orderRefs.join(", ")}".`
      : "No PO number on the invoice.",
  };
}

export async function matchInvoice(s: MatchSubject, forcedPo: number | null = null): Promise<MatchResult> {
  const { po, via, problem } = await findOrder(s, forcedPo);
  if (!po) return { po: null, status: "flagged", reason: problem };

  const flag = (reason: string): MatchResult => ({ po, status: "flagged", reason });

  // Already in SimPRO? Then there's nothing to do (and nothing to double up).
  const receipts = await listReceipts(po.ID);
  if (s.invoiceNo && receipts.some((r) => normNo(r.VendorInvoiceNo ?? "") === normNo(s.invoiceNo)))
    return { po, status: "existing", reason: `Already receipted on PO ${po.ID}.` };

  if (!s.invoiceNo) return flag("No invoice number found.");
  if (s.isCredit || (s.exTax ?? 0) < 0) return flag("Credit note: adjust the PO by hand.");
  if (s.exTax === null || s.exTax === 0) return flag("No invoice total found.");
  if (!po.AssignedTo?.ID) return flag(`PO ${po.ID} isn't assigned to a job cost centre.`);
  if (forcedPo && !sameSupplier(po.Vendor.Name, s.supplier))
    return flag(`PO ${po.ID} is for ${po.Vendor.Name}: check it's the right one.`);
  if (receipts.length || isCompleted(po))
    return flag(
      `PO ${po.ID} already has ${receipts.length === 1 ? `a receipt (invoice ${receipts[0].VendorInvoiceNo})` : receipts.length ? `${receipts.length} receipts` : "been completed"}. A second delivery?`,
    );
  const poTotal = po.Totals?.ExTax ?? 0;
  if (poTotal > 0 && Math.abs(poTotal - s.exTax) > 1)
    return flag(`PO ${po.ID} was raised for ${money(poTotal)}; the invoice is ${money(s.exTax)} ex GST.`);
  if (s.incTax !== null && Math.abs(s.incTax - s.exTax * 1.1) > Math.max(0.05, s.exTax * 0.002))
    return flag(
      `GST doesn't come to 10% (${money(s.exTax)} ex, ${money(s.incTax)} inc). Some items may be GST-free.`,
    );
  if (s.exTax > LARGE_INVOICE) return flag(`Over ${money(LARGE_INVOICE)}: check before receipting.`);

  return {
    po,
    status: "ready",
    reason: via === "job" ? `Matched by job ${po.AssignedTo.Job}, PO ${po.ID}.` : null,
  };
}
