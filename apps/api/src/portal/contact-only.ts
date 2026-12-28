import type { Tx } from '../db/prisma.service';

/**
 * Which of these patients were made by a booking whose account never proved this number with an
 * SMS code: an email account that typed it as a contact, or one whose own number is unverified.
 * Whoever holds the number gets no prescriptions, bills or portal access from it alone. Once the clinic changes the number itself,
 * it vouches for the new one and the record is an ordinary one.
 */
export async function contactOnly(tx: Tx, patients: { id: string; mobile: string }[]): Promise<Set<string>> {
  if (!patients.length) return new Set();
  const links = await tx.patientLink.findMany({
    where: { patientId: { in: patients.map((p) => p.id) }, method: 'booking' }, select: { patientId: true, userId: true, mobile: true },
  });
  if (!links.length) return new Set();
  // Only the account's own number, once a code sent to it was entered. A deleted account proves nothing.
  const proven = new Map((await tx.user.findMany({ where: { id: { in: links.map((l) => l.userId) }, mobileVerifiedAt: { not: null } }, select: { id: true, mobile: true } })).map((u) => [u.id, u.mobile]));
  const numberOf = new Map(patients.map((p) => [p.id, p.mobile]));
  return new Set(links.filter((l) => proven.get(l.userId) !== l.mobile && numberOf.get(l.patientId) === l.mobile).map((l) => l.patientId));
}
