import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requireManager } from "../middleware/auth.js";
import { createDoctorSchema, updateDoctorSchema } from "../validators/doctor.js";
import { recordAudit } from "../lib/auditLog.js";
import { todayCairoDateOnly } from "../lib/time.js";

export const doctorsRouter = Router();
doctorsRouter.use(requireManager);

// List all doctors (manager view: includes inactive ones, for reactivation).
doctorsRouter.get("/", async (req, res) => {
  const includeInactive = req.query.includeInactive === "true";
  const doctors = await prisma.doctor.findMany({
    where: includeInactive ? {} : { active: true },
    orderBy: { name: "asc" },
  });
  res.json(doctors);
});

doctorsRouter.post("/", async (req, res) => {
  const parsed = createDoctorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }
  const doctor = await prisma.doctor.create({
    data: { name: parsed.data.name, department: parsed.data.department ?? null },
  });
  await recordAudit({
    managerId: req.session.managerId!,
    action: "CREATE_DOCTOR",
    entity: `Doctor:${doctor.id}`,
    newValue: doctor,
    note: `Added doctor ${doctor.name}`,
  });
  res.status(201).json(doctor);
});

doctorsRouter.patch("/:id", async (req, res) => {
  const parsed = updateDoctorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "INVALID_INPUT", message: parsed.error.issues[0]?.message });
  }

  const existing = await prisma.doctor.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    return res.status(404).json({ error: "NOT_FOUND" });
  }

  const removing = parsed.data.active === false && existing.active;

  // Removing a doctor takes them off the schedule from today on. Past
  // sessions and any session with attendance already recorded are kept, so
  // reports and history still show who taught what.
  const [doctor, removedSessions] = await prisma.$transaction(async (tx) => {
    const updated = await tx.doctor.update({ where: { id: existing.id }, data: parsed.data });
    if (!removing) return [updated, 0] as const;
    const { count } = await tx.session.deleteMany({
      where: { doctorId: existing.id, date: { gte: todayCairoDateOnly() }, locked: false },
    });
    return [updated, count] as const;
  });

  const action =
    parsed.data.active === false ? "DEACTIVATE_DOCTOR" : parsed.data.active === true ? "REACTIVATE_DOCTOR" : "UPDATE_DOCTOR";

  await recordAudit({
    managerId: req.session.managerId!,
    action,
    entity: `Doctor:${doctor.id}`,
    oldValue: existing,
    newValue: doctor,
    note: removing
      ? `Removed doctor ${doctor.name} and ${removedSessions} upcoming session(s) from the schedule`
      : `Updated doctor ${doctor.name}`,
  });

  res.json({ ...doctor, removedSessions });
});
