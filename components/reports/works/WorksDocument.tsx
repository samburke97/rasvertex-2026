// components/reports/works/WorksDocument.tsx
//
// The Works report itself, in the Inspection report's page design (its
// stylesheet, INSPECTION_CSS, plus the few rules below). Rendered in the
// builder, scaled to the preview, and on the server as the PDF's HTML
// (app/api/reports/export-works-pdf/route.ts) — so no hooks or state.
//
//   Page 1: the site, the work, counts by status, and each issue's tally.
//   Then:   three items a page, each its inspection photo (Before) beside
//           the technician's (After), with status, location and note.
// Every row is a fixed height (notes are clipped to three lines), so pages
// hold a fixed number of items and need no measuring pass.

import type { CSSProperties } from "react";
import { INSPECTION_CSS } from "@/components/reports/inspection/InspectionDocument";
import { padPage, PAGE_W, PAGE_H } from "@/lib/reports/inspection/generate";
import { photoPosStyle } from "@/lib/reports/photos";
import {
  itemOf,
  statusLabel,
  tally,
  type ItemStatus,
  type WorksBefore,
  type WorksReportData,
} from "@/lib/reports/works/types";

export { PAGE_W, PAGE_H };

export const ITEMS_PER_PAGE = 3;

const STATUS_TONE: Record<ItemStatus, { fg: string; bg: string }> = {
  todo: { fg: "rgba(1,25,85,.6)", bg: "rgba(1,25,85,.07)" },
  done: { fg: "#1d6b47", bg: "#d8f1e4" },
  "not-done": { fg: "#9a3b1b", bg: "#fbe3d6" },
  "no-access": { fg: "#7a5b00", bg: "#f8ecc2" },
};

export const WORKS_CSS =
  INSPECTION_CSS +
  `
.wr-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.wr-stat{border-radius:16px;padding:22px 28px;background:var(--card-grey)}
.wr-stat__n{font-size:56px;font-weight:700;letter-spacing:-.04em;line-height:1}
.wr-stat__k{font-size:15px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;margin-top:12px;opacity:.8}
.wr-table{width:100%;border-collapse:collapse;font-size:19px}
.wr-table th{font-size:13px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-45);text-align:left;padding:0 0 14px;border-bottom:1px solid var(--rule-head)}
.wr-table td{padding:16px 0;border-bottom:1px solid var(--rule);vertical-align:middle}
.wr-table tr:last-child td{border-bottom:0}
.wr-table .num{text-align:right;font-variant-numeric:tabular-nums;width:120px}
.wr-name{display:flex;align-items:center;gap:14px;font-weight:600}
.wr-item{display:flex;flex-direction:column;height:476px;overflow:hidden}
.wr-item+.wr-item{margin-top:40px}
.wr-item__head{display:flex;align-items:center;gap:16px}
.wr-item__head .ir-photo__num{margin-left:auto}
.wr-status{display:inline-flex;align-items:center;height:30px;padding:0 12px;border-radius:8px;font-size:13px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;line-height:1}
.wr-item__title{font-size:21px;font-weight:600;line-height:1.3;margin-top:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wr-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;margin-top:16px;height:300px;flex-shrink:0}
.wr-shot{position:relative;border-radius:16px;overflow:hidden;background:var(--card-grey)}
.wr-shot img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.wr-shot__tag{position:absolute;left:14px;top:14px;background:rgba(255,255,255,.92);border-radius:8px;padding:6px 10px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;line-height:1}
.wr-shot__empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:17px;color:var(--ink-45)}
.wr-note{font-size:17px;line-height:1.45;color:var(--ink-65);margin-top:14px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.wr-note b{color:var(--navy);font-weight:600}
.wr-item--edit{cursor:pointer}
.wr-item.is-editing{outline:4px solid #3e7fb0;outline-offset:14px;border-radius:20px}
`;

export interface WorksDocProps {
  data: WorksReportData;
  logo: string;
  photoUrl: (url: string) => string | null;
  /** Builder only. */
  onItemClick?: (id: string) => void;
  editing?: string | null;
  screen?: boolean;
}

export const pageCount = (d: WorksReportData) => 1 + Math.max(1, Math.ceil(d.before.length / ITEMS_PER_PAGE));

function Footer({ no, total }: { no: number; total: number }) {
  return (
    <div className="ir-footer">
      <span>
        Page {padPage(no)} / {padPage(total)}
      </span>
    </div>
  );
}

function Status({ s }: { s: ItemStatus }) {
  const t = STATUS_TONE[s];
  return (
    <span className="wr-status" style={{ color: t.fg, background: t.bg }}>
      {statusLabel(s)}
    </span>
  );
}

function Shot({ src, tag, empty, pos }: { src: string | null; tag: string; empty: string; pos?: CSSProperties }) {
  return (
    <div className="wr-shot">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" style={pos} />
      ) : (
        <div className="wr-shot__empty">{empty}</div>
      )}
      <span className="wr-shot__tag">{tag}</span>
    </div>
  );
}

function Item({ b, props }: { b: WorksBefore; props: WorksDocProps }) {
  const { data, photoUrl, onItemClick, editing } = props;
  const it = itemOf(data, b.id);
  const after = it.after ? photoUrl(it.after.url) : null;
  const who = it.status !== "todo" && (it.by || it.at) ? [it.by, it.at].filter(Boolean).join(", ") : "";
  return (
    <div
      className={`wr-item${onItemClick ? " wr-item--edit" : ""}${editing === b.id ? " is-editing" : ""}`}
      data-item={b.id}
      onClick={onItemClick ? () => onItemClick(b.id) : undefined}
    >
      <div className="wr-item__head">
        <Status s={it.status} />
        <div className="ir-chips">
          {b.chips.map((c) => (
            <span key={c.code} className="ir-chip" style={{ background: c.bg, color: c.fg }}>
              {c.code}
            </span>
          ))}
        </div>
        <span className="ir-photo__num">
          {b.where ? `${b.where} · ` : ""}Photo {b.num}
        </span>
      </div>
      <div className="wr-item__title">{b.title}</div>
      <div className="wr-pair">
        <Shot src={photoUrl(b.url)} tag="Before" empty="No photo" pos={photoPosStyle(b.pos)} />
        <Shot src={after} tag="After" empty={it.status === "no-access" ? "No access" : "After photo"} />
      </div>
      {(it.note || who) && (
        <div className="wr-note">
          {who && <b>{who}. </b>}
          {it.note}
        </div>
      )}
    </div>
  );
}

function Cover({ props, total }: { props: WorksDocProps; total: number }) {
  const { data, logo } = props;
  const t = tally(data);
  const started = t.done + t["not-done"] + t["no-access"] > 0;
  const n = data.before.length;
  const lede = started
    ? `${n} item${n === 1 ? "" : "s"} from the ${data.inspection.label.toLowerCase()} of ${data.inspection.date}, with photos before and after the work.`
    : `Work list: ${n} item${n === 1 ? "" : "s"} from the ${data.inspection.label.toLowerCase()} of ${data.inspection.date}, with where each one is.`;
  const facts = [
    { k: "Prepared for", v: data.job.forName },
    { k: "Prepared by", v: data.job.by },
    { k: "Job", v: `#${data.jobId}` },
    { k: "Date", v: data.job.date },
  ];
  return (
    <div className="ir-sheet">
      <section className="ir-page ir-page--cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ir-logo" src={logo} alt="RAS-VERTEX Maintenance Solutions" />
        <h1 className="ir-h-cover" style={{ marginTop: 48 }}>
          {data.job.site}.
        </h1>
        <div className="ir-h-section" style={{ marginTop: 16, color: "var(--ink-65)" }}>
          {data.job.title}
        </div>
        <p className="ir-lede" style={{ maxWidth: 900, marginTop: 24 }}>
          {lede}
        </p>
        <div className="wr-stats" style={{ marginTop: 56 }}>
          {(["done", "not-done", "no-access", "todo"] as ItemStatus[]).map((s) => (
            <div key={s} className="wr-stat" style={t[s] && s !== "todo" ? { background: STATUS_TONE[s].bg, color: STATUS_TONE[s].fg } : undefined}>
              <div className="wr-stat__n">{t[s]}</div>
              <div className="wr-stat__k">{statusLabel(s)}</div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 56, flex: "1 1 0", minHeight: 0, overflow: "hidden" }}>
          <table className="wr-table">
            <thead>
              <tr>
                <th>Issue</th>
                <th className="num">Items</th>
                <th className="num">Done</th>
                <th className="num">Outstanding</th>
              </tr>
            </thead>
            <tbody>
              {data.codes.map((c) => {
                const ids = data.before.filter((b) => b.codes.includes(c.code)).map((b) => b.id);
                const done = ids.filter((id) => itemOf(data, id).status === "done").length;
                return (
                  <tr key={c.code}>
                    <td>
                      <span className="wr-name">
                        <span className="ir-chip" style={{ background: c.bg, color: c.fg }}>
                          {c.code}
                        </span>
                        {c.name}
                      </span>
                    </td>
                    <td className="num">{ids.length}</td>
                    <td className="num">{done}</td>
                    <td className="num">{ids.length - done}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="ir-facts" style={{ marginTop: 40 }}>
          {facts.map((f) => (
            <div key={f.k} className="ir-fact">
              <div className="ir-label">{f.k}</div>
              <div className="ir-fact__v">{f.v}</div>
            </div>
          ))}
        </div>
      </section>
      <Footer no={1} total={total} />
    </div>
  );
}

export default function WorksDocument(props: WorksDocProps) {
  const { data, screen } = props;
  const total = pageCount(data);
  const pages: WorksBefore[][] = [];
  for (let i = 0; i < data.before.length; i += ITEMS_PER_PAGE) pages.push(data.before.slice(i, i + ITEMS_PER_PAGE));
  if (!pages.length) pages.push([]);
  return (
    <div className={`ir${screen ? " ir--screen" : ""}`}>
      {screen && <style dangerouslySetInnerHTML={{ __html: WORKS_CSS }} />}
      <Cover props={props} total={total} />
      {pages.map((items, i) => (
        <div key={i} className="ir-sheet">
          <section className="ir-page">
            <div className="ir-seclabel">
              <span>
                {data.job.title} · {data.inspection.label} #{data.inspection.ref}
              </span>
            </div>
            {items.length ? (
              items.map((b) => <Item key={b.id} b={b} props={props} />)
            ) : (
              <p className="ir-intro">No items: the inspection has no photos with these codes.</p>
            )}
          </section>
          <Footer no={i + 2} total={total} />
        </div>
      ))}
    </div>
  );
}
