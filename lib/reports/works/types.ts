// lib/reports/works/types.ts
//
// Works report: an internal work list for the technicians. The items of the
// chosen issue codes (e.g. every RS Rust spot, or all of them) from a
// building or roof inspection, grouped by code, each with its photo and
// where it is.
//
// The draft is keyed by the SimPRO job the work is done under. It keeps a
// snapshot of the inspection's cards for the chosen codes (photo, number,
// chips, location, title), so later edits to the inspection don't move
// things under the technicians; "Refresh from inspection" re-reads them.

import type { Chip, InspectionModel, PhotoView } from "@/lib/reports/inspection/generate";
import type { InspectionReportData } from "@/lib/reports/inspection/types";
import { libraryOf, todayLong } from "@/lib/reports/inspection/types";
import type { PhotoPos } from "@/lib/reports/photos";

/** An inspection photo the report covers: its card, as the inspection prints it. */
export interface WorksBefore {
  id: string;
  url: string;
  num: string;
  title: string;
  where: string;
  note: string;
  chips: Chip[];
  codes: string[];
  zone: string;
  level: string;
  unit: string | null;
  pos?: PhotoPos;
}

export interface WorksCode {
  code: string;
  name: string;
  fg: string;
  bg: string;
}

export interface WorksJob {
  site: string;
  address: string;
  forName: string;
  by: string;
  date: string;
  /** The cover headline under the site, e.g. "Rust spot repairs". */
  title: string;
  /** SimPRO Site ID, for saving the PDF — not rendered. */
  siteId: string;
}

export interface WorksReportData {
  version: 1;
  /** The SimPRO job the work is done under. */
  jobId: string;
  job: WorksJob;
  /** The inspection it comes from: its draft key (inspection_reports.job_id),
   *  its number and what it was. */
  inspection: { key: string; ref: string; source?: "quote"; label: string; date: string };
  codes: WorksCode[];
  before: WorksBefore[];
}

export function isWorksData(x: unknown): x is WorksReportData {
  const d = x as WorksReportData | null;
  return !!d && d.version === 1 && typeof d.jobId === "string" && !!d.job && Array.isArray(d.before) && Array.isArray(d.codes);
}

/** In location order, so a technician can work along the site ("Drop 2" before
 *  "Drop 10", untagged last), then by photo number. */
const byPlace = (a: WorksBefore, b: WorksBefore) =>
  (!a.where ? 1 : 0) - (!b.where ? 1 : 0) ||
  a.where.localeCompare(b.where, "en", { numeric: true, sensitivity: "base" }) ||
  Number(a.num) - Number(b.num);

/** Each chosen code with its items, by location (an item with two chosen
 *  codes is under both). */
export function groupsOf(d: WorksReportData): { code: WorksCode; items: WorksBefore[] }[] {
  return d.codes
    .map((code) => ({ code, items: d.before.filter((b) => b.codes.includes(code.code)).sort(byPlace) }))
    .filter((g) => g.items.length);
}

/** Where a code's items are: their locations, in order, without repeats. */
export const placesOf = (items: WorksBefore[]) => [...new Set(items.map((b) => b.where).filter(Boolean))];

/** "Flashing" → "flashing", but "UV degradation" stays. */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/** "Rust spot repairs", "Rust spot and crack repairs"; several: "Work list". */
export function defaultTitle(codes: WorksCode[]): string {
  if (!codes.length || codes.length > 3) return "Work list";
  const names = codes.map((c, i) => (i ? lowerFirst(c.name) : c.name));
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} repairs`;
}

/** The codes an inspection found (not Overview / Other), with how many photos each. */
export function codesFound(insp: InspectionReportData, model: InspectionModel): (WorksCode & { count: number })[] {
  const lib = libraryOf(insp);
  return lib.codes
    .filter((c) => !c.system)
    .map((c) => {
      const b = lib.bands[c.band];
      return { code: c.code, name: c.name, fg: b.fg, bg: b.bg, count: model.parsed.filter((p) => p.codes.includes(c.code)).length };
    })
    .filter((c) => c.count > 0);
}

/** The inspection's cards for these codes, in the inspection's photo order. */
export function beforeCards(insp: InspectionReportData, model: InspectionModel, codes: string[]): WorksBefore[] {
  const url = new Map(insp.photos.map((p) => [p.id, p.url]));
  const lib = libraryOf(insp);
  const defects = (cs: string[]) =>
    cs
      .filter((c) => lib.codeMap[c] && !lib.codeMap[c].system)
      .sort((x, y) => Number(codes.includes(y)) - Number(codes.includes(x)))
      .map((c, i) => (i ? lowerFirst(lib.codeMap[c].name) : lib.codeMap[c].name))
      .join(", ");
  return model.parsed
    .filter((p) => p.codes.some((c) => codes.includes(c)))
    .map((p) => ({ p, v: model.cards[p.id] as PhotoView }))
    .filter(({ v }) => !!v)
    .sort((a, b) => Number(a.v.num) - Number(b.v.num))
    .map(({ p, v }) => ({
      id: p.id,
      url: url.get(p.id) ?? "",
      num: v.num,
      // A title emptied in the inspection still needs a name here: its defects.
      title: v.gname || defects(p.codes),
      where: v.where,
      note: v.note,
      // The chosen code(s) first.
      chips: [...v.chips].sort((x, y) => Number(codes.includes(y.code)) - Number(codes.includes(x.code))),
      codes: p.codes,
      zone: p.zone,
      level: p.level,
      unit: p.unit,
      pos: p.pos,
    }));
}

export function createWorksReport(args: {
  jobId: string;
  site: string;
  address: string;
  forName: string;
  siteId: string;
  by: string;
  inspection: WorksReportData["inspection"];
  codes: WorksCode[];
  before: WorksBefore[];
}): WorksReportData {
  return {
    version: 1,
    jobId: args.jobId,
    job: {
      site: args.site,
      address: args.address,
      forName: args.forName,
      by: args.by,
      date: todayLong(),
      title: defaultTitle(args.codes),
      siteId: args.siteId,
    },
    inspection: args.inspection,
    codes: args.codes,
    before: args.before,
  };
}

/** After photos uploaded by drafts from before the work list (statuses and
 *  After photos were dropped), deleted with the draft. */
export const worksBlobUrls = (d: Partial<WorksReportData>) =>
  Object.values((d as { items?: Record<string, { after?: { url?: string } }> }).items ?? {}).map((i) => i.after?.url);
