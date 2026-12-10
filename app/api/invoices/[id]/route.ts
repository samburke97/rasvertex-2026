// app/api/invoices/[id]/route.ts — a person's action on one invoice:
//   { action: "receipt" }            receipt it in SimPRO now
//   { action: "match", poId }        use this PO instead (re-checks it)
//   { action: "recheck" }            match against SimPRO again
//   { action: "dismiss" | "restore" }
import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import { receipt, rematch } from "@/lib/invoices/process";
import { getInvoice, setStatus } from "@/lib/invoices/store";

export const maxDuration = 60;

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const body = await req.json().catch(() => ({}));
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  const who = session?.name || session?.email || "staff";
  const inv = await getInvoice(id);
  if (!inv) return NextResponse.json({ error: "Invoice not found." }, { status: 404 });

  try {
    const out = (i: Awaited<ReturnType<typeof receipt>>) => NextResponse.json({ invoice: { ...i, text: "" } });
    switch (body.action) {
      case "receipt":
        return out(await receipt(id, who));
      case "match": {
        const poId = Number(body.poId);
        if (!Number.isInteger(poId) || poId <= 0) {
          return NextResponse.json({ error: "Enter a PO number." }, { status: 400 });
        }
        return out(await rematch(id, poId));
      }
      case "recheck":
        return out(await rematch(id, null));
      case "dismiss":
        if (inv.status === "receipted") break;
        return out(await setStatus(id, "dismissed", `Dismissed by ${who}.`));
      case "restore":
        if (inv.status !== "dismissed") break;
        await setStatus(id, "flagged", null);
        return out(await rematch(id, null));
    }
    return NextResponse.json({ error: "Can't do that to this invoice." }, { status: 400 });
  } catch (err) {
    console.error("[Invoices] action failed:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed." }, { status: 500 });
  }
}
