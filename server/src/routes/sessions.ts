import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requireManager } from "../middleware/auth.js";
import {
  createSessionSchema,
  updateSessionSchema,
  deleteSessionSchema,
  deleteSeriesSchema,
  listSessionsQuerySchema,
} from "../validators/session.js";
import { cairoDateOnly } from "../lib/time.js";
import {
  createSession,
  createWeeklySessions,
  updateSession,
  deleteSession,
  deleteSeriesFrom,
  LockedSessionError,
} from "../services/scheduleService.js";
import { recordAudit } from "../lib/auditLog.js";

export const sessionsRouter = Router();
sessionsRouter.use(requireManager);

sessionsRouter.get("/", async (req, res) => {
  const parsed = listSessionsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }
  const { date, from, to, doctorId, type, groupName } = parsed.data;

  const where: Record<string, unknown> = {};
  if (date) where.date = cairoDateOnly(date);
  if (from || to) {
    where.date = {
      ...(from ? { gte: cairoDateOnly(from) } : {}),
      ...(to ? { lte: cairoDateOnly(to) } : {}),
    };
  }
  if (doctorId) where.doctorId = doctorId;
  if (type) where.type = type;
  if (groupName) where.groupName = groupName;

  const sessions = await prisma.session.findMany({
    where,
    include: { doctor: true },
    orderBy: [{ date: "asc" }, { start: "asc" }],
  });
  res.json(sessions);
});

sessionsRouter.post("/", async (req, res) => {
  const parsed = createSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }

  const { repeatWeeklyUntil, ...input } = parsed.data;
  if (repeatWeeklyUntil) {
    const { seriesId, count } = await createWeeklySessions(input, repeatWeeklyUntil);
    await recordAudit({
      managerId: req.session.managerId!,
      action: "CREATE_SESSION_SERIES",
      entity: `SessionSeries:${seriesId}`,
      newValue: { ...input, repeatWeeklyUntil, count },
      note: `Added weekly session ${input.title}: ${count} week(s) from ${input.date} to ${repeatWeeklyUntil}`,
    });
    return res.status(201).json({ seriesId, count });
  }

  const session = await createSession(input);
  await recordAudit({
    managerId: req.session.managerId!,
    action: "CREATE_SESSION",
    entity: `Session:${session.id}`,
    newValue: session,
    note: `Added session ${session.title} on ${parsed.data.date}`,
  });
  res.status(201).json(session);
});

sessionsRouter.patch("/:id", async (req, res) => {
  const parsed = updateSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }
  try {
    const updated = await updateSession(req.params.id, parsed.data, req.session.managerId!);
    if (!updated) return res.status(404).json({ error: "NOT_FOUND" });
    res.json(updated);
  } catch (err) {
    if (err instanceof LockedSessionError) {
      return res.status(409).json({ error: "SESSION_LOCKED", message: err.message });
    }
    throw err;
  }
});

sessionsRouter.delete("/series/:seriesId", async (req, res) => {
  const parsed = deleteSeriesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }
  const deleted = await deleteSeriesFrom(req.params.seriesId, parsed.data.fromDate);
  await recordAudit({
    managerId: req.session.managerId!,
    action: "DELETE_SESSION_SERIES",
    entity: `SessionSeries:${req.params.seriesId}`,
    note: `Removed ${deleted} weekly session(s) from ${parsed.data.fromDate} onward`,
  });
  res.json({ deleted });
});

sessionsRouter.delete("/:id", async (req, res) => {
  const parsed = deleteSessionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }
  try {
    const deleted = await deleteSession(req.params.id, parsed.data.overrideNote, req.session.managerId!);
    if (!deleted) return res.status(404).json({ error: "NOT_FOUND" });
    res.status(204).end();
  } catch (err) {
    if (err instanceof LockedSessionError) {
      return res.status(409).json({ error: "SESSION_LOCKED", message: err.message });
    }
    throw err;
  }
});
