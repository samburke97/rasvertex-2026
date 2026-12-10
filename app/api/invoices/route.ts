// app/api/invoices/route.ts — the supplier invoice list for /invoices.
import { NextResponse } from "next/server";
import { listInvoices } from "@/lib/invoices/store";
import { isAutoReceipt } from "@/lib/invoices/process";

export async function GET() {
  try {
    const invoices = (await listInvoices()).map((i) => ({ ...i, text: "" }));
    return NextResponse.json({ invoices, autoReceipt: isAutoReceipt() });
  } catch (err) {
    console.error("[Invoices] list failed:", err);
    return NextResponse.json({ error: "Couldn't load invoices." }, { status: 500 });
  }
}
