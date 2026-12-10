// app/api/invoices/upload/route.ts — one dropped-in invoice PDF per request,
// read for free (lib/invoices/read.ts) and matched against SimPRO.
import { NextRequest, NextResponse } from "next/server";
import { processPdf } from "@/lib/invoices/process";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file." }, { status: 400 });
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
    return NextResponse.json({ error: `${file.name} isn't a PDF.` }, { status: 400 });
  }
  try {
    const result = await processPdf({ buffer: Buffer.from(await file.arrayBuffer()), fileName: file.name });
    return NextResponse.json({ ...result, invoice: { ...result.invoice, text: "" } });
  } catch (err) {
    console.error("[Invoices] upload failed:", err);
    return NextResponse.json({ error: `Couldn't process ${file.name}.` }, { status: 500 });
  }
}
