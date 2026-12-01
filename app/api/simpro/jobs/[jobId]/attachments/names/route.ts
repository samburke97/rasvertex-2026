// app/api/simpro/jobs/[jobId]/attachments/names/route.ts
//
// A job's image attachments, names only — no image data. The Works report
// reads the labels to match photos to its items, then downloads just those
// through the attachments stream (the others go in its skip list).

import { NextRequest, NextResponse } from "next/server";
import { getSimproConfig, simproFetch } from "@/lib/server/simpro";

const IMAGE = /\.(jpg|jpeg|png|gif|webp|bmp|tiff|heic|heif)$/i;
const PAGE = 250;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const jobId = parseInt((await params).jobId, 10);
  if (!(jobId > 0)) return NextResponse.json({ error: "Invalid job ID" }, { status: 400 });
  try {
    const { baseUrl } = getSimproConfig();
    const all: { ID: string | number; Filename: string }[] = [];
    for (let page = 1; ; page++) {
      const rows = await simproFetch<{ ID: string | number; Filename: string }[]>(
        `${baseUrl}/api/v1.0/companies/0/jobs/${jobId}/attachments/files/?pageSize=${PAGE}&page=${page}&columns=ID,Filename`,
      );
      all.push(...rows);
      if (rows.length < PAGE) break;
    }
    return NextResponse.json({
      photos: all.filter((a) => IMAGE.test(a.Filename)).map((a) => ({ id: `simpro_${a.ID}`, simproId: String(a.ID), name: a.Filename })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error(`[SimPRO job ${jobId} attachment names]`, message);
    return NextResponse.json({ error: "Couldn't list the job's photos" }, { status: 502 });
  }
}
