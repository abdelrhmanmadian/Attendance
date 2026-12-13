import { z } from "zod";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

// A year of weekly copies is plenty for any semester and keeps one form
// submission from creating an unbounded number of rows.
export const MAX_WEEKLY_OCCURRENCES = 53;

export const createSessionSchema = z
  .object({
    date: dateStr,
    type: z.string().trim().min(1),
    title: z.string().trim().min(1),
    groupName: z.string().trim().optional().nullable(),
    startTime: hhmm,
    endTime: hhmm,
    location: z.string().trim().min(1),
    doctorId: z.string().min(1),
    repeatWeeklyUntil: dateStr.optional(),
  })
  .refine((data) => data.startTime < data.endTime, {
    message: "startTime must be before endTime",
    path: ["endTime"],
  })
  .refine((data) => !data.repeatWeeklyUntil || data.repeatWeeklyUntil >= data.date, {
    message: "The repeat-until date can't be before the session date",
    path: ["repeatWeeklyUntil"],
  })
  .refine(
    (data) =>
      !data.repeatWeeklyUntil ||
      (Date.parse(data.repeatWeeklyUntil) - Date.parse(data.date)) / (7 * 86_400_000) < MAX_WEEKLY_OCCURRENCES,
    { message: "A weekly session can repeat for at most one year", path: ["repeatWeeklyUntil"] }
  );

export const deleteSeriesSchema = z.object({
  fromDate: dateStr,
});

export const updateSessionSchema = z
  .object({
    date: dateStr.optional(),
    type: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    groupName: z.string().trim().optional().nullable(),
    startTime: hhmm.optional(),
    endTime: hhmm.optional(),
    location: z.string().trim().min(1).optional(),
    doctorId: z.string().min(1).optional(),
    overrideNote: z.string().trim().min(1).optional(),
  })
  .refine((data) => !data.startTime || !data.endTime || data.startTime < data.endTime, {
    message: "startTime must be before endTime",
    path: ["endTime"],
  });

export const deleteSessionSchema = z.object({
  overrideNote: z.string().trim().min(1).optional(),
});

export const listSessionsQuerySchema = z.object({
  date: dateStr.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  doctorId: z.string().optional(),
  type: z.string().optional(),
  groupName: z.string().optional(),
});
