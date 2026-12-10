// app/api/invoices/summary/route.ts — the daily supplier-invoice email
// (lib/invoices/summary.ts). Vercel cron, see vercel.json.
import { NextResponse } from "next/server";
import { sendInvoiceSummary } from "@/lib/invoices/summary";

export async function GET() {
  try {
    return NextResponse.json(await sendInvoiceSummary());
  } catch (err) {
    console.error("[Invoices] summary failed:", err);
    return NextResponse.json({ error: "Summary failed." }, { status: 500 });
  }
}
