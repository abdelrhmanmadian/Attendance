import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { cairoDateOnly, cairoWallTimeToUtc, toCairoDateStr, toCairoTimeStr } from "../lib/time.js";
import { recordAudit } from "../lib/auditLog.js";
import { recomputeWindowIfCodeExists } from "./codeService.js";

export class LockedSessionError extends Error {
  constructor() {
    super("This session already has attendance recorded and is locked. Provide overrideNote to edit it.");
    this.name = "LockedSessionError";
  }
}

export function toUtcRange(date: string, startTime: string, endTime: string) {
  return {
    dateOnly: cairoDateOnly(date),
    start: cairoWallTimeToUtc(date, startTime),
    end: cairoWallTimeToUtc(date, endTime),
  };
}

export async function createSession(input: {
  date: string;
  type: string;
  title: string;
  groupName?: string | null;
  startTime: string;
  endTime: string;
  location: string;
  doctorId: string;
}) {
  const { dateOnly, start, end } = toUtcRange(input.date, input.startTime, input.endTime);
  const session = await prisma.session.create({
    data: {
      date: dateOnly,
      type: input.type,
      title: input.title,
      groupName: input.groupName ?? null,
      start,
      end,
      location: input.location,
      doctorId: input.doctorId,
    },
  });
  await recomputeWindowIfCodeExists(input.doctorId, dateOnly);
  return session;
}

/** Calendar dates from `startDate` to `untilDate` (inclusive), 7 days apart, as YYYY-MM-DD. */
export function weeklyDates(startDate: string, untilDate: string): string[] {
  const [y, m, d] = startDate.split("-").map(Number);
  const dates: string[] = [];
  for (let i = 0; ; i++) {
    const date = new Date(Date.UTC(y, m - 1, d + 7 * i)).toISOString().slice(0, 10);
    if (date > untilDate) break;
    dates.push(date);
  }
  return dates;
}

export async function createWeeklySessions(
  input: Parameters<typeof createSession>[0],
  untilDate: string
) {
  const seriesId = randomUUID();
  const rows = weeklyDates(input.date, untilDate).map((date) => {
    const { dateOnly, start, end } = toUtcRange(date, input.startTime, input.endTime);
    return {
      date: dateOnly,
      type: input.type,
      title: input.title,
      groupName: input.groupName ?? null,
      start,
      end,
      location: input.location,
      doctorId: input.doctorId,
      seriesId,
    };
  });

  await prisma.session.createMany({ data: rows });
  for (const row of rows) {
    await recomputeWindowIfCodeExists(input.doctorId, row.date);
  }
  return { seriesId, count: rows.length };
}

/**
 * Removes the series' sessions on or after `fromDate`. Locked ones (attendance
 * already recorded) are kept, same as a schedule re-import would keep them.
 */
export async function deleteSeriesFrom(seriesId: string, fromDate: string) {
  const sessions = await prisma.session.findMany({
    where: { seriesId, date: { gte: cairoDateOnly(fromDate) }, locked: false },
    select: { id: true, doctorId: true, date: true },
  });
  if (sessions.length === 0) return 0;

  await prisma.session.deleteMany({ where: { id: { in: sessions.map((s) => s.id) } } });
  for (const s of sessions) {
    await recomputeWindowIfCodeExists(s.doctorId, s.date);
  }
  return sessions.length;
}

export async function updateSession(
  id: string,
  input: {
    date?: string;
    type?: string;
    title?: string;
    groupName?: string | null;
    startTime?: string;
    endTime?: string;
    location?: string;
    doctorId?: string;
    overrideNote?: string;
  },
  managerId: string
) {
  const existing = await prisma.session.findUnique({ where: { id } });
  if (!existing) return null;

  if (existing.locked && !input.overrideNote) {
    throw new LockedSessionError();
  }

  const date = input.date ?? toCairoDateStr(existing.date);
  const startTime = input.startTime ?? toCairoTimeStr(existing.start);
  const endTime = input.endTime ?? toCairoTimeStr(existing.end);
  const needsRecompute = input.date || input.startTime || input.endTime;
  const { dateOnly, start, end } = needsRecompute
    ? toUtcRange(date, startTime, endTime)
    : { dateOnly: existing.date, start: existing.start, end: existing.end };

  const updated = await prisma.session.update({
    where: { id },
    data: {
      date: dateOnly,
      start,
      end,
      type: input.type ?? existing.type,
      title: input.title ?? existing.title,
      groupName: input.groupName !== undefined ? input.groupName : existing.groupName,
      location: input.location ?? existing.location,
      doctorId: input.doctorId ?? existing.doctorId,
    },
  });

  if (existing.locked && input.overrideNote) {
    await recordAudit({
      managerId,
      action: "EDIT_LOCKED_SESSION",
      entity: `Session:${id}`,
      oldValue: existing,
      newValue: updated,
      note: input.overrideNote,
    });
  }

  await recomputeWindowIfCodeExists(updated.doctorId, updated.date);
  if (updated.doctorId !== existing.doctorId || updated.date.getTime() !== existing.date.getTime()) {
    await recomputeWindowIfCodeExists(existing.doctorId, existing.date);
  }

  return updated;
}

export async function deleteSession(id: string, overrideNote: string | undefined, managerId: string) {
  const existing = await prisma.session.findUnique({ where: { id } });
  if (!existing) return null;

  if (existing.locked && !overrideNote) {
    throw new LockedSessionError();
  }

  await prisma.session.delete({ where: { id } });

  if (existing.locked && overrideNote) {
    await recordAudit({
      managerId,
      action: "DELETE_LOCKED_SESSION",
      entity: `Session:${id}`,
      oldValue: existing,
      note: overrideNote,
    });
  }

  await recomputeWindowIfCodeExists(existing.doctorId, existing.date);

  return existing;
}
