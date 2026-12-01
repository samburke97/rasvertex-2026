// lib/reports/works/match.ts
//
// Matches the work job's SimPRO photos to Works report items by their
// labels, read the same way as the inspection's ("D10 L2 RS", "U5 RS - done").
// A photo matches an item when it shares one of the report's codes and
// doesn't contradict the item's location: same drop/section, level and unit
// wherever the photo names one. Among several matching items it goes to the
// first (in report order) that has no After photo yet, so three "D10 L2 RS"
// photos fill the three rust spots at D10 L2 in turn.
// A photo naming no location only matches when just one item could be it.

import type { Library } from "@/lib/reports/inspection/codes";
import { parseLabel } from "@/lib/reports/inspection/types";
import type { WorksReportData } from "./types";

export interface JobPhotoName {
  id: string;
  name: string;
}

/** The label in a file name, as photoLabel() reads it. */
const labelOf = (name: string) =>
  name
    .replace(/\.[^/.]+$/, "")
    .replace(/_/g, " ")
    .replace(/\s*\(\d+\)$/, "")
    .trim();

/** Photo id → item id, for items still without an After photo. */
export function matchJobPhotos(d: WorksReportData, photos: JobPhotoName[], lib: Library): Map<string, string> {
  const wanted = new Set(d.codes.map((c) => c.code));
  const used = new Set(
    Object.values(d.items)
      .map((i) => i.after?.id)
      .filter(Boolean) as string[],
  );
  const taken = new Set(d.before.filter((b) => d.items[b.id]?.after).map((b) => b.id));
  const out = new Map<string, string>();

  for (const ph of photos) {
    if (used.has(ph.id)) continue;
    const r = parseLabel(labelOf(ph.name), lib);
    if (r.kind !== "photo" || !r.codes.some((c) => wanted.has(c))) continue;
    // parseLabel fills a default level (roofs: LR) — only a level actually
    // typed counts against the item's.
    const typedLevel = r.head.split(/\s+/).includes(r.level) ? r.level : "";
    const fits = d.before.filter(
      (b) =>
        !taken.has(b.id) &&
        b.codes.some((c) => r.codes.includes(c) && wanted.has(c)) &&
        (!r.zone || r.zone === b.zone) &&
        (!typedLevel || typedLevel === b.level) &&
        (!r.unit || r.unit === b.unit),
    );
    // A photo naming no location ("RS done") only matches when one item is left it could be.
    const located = !!(r.zone || typedLevel || r.unit);
    const item = located ? fits[0] : fits.length === 1 ? fits[0] : undefined;
    if (!item) continue;
    taken.add(item.id);
    out.set(ph.id, item.id);
  }
  return out;
}
