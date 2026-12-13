import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { clearDatabase } from "./testDb.js";
import { createWeeklySessions, deleteSeriesFrom, weeklyDates } from "../src/services/scheduleService.js";
import { commitScheduleImport } from "../src/services/scheduleImportService.js";
import { cairoWallTimeToUtc, toCairoDateStr } from "../src/lib/time.js";

function addDays(dateStr: string, days: number) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const nextWeek = addDays(toCairoDateStr(new Date()), 7);

describe("weeklyDates", () => {
  it("steps 7 days at a time across month and year boundaries, including the until date", () => {
    expect(weeklyDates("2026-12-14", "2027-01-11")).toEqual([
      "2026-12-14",
      "2026-12-21",
      "2026-12-28",
      "2027-01-04",
      "2027-01-11",
    ]);
  });

  it("returns just the start date when until is earlier than the next week", () => {
    expect(weeklyDates("2027-02-01", "2027-02-07")).toEqual(["2027-02-01"]);
  });
});

describe("weekly session series", () => {
  let doctorId: string;
  let managerId: string;

  beforeEach(async () => {
    await clearDatabase();
    await prisma.settings.create({ data: { id: 1 } });
    doctorId = (await prisma.doctor.create({ data: { name: "Dr. Weekly", active: true } })).id;
    managerId = (
      await prisma.manager.create({ data: { email: "weekly@example.com", passwordHash: "x", mustChangePassword: false } })
    ).id;
  });

  async function addSeries(weeks: number) {
    return createWeeklySessions(
      {
        date: nextWeek,
        type: "Lecture",
        title: "Weekly Course",
        startTime: "09:00",
        endTime: "10:40",
        location: "A 101",
        doctorId,
      },
      addDays(nextWeek, 7 * (weeks - 1))
    );
  }

  it("creates one session per week sharing a seriesId, at the same Cairo wall-clock time", async () => {
    const { seriesId, count } = await addSeries(4);
    expect(count).toBe(4);

    const sessions = await prisma.session.findMany({ where: { seriesId }, orderBy: { start: "asc" } });
    expect(sessions.map((s) => toCairoDateStr(s.date))).toEqual(weeklyDates(nextWeek, addDays(nextWeek, 21)));
    expect(sessions[3].start).toEqual(cairoWallTimeToUtc(addDays(nextWeek, 21), "09:00"));
  });

  it("deletes the series from a date onward, keeping earlier weeks and weeks with attendance", async () => {
    const { seriesId } = await addSeries(4);
    const week3 = await prisma.session.findFirstOrThrow({ where: { seriesId }, orderBy: { start: "asc" }, skip: 2 });
    await prisma.session.update({ where: { id: week3.id }, data: { locked: true } });

    const deleted = await deleteSeriesFrom(seriesId, addDays(nextWeek, 7));

    expect(deleted).toBe(2); // weeks 2 and 4
    const left = await prisma.session.findMany({ where: { seriesId }, orderBy: { start: "asc" } });
    expect(left.map((s) => toCairoDateStr(s.date))).toEqual([nextWeek, addDays(nextWeek, 14)]);
  });

  it("survives a schedule re-import, which still replaces one-off sessions", async () => {
    const { seriesId } = await addSeries(3);
    await prisma.session.create({
      data: {
        date: (await prisma.session.findFirstOrThrow({ where: { seriesId } })).date,
        type: "Lab",
        title: "One-off",
        start: cairoWallTimeToUtc(nextWeek, "12:00"),
        end: cairoWallTimeToUtc(nextWeek, "13:00"),
        location: "Lab 1",
        doctorId,
      },
    });

    await commitScheduleImport(
      [
        {
          date: nextWeek,
          type: "Lecture",
          title: "Imported Course",
          startTime: "14:00",
          endTime: "15:00",
          location: "B 2",
          doctorName: "Dr. Imported",
        },
      ],
      managerId
    );

    expect(await prisma.session.count({ where: { seriesId } })).toBe(3);
    expect(await prisma.session.count({ where: { title: "One-off" } })).toBe(0);
    expect(await prisma.session.count({ where: { title: "Imported Course" } })).toBe(1);
  });
});
