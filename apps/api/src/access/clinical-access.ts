import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthContext } from '../common/auth';
import type { Tx } from '../db/prisma.service';
import { AppointmentStatus, Role } from '../../generated/prisma/enums';

/**
 * Who may see a patient's clinical record. Role alone is never enough:
 *
 * - Doctors (and owners who are also doctors here) see full clinical data only for patients
 *   they treat: an appointment (not cancelled) or a visit with one of their doctor profiles in
 *   this clinic, or a live emergency-access grant they asked for with a written reason.
 * - A clinic owner who is not a doctor runs the business, not the care: contact details only.
 *   Owning the clinic's subscription does not open medical records.
 * - Nurses see vitals and the basic profile (allergies, conditions) to prepare patients.
 * - Receptionists and accountants see contact details only.
 *
 * Everything here runs inside the clinic's row-level-security transaction, so another clinic's
 * patients cannot be reached at all.
 */
export type ClinicalLevel = 'full' | 'vitals' | 'contact';

export interface ClinicalAccess {
  level: ClinicalLevel;
  /** The doctor profiles this user has in this clinic. */
  doctorIds: string[];
  /** Why full access was given (or why not), for the audit log and the screen. */
  basis: 'treating_doctor' | 'emergency_access' | 'nurse' | 'no_care_relationship' | 'non_clinical_role';
  /** A doctor without a care relationship may ask for time-limited emergency access. */
  canRequestEmergency: boolean;
  emergencyUntil?: Date;
}

export async function myDoctorIds(tx: Tx, auth: Pick<AuthContext, 'clinicId' | 'userId'>): Promise<string[]> {
  const rows = await tx.doctor.findMany({ where: { clinicId: auth.clinicId, userId: auth.userId, active: true }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** A clinical actor is a doctor, or an owner with a doctor profile in this clinic. */
export async function isClinician(tx: Tx, auth: AuthContext): Promise<boolean> {
  if (auth.role !== Role.DOCTOR && auth.role !== Role.OWNER) return false;
  return (await myDoctorIds(tx, auth)).length > 0;
}

export async function clinicalAccess(tx: Tx, auth: AuthContext, patientId: string): Promise<ClinicalAccess> {
  if (auth.role === Role.NURSE) return { level: 'vitals', doctorIds: [], basis: 'nurse', canRequestEmergency: false };
  if (auth.role !== Role.DOCTOR && auth.role !== Role.OWNER) {
    return { level: 'contact', doctorIds: [], basis: 'non_clinical_role', canRequestEmergency: false };
  }
  const doctorIds = await myDoctorIds(tx, auth);
  if (!doctorIds.length) return { level: 'contact', doctorIds, basis: 'non_clinical_role', canRequestEmergency: false };

  const treats =
    (await tx.appointment.count({ where: { clinicId: auth.clinicId, patientId, doctorId: { in: doctorIds }, status: { not: AppointmentStatus.CANCELLED } } })) > 0 ||
    (await tx.visit.count({ where: { clinicId: auth.clinicId, patientId, doctorId: { in: doctorIds } } })) > 0;
  if (treats) return { level: 'full', doctorIds, basis: 'treating_doctor', canRequestEmergency: false };

  const grant = await tx.accessGrant.findFirst({
    where: { clinicId: auth.clinicId, userId: auth.userId, patientId, expiresAt: { gt: new Date() } },
    orderBy: { expiresAt: 'desc' },
  });
  if (grant) return { level: 'full', doctorIds, basis: 'emergency_access', canRequestEmergency: false, emergencyUntil: grant.expiresAt };
  return { level: 'contact', doctorIds, basis: 'no_care_relationship', canRequestEmergency: true };
}

/** Throws unless this user may see the patient's full clinical record. */
export async function requireFullClinical(tx: Tx, auth: AuthContext, patientId: string): Promise<ClinicalAccess> {
  const a = await clinicalAccess(tx, auth, patientId);
  if (a.level !== 'full') {
    throw new ForbiddenException({
      message: a.canRequestEmergency
        ? 'You are not treating this patient. Ask for emergency access with a reason if you need the record.'
        : 'Your role cannot see clinical records.',
      code: a.canRequestEmergency ? 'NO_CARE_RELATIONSHIP' : 'NOT_CLINICAL',
    });
  }
  return a;
}

/**
 * Who may work with a visit: its treating doctor, a doctor with full access to the patient,
 * or a nurse (vitals). Returns the visit's patient id; 404 when the visit is not in this clinic.
 */
export async function requireVisitAccess(tx: Tx, auth: AuthContext, visitId: string, need: 'read' | 'vitals') {
  const visit = await tx.visit.findFirst({ where: { id: visitId, clinicId: auth.clinicId }, select: { id: true, patientId: true, doctorId: true } });
  if (!visit) throw new NotFoundException('Visit not found');
  if (auth.role === Role.NURSE) return { visit, access: { level: 'vitals' as const } };
  if (need === 'vitals' && auth.role !== Role.DOCTOR && auth.role !== Role.OWNER) throw new ForbiddenException('Your role cannot do this');
  const access = await requireFullClinical(tx, auth, visit.patientId);
  return { visit, access };
}
