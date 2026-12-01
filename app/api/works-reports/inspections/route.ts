// app/api/works-reports/inspections/route.ts
//
// Inspection reports a Works report can be made from: those on a site
// (?siteId=) and/or with a number (?ref=, matching the job, the quote "Q…"
// and the roof / type variants "…-roof"). Newest first. Only what the
// picker shows; the chosen draft is then read from /api/inspection-reports.

import { neon } from "@neondatabase/serverless";
import { NextRequest, NextResponse } from "next/server";

export async function GET(req: NextRequest) {
  const url = process.env.DATABASE_URL;
  if (!url) return NextResponse.json({ error: "DATABASE_URL is not set" }, { status: 500 });
  const siteId = req.nextUrl.searchParams.get("siteId")?.trim() ?? "";
  const ref = (req.nextUrl.searchParams.get("ref") ?? "").trim().replace(/^#/, "").replace(/^q/i, "");
  if (!siteId && !/^\d{1,9}$/.test(ref)) return NextResponse.json({ inspections: [] });

  const rows = (await neon(url).query(
    `SELECT job_id, updated_at,
            data->>'jobId' AS ref, data->>'source' AS source, data->>'kind' AS kind,
            data->'job'->>'site' AS site, data->'job'->>'date' AS date,
            jsonb_array_length(data->'photos') AS photos
       FROM inspection_reports
      WHERE ($1 <> '' AND data->'job'->>'siteId' = $1)
         OR ($2 <> '' AND (job_id = $2 OR job_id = 'Q' || $2 OR job_id LIKE $2 || '-%' OR job_id LIKE 'Q' || $2 || '-%'))
      ORDER BY updated_at DESC
      LIMIT 20`,
    [siteId, /^\d{1,9}$/.test(ref) ? ref : ""],
  )) as { job_id: string; updated_at: string; ref: string; source: string | null; kind: string | null; site: string; date: string; photos: number }[];

  return NextResponse.json({
    inspections: rows.map((r) => ({
      key: r.job_id,
      ref: r.ref,
      source: r.source === "quote" ? "quote" : undefined,
      kind: r.kind ?? "building",
      site: r.site,
      date: r.date,
      photos: r.photos,
    })),
  });
}
