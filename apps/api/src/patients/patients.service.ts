import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../common/auth';
import { dateSchema, mobileSchema } from '../common/validate';
import { dbDate } from '../common/time';
import { PrismaService, type Tx } from '../db/prisma.service';
import { Role } from '../../generated/prisma/enums';

export const patientInput = z.object({
  name: z.string().min(1),
  mobile: mobileSchema,
  dob: dateSchema.optional(),
  ageYears: z.number().int().min(0).max(130).optional(),
  gender: z.enum(['male', 'female', 'other']).optional(),
  language: z.enum(['en', 'hi', 'gu', 'mr', 'ta', 'te', 'bn', 'kn']).default('hi'),
  allergies: z.array(z.string()).default([]),
  chronicConditions: z.array(z.string()).default([]),
  abhaId: z.string().optional(),
  notes: z.string().optional(),
});
export type PatientInput = z.infer<typeof patientInput>;

/**
 * Edits: same fields, all optional and with no defaults. (A `.partial()` of patientInput would
 * still fill in the defaults, so editing just the name would wipe allergies.)
 */
export const patientPatch = z.object({
  name: z.string().min(1),
  mobile: mobileSchema,
  dob: dateSchema,
  ageYears: z.number().int().min(0).max(130),
  gender: z.enum(['male', 'female', 'other']),
  language: z.enum(['en', 'hi', 'gu', 'mr', 'ta', 'te', 'bn', 'kn']),
  allergies: z.array(z.string()),
  chronicConditions: z.array(z.string()),
  abhaId: z.string(),
  notes: z.string(),
}).partial();
export type PatientPatch = z.infer<typeof patientPatch>;

export const preferencesInput = z.object({
  remindersOptOut: z.boolean(),
  promoOptIn: z.boolean(),
}).partial();

/** Roles that may see clinical history (visits, prescriptions, notes). */
const CLINICAL_ROLES: Role[] = [Role.OWNER, Role.DOCTOR];
/** Roles that may see vitals and the basic clinical profile. */
const VITALS_ROLES: Role[] = [Role.OWNER, Role.DOCTOR, Role.NURSE];

@Injectable()
export class PatientsService {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService) {}

  search(auth: AuthContext, q: string) {
    const digits = q.replace(/\D/g, '');
    return this.db.tenant(auth.clinicId, (tx) =>
      tx.patient.findMany({
        where: {
          clinicId: auth.clinicId,
          erasedAt: null,
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            ...(digits.length >= 4 ? [{ mobile: { contains: digits } }] : []),
          ],
        },
        select: { id: true, name: true, mobile: true, ageYears: true, dob: true, gender: true, familyGroupId: true },
        orderBy: { name: 'asc' },
        take: 30,
      }),
    );
  }

  create(auth: AuthContext, input: PatientInput) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const p = await this.createInTx(tx, auth.clinicId, input);
      await this.audit.log(tx, auth, 'create', 'patient', p.id);
      return p;
    });
  }

  async createInTx(tx: Tx, clinicId: string, input: PatientInput) {
    const { dob, ...rest } = input;
    return tx.patient.create({ data: { ...rest, dob: dob ? dbDate(dob) : undefined, clinicId } });
  }

  update(auth: AuthContext, id: string, input: PatientPatch) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      await this.mustFind(tx, auth.clinicId, id);
      const { dob, ...rest } = input;
      const p = await tx.patient.update({ where: { id }, data: { ...rest, ...(dob ? { dob: dbDate(dob) } : {}) } });
      await this.audit.log(tx, auth, 'update', 'patient', id, { fields: Object.keys(input) });
      return p;
    });
  }

  /** Reminder and offer preferences. Each change is kept as a consent record. */
  setPreferences(auth: AuthContext, id: string, input: z.infer<typeof preferencesInput>) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const before = await this.mustFind(tx, auth.clinicId, id);
      const p = await tx.patient.update({ where: { id }, data: input });
      const changes: [string, boolean][] = [];
      if (input.remindersOptOut !== undefined && input.remindersOptOut !== before.remindersOptOut) changes.push(['whatsapp_reminders', !input.remindersOptOut]);
      if (input.promoOptIn !== undefined && input.promoOptIn !== before.promoOptIn) changes.push(['promotions', input.promoOptIn]);
      for (const [purpose, given] of changes) {
        if (given) {
          await tx.consent.create({ data: { clinicId: auth.clinicId, patientId: id, purpose, scope: 'Recorded by clinic staff' } });
        } else {
          await tx.consent.updateMany({ where: { clinicId: auth.clinicId, patientId: id, purpose, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
        }
      }
      await this.audit.log(tx, auth, 'update', 'patient', id, { preferences: input });
      return { remindersOptOut: p.remindersOptOut, promoOptIn: p.promoOptIn };
    });
  }

  /** One-screen view: profile, family, and (by role) visit history with prescriptions. */
  get(auth: AuthContext, id: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const patient = await this.mustFind(tx, auth.clinicId, id);
      const family = patient.familyGroupId
        ? await tx.patient.findMany({
            where: { clinicId: auth.clinicId, familyGroupId: patient.familyGroupId, id: { not: id } },
            select: { id: true, name: true, ageYears: true, gender: true },
          })
        : [];
      const appointments = await tx.appointment.findMany({
        where: { patientId: id },
        orderBy: { startsAt: 'desc' },
        take: 20,
        select: { id: true, date: true, startsAt: true, status: true, token: true, doctor: { select: { id: true, name: true } } },
      });

      const consents = await tx.consent.findMany({
        where: { patientId: id },
        orderBy: { givenAt: 'desc' },
        select: { id: true, purpose: true, scope: true, givenAt: true, withdrawnAt: true },
      });

      const canClinical = CLINICAL_ROLES.includes(auth.role);
      const canVitals = VITALS_ROLES.includes(auth.role);
      const visits = canVitals
        ? await tx.visit.findMany({
            where: { patientId: id },
            orderBy: { createdAt: 'desc' },
            take: 50,
            include: {
              doctor: { select: { id: true, name: true } },
              prescription: canClinical,
            },
          })
        : [];
      await this.audit.log(tx, auth, 'read', 'patient', id);

      const base = { ...patient, family, appointments, consents };
      if (!canVitals) {
        // Front desk and accountants see contact details only, not clinical data.
        const { allergies, chronicConditions, notes, ...contact } = base;
        void allergies; void chronicConditions; void notes;
        return { ...contact, visits: [] };
      }
      const shaped = visits.map((v) =>
        canClinical ? v : { id: v.id, createdAt: v.createdAt, doctor: v.doctor, vitals: v.vitals },
      );
      return { ...base, visits: shaped };
    });
  }

  /** Link two patients as one family (e.g. a parent and child on one phone). */
  linkFamily(auth: AuthContext, id: string, otherId: string) {
    return this.db.tenant(auth.clinicId, async (tx) => {
      const a = await this.mustFind(tx, auth.clinicId, id);
      const b = await this.mustFind(tx, auth.clinicId, otherId);
      const groupId = a.familyGroupId ?? b.familyGroupId ?? randomUUID();
      const oldGroups = [a.familyGroupId, b.familyGroupId].filter((g): g is string => !!g && g !== groupId);
      await tx.patient.updateMany({
        where: { clinicId: auth.clinicId, OR: [{ id: { in: [id, otherId] } }, { familyGroupId: { in: oldGroups } }] },
        data: { familyGroupId: groupId },
      });
      await this.audit.log(tx, auth, 'update', 'patient', id, { linkedFamily: otherId });
      return { familyGroupId: groupId };
    });
  }

  private async mustFind(tx: Tx, clinicId: string, id: string) {
    const p = await tx.patient.findFirst({ where: { id, clinicId } });
    if (!p) throw new NotFoundException('Patient not found');
    return p;
  }
}
