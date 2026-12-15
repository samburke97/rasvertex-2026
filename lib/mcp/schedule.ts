// lib/mcp/schedule.ts
// ─────────────────────────────────────────────────────────────────────────────
// The Claude connector's schedule tools: who is booked where, and changes to
// staff bookings on jobs in live SimPRO.
//
//   simpro_schedule_view      — bookings for a date range, by person or job,
//                               with job, site and cost centre names
//   simpro_job_cost_centres   — a job's cost centres, to ask "which one?"
//   simpro_schedule_book      — book someone on a job cost centre
//   simpro_schedule_move      — move a booking to another job cost centre
//                               (and, if asked, another day or times)
//   simpro_schedule_remove    — take a booking off
//
// A booking lives under its cost centre
// (/jobs/{job}/sections/{section}/costCenters/{cc}/schedules/{id}), so a
// move books the new cost centre first and then deletes the old booking.
// The changes work in two steps like the other write tools (actions.ts):
// a preview with a code, then the change only on a second call with it.
// Locked bookings (on a timesheet) are left alone. Every change, and every
// failed one, is written to mcp_actions.
// ─────────────────────────────────────────────────────────────────────────────

import { codeFor, employee, explain, id, log, previewText, str } from "./actions";
import { simproCreate, simproDelete, simproRead, toText } from "./simpro";
import type { Tool } from "./tools";

type Args = Record<string, unknown>;

interface Block {
  Hrs?: number;
  StartTime?: string;
  EndTime?: string;
  ScheduleRate?: { ID: number; Name?: string };
}

interface ScheduleRow {
  ID: number;
  Type: "job" | "quote" | "activity";
  Reference: string;
  TotalHours?: number;
  Staff?: { ID: number; Name: string };
  Date: string;
  Blocks?: Block[];
  Project?: { ProjectID: number; SectionID: number; CostCenterID: number };
}

interface CostCentre {
  section_id: number;
  cost_centre_id: number;
  name: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** Today on the Sunshine Coast. */
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Brisbane" });

const addDays = (d: string, n: number) => {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

const weekday = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const hhmm = (v: unknown) => {
  const s = str(v);
  if (!TIME.test(s)) return "";
  const [h, m] = s.split(":");
  return `${h.padStart(2, "0")}:${m}`;
};

const rows = <T>(page: { data: unknown }) => (Array.isArray(page.data) ? (page.data as T[]) : []);

/** The pay rate SimPRO needs on every booking ("Base Hourly - Field Staff"
 *  on almost all of them). */
const DEFAULT_RATE = 50;

/** The rate to book at: the one named, else the default. */
async function rateFor(named: string): Promise<{ ID: number; Name: string }> {
  const all = rows<{ ID: number; Name: string }>(await simproRead("/setup/labor/scheduleRates/", { pageSize: 250 }));
  if (!named) return all.find((r) => r.ID === DEFAULT_RATE) ?? { ID: DEFAULT_RATE, Name: "Base Hourly - Field Staff" };
  const hit = all.filter((r) => r.Name.toLowerCase().includes(named.toLowerCase()));
  if (hit.length === 1) return hit[0];
  throw new Error(
    `${hit.length ? `"${named}" matches several rates` : `No rate called "${named}"`}. Rates: ${all.map((r) => r.Name).join(", ")}. Ask which.`,
  );
}

/** A staff member by name (asks which when several match). */
async function staffMember(name: string): Promise<{ ID: number; Name: string }> {
  const who = await employee(name);
  if (!who) throw new Error("Say who: give staff (a name).");
  return who;
}

/** A job's cost centres, across its sections. */
async function costCentres(jobId: number): Promise<CostCentre[]> {
  const sections = rows<{ ID: number }>(await simproRead(`/jobs/${jobId}/sections/`, { columns: "ID", pageSize: 250 }));
  const out: CostCentre[] = [];
  for (const s of sections) {
    const ccs = rows<{ ID: number; Name?: string; CostCenter?: { Name?: string } }>(
      await simproRead(`/jobs/${jobId}/sections/${s.ID}/costCenters/`, { columns: "ID,Name,CostCenter", pageSize: 250 }),
    );
    for (const c of ccs) out.push({ section_id: s.ID, cost_centre_id: c.ID, name: str(c.Name) || str(c.CostCenter?.Name) || `Cost centre ${c.ID}` });
  }
  return out;
}

export async function jobHead(jobId: number) {
  const j = (await simproRead(`/jobs/${jobId}`, { columns: "ID,Name,Stage,Site,Customer" }).catch(() => null))?.data as
    | { ID: number; Name?: string; Stage?: string; Site?: { Name?: string }; Customer?: { CompanyName?: string } }
    | undefined;
  if (!j?.ID) throw new Error(`No job ${jobId}. Search for the job first.`);
  return { job: j.ID, name: str(j.Name), stage: str(j.Stage), site: str(j.Site?.Name), customer: str(j.Customer?.CompanyName) };
}

/** A job cost centre (for a booking or a PO): the one given, else the job's only one. */
export async function pickCentre(jobId: number, ccId: number): Promise<CostCentre> {
  const all = await costCentres(jobId);
  if (!all.length) throw new Error(`Job ${jobId} has no cost centres.`);
  if (ccId) {
    const hit = all.find((c) => c.cost_centre_id === ccId);
    if (!hit) throw new Error(`Cost centre ${ccId} isn't on job ${jobId}. Its cost centres: ${all.map((c) => `${c.name} (${c.cost_centre_id})`).join(", ")}.`);
    return hit;
  }
  if (all.length === 1) return all[0];
  throw new Error(
    `Job ${jobId} has ${all.length} cost centres: ${all.map((c) => `${c.name} (cost_centre_id ${c.cost_centre_id})`).join(", ")}. ` +
      "Ask the person which one, then call again with cost_centre_id.",
  );
}

/** Bookings between two dates, optionally for one person or job. */
async function bookings(from: string, to: string, staffId?: number, jobId?: number): Promise<ScheduleRow[]> {
  const out: ScheduleRow[] = [];
  for (let page = 1; page <= 20; page++) {
    const res = await simproRead("/schedules/", {
      Date: from === to ? from : `between(${from},${to})`,
      ...(staffId ? { "Staff.ID": staffId } : {}),
      pageSize: 250,
      page,
    });
    const got = rows<ScheduleRow>(res);
    out.push(...got);
    if (got.length < 250) break;
  }
  return out
    .filter((r) => !jobId || (r.Type === "job" && r.Project?.ProjectID === jobId))
    .sort((a, b) => a.Date.localeCompare(b.Date) || (a.Staff?.Name ?? "").localeCompare(b.Staff?.Name ?? "") || start(a).localeCompare(start(b)));
}

const start = (r: ScheduleRow) => r.Blocks?.[0]?.StartTime ?? "";
const end = (r: ScheduleRow) => r.Blocks?.[r.Blocks.length - 1]?.EndTime ?? "";

/** One booking by its ID. */
async function booking(scheduleId: number): Promise<ScheduleRow> {
  const r = rows<ScheduleRow>(await simproRead("/schedules/", { ID: scheduleId }))[0];
  if (!r) throw new Error(`No booking ${scheduleId}. Use simpro_schedule_view to find it.`);
  return r;
}

/** Where a job or quote booking lives. */
const bookingPath = (r: ScheduleRow) => {
  if (!r.Project || (r.Type !== "job" && r.Type !== "quote")) {
    throw new Error(`Booking ${r.ID} is ${r.Type === "activity" ? "an activity (leave, yardwork…)" : "not on a job"}: change it in SimPRO.`);
  }
  const p = r.Project;
  return `/${r.Type}s/${p.ProjectID}/sections/${p.SectionID}/costCenters/${p.CostCenterID}/schedules/${r.ID}`;
};

async function isLocked(r: ScheduleRow): Promise<boolean> {
  const d = (await simproRead(bookingPath(r)).catch(() => null))?.data as { IsLocked?: boolean } | undefined;
  return !!d?.IsLocked;
}

/** Names for the jobs, quotes, cost centres and activities in a list of bookings. */
async function describe(list: ScheduleRow[]) {
  const projects = new Map<string, Promise<{ name: string; site: string }>>();
  const centres = new Map<string, Promise<string>>();
  let activities: Promise<Map<number, string>> | null = null;
  const project = (type: string, pid: number) => {
    const k = `${type}:${pid}`;
    if (!projects.has(k))
      projects.set(
        k,
        simproRead(`/${type}s/${pid}`, { columns: "ID,Name,Site" })
          .then((r) => {
            const d = r.data as { Name?: string; Site?: { Name?: string } };
            return { name: str(d.Name), site: str(d.Site?.Name) };
          })
          .catch(() => ({ name: "", site: "" })),
      );
    return projects.get(k)!;
  };
  const centre = (type: string, p: NonNullable<ScheduleRow["Project"]>) => {
    const k = `${type}:${p.ProjectID}:${p.CostCenterID}`;
    if (!centres.has(k))
      centres.set(
        k,
        simproRead(`/${type}s/${p.ProjectID}/sections/${p.SectionID}/costCenters/${p.CostCenterID}`, { columns: "ID,Name,CostCenter" })
          .then((r) => {
            const d = r.data as { Name?: string; CostCenter?: { Name?: string } };
            return str(d.Name) || str(d.CostCenter?.Name);
          })
          .catch(() => ""),
      );
    return centres.get(k)!;
  };
  const activity = async (ref: string) => {
    activities ??= simproRead("/setup/activities/", { columns: "ID,Name", pageSize: 250 })
      .then((r) => new Map(rows<{ ID: number; Name: string }>(r).map((a) => [a.ID, a.Name])))
      .catch(() => new Map());
    return (await activities).get(Number(ref)) ?? "Activity";
  };

  // A few at a time: SimPRO rate-limits bursts.
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < list.length; i += 4) {
    out.push(
      ...(await Promise.all(
        list.slice(i, i + 4).map(async (r) => {
          const base = {
            booking_id: r.ID,
            date: r.Date,
            day: weekday(r.Date),
            staff: r.Staff?.Name,
            start: start(r),
            end: end(r),
            hours: r.TotalHours,
          };
          if (r.Type === "activity") return { ...base, type: "activity", activity: await activity(r.Reference) };
          if (!r.Project) return { ...base, type: r.Type, reference: r.Reference };
          const [pr, cc] = await Promise.all([project(r.Type, r.Project.ProjectID), centre(r.Type, r.Project)]);
          return {
            ...base,
            type: r.Type,
            [r.Type === "job" ? "job" : "quote"]: r.Project.ProjectID,
            name: pr.name,
            site: pr.site,
            cost_centre: cc,
            cost_centre_id: r.Project.CostCenterID,
          };
        }),
      )),
    );
  }
  return out;
}

/** The person's other bookings that day, as a warning. */
async function clashes(staffId: number, date: string, except?: number): Promise<string[]> {
  const others = (await bookings(date, date, staffId)).filter((r) => r.ID !== except);
  if (!others.length) return [];
  const d = await describe(others);
  return [
    "Already booked that day: " +
      d
        .map((x) => `${x.start}–${x.end} ${x.job ? `job ${x.job} ${x.name} (${x.site}, ${x.cost_centre})` : x.quote ? `quote ${x.quote}` : x.activity ?? ""}`)
        .join("; ") +
      ". Ask whether that booking should stay, move or come off.",
  ];
}

/** SimPRO said no (nothing changed), or didn't answer (it may have). */
const failed = (what: string, err: unknown) => {
  const m = explain(err);
  if (/HTTP 4\d\d/.test(m)) return new Error(`SimPRO turned the ${what} down, so nothing changed. Its answer: ${m}. Tell the person in plain words what it needs.`);
  return new Error(m);
};

const WHO = { type: "string", description: "Staff member's name as the person said it, e.g. Adam Taylor" };
const DAY = { type: "string", description: "YYYY-MM-DD. Work out dates like 'tomorrow' or 'Thursday' from today (Australia/Brisbane)." };
const CONFIRM = { type: "string", description: "Only on the second call, from the preview" };

export const SCHEDULE_TOOLS: Tool[] = [
  {
    name: "simpro_schedule_view",
    description:
      "Who is booked where in RAS-VERTEX's SimPRO schedule: each booking's staff, day, times, job or quote (name and " +
      "site), cost centre and booking_id. Filter by staff name and/or job. Use it to find the booking to move or " +
      "remove, and to check who's free.",
    inputSchema: {
      type: "object",
      properties: {
        date_from: { ...DAY, description: "First day, YYYY-MM-DD. Default today." },
        date_to: { ...DAY, description: "Last day, YYYY-MM-DD, up to 31 days after date_from. Default date_from." },
        staff: { ...WHO, description: "Only this person's bookings (name)" },
        job_id: { type: "number", description: "Only bookings on this job" },
      },
    },
    run: async (a: Args) => {
      const from = DATE.test(str(a.date_from)) ? str(a.date_from) : today();
      let to = DATE.test(str(a.date_to)) ? str(a.date_to) : from;
      if (to < from) throw new Error("date_to is before date_from");
      if (to > addDays(from, 31)) to = addDays(from, 31);
      const who = str(a.staff) ? await staffMember(str(a.staff)) : null;
      const list = await bookings(from, to, who?.ID, id(a.job_id) || undefined);
      if (list.length > 300) {
        return toText({ from, to, count: list.length, note: "Too many bookings to list. Narrow it by staff, job or dates." });
      }
      return toText({ from, to, staff: who?.Name, count: list.length, bookings: await describe(list) });
    },
  },
  {
    name: "simpro_job_cost_centres",
    description:
      "A job's cost centres (Waterproofing, Maintenance…) with their cost_centre_id. " +
      "Use it to ask the person which cost centre to book on when a job has more than one.",
    inputSchema: {
      type: "object",
      properties: { job_id: { type: "number", description: "Job number" } },
      required: ["job_id"],
    },
    run: async (a: Args) => {
      const jobId = id(a.job_id);
      if (!jobId) throw new Error("Give a numeric job_id");
      const [head, ccs] = await Promise.all([jobHead(jobId), costCentres(jobId)]);
      return toText({ ...head, cost_centres: ccs.map((c) => ({ name: c.name, cost_centre_id: c.cost_centre_id })) });
    },
  },
  {
    name: "simpro_schedule_book",
    readOnly: false,
    description:
      "Book a staff member on a job cost centre for a day in RAS-VERTEX's live SimPRO. Two steps: call without " +
      "confirm_code for a preview (it also shows what else they're booked on that day), show it to the person, " +
      "and only after they confirm call again with the same details plus confirm_code.",
    inputSchema: {
      type: "object",
      properties: {
        staff: WHO,
        job_id: { type: "number", description: "Job number" },
        cost_centre_id: { type: "number", description: "From simpro_job_cost_centres. Needed when the job has more than one." },
        date: DAY,
        start: { type: "string", description: "HH:MM, 24-hour. Default 07:30" },
        end: { type: "string", description: "HH:MM, 24-hour. Default 15:30" },
        notes: { type: "string", description: "Optional note on the booking" },
        rate: { type: "string", description: "Only if the person names a pay rate, e.g. Overtime 1.5x. Default: Base Hourly - Field Staff" },
        confirm_code: CONFIRM,
      },
      required: ["staff", "job_id", "date"],
    },
    run: async (a: Args) => {
      const who = await staffMember(str(a.staff));
      const jobId = id(a.job_id);
      if (!jobId) throw new Error("Give a numeric job_id");
      const date = str(a.date);
      if (!DATE.test(date)) throw new Error("Give date as YYYY-MM-DD");
      const s = hhmm(a.start || "07:30");
      const e = hhmm(a.end || "15:30");
      if (!s || !e || s >= e) throw new Error("Give start and end as HH:MM, start before end");
      const head = await jobHead(jobId);
      const cc = await pickCentre(jobId, id(a.cost_centre_id));
      const rate = await rateFor(str(a.rate));
      const details = { staff: who.ID, job: jobId, cost_centre: cc.cost_centre_id, date, start: s, end: e, rate: rate.ID, notes: str(a.notes) };

      const code = codeFor("simpro_schedule_book", details);
      const given = str(a.confirm_code);
      if (given !== code) {
        const warnings = await clashes(who.ID, date);
        if (!/progress|pending/i.test(head.stage)) warnings.push(`Job ${jobId} is at stage "${head.stage}".`);
        if (given) warnings.push("The confirm_code didn't match these details, so this is a fresh preview.");
        return previewText(
          {
            book: who.Name,
            on: `Job ${jobId}: ${head.name}`,
            site: head.site,
            cost_centre: cc.name,
            day: `${weekday(date)} (${date})`,
            time: `${s}–${e}`,
            rate: rate.Name,
            notes: details.notes || undefined,
          },
          code,
          warnings,
          "change",
        );
      }

      try {
        const made = await simproCreate<{ ID?: number }>(
          `/jobs/${jobId}/sections/${cc.section_id}/costCenters/${cc.cost_centre_id}/schedules/`,
          { Staff: who.ID, Date: date, Blocks: [{ StartTime: s, EndTime: e, ScheduleRate: rate.ID }], ...(details.notes ? { Notes: details.notes } : {}) },
        );
        await log("simpro_schedule_book", details, { ok: true, record: made?.ID });
        return toText({ status: "BOOKED", staff: who.Name, job: jobId, cost_centre: cc.name, date, time: `${s}–${e}`, booking_id: made?.ID });
      } catch (err) {
        const x = failed("booking", err);
        await log("simpro_schedule_book", details, { ok: false, error: x.message });
        throw x;
      }
    },
  },
  {
    name: "simpro_schedule_move",
    readOnly: false,
    description:
      "Move an existing booking (booking_id from simpro_schedule_view) to another job cost centre in RAS-VERTEX's live " +
      "SimPRO, keeping the person, day and times unless new ones are given. It books the new cost centre, then " +
      "takes the old booking off. Two steps: preview without confirm_code, show it, confirm with the code.",
    inputSchema: {
      type: "object",
      properties: {
        booking_id: { type: "number", description: "The booking to move, from simpro_schedule_view" },
        to_job_id: { type: "number", description: "Job to move it to" },
        to_cost_centre_id: { type: "number", description: "From simpro_job_cost_centres. Needed when the job has more than one." },
        date: { ...DAY, description: "Only to change the day too. YYYY-MM-DD" },
        start: { type: "string", description: "Only to change the start time. HH:MM" },
        end: { type: "string", description: "Only to change the end time. HH:MM" },
        confirm_code: CONFIRM,
      },
      required: ["booking_id", "to_job_id"],
    },
    run: async (a: Args) => {
      const old = await booking(id(a.booking_id));
      const oldPath = bookingPath(old);
      if (!old.Staff) throw new Error(`Booking ${old.ID} has no staff member.`);
      const jobId = id(a.to_job_id);
      if (!jobId) throw new Error("Give a numeric to_job_id");
      const head = await jobHead(jobId);
      const cc = await pickCentre(jobId, id(a.to_cost_centre_id));
      if (old.Project?.ProjectID === jobId && old.Project.CostCenterID === cc.cost_centre_id && !a.date && !a.start && !a.end) {
        throw new Error("That booking is already on that job and cost centre.");
      }
      const date = DATE.test(str(a.date)) ? str(a.date) : old.Date;
      const s = hhmm(a.start) || start(old);
      const e = hhmm(a.end) || end(old);
      if (!s || !e || s >= e) throw new Error("Give start and end as HH:MM, start before end");
      const rate = old.Blocks?.[0]?.ScheduleRate?.ID ?? DEFAULT_RATE;
      const details = { booking: old.ID, staff: old.Staff.ID, job: jobId, cost_centre: cc.cost_centre_id, date, start: s, end: e };

      const code = codeFor("simpro_schedule_move", details);
      const given = str(a.confirm_code);
      if (given !== code) {
        if (await isLocked(old)) throw new Error(`Booking ${old.ID} is locked (it's on a timesheet), so it can't be moved here. Change it in SimPRO.`);
        const [was] = await describe([old]);
        const warnings = await clashes(old.Staff.ID, date, old.ID);
        if ((old.Blocks?.length ?? 0) > 1) warnings.push(`The booking has ${old.Blocks!.length} time blocks; the new one will be a single ${s}–${e} block.`);
        if (!/progress|pending/i.test(head.stage)) warnings.push(`Job ${jobId} is at stage "${head.stage}".`);
        if (given) warnings.push("The confirm_code didn't match these details, so this is a fresh preview.");
        return previewText(
          {
            move: old.Staff.Name,
            from: `${was.job ? `Job ${was.job}` : `Quote ${was.quote}`}: ${was.name} (${was.site}, ${was.cost_centre}), ${weekday(old.Date)} ${start(old)}–${end(old)}`,
            to: `Job ${jobId}: ${head.name} (${head.site}, ${cc.name}), ${weekday(date)} ${s}–${e}`,
          },
          code,
          warnings,
          "change",
        );
      }

      if (await isLocked(old)) throw new Error(`Booking ${old.ID} is locked (it's on a timesheet), so it can't be moved here. Change it in SimPRO.`);
      let made: { ID?: number };
      try {
        made = await simproCreate<{ ID?: number }>(
          `/jobs/${jobId}/sections/${cc.section_id}/costCenters/${cc.cost_centre_id}/schedules/`,
          { Staff: old.Staff.ID, Date: date, Blocks: [{ StartTime: s, EndTime: e, ScheduleRate: rate }] },
        );
      } catch (err) {
        const x = failed("new booking", err);
        await log("simpro_schedule_move", details, { ok: false, error: x.message });
        throw x;
      }
      try {
        await simproDelete(oldPath);
      } catch (err) {
        const m = err instanceof Error ? err.message : String(err);
        await log("simpro_schedule_move", details, { ok: false, record: made?.ID, error: `Booked new, old not removed: ${m}` });
        throw new Error(
          `The new booking was made (booking ${made?.ID}), but the old one (${old.ID}) couldn't be taken off: ${m}. ` +
            "Tell the person both are in SimPRO now and the old one needs removing.",
        );
      }
      await log("simpro_schedule_move", details, { ok: true, record: made?.ID });
      return toText({ status: "MOVED", staff: old.Staff.Name, to_job: jobId, cost_centre: cc.name, date, time: `${s}–${e}`, new_booking_id: made?.ID, removed_booking_id: old.ID });
    },
  },
  {
    name: "simpro_schedule_remove",
    readOnly: false,
    description:
      "Take a booking (booking_id from simpro_schedule_view) off the schedule in RAS-VERTEX's live SimPRO. Two steps: " +
      "preview without confirm_code, show it, confirm with the code.",
    inputSchema: {
      type: "object",
      properties: {
        booking_id: { type: "number", description: "The booking to remove, from simpro_schedule_view" },
        confirm_code: CONFIRM,
      },
      required: ["booking_id"],
    },
    run: async (a: Args) => {
      const old = await booking(id(a.booking_id));
      const path = bookingPath(old);
      const details = { booking: old.ID };
      const code = codeFor("simpro_schedule_remove", details);
      const given = str(a.confirm_code);
      if (await isLocked(old)) throw new Error(`Booking ${old.ID} is locked (it's on a timesheet), so it can't be removed here. Change it in SimPRO.`);
      if (given !== code) {
        const [was] = await describe([old]);
        return previewText(
          {
            take_off: was.staff,
            from: `${was.job ? `Job ${was.job}` : `Quote ${was.quote}`}: ${was.name} (${was.site}, ${was.cost_centre})`,
            day: `${was.day} ${was.start}–${was.end}`,
          },
          code,
          given ? ["The confirm_code didn't match, so this is a fresh preview."] : [],
          "change",
        );
      }
      try {
        await simproDelete(path);
        await log("simpro_schedule_remove", details, { ok: true, record: old.ID });
        return toText({ status: "REMOVED", booking_id: old.ID, staff: old.Staff?.Name, date: old.Date });
      } catch (err) {
        const x = failed("removal", err);
        await log("simpro_schedule_remove", details, { ok: false, error: x.message });
        throw x;
      }
    },
  },
];
