"use client";
// components/invoices/InvoicesPage.tsx
//
// Supplier invoices (/invoices). Invoices are dropped in here (read for free
// from the PDF's text) or sent in from team@ by Claude through the MCP
// connector; each is matched to its SimPRO PO (lib/invoices/match.ts) and
// receipted when nothing looks off. Anything unusual waits under "Needs a
// look" with the reason.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import o from "@/components/outreach/OutreachPage.module.css";
import s from "./InvoicesPage.module.css";
import type { SupplierInvoice, InvoiceStatus } from "@/lib/invoices/store";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Modal from "@/components/ui/Modal";
import Toast from "@/components/ui/Toast";
import CountBadge, { type CountBadgeVariant } from "@/components/ui/CountBadge";
import SearchInput from "@/components/ui/SearchInput";
import LoadingSpinner from "@/components/ui/LoadingSpinner";
import DataTable, { type Column } from "@/components/ui/DataTable";

type FilterKey = "attention" | "receipted" | "existing" | "dismissed";

const FILTER_OF: Record<InvoiceStatus, FilterKey> = {
  ready: "attention",
  flagged: "attention",
  failed: "attention",
  receipting: "attention",
  receipted: "receipted",
  existing: "existing",
  dismissed: "dismissed",
};

const BADGE: Record<InvoiceStatus, [CountBadgeVariant, string]> = {
  ready: ["success", "Ready to receipt"],
  flagged: ["warning", "Needs a look"],
  failed: ["danger", "Couldn't read"],
  receipting: ["neutral", "Receipting…"],
  receipted: ["success", "Receipted"],
  existing: ["neutral", "Already in SimPRO"],
  dismissed: ["neutral", "Dismissed"],
};

function money(n: number | null): string {
  if (n === null) return "—";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n);
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// ── Detail modal ──────────────────────────────────────────────────────────

function InvoiceModal({
  inv,
  onClose,
  onChanged,
}: {
  inv: SupplierInvoice;
  onClose: () => void;
  onChanged: (i: SupplierInvoice, message?: string) => void;
}) {
  const [po, setPo] = useState(inv.poId ? String(inv.poId) : "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/invoices/${inv.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json().catch(() => ({ error: `The server had a problem (${res.status}). Try again.` }));
      if (!res.ok) throw new Error(data.error || "Failed");
      const next: SupplierInvoice = data.invoice;
      onChanged(
        next,
        next.status === "receipted" && inv.status !== "receipted"
          ? `Receipted on PO ${next.poId}`
          : undefined,
      );
      if (next.status === "receipted" || action === "dismiss") onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  };

  const open = inv.status !== "receipted" && inv.status !== "existing" && inv.status !== "receipting";
  const rows: [string, React.ReactNode][] = [
    ["Supplier", inv.supplier || "—"],
    ["Invoice", inv.invoiceNo || "—"],
    ["Date", formatDate(inv.invoiceDate)],
    ["Order ref", inv.orderRefs.join(", ") || "—"],
    ["Total", `${money(inv.exTax)} ex · ${money(inv.incTax)} inc GST`],
    ["PO", inv.poId ? `${inv.poId} · ${inv.vendor ?? ""}` : "—"],
    ["Job", inv.costCentre ?? (inv.jobId ? String(inv.jobId) : "—")],
  ];
  if (inv.receiptId) rows.push(["Receipt", `${inv.receiptId} · ${inv.receiptedBy === "auto" ? "automatic" : inv.receiptedBy}`]);

  return (
    <Modal isOpen onClose={onClose} title={inv.supplier ? `${inv.supplier} ${inv.invoiceNo}` : inv.fileName}>
      {inv.reason && inv.status !== "receipted" && <p className={s.reason}>{inv.reason}</p>}
      <div className={o.modalRows}>
        {rows.map(([k, v]) => (
          <div key={k} className={o.modalRow}>
            <span className={o.modalLabel}>{k}</span>
            <span className={o.modalValue}>{v}</span>
          </div>
        ))}
      </div>
      {inv.lines.length > 0 && (
        <ul className={s.lines}>
          {inv.lines.map((l, i) => (
            <li key={i}>
              <span>
                {l.quantity} × {l.description}
              </span>
              <span>{money(l.amount_ex_gst)}</span>
            </li>
          ))}
        </ul>
      )}

      {open && inv.status !== "failed" && (
        <div className={s.poRow}>
          <input
            className={`${o.input} ${s.poInput}`}
            inputMode="numeric"
            placeholder="PO number"
            value={po}
            onChange={(e) => setPo(e.target.value.replace(/\D/g, ""))}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={!po || po === String(inv.poId ?? "") || !!busy}
            onClick={() => act("match", { poId: Number(po) })}
          >
            {busy === "match" ? "Checking…" : "Use this PO"}
          </Button>
          <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => act("recheck")}>
            {busy === "recheck" ? "Checking…" : "Check again"}
          </Button>
        </div>
      )}
      {error && <p className={o.error}>{error}</p>}

      <div className={o.modalFooter}>
        <div>
          {inv.pdfUrl && (
            <Button variant="ghost" size="sm" onClick={() => window.open(inv.pdfUrl!, "_blank")}>
              Open PDF
            </Button>
          )}
        </div>
        <div className={o.footerRight}>
          {open && inv.status !== "dismissed" && (
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => act("dismiss")}>
              Dismiss
            </Button>
          )}
          {inv.status === "dismissed" && (
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => act("restore")}>
              Restore
            </Button>
          )}
          {(inv.status === "ready" || inv.status === "flagged") && inv.poId && (
            <Button variant="brand" size="sm" disabled={!!busy} onClick={() => act("receipt")}>
              {busy === "receipt" ? "Receipting…" : `Receipt on PO ${inv.poId}`}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────

export default function InvoicesPage() {
  const [invoices, setInvoices] = useState<SupplierInvoice[]>([]);
  const [autoReceipt, setAutoReceipt] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("attention");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<SupplierInvoice | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/invoices");
      const data = await res.json().catch(() => ({ error: `The server had a problem (${res.status}). Try again.` }));
      if (!res.ok) throw new Error(data.error || "Couldn't load invoices.");
      setInvoices(data.invoices);
      setAutoReceipt(data.autoReceipt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load invoices.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const replace = useCallback((inv: SupplierInvoice) => {
    setInvoices((list) => {
      const i = list.findIndex((x) => x.id === inv.id);
      return i < 0 ? [inv, ...list] : list.map((x) => (x.id === inv.id ? inv : x));
    });
    setOpen((cur) => (cur?.id === inv.id ? inv : cur));
  }, []);

  const upload = async (files: File[]) => {
    const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return setToast("Drop PDF invoices here.");
    setUploading(pdfs.map((f) => f.name));
    let receipted = 0;
    let flagged = 0;
    let dupes = 0;
    // Two at a time: each one waits on Claude and SimPRO.
    const queue = [...pdfs];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const body = new FormData();
        body.append("file", f);
        try {
          const res = await fetch("/api/invoices/upload", { method: "POST", body });
          const data = await res.json().catch(() => ({ error: `The server had a problem (${res.status}). Try again.` }));
          if (!res.ok) throw new Error(data.error);
          replace(data.invoice);
          if (data.duplicate) dupes++;
          else if (data.invoice.status === "receipted") receipted++;
          else if (data.invoice.status !== "existing") flagged++;
        } catch {
          flagged++;
        }
        setUploading((u) => u.filter((n) => n !== f.name));
      }
    };
    await Promise.all([worker(), worker()]);
    setToast(
      [
        receipted && `${receipted} receipted`,
        flagged && `${flagged} to check`,
        dupes && `${dupes} already in`,
      ]
        .filter(Boolean)
        .join(" · ") || "Done",
    );
  };

  const counts = useMemo(() => {
    const c: Record<FilterKey, number> = { attention: 0, receipted: 0, existing: 0, dismissed: 0 };
    for (const i of invoices) c[FILTER_OF[i.status]]++;
    return c;
  }, [invoices]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter(
      (i) =>
        FILTER_OF[i.status] === filter &&
        (!q ||
          [i.supplier, i.invoiceNo, i.fileName, String(i.poId ?? ""), String(i.jobId ?? ""), ...i.orderRefs]
            .join(" ")
            .toLowerCase()
            .includes(q)),
    );
  }, [invoices, filter, search]);

  const cards: { key: FilterKey; label: string; colorClass?: string }[] = [
    { key: "attention", label: "Needs a look", colorClass: o.countReady },
    { key: "receipted", label: "Receipted", colorClass: o.countWon },
    { key: "existing", label: "Already in SimPRO" },
    { key: "dismissed", label: "Dismissed" },
  ];

  const columns: Column<SupplierInvoice>[] = [
    {
      key: "supplier",
      header: "Invoice",
      render: (i) => (
        <div className={o.stack}>
          <span>{i.supplier || i.fileName}</span>
          <span className={o.tdMuted}>
            {i.invoiceNo ? `${i.invoiceNo} · ` : ""}
            {formatDate(i.invoiceDate ?? i.createdAt)}
            {i.source === "email" ? " · team@" : ""}
          </span>
        </div>
      ),
    },
    {
      key: "po",
      header: "PO / job",
      render: (i) =>
        i.poId ? (
          <div className={o.stack}>
            <span>PO {i.poId}</span>
            <span className={o.tdMuted}>{i.costCentre ?? i.jobId}</span>
          </div>
        ) : (
          <span className={o.tdMuted}>{i.orderRefs.join(", ") || "—"}</span>
        ),
    },
    { key: "total", header: "Ex GST", align: "right", render: (i) => money(i.exTax) },
    {
      key: "status",
      header: "Status",
      render: (i) => (
        <div className={o.stack}>
          <span>
            <CountBadge variant={BADGE[i.status][0]} label={BADGE[i.status][1]} />
          </span>
          {i.reason && FILTER_OF[i.status] === "attention" && <span className={o.tdMuted}>{i.reason}</span>}
        </div>
      ),
    },
    {
      key: "actions",
      header: "",
      render: (i) => (
        <div className={o.actions}>
          <Button
            variant={i.status === "ready" || i.status === "flagged" ? "brand" : "secondary"}
            size="sm"
            onClick={() => setOpen(i)}
          >
            {i.status === "ready" || i.status === "flagged" ? "Review" : "View"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className={o.page}>
      <div className={o.header}>
        <div>
          <h1 className={o.title}>Supplier invoices</h1>
          <p className={o.subtitle}>
            Each invoice is read, matched to its SimPRO purchase order by the order number, and receipted
            at the invoice total. Anything that doesn&apos;t line up waits here with the reason.
          </p>
        </div>
      </div>

      {!autoReceipt && (
        <div className={o.testBanner}>
          Automatic receipting is off: matched invoices wait as &ldquo;Ready to receipt&rdquo; for one click.
        </div>
      )}

      <label
        className={`${s.drop} ${dragging ? s.dropActive : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          upload(Array.from(e.dataTransfer.files));
        }}
      >
        <input
          className={s.dropInput}
          type="file"
          accept="application/pdf"
          multiple
          onChange={(e) => {
            upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        {uploading.length ? (
          <span className={s.progress}>
            <span className={o.inline}>
              <LoadingSpinner /> Reading {uploading.length} invoice{uploading.length === 1 ? "" : "s"}…
            </span>
          </span>
        ) : (
          <span>
            Drop supplier invoice PDFs here, or click to choose. Invoices in team@ come in when Claude
            scans the inbox.
          </span>
        )}
      </label>

      <div className={o.cards}>
        {cards.map(({ key, label, colorClass }) => (
          <Card
            key={key}
            interactive
            onClick={() => setFilter(key)}
            padding="md"
            className={`${o.card} ${filter === key ? o.cardActive : ""}`}
          >
            <span className={`${o.cardCount} ${colorClass ?? ""}`}>{counts[key]}</span>
            <span className={o.cardLabel}>{label}</span>
          </Card>
        ))}
      </div>

      <div className={o.searchRow}>
        <SearchInput
          placeholder="Search supplier, invoice, PO or job..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onClear={() => setSearch("")}
          className={o.searchWrap}
        />
      </div>

      {loading ? (
        <div className={o.loadingState}>
          <LoadingSpinner />
        </div>
      ) : error ? (
        <div className={o.emptyState}>
          {error}
          <Button variant="secondary" size="sm" onClick={load}>
            Retry
          </Button>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={filtered}
          keyField="id"
          onRowClick={setOpen}
          emptyMessage={search ? `No results for "${search}"` : filter === "attention" ? "Nothing to check." : "Nothing here."}
          itemsPerPage={25}
        />
      )}

      {open && (
        <InvoiceModal
          inv={open}
          onClose={() => setOpen(null)}
          onChanged={(i, message) => {
            replace(i);
            if (message) setToast(message);
          }}
        />
      )}
      {toast && <Toast message={toast} type="success" onClose={() => setToast(null)} />}
    </div>
  );
}
