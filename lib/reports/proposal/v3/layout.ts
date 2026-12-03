// lib/reports/proposal/v3/layout.ts
//
// Turns the page order into physical A4 sheets. Most pages are one sheet;
// the ones with open-ended content (Scope, Site survey & findings, Flagged
// issues, Pre-start, Access drops) flow onto as many continuation sheets as
// they need, repeating the section label, column headers and group bars.
//
// Like the anchor report (lib/reports/anchor.layout.ts) this is arithmetic,
// not measured: every block has a fixed height or one estimated from its
// text, so the builder preview and the PDF paginate identically. Text
// estimates wrap word by word at a slightly generous character width, so a
// block is more likely to move to the next sheet early than to be clipped.

import { BAND_ORDER, CODES, bandOf, codeRank, codesOf, zoneOf, type Band, type Finding, type PageId, type Proposal, type RunStage } from "./types";
import { methodSteps } from "./methods";
import { tradeOf } from "./trades";
import { isHeadingLine } from "../../richText";
import { richHtml, richItems, richText } from "./rich";

/** Item HTML → its text, for estimating. */
const plain = (html: string) => html.replace(/<[^>]*>/g, "");

// Page units: 1280 × 1810.29. Content starts at the 80 top padding and must
// end above the footer (150 bottom padding), with a little slack.
const TOP = 80;
const BOTTOM = 1640;
const CONTENT_W = 1088;

const SEC_LABEL = 58; // 18 label + 40 margin
/** How your project runs: the figures panel, and the stage text widths. */
export const RUN_STATS_H = 156;
const RUN_NAME_W = 840;
const RUN_DESC_W = 900;
const H2 = 53; // 48 × 1.1
/** Your project: the smallest the photo gets before it moves to the next sheet. */
export const PROJECT_PHOTO_MIN = 360;
const TABLE_HEAD = 37; // label line + 14 padding + 1 rule

// Findings cards: photo + gap + text block, two per row.
export const FINDING_PHOTO_H = 400;
/** Report style groups photos under each code's steps; a little shorter,
 *  so two small groups share a sheet. */
export const REPORT_PHOTO_H = 320;
export const FINDING_TEXT_H = 190;
const FINDING_GAP = 48;

/** Height of the text under a finding's photo, from what it actually
 *  holds: nothing when it has no title or points, otherwise the title and
 *  points (up to five, wrapped), capped so one row can't swamp a page.
 *  Both photos in a row share the taller of the two. */
export const CARD_W = (1088 - 40) / 2;
export function findingTextH(f: Finding, report: boolean, zoned = false): number {
  const title = f.title.trim();
  const items = richItems(f.desc).slice(0, report ? 99 : MAX_POINTS);
  if (!report) {
    if (!title && !items.length) return 0;
    let h = title ? textLines(title, 22, CARD_W, 700) * 27.5 : 0;
    if (items.length) h += (title ? 8 : 0) + items.reduce((a, t) => a + textLines(plain(t), 17, CARD_W - 18) * 25.5, 0);
    return Math.min(Math.ceil(h) + 4, FINDING_TEXT_H + 150);
  }
  // Report card: one line of code chips + title + number (always shown,
  // as photos are referred to by number), then location, then description.
  const chips = codesOf(f).length;
  const titleW = CARD_W - chips * 54 - 48;
  let h = Math.max(28, title ? textLines(title, 22, titleW, 700) * 27.5 : 0);
  if (shownWhere(f, zoned)) h += 4 + 25.5;
  if (items.length) h += 8 + richH(f.desc, 17, 25.5, CARD_W);
  return Math.min(Math.ceil(h) + 4, FINDING_TEXT_H + 150);
}
export const MAX_POINTS = 5;

/** The location printed under a report card. Grouped by section, the
 *  section bar already names the zone, so only level and unit are left. */
export function shownWhere(f: Finding, zoned: boolean): string {
  const w = f.where?.trim() ?? "";
  return zoned ? w.replace(/\b[DS]\d+\b/i, "").replace(/\s+/g, " ").trim() : w;
}

/** Lines a string wraps to at a font size and width (word-greedy). */
export function textLines(text: string, px: number, width: number, weight = 400): number {
  const charW = px * (weight >= 600 ? 0.55 : 0.5);
  const perLine = Math.max(8, Math.floor(width / charW));
  let total = 0;
  for (const para of String(text || "").split("\n")) {
    let n = 1;
    let col = 0;
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const len = w.length;
      if (col === 0) col = len;
      else if (col + 1 + len <= perLine) col += 1 + len;
      else {
        n++;
        col = len;
      }
      while (col > perLine) {
        n++;
        col -= perLine;
      }
    }
    total += n;
  }
  return Math.max(1, total);
}

/** A rich prose block: its lines, plus the 0.6em gap between blocks. */
export function richH(v: string, px: number, lineH: number, width: number): number {
  const t = richText(v);
  if (!t.trim()) return 0;
  const blocks = t.split("\n").length;
  // Blank paragraphs (Enter on an empty line) are a line each on the page.
  const blank = richHtml(v).match(/<p>\s*(?:<br>)?\s*<\/p>/g)?.length ?? 0;
  return textLines(t, px, width - (/<li>/.test(v) ? 22 : 0)) * lineH + (blocks - 1 + blank) * px * 0.6 + blank * lineH;
}
const ledeH = (text: string, width = 900, mt = 20) => (richText(text).trim() ? mt + richH(text, 20, 32, width) : 0);
/** Section label + H2 + lede + the 56 gap before content. */
const firstHead = (lede: string, width = 900) => SEC_LABEL + H2 + ledeH(lede, width) + 56;

// ── Sheets ───────────────────────────────────────────────────────────────────

export interface GroupSlice<T> {
  band: Band;
  rows: T[];
  /** First slice of this band (vs. carried on from the previous sheet). */
  start: boolean;
}

export type SheetData =
  | { kind: "single" }
  /** A page of text and fixed blocks, split over sheets like a word
   *  processor (see flow): the blocks on this sheet, text cut at paragraphs. */
  | { kind: "flow"; parts: FlowPart[]; last: boolean }
  | { kind: "scope"; inc: string[]; exc: string[]; /** Stacked: the list began on an earlier sheet. */ more?: { inc: boolean; exc: boolean }; /** Stacked: the terms on this sheet. */ terms?: TermBlock[] }
  | { kind: "findings"; items: { f: Finding; i: number; textH: number }[] }
  | { kind: "findingsGrouped"; blocks: GroupBlock[] }
  | { kind: "flagged"; groups: GroupSlice<Proposal["d"]["flagged"]["rows"][number]>[] }
  | { kind: "prestart"; groups: GroupSlice<Proposal["d"]["prestart"]["rows"][number]>[]; note: boolean }
  | { kind: "runs"; stages: { s: RunStage; i: number }[]; stats: boolean; note: boolean }
  | {
      kind: "pricing";
      rows: { x: Proposal["d"]["pricing"]["stages"][number]; i: number }[];
      totals: boolean;
      terms: string[];
      termsHead: boolean;
      qualified: boolean;
    };

type PricingBlock =
  | { t: "row"; x: Proposal["d"]["pricing"]["stages"][number]; i: number }
  | { t: "totals" }
  | { t: "termsHead" }
  | { t: "term"; text: string }
  | { t: "qualified" };

/** Report-style findings, grouped by code (see groupFindings). */
export type GroupBlock =
  | { t: "map"; src: string; pins: { zone: string; x: number; y: number }[] }
  | {
      t: "head"; // the group's bar
      code: string | null; // null = a section, or "Other site photos"
      zone?: string; // the section ("S1", "D4") when grouped by section
      count: number; // photos in the group
      cont: boolean; // carried over from the previous sheet
      refs: { code: string; nums: string[] }[]; // its photos shown under another code
    }
  | {
      t: "steps"; // "How we fix it", under the group's photos
      code: string;
      steps: string[];
      refs: { code: string; nums: string[] }[]; // "Also see…", when the group has photos of its own
    }
  | { t: "row"; items: { f: Finding; i: number; textH: number; n: string }[]; zoned?: boolean };

export interface Sheet {
  key: string; // "<id>" or "<id>:<part>"
  id: PageId;
  part: number; // 0 = first sheet of the page
  data: SheetData;
  /** Sheets before this page's content that hold only its title and an
   *  intro too long to share a sheet ("lead" sheets). */
  lead?: number;
  /** First content sheet after lead sheets: the rest of the intro. */
  tail?: string;
}

/** A content sheet that carries on from the one before (not the first). */
export const contd = (s: Sheet) => s.part > (s.lead ?? 0);

/** Packs items into sheets: `first` and `rest` are each sheet's capacity. */
function pack<T>(items: T[], h: (t: T) => number, first: number, rest: number, gap = 0): T[][] {
  const out: T[][] = [[]];
  let room = first;
  for (const it of items) {
    const need = h(it) + (out[out.length - 1].length ? gap : 0);
    if (need > room && out[out.length - 1].length) {
      out.push([]);
      room = rest;
      room -= h(it);
    } else room -= need;
    out[out.length - 1].push(it);
  }
  return out;
}

/** Packs band-grouped rows: a group bar starts each band, and is repeated at
 *  the top of a sheet when a band carries over. A bar never sits alone at the
 *  bottom of a sheet. */
function packGroups<T extends { code: string }>(
  rows: T[],
  rowH: (r: T) => number,
  first: number,
  rest: number,
): GroupSlice<T>[][] {
  const sheets: GroupSlice<T>[][] = [[]];
  let room = first;
  const barH = (top: boolean) => (top ? 16 : 28) + 8 + 32 + 28;
  for (const band of BAND_ORDER) {
    const list = rows.filter((r) => bandOf(r.code) === band);
    let start = true;
    for (const r of list) {
      let cur = sheets[sheets.length - 1];
      let slice = cur[cur.length - 1];
      const needsBar = !slice || slice.band !== band;
      const need = rowH(r) + (needsBar ? barH(cur.length === 0) : 0);
      if (need > room && cur.length) {
        sheets.push((cur = []));
        room = rest - barH(true) - rowH(r);
        cur.push((slice = { band, rows: [r], start }));
      } else {
        room -= need;
        if (needsBar) cur.push((slice = { band, rows: [], start }));
        slice!.rows.push(r);
      }
      start = false;
    }
  }
  return sheets;
}

const cap = (head: number) => BOTTOM - TOP - head;
const sheetsOf = (id: PageId, parts: SheetData[]): Sheet[] =>
  parts.map((data, part) => ({ key: part ? `${id}:${part}` : id, id, part, data }));

/** A heading line in a stacked scope: bold on its own, a short line ending
 *  in a colon ("Services Isolation:"), or in capitals ("METHODOLOGY"). */
export function scopeHeading(html: string): boolean {
  return isHeadingLine(plain(html), /^\s*<(b|strong)>[\s\S]*<\/\1>\s*$/i.test(html.trim()));
}

/** The stacked scope's items: a first line that only repeats the list's
 *  title ("TERMS AND CONDITIONS") is dropped. */
export function scopeItems(html: string, title: string): string[] {
  const items = richItems(html);
  const same = (t: string) => plain(t).trim().replace(/:$/, "").toLowerCase() === title.toLowerCase();
  return items.length && same(items[0]) ? items.slice(1) : items;
}

// Stacked scope geometry (doc/ProposalPages.tsx draws to these).
export const STACK = { gap: 48, headTop: 28, headFirst: 12, headBottom: 10, headLine: 32, itemPad: 12, itemLine: 30, bullet: 24 };

/** A row of the stacked terms: a heading with the lines under it. A
 *  heading straight above another starts a group ("Site Requirements and
 *  Prerequisites"); the "Services Isolation:" style headings after it sit
 *  inside the group until the next plain heading. */
export interface TermRow {
  k: string;
  v: string[];
  /** 0: a clause or a group's heading; 1: inside a group. */
  level: 0 | 1;
  group?: boolean;
}

const colonHead = (t: string) => plain(t).trim().endsWith(":");

export function termRows(items: string[]): TermRow[] {
  const out: TermRow[] = [];
  let inGroup = false;
  items.forEach((t, i) => {
    if (!scopeHeading(t)) {
      if (out.length) out[out.length - 1].v.push(t);
      else out.push({ k: "", v: [t], level: 0 });
      return;
    }
    const next = items[i + 1];
    if (next && scopeHeading(next) && !colonHead(t)) {
      inGroup = true;
      out.push({ k: t, v: [], level: 0, group: true });
      return;
    }
    if (!colonHead(t)) inGroup = false;
    out.push({ k: t, v: [], level: inGroup ? 1 : 0 });
  });
  return out;
}

/** The terms laid out: a section heading across the page, or a row of two
 *  clauses side by side (a section's clauses pair among themselves). */
export type TermBlock = { group: string } | { pair: TermRow[]; /** The first row after a section ends: a rule above it. */ after?: boolean };

export function termBlocks(rows: TermRow[]): TermBlock[] {
  const out: TermBlock[] = [];
  let open: TermRow[] | null = null;
  for (const r of rows) {
    if (r.group) {
      out.push({ group: r.k });
      open = null;
    } else if (open && open.length < 2 && open[0].level === r.level) {
      open.push(r);
    } else {
      const last = out[out.length - 1];
      const after = r.level === 0 && !!last && "pair" in last && last.pair[0].level === 1;
      open = [r];
      out.push(after ? { pair: open, after } : { pair: open });
    }
  }
  return out;
}

// Stacked terms geometry (doc/ProposalPages.tsx draws to these): two
// clauses a row, each heading over its wording; a section heading as the
// scope's.
export const TERM_ROWS = { px: 17, line: 26, colGap: 64, headGap: 4, para: 6, gap: 26, groupTop: 18, groupLine: 32, groupBottom: 14 };
const TERM_COL_W = (CONTENT_W - TERM_ROWS.colGap) / 2;

function clauseH(r: TermRow): number {
  const head = r.k ? textLines(plain(r.k), TERM_ROWS.px, TERM_COL_W, 700) * TERM_ROWS.line + TERM_ROWS.headGap : 0;
  return head + r.v.reduce((t, v, i) => t + (i ? TERM_ROWS.para : 0) + textLines(plain(v), TERM_ROWS.px, TERM_COL_W) * TERM_ROWS.line, 0);
}

function termRowH(b: TermBlock): number {
  if ("group" in b) return TERM_ROWS.groupTop + textLines(plain(b.group), 22, CONTENT_W, 700) * TERM_ROWS.groupLine + TERM_ROWS.groupBottom;
  return Math.max(...b.pair.map(clauseH)) + TERM_ROWS.gap + (b.after ? TERM_ROWS.gap + 1 : 0);
}

/** Waterproofing: the scope of works, full width and carrying on from page
 *  to page, then its terms: one column, each heading over its wording,
 *  grouped under section headings; under the scope when they all fit. */
function stackedScope(p: Proposal): SheetData[] {
  const T = tradeOf(p.trade).scope;
  const w = CONTENT_W - STACK.bullet;
  const items = scopeItems(p.d.scope.inc, T.inc);
  type S = { inc: string[]; exc: string[]; terms: TermBlock[] };
  const sheets: S[] = [{ inc: [], exc: [], terms: [] }];
  let room = cap(firstHead(p.d.scope.intro));
  items.forEach((t, i) => {
    const isHead = scopeHeading(t);
    const cost = (sheet: S) => {
      const fresh = !sheet.inc.length;
      const own = isHead
        ? (fresh ? STACK.headFirst : STACK.headTop) + textLines(plain(t), 22, CONTENT_W, 700) * STACK.headLine + STACK.headBottom
        : STACK.itemPad + textLines(plain(t), 20, w) * STACK.itemLine;
      // A heading needs a line under it on the same page.
      return { take: (fresh ? TABLE_HEAD : 0) + own, keep: isHead && items[i + 1] ? STACK.itemPad + STACK.itemLine : 0 };
    };
    let cur = sheets[sheets.length - 1];
    const c = cost(cur);
    if (c.take + c.keep > room && cur.inc.length) {
      sheets.push((cur = { inc: [], exc: [], terms: [] }));
      room = cap(SEC_LABEL) - cost(cur).take;
    } else room -= c.take;
    cur.inc.push(t);
  });

  const rows = termBlocks(termRows(scopeItems(p.d.scope.exc, T.exc)));
  if (rows.length) {
    const all = rows.reduce((t, r) => t + termRowH(r), 0);
    let cur = sheets[sheets.length - 1];
    const under = (cur.inc.length ? STACK.gap : 0) + TABLE_HEAD + 20;
    // Under the scope only if they all fit there; else from a fresh page.
    if (cur.inc.length && all + under > room) {
      sheets.push((cur = { inc: [], exc: [], terms: [] }));
      room = cap(SEC_LABEL);
    }
    room -= (cur.inc.length ? STACK.gap : 0) + TABLE_HEAD + 20;
    rows.forEach((r, i) => {
      const h = termRowH(r);
      // A group's heading keeps its first clause with it.
      const keep = "group" in r && rows[i + 1] ? termRowH(rows[i + 1]) : 0;
      if (h + keep > room && cur.terms.length) {
        sheets.push((cur = { inc: [], exc: [], terms: [] }));
        room = cap(SEC_LABEL) - TABLE_HEAD - 20;
      }
      room -= h;
      cur.terms.push(r);
    });
  }
  let begun = { inc: false, exc: false };
  return sheets.map((x) => {
    const more = { ...begun };
    begun = { inc: begun.inc || x.inc.length > 0, exc: begun.exc || x.terms.length > 0 };
    return { kind: "scope" as const, inc: x.inc, exc: [], terms: x.terms, more };
  });
}

function layoutBody(p: Proposal, id: PageId): Sheet[] {
  const d = p.d;
  switch (id) {
    case "scope": {
      if (tradeOf(p.trade).scope.stacked) return sheetsOf(id, stackedScope(p));
      const colW = (CONTENT_W - 64) / 2 - 44;
      const itemH = (t: string) => 28 + Math.max(29, textLines(t, 20, colW) * 30);
      const first = cap(firstHead(d.scope.intro) + TABLE_HEAD);
      const rest = cap(SEC_LABEL + TABLE_HEAD);
      const inc = pack(richItems(d.scope.inc), (t) => itemH(plain(t)), first, rest);
      const exc = pack(richItems(d.scope.exc), (t) => itemH(plain(t)), first, rest);
      const n = Math.max(inc.length, exc.length);
      return sheetsOf(
        id,
        Array.from({ length: n }, (_, i) => ({ kind: "scope" as const, inc: inc[i] ?? [], exc: exc[i] ?? [] })),
      );
    }
    case "findings": {
      // Report style is grouped by code; standard is a plain photo grid.
      if (d.findings.style === "report") return sheetsOf(id, groupedSheets(p));
      const report = false;
      const items = d.findings.items;
      // Pair into rows; a row is as tall as its photo plus its taller text.
      const rows: { f: Finding; i: number; textH: number }[][] = [];
      for (let i = 0; i < items.length; i += 2) {
        const pair = items.slice(i, i + 2);
        const textH = Math.max(...pair.map((f) => findingTextH(f, report)));
        rows.push(pair.map((f, k) => ({ f, i: i + k, textH })));
      }
      const rowH = (row: { textH: number }[]) => FINDING_PHOTO_H + (row[0].textH ? 20 + row[0].textH : 0);
      const packed = pack(rows, rowH, cap(firstHead(d.findings.intro)), cap(SEC_LABEL), FINDING_GAP);
      return sheetsOf(id, packed.map((rs) => ({ kind: "findings" as const, items: rs.flat() })));
    }
    case "flagged": {
      const head = firstHead(d.flagged.intro) + 186 + 72 + TABLE_HEAD;
      const rowH = (r: Proposal["d"]["flagged"]["rows"][number]) => 25 + Math.max(28, textLines(r.where ?? "", 17, 300) * 22);
      const groups = packGroups(d.flagged.rows, rowH, cap(head), cap(SEC_LABEL + TABLE_HEAD));
      return sheetsOf(id, groups.map((g) => ({ kind: "flagged", groups: g })));
    }
    case "prestart": {
      const rowH = (r: Proposal["d"]["prestart"]["rows"][number]) =>
        33 + Math.max(28, textLines(r.work, 20, 550, 600) * 27, textLines(r.where, 17, 380) * 23);
      const groups = packGroups(d.prestart.rows, rowH, cap(firstHead(d.prestart.intro) + TABLE_HEAD), cap(SEC_LABEL + TABLE_HEAD));
      const noteH = richText(d.prestart.note).trim() ? 56 + 32 + richH(d.prestart.note, 17, 27.2, 960) : 0;
      // Room left on the last sheet, to see whether the note fits under it.
      const last = groups[groups.length - 1];
      const used =
        (groups.length === 1 ? firstHead(d.prestart.intro) : SEC_LABEL) +
        TABLE_HEAD +
        last.reduce((a, g, gi) => a + (gi ? 28 : 16) + 68 + g.rows.reduce((b, r) => b + rowH(r), 0), 0);
      const parts: SheetData[] = groups.map((g) => ({ kind: "prestart", groups: g, note: false }));
      if (noteH && used + noteH > BOTTOM - TOP) parts.push({ kind: "prestart", groups: [], note: true });
      else (parts[parts.length - 1] as { note: boolean }).note = !!noteH;
      return sheetsOf(id, parts);
    }
    case "runs": {
      // The figures panel, then the stages as a numbered timeline; the
      // timing note sits at the foot of the last sheet.
      const stepH = (x: RunStage) =>
        8 +
        Math.max(27, textLines(x.name, 22, RUN_NAME_W, 700) * 28.6) +
        (x.where.trim() ? 2 + textLines(x.where, 16, RUN_DESC_W) * 23.2 : 0) +
        (x.desc.trim() ? 6 + textLines(x.desc, 17, RUN_DESC_W) * 26.4 : 0) +
        26;
      const items = d.runs.stages.map((s, i) => ({ s, i }));
      const groups = pack(items, (x) => stepH(x.s), cap(firstHead(d.runs.intro) + RUN_STATS_H + 52), cap(SEC_LABEL));
      const noteH = d.runs.note.trim() ? 24 + textLines(d.runs.note, 16, 960) * 24.8 : 0;
      const parts: SheetData[] = groups.map((g, k) => ({ kind: "runs", stages: g, stats: k === 0, note: false }));
      const last = groups[groups.length - 1];
      const used = (groups.length === 1 ? firstHead(d.runs.intro) + RUN_STATS_H + 52 : SEC_LABEL) + last.reduce((t, x) => t + stepH(x.s), 0);
      if (noteH && used + noteH > BOTTOM - TOP) parts.push({ kind: "runs", stages: [], stats: false, note: true });
      else (parts[parts.length - 1] as { note: boolean }).note = !!noteH;
      return sheetsOf(id, parts);
    }
    case "pricing": {
      const rowH = (x: Proposal["d"]["pricing"]["stages"][number]) => 45 + textLines(`${x.label} ${x.note}`, 20, 840) * 30;
      const h = (b: PricingBlock): number =>
        b.t === "row"
          ? rowH(b.x)
          : b.t === "totals"
            ? 320
            : b.t === "termsHead"
              ? 120
              : b.t === "term"
                ? 12 + textLines(plain(b.text), 20, 1066) * 30
                : 196;
      const terms = richItems(d.pricing.terms);
      // Keep the totals with the last stage, and the heading with the first term.
      const units: PricingBlock[][] = [
        ...d.pricing.stages.map((x, i) => [{ t: "row" as const, x, i }]),
        [{ t: "totals" }],
        ...terms.map((text) => [{ t: "term" as const, text }]),
        [{ t: "qualified" }],
      ];
      const tot = d.pricing.stages.length;
      if (tot) units.splice(tot - 1, 2, [...units[tot - 1], ...units[tot]]);
      const ti = units.findIndex((u) => u[0].t === "term");
      if (ti >= 0) units[ti] = [{ t: "termsHead" }, ...units[ti]];
      const packed = pack(units, (u) => u.reduce((a, b) => a + h(b), 0), cap(firstHead(d.pricing.intro) + TABLE_HEAD), cap(SEC_LABEL + TABLE_HEAD));
      return sheetsOf(
        id,
        packed.map((us) => {
          const bs = us.flat();
          return {
            kind: "pricing" as const,
            rows: bs.flatMap((b) => (b.t === "row" ? [{ x: b.x, i: b.i }] : [])),
            totals: bs.some((b) => b.t === "totals"),
            terms: bs.flatMap((b) => (b.t === "term" ? [b.text] : [])),
            termsHead: bs.some((b) => b.t === "termsHead"),
            qualified: bs.some((b) => b.t === "qualified"),
          };
        }),
      );
    }
    case "project":
    case "intro":
    case "maintenance":
    case "accept": {
      const parts = flow(FLOW_ITEMS[id](p), cap(SEC_LABEL));
      return sheetsOf(
        id,
        parts.map((x, k) => ({ kind: "flow", parts: x, last: k === parts.length - 1 })),
      );
    }
    default:
      return sheetsOf(id, [{ kind: "single" }]);
  }
}

// ── Flow: text and fixed blocks, split over sheets like a word processor ────

/** One block of a text field: a paragraph or a list item, as HTML. */
interface RBlock {
  html: string;
  text: string;
  list: "" | "ul" | "ol";
  n: number; // number in its list (ol)
}

const decode = (t: string) =>
  t
    .replace(/<br>/g, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A text field's paragraphs and list items, in order, each standalone. */
export function richBlocks(v: string | null | undefined): RBlock[] {
  const html = richHtml(v);
  const out: RBlock[] = [];
  const stack: string[] = [];
  let start = 0;
  let n = 0;
  const re = /<(\/?)(p|ul|ol|li)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const [tag, close, name] = m;
    if (!close) {
      if (!stack.length && name === "p") start = m.index;
      if (stack.length === 1 && name === "li" && (stack[0] === "ul" || stack[0] === "ol")) start = m.index;
      if (!stack.length && (name === "ul" || name === "ol")) n = 0;
      stack.push(name);
    } else {
      stack.pop();
      const end = m.index + tag.length;
      if (!stack.length && name === "p") {
        const h = html.slice(start, end);
        out.push({ html: h, text: decode(h), list: "", n: 0 });
      } else if (stack.length === 1 && name === "li") {
        const h = html.slice(start, end);
        out.push({ html: h, text: decode(h), list: stack[0] as "ul" | "ol", n: ++n });
      }
    }
  }
  if (!out.length && decode(html).trim()) out.push({ html: `<p>${html}</p>`, text: decode(html), list: "", n: 0 });
  // Trailing empty paragraphs don't take room on the page worth keeping.
  while (out.length && !out[out.length - 1].text.trim() && !out[out.length - 1].list) out.pop();
  return out;
}

/** Blocks back into HTML: list items regrouped into their lists. */
export function joinBlocks(bs: RBlock[]): string {
  let out = "";
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (!b.list) {
      out += b.html;
      continue;
    }
    let j = i;
    let items = "";
    while (j < bs.length && bs[j].list === b.list && (j === i || bs[j].n === bs[j - 1].n + 1)) items += bs[j++].html;
    out += b.list === "ol" && b.n > 1 ? `<ol start="${b.n}">${items}</ol>` : `<${b.list}>${items}</${b.list}>`;
    i = j - 1;
  }
  return out;
}

/** One block's height: its lines (an empty paragraph is still a line). */
const blockH = (b: RBlock, px: number, lh: number, w: number) =>
  (b.text.trim() ? textLines(b.text, px, w - (b.list ? 22 : 0)) : 1) * lh;
/** The gap above a block: 0.6em between blocks, 0.2em between list items. */
const blockGap = (a: RBlock, b: RBlock, px: number) => (a.list && a.list === b.list && b.n === a.n + 1 ? 0.2 : 0.6) * px;

/** Cuts a block after the words that fill `lines` lines, keeping bold and
 *  italic open across the cut. Returns null if it can't be cut there. */
function cutBlock(b: RBlock, lines: number, px: number, w: number): [RBlock, RBlock] | null {
  const tag = b.list ? "li" : "p";
  const inner = b.html.replace(new RegExp(`^<${tag}>|</${tag}>$`, "g"), "");
  const width = w - (b.list ? 22 : 0);
  // Words and tags in order; a long unbroken word is cut into line-sized pieces.
  const perLine = Math.max(8, Math.floor(width / (px * 0.5)));
  const toks: string[] = [];
  for (const t of inner.split(/(<[^>]+>|\s+)/).filter(Boolean)) {
    if (t.startsWith("<") || /^\s+$/.test(t) || t.length <= perLine) toks.push(t);
    else for (let i = 0; i < t.length; i += perLine) toks.push(t.slice(i, i + perLine), " ");
  }
  const open: string[] = [];
  let text = "";
  let head = "";
  let k = 0;
  for (; k < toks.length; k++) {
    const t = toks[k];
    if (t.startsWith("<")) {
      if (t === "<br>") {
        if (textLines(text + "\n", px, width) > lines) break;
        text += "\n";
      } else if (t.startsWith("</")) open.pop();
      else open.push(t.slice(1, -1));
      head += t;
      continue;
    }
    if (!/^\s+$/.test(t) && text.trim() && textLines(decode(text + t), px, width) > lines) break;
    head += t;
    text += t;
  }
  const rest = toks.slice(k).join("").trim();
  if (!text.trim() || !rest) return null;
  const close = [...open].reverse().map((t) => `</${t}>`).join("");
  const reopen = open.map((t) => `<${t}>`).join("");
  const A = `<${tag}>${head.trimEnd()}${close}</${tag}>`;
  const B = `<${tag}>${reopen}${rest}</${tag}>`;
  return [
    { ...b, html: A, text: decode(A) },
    { ...b, html: B, text: decode(B) },
  ];
}

/** A block on a flowing page: fixed height, or a text field that splits. */
export type FlowItem =
  | {
      id: string;
      h: number;
      /** Space above it, dropped at the top of a sheet. */
      mt: number;
      /** Never left at the foot of a sheet without what follows (headings). */
      keep?: boolean;
    }
  | { id: string; rich: string; px: number; lh: number; w: number; mt: number };

export interface FlowPart {
  id: string;
  /** First thing on its sheet: no space above it. */
  top: boolean;
  /** A text field's paragraphs on this sheet. */
  html?: string;
}

/** Height of an item's first unbreakable piece (for keeping a heading
 *  with it). */
function firstPieceH(it: FlowItem): number {
  if (!("rich" in it)) return it.mt + it.h;
  const b = richBlocks(it.rich)[0];
  return b ? it.mt + blockH(b, it.px, it.lh, it.w) : 0;
}

/** Lays blocks down sheet by sheet; a text field breaks between paragraphs
 *  (or list items) when the next one won't fit. */
export function flow(items: FlowItem[], room: number): FlowPart[][] {
  const sheets: FlowPart[][] = [[]];
  let left = room;
  const cur = () => sheets[sheets.length - 1];
  const next = () => {
    sheets.push([]);
    left = room;
  };
  items.forEach((it, k) => {
    if ("rich" in it) {
      const queue = richBlocks(it.rich);
      if (!queue.length) return;
      let chunk: RBlock[] = [];
      let top = false;
      const flush = () => {
        if (chunk.length) cur().push({ id: it.id, top, html: joinBlocks(chunk) });
        chunk = [];
      };
      while (queue.length) {
        const b = queue.shift()!;
        const h = blockH(b, it.px, it.lh, it.w);
        const empty = !cur().length && !chunk.length;
        const gap = chunk.length ? blockGap(chunk[chunk.length - 1], b, it.px) : empty ? 0 : it.mt;
        if (gap + h > left) {
          // Split the paragraph at the foot of the sheet, as a word processor
          // would: at least two lines each side (or any cut, if it's taller
          // than a whole sheet).
          const fit = Math.floor((left - gap) / it.lh);
          const lines = Math.round(h / it.lh);
          const tall = h > room;
          const cut = (tall || (fit >= 2 && lines - fit >= 2)) && fit >= 1 ? cutBlock(b, fit, it.px, it.w) : null;
          if (cut) {
            if (!chunk.length) top = empty;
            chunk.push(cut[0]);
            flush();
            next();
            top = true;
            queue.unshift(cut[1]);
            continue;
          }
          if (!empty) {
            flush();
            next();
            top = true;
            queue.unshift(b);
            continue;
          }
        }
        if (!chunk.length) top = empty;
        chunk.push(b);
        left -= gap + h;
      }
      flush();
      return;
    }
    const after = it.keep && items[k + 1] ? firstPieceH(items[k + 1]) : 0;
    const empty = !cur().length;
    if ((empty ? 0 : it.mt) + it.h + after > left && !empty) next();
    const top = !cur().length;
    cur().push({ id: it.id, top });
    left -= (top ? 0 : it.mt) + it.h;
  });
  return sheets.filter((x, i) => x.length || i === 0);
}

/** Acceptance: the insurance line under the signatures. */
export const INSURANCE =
  "Insurance: $20M public liability, $20M products liability, $20M professional liability, workers’ compensation, QBCC licensed, IRATA-certified technicians. Certificates of currency on request.";

/** The blocks of each flowing page, top to bottom, with their heights. */
const FLOW_ITEMS: Record<"project" | "intro" | "maintenance" | "accept", (p: Proposal) => FlowItem[]> = {
  project: (p) => {
    const P = p.d.project;
    const cardW = (CONTENT_W - 24) / 3 - 56;
    const figures = 44 + 17 + 8 + Math.max(...[P.type, P.access, P.program].map((v) => textLines(v, 20, cardW, 700))) * 26;
    const intro = P.hideSpec ? richH(P.noSpecIntro, 20, 32, 700) : richH(P.specIntro, 20, 32, 860);
    let standards = 44 + 16 + (P.hideSpec ? Math.max(intro, 44) : intro);
    if (!P.hideSpec) {
      standards += 48 + TABLE_HEAD + 32 + 60;
      for (const r of P.rows[P.brand] ?? [])
        standards += 37 + Math.max(textLines(r.surface, 20, 284, 600), textLines(r.system, 20, 484), textLines(r.coats, 20, 240)) * 30;
    }
    return [
      { id: "h2", h: H2, mt: 0, keep: true },
      { id: "p1", rich: P.p1, px: 20, lh: 32, w: 860, mt: 20 },
      { id: "p2", rich: P.p2, px: 20, lh: 32, w: 860, mt: 16 },
      { id: "figures", h: figures, mt: 56 },
      { id: "photo", h: PROJECT_PHOTO_MIN, mt: 56 },
      { id: "standards", h: standards, mt: 72 },
    ];
  },
  intro: (p) => {
    const I = p.d.intro;
    return [
      { id: "h2", h: H2, mt: 0, keep: true },
      { id: "address", h: 4 * 33, mt: 56 },
      { id: "dear", h: 33, mt: 56 },
      { id: "open", rich: I.open, px: 20, lh: 33, w: 860, mt: 24 },
      ...I.bullets.map((b, i) => ({
        id: `b${i}`,
        h: 32 + textLines(b.t, 20, 838, 700) * 30 + (richText(b.d).trim() ? 2 + richH(b.d, 17, 25.5, 838) : 0),
        mt: i ? 0 : 32,
      })),
      { id: "close", rich: I.close, px: 20, lh: 33, w: 860, mt: 24 },
      { id: "sign", h: 33 + 108 + 2 * 33, mt: 48 },
    ];
  },
  maintenance: (p) => [
    { id: "h2", h: H2, mt: 0, keep: true },
    { id: "intro", rich: p.d.maintenance.intro, px: 20, lh: 32, w: 900, mt: 20 },
    // Table head, two group bars and eight rows.
    { id: "table", h: TABLE_HEAD + (16 + 68) + (28 + 68) + 8 * 53, mt: 56 },
    { id: "price", h: 260, mt: 72 },
    { id: "contact", h: 208, mt: 56 },
  ],
  accept: (p) => [
    { id: "h2", h: H2, mt: 0, keep: true },
    { id: "intro", rich: p.d.accept.intro, px: 20, lh: 32, w: 860, mt: 20 },
    { id: "valid", h: 32, mt: richText(p.d.accept.intro).trim() ? 12 : 20 },
    { id: "panels", h: 750, mt: 56 },
    { id: "insurance", h: textLines(INSURANCE, 20, 1000) * 32, mt: 40 },
  ],
};

// ── Pages ────────────────────────────────────────────────────────────────────

/** Pages that open with a title and intro, then flowing content. */
const HEADED: Partial<Record<PageId, (p: Proposal) => string>> = {
  scope: (p) => p.d.scope.intro,
  findings: (p) => p.d.findings.intro,
  flagged: (p) => p.d.flagged.intro,
  prestart: (p) => p.d.prestart.intro,
  runs: (p) => p.d.runs.intro,
  pricing: (p) => p.d.pricing.intro,
};

/** A page's sheets. An intro too long to share a sheet with the page's
 *  content gets sheets of its own first, and its last part opens the
 *  content's first sheet. */
export function layoutPage(p: Proposal, id: PageId): Sheet[] {
  const introOf = HEADED[id];
  const intro = introOf?.(p) ?? "";
  if (!introOf || ledeH(intro) <= (BOTTOM - TOP) * 0.45) return layoutBody(p, id);
  const lead = flow(
    [
      { id: "h2", h: H2, mt: 0, keep: true },
      { id: "intro", rich: intro, px: 20, lh: 32, w: 900, mt: 20 },
    ],
    cap(SEC_LABEL),
  );
  // The last part of the intro goes with the content, if it's short.
  const last = lead[lead.length - 1];
  const lastIntro = last.find((x) => x.id === "intro");
  let tail = "";
  if (lead.length > 1 && last.length === 1 && lastIntro?.html && richH(lastIntro.html, 20, 32, 900) <= (BOTTOM - TOP) * 0.3) {
    tail = lastIntro.html;
    lead.pop();
  }
  const d = { ...p.d, [id]: { ...(p.d as unknown as Record<string, object>)[id], intro: tail } } as unknown as Proposal["d"];
  const body = layoutBody({ ...p, d }, id);
  const n = lead.length;
  return [
    ...lead.map((parts, k) => ({ key: k ? `${id}:${k}` : id, id, part: k, data: { kind: "flow" as const, parts, last: false } })),
    ...body.map((sh, k) => ({ ...sh, key: `${id}:${n + k}`, part: n + k, lead: n, ...(k === 0 ? { tail } : {}) })),
  ];
}

// ── Report-style findings, grouped by code ───────────────────────────────────

export interface FindingGroup {
  code: string | null;
  zone?: string;
  items: { f: Finding; i: number; n: string }[];
  refs: { code: string; nums: string[] }[];
}

/** Groups findings by their most severe code (severity order), then a last
 *  group of photos with no code. A photo with several codes shows once,
 *  under its most severe; each of its other codes' groups references it by
 *  number. Numbers follow the order photos appear in the report. */
export function groupFindings(p: Proposal): FindingGroup[] {
  if (bySection(p)) return groupBySection(p);
  const items = p.d.findings.items.map((f, i) => ({ f, i, codes: codesOf(f) }));
  const all = [...new Set(items.flatMap((x) => x.codes))].sort((a, b) => codeRank(a) - codeRank(b));
  const groups: FindingGroup[] = all.map((code) => ({ code, items: [], refs: [] }));
  const other: FindingGroup = { code: null, items: [], refs: [] };
  let n = 0;
  const num = new Map<number, string>();
  for (const g of groups)
    for (const x of items)
      if (x.codes[0] === g.code) {
        const k = String(++n).padStart(2, "0");
        num.set(x.i, k);
        g.items.push({ f: x.f, i: x.i, n: k });
      }
  for (const x of items)
    if (!x.codes.length) {
      const k = String(++n).padStart(2, "0");
      other.items.push({ f: x.f, i: x.i, n: k });
    }
  // References: photos under another code that also carry this one.
  for (const g of groups) {
    const by = new Map<string, string[]>();
    for (const x of items)
      if (x.codes[0] !== g.code && x.codes.includes(g.code!)) {
        const list = by.get(x.codes[0]) ?? [];
        list.push(num.get(x.i)!);
        by.set(x.codes[0], list);
      }
    g.refs = [...by].map(([code, nums]) => ({ code, nums }));
  }
  return other.items.length ? [...groups, other] : groups;
}

/** Report style groups by section as soon as any photo is tagged with one. */
export const bySection = (p: Proposal) => p.d.findings.items.some((f) => zoneOf(f.where));

const zoneKey = (z: string) => (z[0] === "S" ? 0 : 1e6) + parseInt(z.slice(1), 10);

/** By section: one group per zone (S1, S2… then D1, D2…), worst issues
 *  first within each; then photos with no zone. After the sections, one
 *  group per code with no photos of its own — just its "How we fix it" and
 *  the numbers of the photos that show it. */
function groupBySection(p: Proposal): FindingGroup[] {
  const items = p.d.findings.items.map((f, i) => ({ f, i, codes: codesOf(f), zone: zoneOf(f.where) }));
  const rank = (x: { codes: string[] }) => (x.codes[0] ? codeRank(x.codes[0]) : 1e6);
  const zones = [...new Set(items.map((x) => x.zone).filter(Boolean))].sort((a, b) => zoneKey(a) - zoneKey(b));
  let n = 0;
  const num = new Map<number, string>();
  const take = (list: typeof items) =>
    list
      .slice()
      .sort((a, b) => rank(a) - rank(b) || a.i - b.i)
      .map((x) => {
        const k = String(++n).padStart(2, "0");
        num.set(x.i, k);
        return { f: x.f, i: x.i, n: k };
      });
  const groups: FindingGroup[] = zones.map((zone) => ({ code: null, zone, items: take(items.filter((x) => x.zone === zone)), refs: [] }));
  const rest = items.filter((x) => !x.zone);
  if (rest.length) groups.push({ code: null, items: take(rest), refs: [] });
  const codes = [...new Set(items.flatMap((x) => x.codes))].sort((a, b) => codeRank(a) - codeRank(b));
  for (const code of codes) {
    const nums = items
      .filter((x) => x.codes.includes(code))
      .map((x) => num.get(x.i)!)
      .sort();
    groups.push({ code, items: [], refs: [{ code, nums }] });
  }
  return groups;
}

/** "Also see photo 03 under Safety hazard, and photos 05 and 07 under Spalling." */
export function refsText(refs: { code: string; nums: string[] }[]): string {
  const and = (a: string[]) => (a.length < 2 ? a[0] : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);
  const parts = refs.map((r) => `${r.nums.length > 1 ? "photos" : "photo"} ${and(r.nums)} under ${CODES[r.code]?.name ?? r.code}`);
  return parts.length ? `Also see ${parts.length > 1 ? parts.slice(0, -1).join(", ") + ", and " + parts[parts.length - 1] : parts[0]}.` : "";
}

/** "How we fix it": two columns, read down then across (1, 2 | 3, 4). */
const STEP_COL = (CONTENT_W - 40) / 2 - 26;
/** Heights of a group's head: the bar (+ gap above when not first on the
 *  sheet), the two-column steps, the references line, and the gap above
 *  the photos. */
const barH = (top: boolean) => (top ? 0 : 56) + 68;
function stepsH(steps: string[]): number {
  if (!steps.length) return 0;
  let h = 22 + 10; // label, gap
  const rows = Math.ceil(steps.length / 2);
  for (let k = 0; k < rows; k++)
    h += Math.max(...[steps[k], steps[k + rows]].filter(Boolean).map((s) => textLines(plain(s), 17, STEP_COL))) * 25.5 + 4;
  return h;
}
const refsH = (refs: { code: string; nums: string[] }[]) => (refs.length ? 12 + textLines(refsText(refs), 17, CONTENT_W) * 25.5 : 0);

/** Report style's site map: the chosen map, with a pin per zone found in the photos' locations. Dragged pins keep
 *  their place; new zones start spread along the image. */
export const SITE_MAP_H = CONTENT_W / 2; // 2:1
export function siteMap(p: Proposal): { src: string; pins: { zone: string; x: number; y: number }[] } | null {
  if (p.d.findings.showMap === false) return null;
  const src = p.d.findings.map;
  const zones = [...new Set(p.d.findings.items.map((f) => zoneOf(f.where)).filter(Boolean))].sort(
    (a, b) => (a[0] === b[0] ? parseInt(a.slice(1)) - parseInt(b.slice(1)) : a[0] < b[0] ? -1 : 1),
  );
  if (!src || !zones.length) return null;
  const ds = zones.filter((z) => z[0] === "D");
  const ss = zones.filter((z) => z[0] === "S");
  const def = (z: string): [number, number] => {
    const arr = z[0] === "D" ? ds : ss;
    const i = arr.indexOf(z);
    return z[0] === "D" ? [12 + (76 * (i + 0.5)) / arr.length, 72] : [20 + (60 * (i + 0.5)) / arr.length, 40];
  };
  return {
    src,
    pins: zones.map((zone) => {
      const [x, y] = p.d.findings.pins?.[zone] ?? def(zone);
      return { zone, x, y };
    }),
  };
}

function groupedSheets(p: Proposal): SheetData[] {
  const groups = groupFindings(p);
  const sheets: GroupBlock[][] = [[]];
  const first = cap(firstHead(p.d.findings.intro));
  const rest = cap(SEC_LABEL);
  let room = first;
  const map = siteMap(p);
  if (map) {
    sheets[0].push({ t: "map", ...map });
    room -= SITE_MAP_H; // the first group's bar brings its own 56 gap
  }
  const newSheet = () => {
    sheets.push([]);
    room = rest;
  };
  const cur = () => sheets[sheets.length - 1];

  // No coded photos at all: an "Other site photos" bar would label the whole
  // page as leftovers, so the photos simply follow the intro, bar-less.
  const bars = groups.some((g) => g.code || g.zone);
  const zoned = bySection(p);

  for (const g of groups) {
    const rows: { f: Finding; i: number; textH: number; n: string }[][] = [];
    for (let k = 0; k < g.items.length; k += 2) {
      const pair = g.items.slice(k, k + 2);
      const textH = Math.max(...pair.map((x) => findingTextH(x.f, true, zoned)));
      rows.push(pair.map((x) => ({ ...x, textH })));
    }
    const rowH = (r: { textH: number }[]) => REPORT_PHOTO_H + (r[0].textH ? 20 + r[0].textH : 0);
    const steps = g.code ? methodSteps(p, g.code) : [];
    if (!rows.length && !steps.length) continue; // a code with nothing to say
    const head = (cont: boolean): GroupBlock => ({ t: "head", code: g.code, zone: g.zone, count: g.items.length, cont, refs: g.refs });
    // A group with photos: bar, photos, then the steps (+ "Also see…").
    // A group whose only photos sit under another code: bar ("see photo 03")
    // and steps together.
    const stepsBlock: GroupBlock | null = steps.length ? { t: "steps", code: g.code!, steps, refs: rows.length ? g.refs : [] } : null;
    const stepsHt = stepsBlock ? 28 + stepsH(steps) + (rows.length ? refsH(g.refs) : 0) : 0;
    const top = () => !cur().length;

    if (!bars) {
      rows.forEach((r) => {
        const h = (top() ? 0 : FINDING_GAP) + rowH(r);
        if (h > room && !top()) {
          newSheet();
          room -= rowH(r);
        } else room -= h;
        cur().push({ t: "row", items: r, zoned });
      });
      continue;
    }

    // The bar goes with its first row (or its steps), never alone at the foot;
    // the steps go with the last row, never alone at the top of a sheet.
    const firstH = rows[0] ? 24 + rowH(rows[0]) + (rows.length === 1 ? stepsHt : 0) : stepsHt;
    if (barH(top()) + firstH > room && cur().length) newSheet();
    room -= barH(top());
    cur().push(head(false));
    rows.forEach((r, k) => {
      const h = (k ? FINDING_GAP : 24) + rowH(r);
      const last = k === rows.length - 1;
      if (k && h + (last ? stepsHt : 0) > room) {
        newSheet();
        cur().push(head(true));
        room -= barH(true) + 24 + rowH(r);
      } else room -= h;
      cur().push({ t: "row", items: r, zoned });
    });
    if (stepsBlock) {
      if (rows.length && stepsHt > room) {
        newSheet();
        cur().push(head(true));
        room -= barH(true);
      }
      room -= stepsHt;
      cur().push(stepsBlock);
    }
  }
  return sheets.map((blocks) => ({ kind: "findingsGrouped" as const, blocks }));
}
