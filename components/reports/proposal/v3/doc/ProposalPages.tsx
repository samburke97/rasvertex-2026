// components/reports/proposal/v3/doc/ProposalPages.tsx
//
// The A4 proposal itself. Pure renderers of (proposal, derived): no inputs,
// no editing state. The Build/Review preview and the PDF export
// (app/api/reports/export-proposal-pdf) render this same component, so the
// preview is the PDF.
//
// Every sheet is 210×297mm holding a 1280 × 1810.29 artboard scaled by
// 0.6200781; all sizes below are in those page units. Styles are inline,
// lifted from the reference prototype, because the PDF is rendered with
// renderToStaticMarkup and has no stylesheet of ours.

import type { CSSProperties, ReactNode } from "react";
import { codeName, money, parseAmt, type Derived } from "@/lib/reports/proposal/v3/derive";
import { FINDING_PHOTO_H, INSURANCE, MAX_POINTS, PROJECT_PHOTO_MIN, REPORT_PHOTO_H, RUN_STATS_H, SITE_MAP_H, STACK, TERM_ROWS, contd, refsText, scopeHeading, shownWhere, type GroupBlock, type Sheet, type SheetData } from "@/lib/reports/proposal/v3/layout";
import { RICH_CSS, richHtml, richItems } from "@/lib/reports/proposal/v3/rich";
import { capFirst } from "@/lib/reports/richText";
import { RemoveX, dragProps } from "@/components/reports/shared/builder/PhotoTools";
import { placeLabel } from "@/lib/reports/proposal/v3/survey";
import {
  BANDS,
  BRANDS,
  CODES,
  FLAG_GROUPS,
  PRESTART_GROUPS,
  STAGE_KINDS,
  TERMS,
  asset,
  tradeOf,
  weeksOnSite,
  bandOf,
  codesOf,
  type PageId,
  type Proposal,
} from "@/lib/reports/proposal/v3/types";
import { photoPosStyle, type PhotoPos } from "@/lib/reports/photos";

// ── Tokens (styles/tokens.css, document layer) ───────────────────────────────
const NAVY = "#011955";
const INK = (a: number) => `rgba(1,25,85,${a})`;
const RULE = INK(0.12);
const RULE_STRONG = INK(0.25);
const CARD = INK(0.045);
const CARD_STRONG = INK(0.08);
const BLUE_CARD = "#deeeff";
const BIND = "rgba(62,127,176,0.14)";
const GREEN = { bg: "#dff2e6", fg: "#2f7a55" };
const RED = { bg: "#fbe7e7", fg: "#a83a3a" };
const BEBAS = "'Bebas Neue',Arial,sans-serif";
const INTER = "'Inter',system-ui,-apple-system,'Segoe UI',sans-serif";

export const SHEET_SHADOW = "0 1px 2px rgba(23,23,26,0.06),0 12px 32px -12px rgba(23,23,26,0.22)";

export type DocMode = "build" | "review" | "print";

interface PageProps {
  r: DocProps;
  s: Sheet;
}

export interface DocProps {
  p: Proposal;
  D: Derived;
  mode: DocMode;
  /** Resolves any photo ref or asset path to a URL (data: URLs in the PDF). */
  img: (ref: string) => string;
  selected?: PageId | null;
  onPick?: (id: PageId) => void;
  /** Build only: a finding's photo was clicked. */
  onPickFinding?: (index: number) => void;
  /** Build only: a site-map pin was grabbed (to drag it). */
  onPinPointerDown?: (zone: string, e: React.PointerEvent<HTMLElement>) => void;
  /** Build only: an editable element was clicked — its path inside p.d. */
  onPickField?: (id: PageId, path: string) => void;
  focusFinding?: number | null;
  /** Build only: the × on a finding's photo, and dragging one onto another. */
  onRemoveFinding?: (index: number) => void;
  onMoveFinding?: (from: number, to: number) => void;
}

const bg = (url: string) => (url ? `url("${url}")` : "none");

/** A rich prose field (paragraphs, lists, bold, italic), styled by `style`. */
function Rich({ v, style, edit, raw }: { v: string; style: CSSProperties; edit?: string; raw?: boolean }) {
  // raw: already-clean HTML, a part of a field split over sheets (flow).
  const html = raw ? v : richHtml(v);
  if (!html) return null;
  return <div className="pb3-rt" data-edit={edit} style={style} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** One item of a list field: inline HTML (bold / italic only). */
const Inline = ({ html }: { html: string }) => <span dangerouslySetInnerHTML={{ __html: html }} />;

const label: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  letterSpacing: "0.12em",
  textTransform: "uppercase",
  color: INK(0.45),
  lineHeight: 1.3,
};
const h2: CSSProperties = { fontSize: 48, fontWeight: 700, lineHeight: 1.1, letterSpacing: "-0.05em", margin: 0 };
const h3card: CSSProperties = { fontSize: 40, fontWeight: 700, lineHeight: 1.1, letterSpacing: "-0.05em", margin: 0 };
const sub: CSSProperties = { fontSize: "1.375rem", fontWeight: 700, lineHeight: 1.25, letterSpacing: "-0.04em", margin: 0 };
const lede = (maxWidth = 900, mt = 20): CSSProperties => ({
  fontSize: "1.25rem",
  lineHeight: 1.6,
  color: INK(0.65),
  maxWidth,
  margin: `${mt}px 0 0`,
  textWrap: "pretty",
});
const card: CSSProperties = { background: CARD, borderRadius: 16, padding: "22px 28px", minWidth: 0 };
const cardValue: CSSProperties = {
  fontSize: "1.25rem",
  fontWeight: 700,
  letterSpacing: "-0.02em",
  lineHeight: 1.3,
  marginTop: 8,
  textWrap: "pretty",
};
const chip = (b: { bg: string; fg: string }): CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 44,
  height: 28,
  padding: "0 8px",
  borderRadius: 8,
  background: b.bg,
  color: b.fg,
  fontSize: 13,
  fontWeight: 700,
  letterSpacing: "0.04em",
  lineHeight: 1,
  justifySelf: "start",
});
const codeChip = (code: string) => chip(BANDS[CODES[code]?.band ?? "grey"]);
const tableHead = (cols: string, mt = 56): CSSProperties => ({
  display: "grid",
  gridTemplateColumns: cols,
  gap: 24,
  paddingBottom: 14,
  marginTop: mt,
  borderBottom: `1px solid ${RULE_STRONG}`,
  ...label,
  lineHeight: 1.7,
});
const rule = (i: number, n: number) => (i < n - 1 ? `1px solid ${RULE}` : "0");
const photo = (url: string, extra: CSSProperties = {}): CSSProperties => ({
  background: `${CARD} center/cover no-repeat`,
  backgroundImage: bg(url),
  ...extra,
});

// ── Shared pieces ────────────────────────────────────────────────────────────

function Bind({ build, children }: { build: boolean; children: ReactNode }) {
  return (
    <span
      data-bind="1"
      style={{ borderRadius: 4, ...(build ? { background: BIND, boxShadow: `0 0 0 3px ${BIND}` } : {}) }}
    >
      {children}
    </span>
  );
}

function SecLabel({ text }: { text?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginBottom: 40 }}>
      <span
        style={{
          fontFamily: BEBAS,
          fontSize: 18,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          color: INK(0.35),
          lineHeight: 1,
        }}
      >
        {text}
      </span>
      <div style={{ flex: 1, height: 1, background: RULE }} />
    </div>
  );
}

function Footer({ r, s }: PageProps) {
  const b = r.mode === "build";
  return (
    <div
      style={{
        position: "absolute",
        left: 96,
        right: 96,
        bottom: 52,
        display: "flex",
        justifyContent: "space-between",
        fontFamily: BEBAS,
        fontSize: 18,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
        color: INK(0.35),
        lineHeight: 1,
      }}
    >
      <span>
        <Bind build={b}>{r.D.bound.building}</Bind> · Q <Bind build={b}>{r.D.bound.quote}</Bind>
      </span>
      <span>
        Page {r.D.sheetNo[s.key] ?? "00"} / {r.D.pageTotal}
      </span>
    </div>
  );
}

function ContactFooter({ r }: { r: DocProps }) {
  const b = r.mode === "build";
  const v = r.D.bound;
  return (
    <div
      style={{
        position: "absolute",
        left: 96,
        right: 96,
        bottom: 52,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: "16px 40px",
      }}
    >
      <h3 style={sub}>Any questions? Reach out.</h3>
      <p style={{ fontSize: "1.25rem", margin: 0 }}>
        <Bind build={b}>{v.pm}</Bind>, <Bind build={b}>{v.pmTitle}</Bind> ·{" "}
        <strong>
          <Bind build={b}>{v.phone}</Bind>
        </strong>{" "}
        ·{" "}
        <strong>
          <Bind build={b}>{v.email}</Bind>
        </strong>
      </p>
    </div>
  );
}

function Sheet({ r, s, cover, children }: PageProps & { cover?: boolean; children: ReactNode }) {
  const id = s.id;
  const sel = r.mode === "build" && r.selected === id;
  return (
    <div
      data-sheet="1"
      data-page={s.part ? undefined : id}
      data-sheet-key={s.key}
      className={r.mode === "build" ? "pb3-sheet pb3-build" : "pb3-sheet"}
      onClick={
        r.mode === "build"
          ? (e) => {
              const t = e.target as HTMLElement;
              const fi = t.closest<HTMLElement>("[data-finding]");
              const ed = t.closest<HTMLElement>("[data-edit]");
              if (fi && r.onPickFinding) r.onPickFinding(Number(fi.dataset.finding));
              else r.onPick?.(id);
              if (ed && r.onPickField) r.onPickField(id, ed.dataset.edit!);
            }
          : undefined
      }
      style={{
        outline: sel ? "3px solid #3e7fb0" : "none",
        outlineOffset: 6,
        cursor: r.mode === "build" ? "pointer" : "default",
        width: "210mm",
        height: "297mm",
        flexShrink: 0,
        overflow: "hidden",
        background: "#fff",
        position: "relative",
        boxShadow: r.mode === "print" ? "none" : SHEET_SHADOW,
        breakAfter: "page",
        pageBreakAfter: "always",
      }}
    >
      <section
        style={{
          width: 1280,
          height: 1810.29,
          transform: "scale(0.6200781)",
          transformOrigin: "0 0",
          display: "flex",
          flexDirection: "column",
          fontFamily: INTER,
          color: NAVY,
          lineHeight: 1.7,
          // A long unbroken word wraps rather than running off the sheet.
          overflowWrap: "anywhere",
          padding: cover ? "80px 96px 96px" : "80px 96px 150px",
          position: "relative",
          boxSizing: "border-box",
        }}
      >
        {children}
      </section>
    </div>
  );
}

// ── Pages ────────────────────────────────────────────────────────────────────

function Cover({ r, s }: PageProps) {
  const b = r.mode === "build";
  const v = r.D.bound;
  const cards: [string, ReactNode][] = [
    ["Prepared for", <Bind key="c" build={b}>{v.client}</Bind>],
    ["Reference", <>Q <Bind build={b}>{v.quote}</Bind></>],
    ["Price", <><Bind build={b}>{v.priceEx}</Bind> + GST</>],
    ["Valid for", <Bind key="v" build={b}>{v.valid}</Bind>],
  ];
  return (
    <Sheet r={r} s={s} cover>
      <img src={r.img(asset("logo-full.png")) || undefined} alt="RAS-VERTEX Maintenance Solutions" style={{ height: 68, width: "auto", alignSelf: "flex-start" }} />
      <h1 style={{ fontSize: 84, fontWeight: 700, lineHeight: 1.05, letterSpacing: "-0.06em", margin: "48px 0 0" }}>
        <Bind build={b}>{v.building}</Bind>.
      </h1>
      <Rich v={r.p.d.cover.blurb} edit="cover.blurb" style={{ ...lede(820, 24), fontSize: "1.375rem" }} />
      <FramedPhoto edit="cover.photo" src={r.img(r.p.d.cover.photo)} pos={r.p.d.cover.pos} style={{ width: "100%", flex: "1 1 0", minHeight: 0, borderRadius: 24, marginTop: 64 }} />
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0,1.5fr) minmax(0,0.9fr) minmax(0,1.4fr) minmax(0,0.9fr)",
          gap: 12,
          marginTop: 64,
        }}
      >
        {cards.map(([k, val]) => (
          <div key={k} style={card}>
            <div style={label}>{k}</div>
            <div style={cardValue}>{val}</div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

function Contents({ r, s }: PageProps) {
  return (
    <Sheet r={r} s={s}>
      <h2 style={h2}>Contents</h2>
      <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 72 }}>
        {r.D.contents.map((g) => (
          <div key={g.title} style={{ display: "flex", flexDirection: "column" }}>
            <h3 style={{ ...sub, margin: "0 0 20px" }}>{g.title}</h3>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                fontSize: "1.25rem",
                lineHeight: 1.4,
                color: INK(0.72),
                borderTop: `1px solid ${RULE_STRONG}`,
              }}
            >
              {g.rows.map((row, i) => (
                <div key={row.name} style={{ display: "flex", justifyContent: "space-between", gap: 24, padding: "18px 0", borderBottom: rule(i, g.rows.length) }}>
                  <span>{row.name}</span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{row.page}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

function IconTile({ children }: { children: ReactNode }) {
  return (
    <div style={{ width: 48, height: 48, borderRadius: 12, background: "#ffffff", display: "flex", alignItems: "center", justifyContent: "center" }}>
      {children}
    </div>
  );
}

const tileTitle: CSSProperties = { fontSize: "1.625rem", fontWeight: 700, lineHeight: 1.2, letterSpacing: "-0.04em" };
const tileText: CSSProperties = { fontSize: "1.25rem", lineHeight: 1.45, color: INK(0.65), textWrap: "pretty" };

function Company({ r, s }: PageProps) {
  const tile: CSSProperties = {
    borderRadius: 20,
    background: "#f4f5f8",
    padding: 32,
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 24,
    minHeight: 0,
  };
  const T = tradeOf(r.p.trade);
  const pic = (area: "a" | "g" | "c" | "d"): CSSProperties => ({
    gridArea: area,
    borderRadius: 20,
    minHeight: 0,
    background: `${CARD} ${T.company.photos[area][1]}/cover no-repeat`,
    backgroundImage: bg(r.img(T.company.photos[area][0])),
  });
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.company} />
      <h2 style={{ ...h2, maxWidth: 1000, textWrap: "balance" }}>
        {T.company.h2}
      </h2>
      <p style={lede()}>
        {T.company.lede}
      </p>
      <div
        style={{
          flex: "1 1 0",
          minHeight: 0,
          marginTop: 56,
          display: "grid",
          gridTemplateColumns: "repeat(3,minmax(0,1fr))",
          gridTemplateRows: "repeat(3,minmax(0,1fr))",
          gridTemplateAreas: "'a g t' 'a k c' 'w w d'",
          gap: 16,
        }}
      >
        <div style={pic("a")} />
        <div style={{ ...tile, gridArea: "t" }}>
          <IconTile>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={NAVY} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="9" cy="8" r="3" />
              <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
              <circle cx="17" cy="9" r="2.5" />
              <path d="M16 14.2c2.8.3 5 2.7 5 5.8" />
            </svg>
          </IconTile>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={tileTitle}>Fully employed team</span>
            <span style={tileText}>The same faces, start to finish.</span>
          </div>
        </div>
        <div style={pic("g")} />
        <div style={{ ...tile, gridArea: "k" }}>
          <IconTile>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={NAVY} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="4" width="14" height="17" rx="2" />
              <path d="M9 3h6v3H9z" />
              <path d="M9 11h6M9 15h4" />
            </svg>
          </IconTile>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={tileTitle}>Project reporting</span>
            <span style={tileText}>Photos, milestones and updates, start to finish.</span>
          </div>
        </div>
        <div style={pic("c")} />
        <div
          style={{
            gridArea: "w",
            borderRadius: 20,
            background: BLUE_CARD,
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
            gap: 28,
            padding: "36px 40px",
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-end", gap: 16 }}>
            <span style={{ fontFamily: BEBAS, fontSize: 112, lineHeight: 0.74, letterSpacing: "-0.04em" }}>{T.warrantyYears}</span>
            <span style={{ fontSize: "1.0625rem", fontWeight: 600, letterSpacing: "0.12em", textTransform: "uppercase", lineHeight: 1.35, paddingBottom: 2 }}>
              Year
              <br />
              warranty
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0, maxWidth: 640 }}>
            <span style={tileTitle}>Standing by our team, and our products.</span>
            <span style={{ ...tileText, color: INK(0.7) }}>
              {T.company.warrantyLine}
            </span>
          </div>
        </div>
        <div style={pic("d")} />
      </div>
      <Footer r={r} s={s} />
    </Sheet>
  );
}

const CLIENT_LOGOS: [string, string, number][] = [
  ["racv.png", "RACV", 52],
  ["accor-clean.svg", "Accor", 50],
  ["novotel.png", "Novotel", 42],
  ["mosaic-clean.svg", "Mosaic", 34],
  ["maroochy.png", "Maroochy RSL", 58],
  ["raywhite.png", "Ray White", 30],
  ["henzells.png", "Henzells Agency", 52],
  ["coolum.png", "Coolum", 66],
  ["mantra.png", "Mantra", 34],
  ["savills.png", "Savills", 68],
  ["mcnab.png", "McNab", 26],
];

function Quote({ text, who, role, logo, gap }: { text: string; who: string; role: string; logo?: ReactNode; gap: number }) {
  return (
    <div style={{ background: BLUE_CARD, borderRadius: 24, padding: "64px 160px 40px 64px", display: "flex", flexDirection: "column", marginTop: 72 }}>
      <p style={{ fontSize: 40, fontWeight: 200, lineHeight: 1.15, letterSpacing: "-0.04em", margin: 0, textWrap: "pretty" }}>{text}</p>
      <div
        style={{
          margin: `${gap}px -96px 0 0`,
          paddingTop: 28,
          borderTop: `1px solid ${INK(0.15)}`,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 40,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={sub}>{who}</span>
          <span style={{ fontSize: "1.25rem", lineHeight: 1.3, color: INK(0.6) }}>{role}</span>
        </div>
        {logo}
      </div>
    </div>
  );
}

function Recent({ r, s }: PageProps) {
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.recent} />
      <div style={{ flex: "1 1 0", minHeight: 0, display: "grid", gridTemplateColumns: "minmax(0,1.55fr) minmax(0,1fr)", gap: 16 }}>
        <div style={photo(r.img(tradeOf(r.p.trade).recent.photo), { position: "relative", borderRadius: 20, overflow: "hidden", minHeight: 0, backgroundPosition: "center 30%" })} />
        <a
          href="https://www.rasvertex.com.au/projects"
          target="_blank"
          rel="noopener"
          style={{
            borderRadius: 20,
            background: "#f4f5f8",
            padding: 32,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 24,
            minHeight: 0,
            color: NAVY,
            textDecoration: "none",
          }}
        >
          <span style={{ alignSelf: "flex-end", display: "inline-flex", alignItems: "center", gap: 12, fontSize: "1.25rem", fontWeight: 300, letterSpacing: "-0.01em", lineHeight: 1 }}>
            Recent Projects
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 380 }}>
            <span style={{ ...h3card, textWrap: "balance" }}>Trusted by the coast’s best run buildings.</span>
          </div>
        </a>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(11,minmax(0,1fr))", gap: 16, alignItems: "center", marginTop: 72 }}>
        {CLIENT_LOGOS.map(([file, alt, h]) => (
          <div key={file} style={{ height: 72, display: "flex", alignItems: "center", justifyContent: "center", minWidth: 0 }}>
            <img src={r.img(asset("clients/" + file)) || undefined} alt={alt} style={{ maxHeight: h, maxWidth: "100%", width: "auto", objectFit: "contain" }} />
          </div>
        ))}
      </div>
      <Quote
        gap={120}
        text={tradeOf(r.p.trade).recent.quote}
        who={tradeOf(r.p.trade).recent.who}
        role={tradeOf(r.p.trade).recent.role}
        logo={
          tradeOf(r.p.trade).recent.logo ? (
            <img src={r.img(tradeOf(r.p.trade).recent.logo!) || undefined} alt={tradeOf(r.p.trade).recent.role} style={{ height: 56, width: "auto" }} />
          ) : undefined
        }
      />
      <Footer r={r} s={s} />
    </Sheet>
  );
}

function Intro({ r, s }: PageProps) {
  const b = r.mode === "build";
  const v = r.D.bound;
  const d = r.p.d.intro;
  const f = flowOf(s);
  const body: CSSProperties = { margin: 0, color: INK(0.8), textWrap: "pretty" };
  const bullets = d.bullets.map((it, i) => ({ it, i })).filter(({ i }) => f.has(`b${i}`));
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.intro} />
      {f.has("h2") && <h2 style={h2}>Introduction</h2>}
      <div style={{ display: "flex", flexDirection: "column", maxWidth: 860, fontSize: "1.25rem", lineHeight: 1.65 }}>
        {f.has("address") && (
          <p style={{ margin: `${f.mt("address", 56)}px 0 0`, color: INK(0.65) }}>
            <strong style={{ color: NAVY, fontWeight: 700 }}>
              <Bind build={b}>{v.building}</Bind>
            </strong>
            <br />
            Quote #<Bind build={b}>{v.quote}</Bind>
            <br />
            <Bind build={b}>{v.site}</Bind>
            <br />
            <Bind build={b}>{v.date}</Bind>
          </p>
        )}
        {f.has("dear") && (
          <p style={{ margin: `${f.mt("dear", 56)}px 0 0` }}>
            Dear <Bind build={b}>{v.contact}</Bind>,
          </p>
        )}
        {f.text("open", d.open, "intro.open", { ...body, marginTop: 24 })}
        {bullets.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", marginTop: f.mt(`b${bullets[0].i}`, 32) }}>
            {bullets.map(({ it, i }, k) => (
              <div key={i} data-edit={`intro.bullets.${i}.t`} style={{ display: "grid", gridTemplateColumns: "22px minmax(0,1fr)", padding: "16px 0", borderBottom: rule(k, bullets.length) }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: NAVY, marginTop: 14 }} />
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontSize: "1.25rem", fontWeight: 700, lineHeight: 1.5 }}>{it.t}</span>
                  <Rich v={it.d} edit={`intro.bullets.${i}.d`} style={{ fontSize: "1.0625rem", lineHeight: 1.5, color: INK(0.65), textWrap: "pretty" }} />
                </div>
              </div>
            ))}
          </div>
        )}
        {f.text("close", d.close, "intro.close", { ...body, marginTop: 24 })}
        {f.has("sign") && (
          <div style={{ marginTop: f.mt("sign", 48) }}>
            <p style={{ margin: 0, color: INK(0.8) }}>Kind regards,</p>
            {/* Signed by whoever wrote it: the project manager on the job. */}
            <div style={{ height: 80, margin: "20px 0 8px", display: "flex", alignItems: "flex-end", paddingBottom: 4 }}>
              <span style={{ fontFamily: "'La Belle Aurore',cursive", fontSize: "2.25rem", lineHeight: 1, color: NAVY }}>
                <Bind build={b}>{v.pm}</Bind>
              </span>
            </div>
            <p style={{ margin: 0, fontWeight: 700 }}>
              <Bind build={b}>{v.pm}</Bind>
              <br />
              <span style={{ fontWeight: 400, color: INK(0.65) }}>
                <Bind build={b}>{v.pmTitle}</Bind>, RAS-VERTEX Maintenance Solutions
              </span>
            </p>
          </div>
        )}
      </div>
      {f.last ? <ContactFooter r={r} /> : <Footer r={r} s={s} />}
    </Sheet>
  );
}

function Project({ r, s }: PageProps) {
  const d = r.p.d.project;
  const brand = BRANDS[d.brand] ?? BRANDS.dulux;
  const rows = d.rows[d.brand] ?? [];
  const cols = "minmax(0,1fr) minmax(0,1.7fr) 240px";
  const f = flowOf(s);
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.project} />
      {f.has("h2") && <h2 style={h2}>Your project</h2>}
      {f.text("p1", d.p1, "project.p1", lede(860))}
      {f.text("p2", d.p2, "project.p2", lede(860, 16))}
      {f.has("figures") && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 12, marginTop: f.mt("figures", 56) }}>
          {(
            [
              ["Building type", d.type, "type"],
              ["Access method", d.access, "access"],
              ["Program", d.program, "program"],
            ] as const
          ).map(([k, v, fld]) => (
            <div key={k} data-edit={`project.${fld}`} style={card}>
              <div style={label}>{k}</div>
              <div style={cardValue}>{v}</div>
            </div>
          ))}
        </div>
      )}
      {f.has("photo") && (
        <FramedPhoto
          edit="project.photo"
          src={r.img(d.photo)}
          pos={d.pos}
          style={{ width: "100%", flex: "1 1 0", minHeight: PROJECT_PHOTO_MIN, borderRadius: 20, marginTop: f.mt("photo", 56) }}
        />
      )}
      {f.has("standards") && (
        <div style={{ marginTop: f.mt("standards", 72) }}>
          {d.hideSpec ? (
            // No spec yet: the trade's partner logos sit bottom right.
            <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 48 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0, maxWidth: 700 }}>
                <h3 style={h3card}>Higher standards.</h3>
                <Rich v={d.noSpecIntro} edit="project.noSpecIntro" style={lede(700, 0)} />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 32, flexShrink: 0, paddingBottom: 4 }}>
                {tradeOf(r.p.trade).brands.map((b) => (
                  <img key={b} src={r.img(BRANDS[b].logo) || undefined} alt={BRANDS[b].name} style={{ height: BRANDS[b].height, width: "auto", display: "block" }} />
                ))}
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <h3 style={h3card}>Higher standards.</h3>
                <Rich v={d.specIntro} edit="project.specIntro" style={lede(860, 0)} />
              </div>
              <div style={{ ...tableHead(cols, 48), gap: 40, lineHeight: 1.3 }}>
                <span>Surface</span>
                <span>System</span>
                <span>{tradeOf(r.p.trade).coatsLabel}</span>
              </div>
              {rows.map((sr, i) => (
                <div key={i} data-edit={`project.rows.${d.brand}.${i}.surface`} style={{ display: "grid", gridTemplateColumns: cols, gap: 40, padding: "18px 0", borderBottom: rule(i, rows.length), fontSize: "1.25rem", lineHeight: 1.5 }}>
                  <span style={{ fontWeight: 600 }}>{sr.surface}</span>
                  <span>{sr.system}</span>
                  <span style={{ color: INK(0.65) }}>{sr.coats}</span>
                </div>
              ))}
              <div style={{ display: "flex", alignItems: "flex-end", gap: 24, marginTop: 32 }}>
                <img src={r.img(brand.logo) || undefined} alt={brand.name} style={{ height: brand.height, width: "auto", display: "block" }} />
                <span data-edit="project.note" style={{ fontSize: "1.0625rem", lineHeight: 1, color: INK(0.6), paddingBottom: 2 }}>{d.note}</span>
              </div>
            </>
          )}
        </div>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}


/** Narrows a sheet's flowed content to the kind its page produces. */
function dataOf<K extends SheetData["kind"]>(s: Sheet, kind: K): Extract<SheetData, { kind: K }> | null {
  return s.data.kind === kind ? (s.data as Extract<SheetData, { kind: K }>) : null;
}

/** A flowing page's blocks on this sheet (layout.ts flow): which are here,
 *  the space above each (none at the top of a sheet), and each text
 *  field's paragraphs. */
function flowOf(s: Sheet) {
  const parts = dataOf(s, "flow")?.parts;
  const part = (id: string) => parts?.find((x) => x.id === id);
  return {
    has: (id: string) => !parts || !!part(id),
    mt: (id: string, m: number) => (part(id)?.top ? 0 : m),
    /** A text field: the part on this sheet, or the whole field. */
    text: (id: string, v: string, edit: string, style: CSSProperties) => {
      const x = part(id);
      if (parts && !x) return null;
      return x?.html != null ? <Rich raw v={x.html} edit={edit} style={{ ...style, marginTop: x.top ? 0 : style.marginTop }} /> : <Rich v={v} edit={edit} style={style} />;
    },
    last: dataOf(s, "flow")?.last ?? true,
  };
}

/** Section label on every sheet; title and lede only on a page's first. */
function Head({ r, s, title, intro, width, edit }: PageProps & { title: string; intro: string; width?: number; edit: string }) {
  return (
    <>
      <SecLabel text={r.D.sectionLabel[s.id]} />
      {!s.part && (
        <>
          <h2 style={h2}>{title}</h2>
          <Rich v={intro} edit={edit} style={lede(width)} />
        </>
      )}
      {/* The end of an intro too long for the first sheet (layout.ts). */}
      {!!s.tail && <Rich raw v={s.tail} edit={edit} style={lede(width, 0)} />}
    </>
  );
}

/** Content after the head: 56 below the lede on a first sheet, flush on a continuation. */
const flowTop = (s: Sheet, first = 56) => (s.part && !s.tail ? 0 : first);

function Scope({ r, s }: PageProps) {
  const d = r.p.d.scope;
  const data = dataOf(s, "scope");
  const col = (title: string, items: string[], inc: boolean) => (
    <div data-edit={inc ? "scope.inc" : "scope.exc"} style={{ display: "flex", flexDirection: "column" }}>
      {items.length > 0 && (
        <div style={{ ...label, lineHeight: 1.7, paddingBottom: 14, borderBottom: `1px solid ${RULE_STRONG}` }}>{title}</div>
      )}
      {items.map((t, i) => (
        <div
          key={i}
          style={{
            display: "grid",
            gridTemplateColumns: "28px minmax(0,1fr)",
            gap: 16,
            padding: "14px 0",
            borderBottom: rule(i, items.length),
            fontSize: "1.25rem",
            lineHeight: 1.5,
            color: inc ? NAVY : INK(0.65),
          }}
        >
          {/* A heading line prints as a heading, without the + or ×. */}
          {scopeHeading(t) ? (
            <span style={{ gridColumn: "1 / -1", fontWeight: 700, color: NAVY }}>
              <Inline html={t} />
            </span>
          ) : (
            <>
              <span style={{ width: 28, height: 28, borderRadius: 8, background: inc ? GREEN.bg : RED.bg, display: "inline-flex", alignItems: "center", justifyContent: "center", marginTop: 1 }}>
                <svg width="18" height="18" viewBox="0 0 24 24">
                  <path d={inc ? "M12 4.9v14.2M4.9 12h14.2" : "M7 7l10 10M17 7 7 17"} stroke={inc ? GREEN.fg : RED.fg} strokeWidth="1.9" strokeLinecap="round" fill="none" />
                </svg>
              </span>
              <Inline html={t} />
            </>
          )}
        </div>
      ))}
    </div>
  );
  const T = tradeOf(r.p.trade).scope;
  if (T.stacked) {
    const inc = data?.inc ?? [];
    const terms = data?.terms ?? [];
    const carried = (key: "inc" | "exc") => !!data?.more?.[key];
    const list = (key: "inc" | "exc", title: string, items: string[], top: number) =>
      items.length > 0 && (
        <div data-edit={`scope.${key}`} style={{ marginTop: top }}>
          <div style={{ ...label, lineHeight: 1.7, paddingBottom: 14, borderBottom: `1px solid ${RULE_STRONG}` }}>
            {carried(key) ? `${title}, continued` : title}
          </div>
          {items.map((t, i) =>
            scopeHeading(t) ? (
              <div
                key={i}
                style={{
                  paddingTop: i ? STACK.headTop : STACK.headFirst,
                  paddingBottom: STACK.headBottom,
                  fontSize: "1.375rem",
                  lineHeight: `${STACK.headLine}px`,
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  color: NAVY,
                }}
              >
                <Inline html={t} />
              </div>
            ) : (
              <div
                key={i}
                style={{
                  display: "grid",
                  gridTemplateColumns: `${STACK.bullet}px minmax(0,1fr)`,
                  paddingTop: STACK.itemPad,
                  fontSize: "1.25rem",
                  lineHeight: `${STACK.itemLine}px`,
                  color: INK(0.72),
                }}
              >
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: INK(0.35), marginTop: 12 }} />
                <Inline html={t} />
              </div>
            ),
          )}
        </div>
      );
    return (
      <Sheet r={r} s={s}>
        <Head r={r} s={s} title="Scope" intro={d.intro} edit="scope.intro" />
        <div style={{ marginTop: flowTop(s) }}>
          {list("inc", T.inc, inc, 0)}
          {terms.length > 0 && (
            // One column: each heading over its wording, as the Terms &
            // conditions page; a group's heading as a section heading.
            <div data-edit="scope.exc" style={{ marginTop: inc.length ? STACK.gap : 0 }}>
              <div style={{ ...label, lineHeight: 1.7, paddingBottom: 14, borderBottom: `1px solid ${RULE_STRONG}`, marginBottom: 20 }}>
                {T.exc}
              </div>
              {terms.map((t, i) =>
                "group" in t ? (
                  <div
                    key={i}
                    style={{
                      paddingTop: TERM_ROWS.groupTop,
                      paddingBottom: TERM_ROWS.groupBottom,
                      fontSize: "1.375rem",
                      lineHeight: `${TERM_ROWS.groupLine}px`,
                      fontWeight: 700,
                      letterSpacing: "-0.02em",
                      color: NAVY,
                    }}
                  >
                    <Inline html={t.group} />
                  </div>
                ) : (
                  <div
                    key={i}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(2,minmax(0,1fr))",
                      columnGap: TERM_ROWS.colGap,
                      marginBottom: TERM_ROWS.gap,
                      ...(t.after ? { borderTop: `1px solid ${RULE}`, paddingTop: TERM_ROWS.gap } : {}),
                      fontSize: TERM_ROWS.px,
                      lineHeight: `${TERM_ROWS.line}px`,
                    }}
                  >
                    {t.pair.map((c, k) => (
                      <div key={k}>
                        {c.k && (
                          <div style={{ fontWeight: 700, color: NAVY, marginBottom: TERM_ROWS.headGap }}>
                            <Inline html={c.k.replace(/:\s*(<\/(b|strong)>)?\s*$/i, "$1")} />
                          </div>
                        )}
                        {c.v.map((v, j) => (
                          <div key={j} style={{ color: INK(0.65), marginTop: j ? TERM_ROWS.para : 0, textWrap: "pretty" }}>
                            <Inline html={v} />
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                ),
              )}
            </div>
          )}
        </div>
        <Footer r={r} s={s} />
      </Sheet>
    );
  }
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="Scope" intro={d.intro} edit="scope.intro" />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: 64, marginTop: flowTop(s) }}>
        {col(contd(s) ? `${T.inc}, continued` : T.inc, data?.inc ?? [], true)}
        {col(contd(s) ? `${T.exc}, continued` : T.exc, data?.exc ?? [], false)}
      </div>
      <Footer r={r} s={s} />
    </Sheet>
  );
}

const secondary: CSSProperties = { fontSize: "1.0625rem", color: INK(0.65), margin: 0, lineHeight: 1.5, textWrap: "pretty" };

/** Standard style: one line reads as a sentence, two or more as bullets. */
function Points({ text }: { text: string }) {
  const pts = richItems(text).slice(0, MAX_POINTS);
  if (pts.length <= 1) return <p style={secondary}>{pts[0] ? <Inline html={pts[0]} /> : null}</p>;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignSelf: "stretch" }}>
      {pts.map((t, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "18px minmax(0,1fr)", ...secondary }}>
          <span style={{ width: 5, height: 5, borderRadius: "50%", background: NAVY, marginTop: 11 }} />
          <Inline html={t} />
        </div>
      ))}
    </div>
  );
}

/** A photo in its frame, placed by the Adjust editor. */
function FramedPhoto({ src, pos, edit, style }: { src: string; pos?: PhotoPos; edit?: string; style: CSSProperties }) {
  return (
    <div data-edit={edit} style={{ position: "relative", overflow: "hidden", background: CARD, ...style }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img draggable={false} src={src} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block", ...photoPosStyle(pos) }} />}
    </div>
  );
}

type CardItem = { f: Proposal["d"]["findings"]["items"][number]; i: number; textH: number; n?: string };

/** One photo card: photo, then (if any) code chips and photo number, title,
 *  and points (standard) or description (report). */
function FindingCard({ r, it, report, zoned = false }: { r: DocProps; it: CardItem; report: boolean; zoned?: boolean }) {
  const { f, i, textH, n } = it;
  const w = report ? shownWhere(f, zoned) : "";
  const build = r.mode === "build";
  const codes = report ? codesOf(f) : [];
  const move = build && r.onMoveFinding;
  return (
    <div
      data-finding={i}
      className={move ? "pt-card" : undefined}
      {...(move ? dragProps(String(i), (a, b) => r.onMoveFinding!(Number(a), Number(b))) : {})}
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: textH ? 20 : 0,
        minHeight: 0,
        borderRadius: 24,
        ...(build && r.focusFinding === i ? { outline: "4px solid #3e7fb0", outlineOffset: 10 } : {}),
      }}
    >
      {build && r.onRemoveFinding && <RemoveX title="Take this photo off the page" onRemove={() => r.onRemoveFinding!(i)} />}
      <FramedPhoto
        edit={`findings.items.${i}.photo`}
        src={r.img(f.photo)}
        pos={f.pos}
        style={{ width: "100%", height: report ? REPORT_PHOTO_H : FINDING_PHOTO_H, flexShrink: 0, borderRadius: 20 }}
      />
      {textH > 0 &&
        (report ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, height: textH, flexShrink: 0, overflow: "hidden" }}>
            {/* Codes, title and number on one line; location under it. */}
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
              {codes.map((c) => (
                <span key={c} data-edit={`findings.items.${i}.codes`} style={codeChip(c)}>
                  {c}
                </span>
              ))}
              <h3 data-edit={`findings.items.${i}.title`} style={{ ...sub, flex: 1, minWidth: 0, marginLeft: codes.length ? 4 : 0, paddingTop: 1 }}>
                {capFirst(f.title)}
              </h3>
              {n && <span style={{ ...label, lineHeight: "28px", fontVariantNumeric: "tabular-nums" }}>{n}</span>}
            </div>
            {w && (
              <span data-edit={`findings.items.${i}.where`} style={{ ...secondary, color: INK(0.55) }}>
                {placeLabel(w)}
              </span>
            )}
            {richItems(f.desc).length > 0 && (
              <div data-edit={`findings.items.${i}.desc`} style={{ marginTop: 4 }}>
                <Rich v={capFirst(f.desc)} style={secondary} />
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start", height: textH, flexShrink: 0, overflow: "hidden" }}>
            {f.title.trim() && (
              <h3 data-edit={`findings.items.${i}.title`} style={{ ...sub, margin: 0 }}>
                {capFirst(f.title)}
              </h3>
            )}
            {richItems(f.desc).length > 0 && (
              <div data-edit={`findings.items.${i}.desc`} style={{ alignSelf: "stretch" }}>
                <Points text={capFirst(f.desc)} />
              </div>
            )}
          </div>
        ))}
    </div>
  );
}

const grid2: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: "48px 40px" };

function Findings({ r, s }: PageProps) {
  const grouped = dataOf(s, "findingsGrouped");
  const items = dataOf(s, "findings")?.items ?? [];
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="Site survey & findings" intro={r.p.d.findings.intro} edit="findings.intro" />
      {grouped ? (
        <div style={{ marginTop: flowTop(s) }}>
          {grouped.blocks.map((b, k) =>
            b.t === "map" ? (
              <SiteMapBlock key={k} r={r} b={b} />
            ) : b.t === "head" ? (
              <CodeGroupHead key={k} b={b} top={k === 0} />
            ) : b.t === "steps" ? (
              <StepsBlock key={k} b={b} />
            ) : (
              <div key={k} style={{ ...grid2, marginTop: k === 0 ? 0 : grouped.blocks[k - 1]?.t === "head" ? 24 : 48 }}>
                {b.items.map((it) => (
                  <FindingCard key={it.i} r={r} it={it} report zoned={b.zoned} />
                ))}
              </div>
            ),
          )}
        </div>
      ) : (
        <div style={{ ...grid2, marginTop: flowTop(s) }}>
          {items.map((it) => (
            <FindingCard key={it.i} r={r} it={it} report={false} />
          ))}
        </div>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

/** The site map: the map image with a pin per zone, so the client can find
 *  "D10" on the building. Pins drag in Build. */
function SiteMapBlock({ r, b }: { r: DocProps; b: Extract<GroupBlock, { t: "map" }> }) {
  const drag = r.mode === "build" && r.onPinPointerDown;
  return (
    <div data-edit="findings.map" style={photo(r.img(b.src), { position: "relative", width: "100%", height: SITE_MAP_H, borderRadius: 20 })}>
      {b.pins.map((pin) => (
        <span
          key={pin.zone}
          onPointerDown={drag ? (e) => r.onPinPointerDown!(pin.zone, e) : undefined}
          title={drag ? "Drag to place" : undefined}
          style={{
            position: "absolute",
            left: `${pin.x}%`,
            top: `${pin.y}%`,
            transform: "translate(-50%,-50%)",
            display: "inline-flex",
            alignItems: "center",
            height: 32,
            padding: "0 12px",
            borderRadius: 8,
            background: BLUE_CARD,
            color: NAVY,
            fontSize: 17,
            fontWeight: 700,
            lineHeight: 1,
            whiteSpace: "nowrap",
            boxShadow: "0 2px 10px rgba(1,25,85,.3)",
            userSelect: "none",
            cursor: drag ? "grab" : "default",
            touchAction: "none",
          }}
        >
          {pin.zone}
        </span>
      ))}
    </div>
  );
}

/** A code group's bar, as on Flagged issues. A group whose photos all sit
 *  under a more severe code points to them instead of counting. */
function CodeGroupHead({ b, top }: { b: Extract<GroupBlock, { t: "head" }>; top: boolean }) {
  if (b.zone) return <SectionHead b={b} top={top} />;
  const band = b.code ? bandOf(b.code) : "grey";
  const name = b.code ? (CODES[b.code]?.name ?? b.code) : "Other site photos";
  const nums = b.refs.flatMap((x) => x.nums);
  const desc = !b.code
    ? "General photos from the survey."
    : b.count
      ? `${FLAG_GROUPS[band][0]} · ${b.count} ${b.count === 1 ? "photo" : "photos"}`
      : `${FLAG_GROUPS[band][0]} · see ${nums.length > 1 ? "photos" : "photo"} ${nums.join(", ")}`;
  return (
    <div style={{ marginTop: top ? 0 : 56, display: "flex", alignItems: "center", gap: 16, padding: "16px 24px", borderRadius: 14, background: BANDS[band].bg }}>
      {b.code && <span style={{ ...codeChip(b.code), background: "#ffffff" }}>{b.code}</span>}
      <span style={{ ...sub, whiteSpace: "nowrap" }}>{b.cont ? `${name}, continued` : name}</span>
      <span style={{ fontSize: "1.0625rem", color: INK(0.7), lineHeight: 1.4 }}>{desc}</span>
    </div>
  );
}

const zoneName = (z: string) => `${z[0] === "D" ? "Drop" : "Section"} ${z.slice(1)}`;

/** A section's bar: its name, how many photos, and the codes found there. */
function SectionHead({ b, top }: { b: Extract<GroupBlock, { t: "head" }>; top: boolean }) {
  const name = zoneName(b.zone!);
  return (
    <div style={{ marginTop: top ? 0 : 56, display: "flex", alignItems: "center", gap: 16, padding: "16px 24px", borderRadius: 14, background: BLUE_CARD }}>
      <span style={{ ...sub, whiteSpace: "nowrap" }}>{b.cont ? `${name}, continued` : name}</span>
      <span style={{ fontSize: "1.0625rem", color: INK(0.7), lineHeight: 1.4 }}>
        {b.count} {b.count === 1 ? "photo" : "photos"}
      </span>
    </div>
  );
}

/** "How we fix it", under a group's photos, in two columns; then where else
 *  this defect appears (photos filed under a more severe code). */
function StepsBlock({ b }: { b: Extract<GroupBlock, { t: "steps" }> }) {
  return (
    <div data-edit={`findings.methods.${b.code}`} style={{ marginTop: 28 }}>
      <div style={{ ...label, marginBottom: 10 }}>How we fix it</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gridAutoFlow: "column", gridTemplateRows: `repeat(${Math.ceil(b.steps.length / 2)},auto)`, gap: "4px 40px" }}>
        {b.steps.map((t, k) => (
          <div key={k} style={{ display: "grid", gridTemplateColumns: "26px minmax(0,1fr)", ...secondary }}>
            <span style={{ color: NAVY, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{k + 1}.</span>
            <Inline html={t} />
          </div>
        ))}
      </div>
      {b.refs.length > 0 && <p style={{ ...secondary, marginTop: 12 }}>{refsText(b.refs)}</p>}
    </div>
  );
}

function GroupBar({ name, desc, bg: b, pt }: { name: string; desc: string; bg: string; pt: number }) {
  return (
    <div style={{ paddingTop: pt, paddingBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, padding: "16px 24px", borderRadius: 14, background: b }}>
        <span style={{ ...sub, whiteSpace: "nowrap" }}>{name}</span>
        <span style={{ fontSize: "1.0625rem", color: INK(0.7), lineHeight: 1.4 }}>{desc}</span>
      </div>
    </div>
  );
}

const contName = (name: string, start: boolean) => (start ? name : `${name}, continued`);

function Flagged({ r, s }: PageProps) {
  const d = r.p.d.flagged;
  const groups = dataOf(s, "flagged")?.groups ?? [];
  const cols = "110px minmax(0,1fr) minmax(0,1fr) 160px";
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="Flagged issues" intro={d.intro} edit="flagged.intro" />
      {!contd(s) && (
        <div style={{ background: BLUE_CARD, borderRadius: 24, padding: "40px 48px", display: "grid", gridTemplateColumns: "repeat(4,minmax(0,1fr))", gap: 24, marginTop: 56 }}>
          {r.D.flagStats.map((st) => (
            <div key={st.k} style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 12, minWidth: 0 }}>
              <span style={{ fontSize: 72, fontWeight: 700, letterSpacing: "-0.05em", lineHeight: 1 }}>{st.v}</span>
              <span style={{ ...label, color: INK(0.55) }}>{st.k}</span>
            </div>
          ))}
        </div>
      )}
      <div style={tableHead(cols, flowTop(s, 72))}>
        <span>Code</span>
        <span>Defect</span>
        <span>Where</span>
        <span style={{ textAlign: "right" }}>Found</span>
      </div>
      {groups.map((g, gi) => (
        <div key={g.band}>
          <GroupBar name={contName(FLAG_GROUPS[g.band][0], g.start)} desc={FLAG_GROUPS[g.band][1]} bg={BANDS[g.band].bg} pt={gi ? 28 : 16} />
          {g.rows.map((row, i) => {
            const n = parseInt(row.count, 10) || 0;
            return (
              <div key={i} data-edit={`flagged.rows.${d.rows.indexOf(row)}.code`} style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", gap: 24, padding: "12px 0", borderBottom: rule(i, g.rows.length), lineHeight: 1.3 }}>
                <span style={codeChip(row.code)}>{row.code}</span>
                <span style={{ fontSize: "1.25rem", fontWeight: 600 }}>{codeName(row.code)}</span>
                <span style={{ fontSize: "1.0625rem", color: INK(0.6), lineHeight: 1.3 }}>{row.where}</span>
                <span style={{ fontSize: "1.0625rem", color: INK(0.55), textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {n} {n === 1 ? "location" : "locations"}
                </span>
              </div>
            );
          })}
        </div>
      ))}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

function Prestart({ r, s }: PageProps) {
  const d = r.p.d.prestart;
  const data = dataOf(s, "prestart");
  const groups = data?.groups ?? [];
  const cols = "110px minmax(0,1fr) 380px";
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="Pre-start maintenance" intro={d.intro} edit="prestart.intro" />
      {groups.length > 0 && (
        <div style={tableHead(cols, flowTop(s))}>
          <span>Code</span>
          <span>Work</span>
          <span>Where</span>
        </div>
      )}
      {groups.map((g, gi) => (
        <div key={g.band}>
          <GroupBar name={contName(PRESTART_GROUPS[g.band][0], g.start)} desc={PRESTART_GROUPS[g.band][1]} bg={BANDS[g.band].bg} pt={gi ? 28 : 16} />
          {g.rows.map((row, i) => (
            <div key={i} data-edit={`prestart.rows.${d.rows.indexOf(row)}.work`} style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", gap: 24, padding: "16px 0", borderBottom: rule(i, g.rows.length), lineHeight: 1.35 }}>
              <span style={codeChip(row.code)}>{row.code}</span>
              <span style={{ fontSize: "1.25rem", fontWeight: 600 }}>{row.work}</span>
              <span style={{ fontSize: "1.0625rem", color: INK(0.6) }}>{row.where}</span>
            </div>
          ))}
        </div>
      ))}
      {data?.note && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: groups.length ? 56 : flowTop(s) }}>
          <span style={label}>Please note</span>
          <Rich v={d.note} edit="prestart.note" style={{ fontSize: "1.0625rem", lineHeight: 1.6, color: INK(0.6), margin: 0, maxWidth: 960, textWrap: "pretty" }} />
        </div>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

/** How your project runs: the figures (weeks on site, stages, sections),
 *  then each stage as a numbered timeline coloured by its kind. */
function Runs({ r, s }: PageProps) {
  const d = r.p.d.runs;
  const data = dataOf(s, "runs");
  const W = r.p.trade === "waterproofing";
  const weeks = weeksOnSite(d.stages);
  const stats: [string, string][] = [
    [weeks ? String(weeks) : "—", weeks === 1 ? "Week on site" : "Weeks on site"],
    [String(d.stages.length), d.stages.length === 1 ? "Stage" : "Stages"],
    [String(d.stages.filter((x) => x.kind === "works").length), W ? "Membrane sections" : "Repaint sections"],
  ];
  const stages = data?.stages ?? [];
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="How your project runs" intro={d.intro} edit="runs.intro" />
      {data?.stats && (
        <div style={{ marginTop: 56, padding: "32px 48px", borderRadius: 24, background: BLUE_CARD, display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 24, height: RUN_STATS_H, flexShrink: 0 }}>
          {stats.map(([v, k]) => (
            <div key={k} style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 11, textAlign: "center" }}>
              <span style={{ fontSize: 64, fontWeight: 700, letterSpacing: "-0.05em", lineHeight: 1 }}>{v}</span>
              <span style={{ ...label, color: INK(0.55) }}>{k}</span>
            </div>
          ))}
        </div>
      )}
      {stages.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", marginTop: data?.stats ? 52 : 0 }}>
          {stages.map(({ s: x, i }, k) => {
            const c = STAGE_KINDS[x.kind] ?? STAGE_KINDS.works;
            const lastOnPage = k === stages.length - 1;
            const lastStage = i === d.stages.length - 1;
            return (
              <div key={i} data-edit={`runs.stages.${i}.name`} style={{ display: "grid", gridTemplateColumns: "52px minmax(0,1fr)", columnGap: 27 }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                  <span style={{ width: 52, height: 52, borderRadius: "50%", background: c.bg, color: c.fg, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 17, fontWeight: 700, lineHeight: 1, flexShrink: 0 }}>
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  {!(lastOnPage && lastStage) && <span style={{ flex: 1, width: 2, margin: "6px 0", background: RULE }} />}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, padding: "8px 0 26px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
                    <span style={{ fontSize: 22, fontWeight: 700, lineHeight: 1.3, letterSpacing: "-0.04em" }}>{x.name}</span>
                    {x.when && (
                      <span style={{ display: "inline-flex", alignItems: "center", flexShrink: 0, height: 27, padding: "0 10px", borderRadius: 8, background: c.bg, color: c.fg, fontSize: 13, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", lineHeight: 1, whiteSpace: "nowrap" }}>
                        {x.when}
                      </span>
                    )}
                  </div>
                  {x.where.trim() && <span style={{ fontSize: 16, lineHeight: 1.45, color: INK(0.5) }}>{x.where}</span>}
                  {x.desc.trim() && <p style={{ maxWidth: 900, margin: "6px 0 0", fontSize: 17, lineHeight: 1.55, color: INK(0.72), textWrap: "pretty" }}>{x.desc}</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {data?.note && (
        <p data-edit="runs.note" style={{ maxWidth: 960, margin: "auto 0 0", paddingTop: 24, fontSize: 16, lineHeight: 1.55, color: INK(0.5), textWrap: "pretty" }}>
          {d.note}
        </p>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

function Safety({ r, s }: PageProps) {
  const stats = [
    ["30+", "IRATA certified techs"],
    ["Daily", "Pre-start safety checks"],
    ["Annual", "Safety audits and training"],
  ];
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.safety} />
      <h2 style={h2}>Safety</h2>
      <p style={lede()}>
        We take pride in our safety. Every technician on your building is IRATA certified and current, every drop is checked before it’s used, and every shift is reported accurately. When our team works safely, your residents and your building are in safe hands.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: 12, marginTop: 56 }}>
        {stats.map(([v, k]) => (
          <div key={k} style={{ background: CARD, borderRadius: 16, padding: 28, display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 48, fontWeight: 700, lineHeight: 1, letterSpacing: "-0.05em" }}>{v}</span>
            <span style={{ fontSize: "1.0625rem", lineHeight: 1.4, color: INK(0.65), whiteSpace: "nowrap" }}>{k}</span>
          </div>
        ))}
      </div>
      <div style={photo(r.img(asset("web-rope-access-works.jpg")), { flex: "1 1 0", minHeight: 320, marginTop: 56, borderRadius: 20, backgroundPosition: "center 35%" })} />
      <div style={{ marginTop: 72, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 40 }}>
        <h3 style={h3card}>Certified and accredited.</h3>
        <div style={{ display: "flex", alignItems: "center", gap: 40 }}>
          <img src={r.img(asset("qbcc.png")) || undefined} alt="QBCC" style={{ height: 52, width: "auto" }} />
          <img src={r.img(asset("workcover.png")) || undefined} alt="WorkCover Queensland" style={{ height: 36, width: "auto" }} />
          <img src={r.img(asset("smartstrata.png")) || undefined} alt="Smart Strata" style={{ height: 52, width: "auto" }} />
        </div>
      </div>
      <Quote
        gap={72}
        text="“High standards begin with safety. Through careful planning, awareness of risks and clear communication, we equip our team to work confidently, maintain quality and ensure everyone gets home safely at the end of each day.”"
        who="Archer Dutch"
        role="Height & Safety Manager"
      />
      <Footer r={r} s={s} />
    </Sheet>
  );
}

function MoneyRows({ ex, gst, inc, exLabel, incLabel, mt }: { ex: string; gst: string; inc: string; exLabel: string; incLabel: string; mt?: number }) {
  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 24, padding: "22px 0", borderTop: `2px solid ${RULE_STRONG}`, fontSize: "1.25rem", lineHeight: 1.5, fontWeight: 700, marginTop: mt }}>
        <span>{exLabel}</span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{ex}</span>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 24, padding: "22px 0", borderTop: `1px solid ${RULE}`, fontSize: "1.25rem", lineHeight: 1.5, color: INK(0.65) }}>
        <span>GST (10%)</span>
        <span style={{ color: NAVY, fontVariantNumeric: "tabular-nums" }}>{gst}</span>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 24, marginTop: 8, padding: "30px 36px", borderRadius: 16, background: CARD_STRONG }}>
        <span style={{ fontSize: "1.375rem", fontWeight: 700 }}>{incLabel}</span>
        <span style={{ fontSize: "1.375rem", fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{inc}</span>
      </div>
    </>
  );
}

function Pricing({ r, s }: PageProps) {
  const d = r.p.d.pricing;
  const data = dataOf(s, "pricing");
  const rows = data?.rows ?? [];
  // Content that opens a continuation sheet sits flush under the label.
  const top = (first: boolean, gap: number) => (first ? flowTop(s) : gap);
  return (
    <Sheet r={r} s={s}>
      <Head r={r} s={s} title="Pricing & terms" intro={d.intro} edit="pricing.intro" />
      {(rows.length > 0 || data?.totals) && (
        <div style={{ display: "flex", flexDirection: "column", marginTop: flowTop(s) }}>
          {rows.length > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 24, paddingBottom: 14, borderBottom: `1px solid ${RULE_STRONG}`, ...label }}>
              <span>{contd(s) ? "Stage, continued" : "Stage"}</span>
              <span>Price (ex GST)</span>
            </div>
          )}
          {rows.map(({ x, i }, k) => (
            <div key={i} data-edit={`pricing.stages.${i}.label`} style={{ display: "flex", justifyContent: "space-between", gap: 24, padding: "22px 0", borderTop: k ? `1px solid ${RULE}` : "0", fontSize: "1.25rem", lineHeight: 1.5 }}>
              <span>
                {x.label} <span style={{ color: INK(0.45) }}>{x.note}</span>
              </span>
              <span style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{money(parseAmt(x.amt))}</span>
            </div>
          ))}
          {data?.totals && (
            <>
              <MoneyRows ex={money(r.D.subtotal)} gst={money(r.D.gst)} inc={money(r.D.total)} exLabel="Total (ex GST)" incLabel="Total incl. GST" />
              {r.D.pageNo.accept && (
                <div style={{ alignSelf: "flex-start", marginTop: 20, padding: "12px 20px", borderRadius: 12, background: GREEN.bg, color: GREEN.fg, fontSize: "1.0625rem", fontWeight: 600, lineHeight: 1.5 }}>
                  Ready to proceed? Sign the acceptance on page {r.D.pageNo.accept}.
                </div>
              )}
            </>
          )}
        </div>
      )}
      {data?.termsHead && <h3 style={{ ...sub, margin: `${top(!rows.length && !data.totals, 72)}px 0 20px` }}>Payment terms</h3>}
      {(data?.terms.length ?? 0) > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            fontSize: "1.25rem",
            lineHeight: 1.5,
            color: INK(0.65),
            marginTop: data!.termsHead ? 0 : top(!rows.length && !data!.totals, 0),
          }}
        >
          {data!.terms.map((t, i) => (
            <div key={i} data-edit="pricing.terms" style={{ display: "grid", gridTemplateColumns: "22px minmax(0,1fr)" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: NAVY, marginTop: 12 }} />
              <Inline html={t} />
            </div>
          ))}
        </div>
      )}
      {data?.qualified && (
        <div
          style={{
            marginTop: top(!rows.length && !data.totals && !data.terms.length, 72),
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 16,
          }}
        >
          <h3 style={h3card}>Fully qualified.</h3>
          <div style={{ display: "flex", alignItems: "center", gap: 36, height: 64 }}>
            <img src={r.img(asset("qbcc.png")) || undefined} alt="QBCC" style={{ height: 60, width: "auto" }} />
            <img src={r.img(asset("smartstrata.png")) || undefined} alt="Smart Strata" style={{ height: 60, width: "auto" }} />
            <img src={r.img(asset("workcover.png")) || undefined} alt="WorkCover Queensland" style={{ height: 42, width: "auto" }} />
          </div>
        </div>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

// The maintenance plan, sold against a typical plan: what's covered first,
// then the terms. Row 03 takes the trade's hours label.
const PLAN_ROWS: [string, string, string, string][] = [
  ["01", "Reach", "Whole building, by rope", "Up to 3 m"],
  ["02", "Scope", "Wash, inspect, repair, paint", "Spot clean only"],
  ["03", "Hours", "Spent where it’s needed", "Use it or lose it"],
  ["04", "Coverage", "Every face within 8 years", "Problem areas only"],
  ["05", "Defect report", "Tracked with your survey codes", "General report"],
  ["06", "Contract", "No lock-in, 60 days’ notice", "Locked from handover"],
  ["07", "Pricing", "Tied to CPI", "Set at each renewal"],
  ["08", "Warranty", "Stands either way", "Tied to the plan"],
];
/** Rows in the first group ("Your whole building"); the rest are terms. */
const PLAN_COVER_ROWS = 5;

function Maintenance({ r, s }: PageProps) {
  const d = r.p.d.maintenance;
  const cols = "80px minmax(0,1fr) 300px 210px";
  const mp = parseAmt(d.price);
  const mg = Math.round(mp * 10) / 100;
  const greyChip = chip(BANDS.grey);
  const T = tradeOf(r.p.trade);
  const f = flowOf(s);
  const PLAN = PLAN_ROWS.map((x): (typeof PLAN_ROWS)[number] =>
    x[0] === "03" ? [x[0], T.hoursLabel, x[2], x[3]] : x[0] === "08" ? [x[0], `${T.warrantyYears}-year workmanship warranty`, x[2], x[3]] : x,
  );
  const row = ([n, a, b2, c]: (typeof PLAN_ROWS)[number], last: boolean) => (
    <div key={n} style={{ display: "grid", gridTemplateColumns: cols, gap: 24, alignItems: "center", padding: "12px 0", borderBottom: last ? 0 : `1px solid ${RULE}`, lineHeight: 1.3 }}>
      <span style={greyChip}>{n}</span>
      <span style={{ fontSize: "1.25rem", fontWeight: 600 }}>{a}</span>
      <span style={{ fontSize: "1.0625rem", fontWeight: 700 }}>{b2}</span>
      <span style={{ fontSize: "1.0625rem", color: INK(0.55) }}>{c}</span>
    </div>
  );
  const cover = PLAN.slice(0, PLAN_COVER_ROWS);
  const terms = PLAN.slice(PLAN_COVER_ROWS);
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.maintenance} />
      {f.has("h2") && (
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <h2 style={h2}>10-year maintenance plan</h2>
          <span style={{ display: "inline-flex", alignItems: "center", height: 32, padding: "0 12px", borderRadius: 8, background: GREEN.bg, color: GREEN.fg, fontSize: 13, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", lineHeight: 1 }}>
            Optional
          </span>
        </div>
      )}
      {f.text("intro", d.intro, "maintenance.intro", lede())}
      {f.has("table") && (
        <>
          <div style={tableHead(cols, f.mt("table", 56))}>
            <span>Item</span>
            <span>Service</span>
            <span>RAS-VERTEX</span>
            <span>Typical plan</span>
          </div>
          <GroupBar name="Your whole building" desc="Rope access technicians, planned around where it’s needed most." bg="#eef1f6" pt={16} />
          {cover.map((x, i) => row(x, i === cover.length - 1))}
          <GroupBar name="Plan terms" desc="No lock-in contract. Pricing tied to CPI." bg={BLUE_CARD} pt={28} />
          {terms.map((x, i) => row(x, i === terms.length - 1))}
        </>
      )}
      {f.has("price") && (
        <div data-edit="maintenance.price" style={{ display: "flex", flexDirection: "column", marginTop: f.mt("price", 72) }}>
          <MoneyRows ex={money(mp)} gst={money(mg)} inc={money(mp + mg)} exLabel="Maintenance plan, per year (ex GST)" incLabel="Per year incl. GST" />
        </div>
      )}
      {f.has("contact") && (
      <div style={{ marginTop: "auto", paddingTop: f.mt("contact", 56), alignSelf: "flex-start", display: "inline-flex", flexDirection: "column", alignItems: "stretch", gap: 24 }}>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 20 }}>
          <img src={r.img(asset("people-caro.jpg")) || undefined} alt="Caroline Park" style={{ width: 96, height: 120, borderRadius: 14, objectFit: "cover", flexShrink: 0 }} />
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={sub}>Caroline Park</span>
            <span style={{ fontSize: "1.25rem", lineHeight: 1.3, color: INK(0.6) }}>Client Services Manager</span>
            <span style={{ fontSize: "1.25rem", lineHeight: 1.3, fontWeight: 700, marginTop: 6 }}>07 5371 0201</span>
          </div>
        </div>
        <a
          href={`mailto:${r.p.job.email}?subject=${encodeURIComponent(`Maintenance plan enquiry - ${r.p.job.building}`)}`}
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 16, height: 64, padding: "0 32px", borderRadius: 14, background: NAVY, color: "#ffffff", fontSize: "1.25rem", fontWeight: 700, letterSpacing: "-0.01em", textDecoration: "none" }}
        >
          Chat about your plan
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </a>
      </div>
      )}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

function Accept({ r, s }: PageProps) {
  const b = r.mode === "build";
  const v = r.D.bound;
  const field = (name: string, h = 56, children?: ReactNode): ReactNode => (
    <div style={{ background: CARD_STRONG, borderRadius: 12, padding: "12px 24px", minHeight: h, display: "flex", alignItems: h > 56 ? "flex-start" : "center", gap: 16 }}>
      <span style={{ ...label, lineHeight: 1.7, whiteSpace: "nowrap" }}>{name}</span>
      {children}
    </div>
  );
  const rv = (name: string, children: ReactNode) => (
    <div>
      <div style={{ ...label, lineHeight: 1.7, marginBottom: 6 }}>{name}</div>
      {children}
    </div>
  );
  const rvVal: CSSProperties = { fontSize: "1.25rem", fontWeight: 700, paddingBottom: 8 };
  const f = flowOf(s);
  const panel: CSSProperties = { background: "#ffffff", padding: "40px 48px", display: "flex", flexDirection: "column", gap: 20 };
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.accept} />
      {f.has("h2") && <h2 style={h2}>Acceptance</h2>}
      {f.text("intro", r.p.d.accept.intro, "accept.intro", lede(860))}
      {f.has("valid") && (
        <p style={{ ...lede(860), marginTop: f.mt("valid", richHtml(r.p.d.accept.intro) ? 12 : 20) }}>
          Valid until <Bind build={b}>{v.validUntil}</Bind>.
        </p>
      )}
      {f.has("panels") && (
      <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 1, marginTop: f.mt("panels", 56), background: RULE, border: `1px solid ${RULE}`, borderRadius: 24, overflow: "hidden" }}>
        <div style={panel}>
          <h3 style={sub}>On behalf of the Client</h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            {field("Name")}
            {field("Position")}
          </div>
          {field(
            "Company",
            56,
            <span style={{ fontSize: "1.25rem", fontWeight: 600 }}>
              <Bind build={b}>{v.client}</Bind>
            </span>,
          )}
          {field("Signature", 80)}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            {field("Date")}
            {field("PO no.")}
          </div>
        </div>
        <div style={panel}>
          <h3 style={sub}>On behalf of RAS-VERTEX</h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "20px 48px", alignItems: "end" }}>
            {rv("Name", <div style={rvVal}><Bind build={b}>{v.signer}</Bind></div>)}
            {rv("Position", <div style={rvVal}><Bind build={b}>{v.signerTitle}</Bind></div>)}
            {rv(
              "Signature",
              <div style={{ borderBottom: `1px solid ${RULE_STRONG}`, height: 64, display: "flex", alignItems: "flex-end", paddingBottom: 4 }}>
                <span style={{ fontFamily: "'La Belle Aurore',cursive", fontSize: "2.25rem", lineHeight: 1, color: NAVY }}>
                  <Bind build={b}>{v.signer}</Bind>
                </span>
              </div>,
            )}
            {rv("Date", <div style={rvVal}><Bind build={b}>{v.date}</Bind></div>)}
          </div>
        </div>
      </div>
      )}
      {f.has("insurance") && (
        <p style={{ ...lede(1000, f.mt("insurance", 40)) }}>
          <strong style={{ color: NAVY, fontWeight: 700 }}>Insurance:</strong>
          {INSURANCE.slice("Insurance:".length)}
        </p>
      )}
      {f.last ? <ContactFooter r={r} /> : <Footer r={r} s={s} />}
    </Sheet>
  );
}

function Terms({ r, s }: PageProps) {
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel.terms} />
      <h2 style={h2}>Terms &amp; conditions</h2>
      <div style={{ columnCount: 3, columnGap: 48, marginTop: 56, fontSize: "1rem", lineHeight: 1.6 }}>
        {TERMS.map((t) => tradeOf(r.p.trade).terms[t.k] ?? t).map((tc) => (
          <div key={tc.k} style={{ breakInside: "avoid", marginBottom: 22 }}>
            <div style={{ fontWeight: 700 }}>{tc.k}</div>
            <div style={{ color: INK(0.65), marginTop: 2, textWrap: "pretty" }}>{tc.v}</div>
          </div>
        ))}
      </div>
      <p style={{ position: "absolute", left: 96, right: 96, bottom: 52, margin: 0, fontSize: "1rem", lineHeight: 1, color: INK(0.45) }}>
        Rope Access Services Pty Ltd trading as RAS-VERTEX · ABN 53 167 652 637 · QBCC Lic. 1307234
      </p>
    </Sheet>
  );
}

const RENDER: Record<PageId, (props: PageProps) => ReactNode> = {
  cover: Cover,
  contents: Contents,
  company: Company,
  recent: Recent,
  intro: Intro,
  project: Project,
  scope: Scope,
  findings: Findings,
  flagged: Flagged,
  prestart: Prestart,
  runs: Runs,
  safety: Safety,
  pricing: Pricing,
  maintenance: Maintenance,
  accept: Accept,
  terms: Terms,
};

/** Every visible sheet, in order. Pages with long content run onto
 *  continuation sheets (lib/reports/proposal/v3/layout.ts). */
/** Pages whose intro can run to sheets of its own: title and edit path. */
const LEAD_TITLE: Partial<Record<PageId, [string, string]>> = {
  scope: ["Scope", "scope.intro"],
  findings: ["Site survey & findings", "findings.intro"],
  flagged: ["Flagged issues", "flagged.intro"],
  prestart: ["Pre-start maintenance", "prestart.intro"],
  runs: ["How your project runs", "runs.intro"],
  pricing: ["Pricing & terms", "pricing.intro"],
};

function LeadSheet({ r, s }: PageProps) {
  const [title, edit] = LEAD_TITLE[s.id]!;
  const f = flowOf(s);
  return (
    <Sheet r={r} s={s}>
      <SecLabel text={r.D.sectionLabel[s.id]} />
      {f.has("h2") && <h2 style={h2}>{title}</h2>}
      {f.text("intro", "", edit, lede())}
      <Footer r={r} s={s} />
    </Sheet>
  );
}

export default function ProposalPages(props: DocProps) {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: RICH_CSS }} />
      {props.D.sheets.map((s) => {
        // A long intro's own sheets, before a page's content (layout.ts).
        if (s.data.kind === "flow" && s.lead == null && LEAD_TITLE[s.id]) return <LeadSheet key={s.key} r={props} s={s} />;
        const Page = RENDER[s.id];
        return Page ? <Page key={s.key} r={props} s={s} /> : null;
      })}
    </>
  );
}
