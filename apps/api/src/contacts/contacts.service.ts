import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
} from '@nestjs/common';
import { createHash, createHmac, randomInt, timingSafeEqual } from 'crypto';
import { env } from '../config/env';
import { PrismaService, type Tx } from '../db/prisma.service';
import { RateLimitService } from '../security/rate-limit.service';
import { Prisma } from '../../generated/prisma/client';
import type { ContactPoint } from '../../generated/prisma/client';
import { Role } from '../../generated/prisma/enums';
import { HEALTHCARE_KINDS } from '../discovery/specialties';
import { categoryOf } from '../discovery/specialties';
import { type Channel, normalisePhone, PURPOSE_LABEL, type Purpose } from './contact-rules';
import { ContactDelivery } from './contact-delivery';

/** Who is acting in a clinic workspace. */
export interface Actor { userId: string; clinicId: string; role: Role; ip?: string }
export interface AdminActor { userId: string; ip?: string }

export interface ContactInput {
  branchId?: string | null;
  doctorId?: string | null;
  purpose: Purpose;
  label?: string | null;
  contactPerson?: string | null;
  department?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  workingHours?: string | null;
  preferredMethod?: 'call' | 'whatsapp' | 'email' | null;
  isPrimary?: boolean;
  isPublic?: boolean;
}

/** What a visitor may see of one contact: only verified numbers, never an unverified one. */
export interface PublicContact {
  id: string;
  purpose: string;
  label: string;
  contactPerson: string | null;
  department: string | null;
  /** E.164, present only when verified by OTP */
  phone: string | null;
  /** E.164, present only when verified by OTP */
  whatsapp: string | null;
  email: string | null;
  workingHours: string | null;
  preferredMethod: string | null;
  isPrimary: boolean;
}

export interface DoctorContact {
  /** doctor: the doctor's own verified professional contact. clinic: the clinic's contact. */
  source: 'doctor' | 'clinic';
  phone: string | null;
  whatsapp: string | null;
  contacts: PublicContact[];
  consultationPrefs: string | null;
}

export interface PublicContacts {
  organization: PublicContact[];
  branches: Record<string, PublicContact[]>;
  doctors: Record<string, DoctorContact>;
  /** The organisation's own verified numbers for its main Call and WhatsApp buttons. */
  primary: { phone: string | null; whatsapp: string | null };
}

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const MIN15 = 15 * 60 * 1000;
const PURPOSE_ORDER: string[] = ['main', 'reception', 'appointments', 'whatsapp_appointments', 'office', 'enquiry', 'professional', 'secondary', 'department', 'billing', 'emergency'];

const codeHash = (contactId: string, channel: string, target: string, code: string) =>
  createHmac('sha256', env.otpPepper).update(`contact:${contactId}:${channel}:${target}:${code}`).digest('hex');

const mask = (e164: string) => `${e164.slice(0, 3)}••••••${e164.slice(-3)}`;

/** Fields recorded in the change history (never codes). */
const AUDITED = ['branchId', 'doctorId', 'purpose', 'label', 'contactPerson', 'department', 'phone', 'phoneVerifiedAt', 'whatsapp', 'whatsappVerifiedAt', 'email', 'workingHours', 'preferredMethod', 'isPrimary', 'isPublic', 'suspendedAt', 'suspendedReason'] as const;
const snapshot = (c: Partial<ContactPoint> | null) => (c ? Object.fromEntries(AUDITED.filter((k) => k in c).map((k) => [k, (c as Record<string, unknown>)[k] ?? null])) : null);

export const contactLabel = (c: Pick<ContactPoint, 'purpose' | 'label'>) =>
  c.label?.trim() || PURPOSE_LABEL[c.purpose as Purpose] || 'Contact';

const sortContacts = <T extends Pick<ContactPoint, 'isPrimary' | 'purpose' | 'createdAt'>>(rows: T[]) =>
  [...rows].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)
    || PURPOSE_ORDER.indexOf(a.purpose) - PURPOSE_ORDER.indexOf(b.purpose)
    || a.createdAt.getTime() - b.createdAt.getTime());

export function byClinic<T extends { clinicId: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.clinicId);
    if (list) list.push(r);
    else out.set(r.clinicId, [r]);
  }
  return out;
}

/** The public view of one row, or null when nothing in it may be shown. */
export function publicContact(c: ContactPoint): PublicContact | null {
  if (!c.isPublic || c.suspendedAt) return null;
  const phone = c.phone && c.phoneVerifiedAt ? c.phone : null;
  const whatsapp = c.whatsapp && c.whatsappVerifiedAt ? c.whatsapp : null;
  if (!phone && !whatsapp && !c.email) return null;
  return {
    id: c.id, purpose: c.purpose, label: contactLabel(c), contactPerson: c.contactPerson, department: c.department,
    phone, whatsapp, email: c.email, workingHours: c.workingHours, preferredMethod: c.preferredMethod, isPrimary: c.isPrimary,
  };
}

/** First verified phone and WhatsApp in a list (primary first; WhatsApp-appointment rows first for WhatsApp). */
export function pickPrimary(list: PublicContact[]): { phone: string | null; whatsapp: string | null } {
  const wa = [...list].sort((a, b) => Number(b.purpose === 'whatsapp_appointments') - Number(a.purpose === 'whatsapp_appointments'));
  return { phone: list.find((c) => c.phone)?.phone ?? null, whatsapp: (list.find((c) => c.isPrimary && c.whatsapp) ?? wa.find((c) => c.whatsapp))?.whatsapp ?? null };
}

/**
 * Builds what the public may see of one organisation's contacts. Pure: give it the rows read
 * inside that organisation's tenant transaction. Nothing from any other organisation, and no
 * platform number, can end up here.
 */
export function buildPublicContacts(
  policy: string,
  rows: ContactPoint[],
  doctors: { id: string; contactMode: string; clinicContactId: string | null; directEnquiries: boolean; consultationPrefs: string | null }[],
): PublicContacts {
  const sorted = sortContacts(rows);
  const view = (r: ContactPoint[]) => r.map(publicContact).filter((x): x is PublicContact => !!x);
  const organization = view(sorted.filter((c) => !c.branchId && !c.doctorId));
  const branches: Record<string, PublicContact[]> = {};
  for (const c of sorted.filter((x) => x.branchId)) {
    const v = publicContact(c);
    if (v) (branches[c.branchId!] ??= []).push(v);
  }
  const primary = pickPrimary(organization);
  const out: Record<string, DoctorContact> = {};
  for (const d of doctors) {
    const own = view(sorted.filter((c) => c.doctorId === d.id));
    const useOwn = policy !== 'clinic_only' && d.contactMode === 'own' && d.directEnquiries && own.some((c) => c.phone || c.whatsapp);
    if (useOwn) {
      out[d.id] = { source: 'doctor', ...pickPrimary(own), contacts: own, consultationPrefs: d.consultationPrefs };
      continue;
    }
    // The clinic's number the doctor picked (an organisation or branch contact), else the organisation's own.
    const picked = d.clinicContactId ? publicContact(sorted.find((c) => c.id === d.clinicContactId && !c.doctorId) ?? ({} as ContactPoint)) : null;
    const list = picked ? [picked] : organization.slice(0, 1);
    const nums = picked ? { phone: picked.phone, whatsapp: picked.whatsapp } : primary;
    out[d.id] = { source: 'clinic', ...nums, contacts: list, consultationPrefs: d.consultationPrefs };
  }
  return { organization, branches, doctors: out, primary };
}

/**
 * Contact information owned by each organisation, branch and doctor: editing (by the owner, or
 * by a verified doctor for their own details), OTP verification of phone and WhatsApp numbers
 * separately, the public view, visitor reports, and platform admin review. Every change is
 * written to contact_audit.
 */
@Injectable()
export class ContactsService {
  constructor(
    private readonly db: PrismaService,
    private readonly limits: RateLimitService,
    readonly delivery: ContactDelivery,
  ) {}

  // ------------------------------------------------------------------ Public

  /** Public contacts for one organisation, read inside its own tenant transaction. */
  async publicFor(tx: Tx, clinicId: string): Promise<PublicContacts> {
    const [clinic, rows, doctors] = await Promise.all([
      tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { doctorContactPolicy: true } }),
      tx.contactPoint.findMany({ where: { clinicId } }),
      tx.doctor.findMany({ where: { clinicId, active: true }, select: { id: true, contactMode: true, clinicContactId: true, directEnquiries: true, consultationPrefs: true } }),
    ]);
    return buildPublicContacts(clinic.doctorContactPolicy, rows, doctors);
  }

  /**
   * Public contacts of several organisations at once, for the directory lists. Needs a transaction
   * that may read them all; the rows are split by organisation before anything is built from them.
   */
  async publicForMany(tx: Tx, clinicIds: string[]): Promise<Map<string, PublicContacts>> {
    const clinics = await tx.clinic.findMany({ where: { id: { in: clinicIds } }, select: { id: true, doctorContactPolicy: true } });
    const rows = byClinic(await tx.contactPoint.findMany({ where: { clinicId: { in: clinicIds } } }));
    const doctors = byClinic(await tx.doctor.findMany({
      where: { clinicId: { in: clinicIds }, active: true },
      select: { id: true, clinicId: true, contactMode: true, clinicContactId: true, directEnquiries: true, consultationPrefs: true },
    }));
    return new Map(clinics.map((c) => [c.id, buildPublicContacts(c.doctorContactPolicy, rows.get(c.id) ?? [], doctors.get(c.id) ?? [])]));
  }

  /** A visitor reports a listed contact (wrong number, not this provider, fraud). */
  async report(contactId: string, input: { reason: string; details?: string }, ip: string, userId?: string) {
    const key = createHash('sha256').update(`report:${ip}`).digest('hex').slice(0, 32);
    await this.limits.enforce(`contact-report:${key}`, 5, 60 * 60_000, 'Too many reports from this network. Try again later.');
    return this.db.system(async (tx) => {
      const c = await tx.contactPoint.findUnique({ where: { id: contactId } });
      const listed = c ? await tx.clinic.findFirst({ where: { id: c.clinicId, directoryListed: true, suspendedAt: null }, select: { id: true } }) : null;
      if (!c || !listed || !publicContact(c)) throw new NotFoundException('No listed contact with that id');
      const r = await tx.contactReport.create({
        data: { clinicId: c.clinicId, contactId, kind: 'report', reason: input.reason, details: input.details?.slice(0, 1000) || null, reporterKey: key, reporterUserId: userId ?? null },
      });
      return { received: true, id: r.id };
    });
  }

  // ------------------------------------------------------------------ Provider dashboard

  private async isHealthcare(tx: Tx, clinicId: string) {
    const c = await tx.clinic.findUniqueOrThrow({ where: { id: clinicId }, select: { specialty: true } });
    return HEALTHCARE_KINDS.has(c.specialty);
  }

  /**
   * Who may change a scope's contacts. The organisation and its branches: the owner. A doctor's
   * professional contact: that doctor, once the clinic has verified their registration (healthcare)
   * — or the owner, only for a visiting doctor who has no sign-in of their own.
   */
  private async assertCanEdit(tx: Tx, a: Actor, scope: { branchId?: string | null; doctorId?: string | null }) {
    if (scope.branchId && scope.doctorId) throw new BadRequestException('A contact belongs to a branch or to a doctor, not both');
    if (scope.doctorId) {
      const d = await tx.doctor.findFirst({ where: { id: scope.doctorId, clinicId: a.clinicId } });
      if (!d) throw new NotFoundException('Doctor not found');
      if (d.userId && d.userId === a.userId) {
        if (!d.active) throw new ForbiddenException('Your profile is not active at this organisation');
        if ((await this.isHealthcare(tx, a.clinicId)) && !d.registrationVerifiedAt) {
          throw new ForbiddenException({ message: 'Your registration must be verified by the clinic owner before you can change your contact details.', code: 'DOCTOR_NOT_VERIFIED' });
        }
        return d;
      }
      if (a.role === Role.OWNER && !d.userId) return d;
      throw new ForbiddenException({ message: "Only the doctor can change their own professional contact details.", code: 'NOT_YOUR_PROFILE' });
    }
    if (a.role !== Role.OWNER) throw new ForbiddenException({ message: "Only the organisation's owner can change its contact details.", code: 'OWNER_ONLY' });
    if (scope.branchId) {
      const b = await tx.branch.findFirst({ where: { id: scope.branchId, clinicId: a.clinicId }, select: { id: true } });
      if (!b) throw new NotFoundException('Branch not found');
    }
    return null;
  }

  private async load(tx: Tx, a: Actor, id: string) {
    const c = await tx.contactPoint.findFirst({ where: { id, clinicId: a.clinicId } });
    if (!c) throw new NotFoundException('Contact not found');
    return c;
  }

  private async audit(tx: Tx, row: { clinicId: string; contactId: string | null; actorUserId: string | null; actorKind: 'member' | 'platform_admin' | 'public'; action: string; before?: unknown; after?: unknown; note?: string | null; ip?: string }) {
    await tx.contactAudit.create({
      data: {
        clinicId: row.clinicId, contactId: row.contactId, actorUserId: row.actorUserId, actorKind: row.actorKind, action: row.action,
        before: (row.before ?? undefined) as object | undefined, after: (row.after ?? undefined) as object | undefined,
        note: row.note ?? null, ip: row.ip?.slice(0, 64),
      },
    });
  }

  view(c: ContactPoint) {
    return {
      id: c.id, branchId: c.branchId, doctorId: c.doctorId, purpose: c.purpose, purposeLabel: PURPOSE_LABEL[c.purpose as Purpose] ?? c.purpose,
      label: c.label, contactPerson: c.contactPerson, department: c.department,
      phone: c.phone, phoneVerifiedAt: c.phone ? c.phoneVerifiedAt : null,
      whatsapp: c.whatsapp, whatsappVerifiedAt: c.whatsapp ? c.whatsappVerifiedAt : null,
      email: c.email, workingHours: c.workingHours, preferredMethod: c.preferredMethod,
      isPrimary: c.isPrimary, isPublic: c.isPublic,
      suspended: c.suspendedAt ? { at: c.suspendedAt, reason: c.suspendedReason } : null,
      createdAt: c.createdAt, updatedAt: c.updatedAt,
    };
  }

  /** The Contact Information page: what this person may see and change. */
  async overview(a: Actor) {
    return this.db.tenant(a.clinicId, async (tx) => {
      const clinic = await tx.clinic.findUniqueOrThrow({ where: { id: a.clinicId }, select: { id: true, name: true, specialty: true, facilityType: true, doctorContactPolicy: true } });
      const owner = a.role === Role.OWNER;
      const me = await tx.doctor.findFirst({ where: { clinicId: a.clinicId, userId: a.userId } });
      if (!owner && !me) throw new ForbiddenException('Only the owner and doctors can open contact settings');
      const healthcare = HEALTHCARE_KINDS.has(clinic.specialty);
      const rows = sortContacts(await tx.contactPoint.findMany({ where: { clinicId: a.clinicId } }));
      const branches = owner ? await tx.branch.findMany({ where: { clinicId: a.clinicId }, orderBy: { name: 'asc' }, select: { id: true, name: true, address: true } }) : [];
      const doctors = owner
        ? await tx.doctor.findMany({ where: { clinicId: a.clinicId, active: true }, orderBy: { name: 'asc' } })
        : me ? [me] : [];
      const reports = owner ? await tx.contactReport.findMany({ where: { clinicId: a.clinicId, status: 'open' }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, contactId: true, kind: true, reason: true, createdAt: true } }) : [];
      return {
        organization: {
          id: clinic.id, name: clinic.name, category: categoryOf(clinic.specialty, clinic.facilityType), healthcare,
          doctorContactPolicy: clinic.doctorContactPolicy, canEdit: owner,
        },
        contacts: rows.filter((c) => !c.branchId && !c.doctorId).map((c) => this.view(c)),
        branches: branches.map((b) => ({ ...b, contacts: rows.filter((c) => c.branchId === b.id).map((c) => this.view(c)) })),
        doctors: doctors.map((d) => {
          const self = d.userId === a.userId;
          const canEdit = (self && (!healthcare || !!d.registrationVerifiedAt)) || (owner && !d.userId);
          return {
            id: d.id, name: d.name, self, hasSignIn: !!d.userId, registrationVerified: !!d.registrationVerifiedAt, canEdit,
            blockedReason: canEdit ? null : self ? 'Your registration must be verified by the clinic owner first.' : 'Only the doctor can change their own professional contact details.',
            settings: { contactMode: d.contactMode, clinicContactId: d.clinicContactId, directEnquiries: d.directEnquiries, consultationPrefs: d.consultationPrefs },
            contacts: rows.filter((c) => c.doctorId === d.id).map((c) => this.view(c)),
          };
        }),
        reports,
        verification: { phone: this.delivery.available('phone'), whatsapp: this.delivery.available('whatsapp') },
      };
    });
  }

  private clean(input: Partial<ContactInput>) {
    const out: Record<string, unknown> = {};
    for (const k of ['label', 'contactPerson', 'department', 'workingHours', 'email'] as const) {
      if (input[k] !== undefined) out[k] = input[k]?.trim() || null;
    }
    for (const k of ['phone', 'whatsapp'] as const) {
      if (input[k] === undefined) continue;
      const raw = input[k]?.trim();
      if (!raw) { out[k] = null; continue; }
      const n = normalisePhone(raw);
      if (!n) throw new BadRequestException({ message: `Enter the ${k === 'phone' ? 'phone' : 'WhatsApp'} number with its country code, e.g. +91 98765 43210`, field: k });
      out[k] = n;
    }
    if (input.preferredMethod !== undefined) out.preferredMethod = input.preferredMethod;
    if (input.isPublic !== undefined) out.isPublic = input.isPublic;
    return out;
  }

  private conflict(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ConflictException({ message: 'This place already has a contact of that kind with the same label. Edit that one instead.', code: 'DUPLICATE_CONTACT' });
    }
    const msg = String((e as Error)?.message ?? '');
    if (msg.includes('contact_points_no_duplicates')) {
      throw new ConflictException({ message: 'This place already has a contact of that kind with the same label. Edit that one instead.', code: 'DUPLICATE_CONTACT' });
    }
    throw e;
  }

  private scopeWhere(clinicId: string, c: { branchId: string | null; doctorId: string | null }) {
    return { clinicId, branchId: c.branchId, doctorId: c.doctorId };
  }

  async create(a: Actor, input: ContactInput) {
    const scope = { branchId: input.branchId ?? null, doctorId: input.doctorId ?? null };
    if ((input.purpose === 'professional') !== !!scope.doctorId) {
      throw new BadRequestException(scope.doctorId ? "A doctor's contact uses the 'professional' kind" : "'professional' is only for a doctor's own contact");
    }
    const data = this.clean(input);
    if (!data.phone && !data.whatsapp && !data.email) throw new BadRequestException('Give a phone number, a WhatsApp number or an email');
    try {
      return await this.db.tenant(a.clinicId, async (tx) => {
        await this.assertCanEdit(tx, a, scope);
        const existing = await tx.contactPoint.count({ where: this.scopeWhere(a.clinicId, scope) });
        const isPrimary = input.isPrimary ?? existing === 0;
        if (isPrimary) await tx.contactPoint.updateMany({ where: { ...this.scopeWhere(a.clinicId, scope), isPrimary: true }, data: { isPrimary: false } });
        const c = await tx.contactPoint.create({ data: { ...(data as object), clinicId: a.clinicId, ...scope, purpose: input.purpose, isPrimary } as Prisma.ContactPointUncheckedCreateInput });
        await this.audit(tx, { clinicId: a.clinicId, contactId: c.id, actorUserId: a.userId, actorKind: 'member', action: 'create', after: snapshot(c), ip: a.ip });
        return this.view(c);
      });
    } catch (e) { this.conflict(e); }
  }

  async update(a: Actor, id: string, input: Partial<Omit<ContactInput, 'branchId' | 'doctorId'>>) {
    try {
      return await this.db.tenant(a.clinicId, async (tx) => {
        const before = await this.load(tx, a, id);
        await this.assertCanEdit(tx, a, before);
        if (input.purpose && (input.purpose === 'professional') !== !!before.doctorId) throw new BadRequestException("'professional' is only for a doctor's own contact");
        const data: Record<string, unknown> = this.clean(input);
        if (input.purpose) data.purpose = input.purpose;
        // A changed number is a new number: its verification is gone until it is confirmed again.
        if (data.phone !== undefined && data.phone !== before.phone) Object.assign(data, { phoneVerifiedAt: null, phoneVerifiedBy: null });
        if (data.whatsapp !== undefined && data.whatsapp !== before.whatsapp) Object.assign(data, { whatsappVerifiedAt: null, whatsappVerifiedBy: null });
        const next = { phone: before.phone, whatsapp: before.whatsapp, email: before.email, ...data };
        if (!next.phone && !next.whatsapp && !next.email) throw new BadRequestException('Keep at least a phone number, a WhatsApp number or an email');
        if (input.isPrimary === true) await tx.contactPoint.updateMany({ where: { ...this.scopeWhere(a.clinicId, before), isPrimary: true, id: { not: id } }, data: { isPrimary: false } });
        if (input.isPrimary !== undefined) data.isPrimary = input.isPrimary;
        const after = await tx.contactPoint.update({ where: { id }, data });
        await this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: 'update', before: snapshot(before), after: snapshot(after), ip: a.ip });
        return this.view(after);
      });
    } catch (e) { this.conflict(e); }
  }

  async remove(a: Actor, id: string) {
    return this.db.tenant(a.clinicId, async (tx) => {
      const before = await this.load(tx, a, id);
      await this.assertCanEdit(tx, a, before);
      await tx.contactPoint.delete({ where: { id } });
      await tx.doctor.updateMany({ where: { clinicId: a.clinicId, clinicContactId: id }, data: { clinicContactId: null } });
      if (before.isPrimary) {
        const next = await tx.contactPoint.findFirst({ where: this.scopeWhere(a.clinicId, before), orderBy: { createdAt: 'asc' } });
        if (next) await tx.contactPoint.update({ where: { id: next.id }, data: { isPrimary: true } });
      }
      await this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: 'delete', before: snapshot(before), ip: a.ip });
      return { deleted: true };
    });
  }

  async setPolicy(a: Actor, policy: 'doctor_choice' | 'clinic_only') {
    if (a.role !== Role.OWNER) throw new ForbiddenException('Only the owner can set the communication policy');
    return this.db.tenant(a.clinicId, async (tx) => {
      const before = await tx.clinic.findUniqueOrThrow({ where: { id: a.clinicId }, select: { doctorContactPolicy: true } });
      await tx.clinic.update({ where: { id: a.clinicId }, data: { doctorContactPolicy: policy } });
      await this.audit(tx, { clinicId: a.clinicId, contactId: null, actorUserId: a.userId, actorKind: 'member', action: 'policy', before: { doctorContactPolicy: before.doctorContactPolicy }, after: { doctorContactPolicy: policy }, ip: a.ip });
      return { doctorContactPolicy: policy };
    });
  }

  async doctorSettings(a: Actor, doctorId: string, input: { contactMode?: 'clinic' | 'own'; clinicContactId?: string | null; directEnquiries?: boolean; consultationPrefs?: string | null }) {
    return this.db.tenant(a.clinicId, async (tx) => {
      const d = (await this.assertCanEdit(tx, a, { doctorId }))!;
      if (input.clinicContactId) {
        const c = await tx.contactPoint.findFirst({ where: { id: input.clinicContactId, clinicId: a.clinicId, doctorId: null } });
        if (!c) throw new BadRequestException("Pick one of the clinic's own contacts");
      }
      const data = {
        contactMode: input.contactMode, clinicContactId: input.clinicContactId, directEnquiries: input.directEnquiries,
        consultationPrefs: input.consultationPrefs === undefined ? undefined : input.consultationPrefs?.trim() || null,
      };
      const after = await tx.doctor.update({ where: { id: doctorId }, data });
      const pick = (x: typeof d) => ({ contactMode: x.contactMode, clinicContactId: x.clinicContactId, directEnquiries: x.directEnquiries, consultationPrefs: x.consultationPrefs });
      await this.audit(tx, { clinicId: a.clinicId, contactId: null, actorUserId: a.userId, actorKind: 'member', action: 'doctor_settings', before: { doctorId, ...pick(d) }, after: { doctorId, ...pick(after) }, ip: a.ip });
      return pick(after);
    });
  }

  /** The organisation disputes a suspension, a revoked verification or a report. */
  async dispute(a: Actor, id: string, note: string) {
    return this.db.tenant(a.clinicId, async (tx) => {
      const c = await this.load(tx, a, id);
      await this.assertCanEdit(tx, a, c);
      const open = await tx.contactReport.findFirst({ where: { contactId: id, kind: 'dispute', status: 'open' } });
      if (open) throw new ConflictException('A dispute for this contact is already open');
      const r = await tx.contactReport.create({ data: { clinicId: a.clinicId, contactId: id, kind: 'dispute', reason: 'dispute', details: note, reporterUserId: a.userId } });
      await this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: 'dispute_opened', note, ip: a.ip });
      return { id: r.id, status: r.status };
    });
  }

  /** Change history for one contact, for its owner or doctor. */
  async history(a: Actor, id: string) {
    return this.db.tenant(a.clinicId, async (tx) => {
      const c = await tx.contactPoint.findFirst({ where: { id, clinicId: a.clinicId } });
      if (c) await this.assertCanEdit(tx, a, c);
      else if (a.role !== Role.OWNER) throw new NotFoundException('Contact not found');
      return tx.contactAudit.findMany({ where: { clinicId: a.clinicId, contactId: id }, orderBy: { at: 'desc' }, take: 200, select: { id: true, action: true, actorKind: true, actorUserId: true, before: true, after: true, note: true, at: true } });
    });
  }

  // ------------------------------------------------------------------ Verification

  async requestCode(a: Actor, id: string, channel: Channel) {
    const { target } = await this.db.tenant(a.clinicId, async (tx) => {
      const c = await this.load(tx, a, id);
      await this.assertCanEdit(tx, a, c);
      const target = channel === 'phone' ? c.phone : c.whatsapp;
      if (!target) throw new BadRequestException(`This contact has no ${channel === 'phone' ? 'phone' : 'WhatsApp'} number`);
      if (channel === 'phone' ? c.phoneVerifiedAt : c.whatsappVerifiedAt) throw new ConflictException({ message: 'This number is already verified', code: 'ALREADY_VERIFIED' });
      return { target };
    });
    if (!this.delivery.available(channel)) {
      throw new HttpException({ message: channel === 'phone' ? 'Phone verification by SMS is not set up yet. Please contact support.' : 'WhatsApp verification is not set up yet. Please contact support.', code: 'NOT_SET_UP' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    await this.limits.enforce(`contact-otp-org:${a.clinicId}`, 30, 60 * 60_000, 'Too many verification codes for this organisation. Try again in an hour.');
    const code = String(randomInt(100000, 1000000));
    await this.db.tenant(a.clinicId, async (tx) => {
      const last = await tx.contactVerification.findFirst({ where: { contactId: id, channel }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
      const wait = last ? Math.ceil((last.createdAt.getTime() + env.otpResendSeconds * 1000 - Date.now()) / 1000) : 0;
      if (wait > 0) throw new HttpException({ message: `Please wait ${wait} seconds before asking for another code.`, code: 'RESEND_COOLDOWN', retryAfter: wait }, HttpStatus.TOO_MANY_REQUESTS);
      const recent = await tx.contactVerification.count({ where: { contactId: id, channel, createdAt: { gt: new Date(Date.now() - MIN15) } } });
      if (recent >= 5) throw new HttpException({ message: 'Too many codes for this number. Try again in 15 minutes.', code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
      // Older codes stop working as soon as a new one is sent.
      await tx.contactVerification.updateMany({ where: { contactId: id, channel, consumedAt: null }, data: { consumedAt: new Date() } });
      await tx.contactVerification.create({
        data: { clinicId: a.clinicId, contactId: id, channel, target, codeHash: codeHash(id, channel, target, code), expiresAt: new Date(Date.now() + OTP_TTL_MS), requestedBy: a.userId },
      });
      await this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: `${channel}_code_sent`, after: { to: mask(target) }, ip: a.ip });
    });
    await this.delivery.send(channel, target, code);
    const out = { sent: true as const, channel, to: mask(target), expiresInSeconds: OTP_TTL_MS / 1000 };
    return env.otpDevMode ? { ...out, devCode: code } : out;
  }

  async confirmCode(a: Actor, id: string, channel: Channel, code: string) {
    await this.limits.enforce(`contact-otp-verify:${a.userId}`, 30, MIN15, 'Too many tries. Try again in 15 minutes.');
    const result = await this.db.tenant(a.clinicId, async (tx) => {
      const c = await this.load(tx, a, id);
      await this.assertCanEdit(tx, a, c);
      const target = channel === 'phone' ? c.phone : c.whatsapp;
      const v = target ? await tx.contactVerification.findFirst({ where: { contactId: id, channel, consumedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } }) : null;
      // Claim the try before comparing, so parallel guesses cannot exceed the limit.
      const claimed = v ? (await tx.contactVerification.updateMany({ where: { id: v.id, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } })).count === 1 : false;
      const ok = !!v && claimed && v.target === target
        && timingSafeEqual(Buffer.from(v.codeHash), Buffer.from(codeHash(id, channel, target!, code)));
      if (!ok) return { ok: false as const };
      await tx.contactVerification.update({ where: { id: v!.id }, data: { consumedAt: new Date() } });
      const at = new Date();
      const after = await tx.contactPoint.update({
        where: { id },
        data: channel === 'phone' ? { phoneVerifiedAt: at, phoneVerifiedBy: a.userId } : { whatsappVerifiedAt: at, whatsappVerifiedBy: a.userId },
      });
      await this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: `${channel}_verified`, before: snapshot(c), after: snapshot(after), ip: a.ip });
      return { ok: true as const, contact: this.view(after) };
    });
    if (!result.ok) {
      await this.db.tenant(a.clinicId, (tx) => this.audit(tx, { clinicId: a.clinicId, contactId: id, actorUserId: a.userId, actorKind: 'member', action: `${channel}_verify_failed`, ip: a.ip }));
      throw new BadRequestException({ message: 'That code is wrong or has expired. Request a new one.', code: 'INVALID_OTP' });
    }
    return result.contact;
  }

  // ------------------------------------------------------------------ Platform admin

  async adminList(f: { filter?: 'reported' | 'disputed' | 'suspended' | 'unverified' | 'all'; q?: string }) {
    const where: Prisma.ContactPointWhereInput = {};
    if (f.filter === 'suspended') where.suspendedAt = { not: null };
    if (f.filter === 'reported') where.reports = { some: { status: 'open', kind: 'report' } };
    if (f.filter === 'disputed') where.reports = { some: { status: 'open', kind: 'dispute' } };
    if (f.filter === 'unverified') where.OR = [{ phone: { not: null }, phoneVerifiedAt: null }, { whatsapp: { not: null }, whatsappVerifiedAt: null }];
    if (f.q) {
      const digits = f.q.replace(/\D/g, '');
      where.AND = [{ OR: [{ clinic: { name: { contains: f.q, mode: 'insensitive' } } }, ...(digits.length >= 4 ? [{ phone: { contains: digits } }, { whatsapp: { contains: digits } }] : [])] }];
    }
    const rows = await this.db.system((tx) => tx.contactPoint.findMany({
      where, orderBy: { updatedAt: 'desc' }, take: 200,
      include: {
        clinic: { select: { id: true, name: true, city: true } }, branch: { select: { name: true } }, doctor: { select: { name: true } },
        reports: { where: { status: 'open' }, select: { id: true, kind: true, reason: true, createdAt: true } },
      },
    }));
    return rows.map((c) => ({
      ...this.view(c), organization: c.clinic, branch: c.branch?.name ?? null, doctor: c.doctor?.name ?? null, openReports: c.reports,
    }));
  }

  async adminDetail(id: string) {
    return this.db.system(async (tx) => {
      const c = await tx.contactPoint.findUnique({ where: { id }, include: { clinic: { select: { id: true, name: true, city: true } }, branch: { select: { name: true } }, doctor: { select: { name: true } } } });
      if (!c) throw new NotFoundException('Contact not found');
      const [reports, history, codes] = await Promise.all([
        tx.contactReport.findMany({ where: { contactId: id }, orderBy: { createdAt: 'desc' }, take: 100, omit: { reporterKey: true } }),
        tx.contactAudit.findMany({ where: { contactId: id }, orderBy: { at: 'desc' }, take: 200 }),
        // When codes were sent and whether they were used. Never the codes or their hashes.
        tx.contactVerification.findMany({ where: { contactId: id }, orderBy: { createdAt: 'desc' }, take: 50, select: { channel: true, target: true, createdAt: true, expiresAt: true, attempts: true, consumedAt: true } }),
      ]);
      return {
        ...this.view(c), organization: c.clinic, branch: c.branch?.name ?? null, doctor: c.doctor?.name ?? null,
        reports, history, verificationAttempts: codes.map((v) => ({ ...v, target: mask(v.target) })),
      };
    });
  }

  private async adminChange(admin: AdminActor, id: string, action: string, note: string, data: Prisma.ContactPointUpdateInput) {
    return this.db.system(async (tx) => {
      const before = await tx.contactPoint.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Contact not found');
      const after = await tx.contactPoint.update({ where: { id }, data });
      await this.audit(tx, { clinicId: before.clinicId, contactId: id, actorUserId: admin.userId, actorKind: 'platform_admin', action, before: snapshot(before), after: snapshot(after), note, ip: admin.ip });
      await tx.platformAuditLog.create({ data: { userId: admin.userId, clinicId: before.clinicId, action: `contact_${action}`, ip: admin.ip, meta: { contactId: id, note } } });
      return this.view(after);
    });
  }

  /**
   * Admin actions never change an organisation's numbers or other details. They can only hide a
   * listing (suspend), show it again, or withdraw a verification so the owner must verify again.
   */
  suspend(admin: AdminActor, id: string, reason: string) {
    return this.adminChange(admin, id, 'suspend', reason, { suspendedAt: new Date(), suspendedReason: reason, suspendedBy: admin.userId });
  }

  reinstate(admin: AdminActor, id: string, note: string) {
    return this.adminChange(admin, id, 'reinstate', note, { suspendedAt: null, suspendedReason: null, suspendedBy: null });
  }

  revokeVerification(admin: AdminActor, id: string, channel: Channel, reason: string) {
    return this.adminChange(admin, id, `revoke_${channel}_verification`, reason,
      channel === 'phone' ? { phoneVerifiedAt: null, phoneVerifiedBy: null } : { whatsappVerifiedAt: null, whatsappVerifiedBy: null });
  }

  async resolveReport(admin: AdminActor, reportId: string, outcome: 'dismissed' | 'actioned', note: string) {
    return this.db.system(async (tx) => {
      const r = await tx.contactReport.findUnique({ where: { id: reportId } });
      if (!r) throw new NotFoundException('Report not found');
      if (r.status !== 'open') throw new ConflictException('This report is already resolved');
      const after = await tx.contactReport.update({ where: { id: reportId }, data: { status: outcome, resolvedBy: admin.userId, resolvedAt: new Date(), resolution: note } });
      await this.audit(tx, { clinicId: r.clinicId, contactId: r.contactId, actorUserId: admin.userId, actorKind: 'platform_admin', action: `${r.kind}_${outcome}`, note, ip: admin.ip });
      await tx.platformAuditLog.create({ data: { userId: admin.userId, clinicId: r.clinicId, action: `contact_${r.kind}_${outcome}`, ip: admin.ip, meta: { reportId, note } } });
      const { reporterKey: _k, ...out } = after;
      return out;
    });
  }

  /** Change history across all organisations, newest first. */
  adminAudit(clinicId?: string) {
    return this.db.system((tx) => tx.contactAudit.findMany({ where: clinicId ? { clinicId } : {}, orderBy: { at: 'desc' }, take: 300 }));
  }
}
