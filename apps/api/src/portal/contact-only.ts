import type { Tx } from '../db/prisma.service';

/**
 * Which of these patients were made by someone who signed in with only an email and typed this
 * number as a contact. The number was never shown to be theirs, so whoever holds it gets no
 * prescriptions, bills or portal access from it alone. Once the clinic changes the number itself,
 * it vouches for the new one and the record is an ordinary one.
 */
export async function contactOnly(tx: Tx, patients: { id: string; mobile: string }[]): Promise<Set<string>> {
  if (!patients.length) return new Set();
  const links = await tx.patientLink.findMany({
    where: { patientId: { in: patients.map((p) => p.id) }, method: 'booking' }, select: { patientId: true, userId: true, mobile: true },
  });
  if (!links.length) return new Set();
  // An account that no longer exists proves nothing either.
  const hasMobile = new Set((await tx.user.findMany({ where: { id: { in: links.map((l) => l.userId) }, mobile: { not: null } }, select: { id: true } })).map((u) => u.id));
  const numberOf = new Map(patients.map((p) => [p.id, p.mobile]));
  return new Set(links.filter((l) => !hasMobile.has(l.userId) && numberOf.get(l.patientId) === l.mobile).map((l) => l.patientId));
}
