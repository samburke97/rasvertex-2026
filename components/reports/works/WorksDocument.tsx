// components/reports/works/WorksDocument.tsx
//
// The Works report: an internal work list, in the Inspection report's page
// design (its stylesheet, INSPECTION_CSS, plus the rules below). Rendered in
// the builder, scaled to the preview, and on the server as the PDF's HTML
// (app/api/reports/export-works-pdf/route.ts) — so no hooks or state.
//
//   Page 1: the site, and each issue with how many items and where they are.
//   Then:   a section per issue code, two items a row: the inspection photo,
//           where it is (large — it's what the technicians need), the photo
//           number, its title and note.
// Rows and headings are fixed heights, so worksPages() lays them out
// without a measuring pass.

import { INSPECTION_CSS } from "@/components/reports/inspection/InspectionDocument";
import { padPage, PAGE_W, PAGE_H } from "@/lib/reports/inspection/generate";
import { photoPosStyle } from "@/lib/reports/photos";
import { groupsOf, placesOf, type WorksBefore, type WorksCode, type WorksReportData } from "@/lib/reports/works/types";

export { PAGE_W, PAGE_H };

// Page geometry (page units): the room under the section label, a code's
// heading, a row of two cards, and the space above a row.
const ROOM = 1540;
const HEAD_H = 92;
const HEAD_GAP = 40;
const ROW_H = 440;
const ROW_GAP = 36;

export const WORKS_CSS =
  INSPECTION_CSS +
  `
.wl-table{width:100%;border-collapse:collapse;font-size:19px}
.wl-table th{font-size:13px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--ink-45);text-align:left;padding:0 0 14px;border-bottom:1px solid var(--rule-head)}
.wl-table td{padding:16px 24px 16px 0;border-bottom:1px solid var(--rule);vertical-align:top}
.wl-table tr:last-child td{border-bottom:0}
.wl-table .num{text-align:right;font-variant-numeric:tabular-nums;width:90px;padding-right:32px}
.wl-name{display:flex;align-items:center;gap:14px;font-weight:600;white-space:nowrap}
.wl-where{color:var(--ink-65);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.wl-table--tight .wl-where{-webkit-line-clamp:1}
.wl-head{display:flex;align-items:center;gap:18px;height:${HEAD_H}px;border-bottom:1px solid var(--rule)}
.wl-head .ir-chip{min-width:56px;height:36px;font-size:16px;border-radius:10px}
.wl-head__name{font-size:34px;font-weight:700;letter-spacing:-.03em;line-height:1}
.wl-head__n{margin-left:auto;font-family:var(--bebas);font-size:22px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-45);line-height:1}
.wl-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:32px;height:${ROW_H}px}
.wl-card{min-width:0;height:${ROW_H}px;overflow:hidden}
.wl-card--edit{cursor:pointer}
.wl-card.is-editing{outline:4px solid #3e7fb0;outline-offset:10px;border-radius:20px}
.wl-img{position:relative;height:300px;border-radius:16px;overflow:hidden;background:var(--card-grey)}
.wl-img img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.wl-top{display:flex;align-items:baseline;gap:16px;margin-top:18px}
.wl-place{font-size:23px;font-weight:700;letter-spacing:-.02em;line-height:1.25;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-top .ir-photo__num{margin-left:auto;flex-shrink:0}
.wl-title{font-size:18px;font-weight:600;color:var(--ink-80);line-height:1.3;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-note{font-size:16px;line-height:1.45;color:var(--ink-65);margin-top:6px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
`;

type PageBlock = { type: "head"; code: WorksCode; n: number } | { type: "row"; code: string; items: WorksBefore[] };

/** The item pages: each code's heading then its rows, a heading never left
 *  at the foot of a page without a row under it. */
export function worksPages(d: WorksReportData): PageBlock[][] {
  const pages: PageBlock[][] = [];
  let page: PageBlock[] = [];
  let used = 0;
  const gapBefore = (b: PageBlock) => (page.length ? (b.type === "head" ? HEAD_GAP : ROW_GAP) : 0);
  const height = (b: PageBlock) => (b.type === "head" ? HEAD_H : ROW_H);
  const put = (b: PageBlock) => {
    used += gapBefore(b) + height(b);
    page.push(b);
  };
  const newPage = () => {
    if (page.length) pages.push(page);
    page = [];
    used = 0;
  };
  for (const g of groupsOf(d)) {
    const head: PageBlock = { type: "head", code: g.code, n: g.items.length };
    if (used + gapBefore(head) + HEAD_H + ROW_GAP + ROW_H > ROOM) newPage();
    put(head);
    for (let i = 0; i < g.items.length; i += 2) {
      const row: PageBlock = { type: "row", code: g.code.code, items: g.items.slice(i, i + 2) };
      if (used + gapBefore(row) + ROW_H > ROOM) newPage();
      put(row);
    }
  }
  newPage();
  return pages;
}

export const pageCount = (d: WorksReportData) => 1 + Math.max(1, worksPages(d).length);

export interface WorksDocProps {
  data: WorksReportData;
  logo: string;
  photoUrl: (url: string) => string | null;
  /** Builder only. */
  onItemClick?: (id: string) => void;
  editing?: string | null;
  screen?: boolean;
}

function Footer({ no, total }: { no: number; total: number }) {
  return (
    <div className="ir-footer">
      <span>
        Page {padPage(no)} / {padPage(total)}
      </span>
    </div>
  );
}

function Card({ b, code, props }: { b: WorksBefore; code: string; props: WorksDocProps }) {
  const { photoUrl, onItemClick, editing } = props;
  const src = photoUrl(b.url);
  return (
    <div
      className={`wl-card${onItemClick ? " wl-card--edit" : ""}${editing === b.id ? " is-editing" : ""}`}
      data-item={`${code}:${b.id}`}
      onClick={onItemClick ? () => onItemClick(b.id) : undefined}
    >
      <div className="wl-img">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src && <img src={src} alt="" style={photoPosStyle(b.pos)} />}
      </div>
      <div className="wl-top">
        <span className="wl-place">{b.where || "Location not tagged"}</span>
        <span className="ir-photo__num">Photo {b.num}</span>
      </div>
      <div className="wl-title">{b.title}</div>
      {b.note && <div className="wl-note">{b.note.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()}</div>}
    </div>
  );
}

function Cover({ props, total }: { props: WorksDocProps; total: number }) {
  const { data, logo } = props;
  const groups = groupsOf(data);
  const n = data.before.length;
  const facts = [
    { k: "Prepared for", v: data.job.forName },
    { k: "Prepared by", v: data.job.by },
    { k: "Inspection", v: `#${data.inspection.ref}` },
    { k: "Date", v: data.job.date },
  ];
  return (
    <div className="ir-sheet">
      <section className="ir-page ir-page--cover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logo && <img className="ir-logo" src={logo} alt="RAS-VERTEX Maintenance Solutions" />}
        <h1 className="ir-h-cover" style={{ marginTop: 48 }}>
          {data.job.site}.
        </h1>
        <div className="ir-h-section" style={{ marginTop: 16, color: "var(--ink-65)" }}>
          {data.job.title}
        </div>
        <p className="ir-lede" style={{ maxWidth: 900, marginTop: 24 }}>
          {n} item{n === 1 ? "" : "s"} from the {data.inspection.label.toLowerCase()} of {data.inspection.date}, grouped by issue, with
          where each one is.
        </p>
        <div style={{ marginTop: 56, flex: "1 1 0", minHeight: 0, overflow: "hidden" }}>
          <table className={`wl-table${groups.length > 8 ? " wl-table--tight" : ""}`}>
            <thead>
              <tr>
                <th>Issue</th>
                <th className="num">Items</th>
                <th>Where</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.code.code}>
                  <td style={{ width: 1 }}>
                    <span className="wl-name">
                      <span className="ir-chip" style={{ background: g.code.bg, color: g.code.fg }}>
                        {g.code.code}
                      </span>
                      {g.code.name}
                    </span>
                  </td>
                  <td className="num">{g.items.length}</td>
                  <td>
                    <span className="wl-where">{placesOf(g.items).join(", ") || "Not tagged"}</span>
                  </td>
                </tr>
              ))}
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
  const pages = worksPages(data);
  const total = 1 + Math.max(1, pages.length);
  return (
    <div className={`ir${screen ? " ir--screen" : ""}`}>
      {screen && <style dangerouslySetInnerHTML={{ __html: WORKS_CSS }} />}
      <Cover props={props} total={total} />
      {(pages.length ? pages : [[]]).map((blocks, i) => (
        <div key={i} className="ir-sheet">
          <section className="ir-page">
            <div className="ir-seclabel">
              <span>
                {data.job.title} · {data.inspection.label} #{data.inspection.ref}
              </span>
            </div>
            {!blocks.length && <p className="ir-intro">No items: the inspection has no photos with these codes.</p>}
            {blocks.map((b, k) =>
              b.type === "head" ? (
                <div key={k} className="wl-head" style={{ marginTop: k ? HEAD_GAP : 0 }}>
                  <span className="ir-chip" style={{ background: b.code.bg, color: b.code.fg }}>
                    {b.code.code}
                  </span>
                  <span className="wl-head__name">{b.code.name}</span>
                  <span className="wl-head__n">
                    {b.n} item{b.n === 1 ? "" : "s"}
                  </span>
                </div>
              ) : (
                <div key={k} className="wl-row" style={{ marginTop: k ? ROW_GAP : 0 }}>
                  {b.items.map((it) => (
                    <Card key={it.id} b={it} code={b.code} props={props} />
                  ))}
                </div>
              ),
            )}
          </section>
          <Footer no={i + 2} total={total} />
        </div>
      ))}
    </div>
  );
}
