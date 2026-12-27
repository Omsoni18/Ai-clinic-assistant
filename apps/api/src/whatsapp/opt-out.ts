import type { Tx } from '../db/prisma.service';
import { MessageDirection } from '../../generated/prisma/enums';

/** "STOP" (or UNSUBSCRIBE) and "START" as whole messages, typed or spoken. */
export function optWord(text: string): 'stop' | 'start' | null {
  const word = text.replace(/^\[voice note\] /, '').trim().toUpperCase();
  return ['STOP', 'UNSUBSCRIBE'].includes(word) ? 'stop' : word === 'START' ? 'start' : null;
}

/**
 * Held to the end of the transaction by a STOP or START and by a booking that adds a record on the
 * same number, so that whichever comes second sees what the first one saved.
 */
export async function lockNumber(tx: Tx, clinicId: string, waId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`opt-out:${clinicId}:${waId}`}))`;
}

/**
 * Whether the person on this number asked this organisation for silence. Their last STOP or START
 * counts even if nobody was registered on the number then; so does a record already set to silent.
 */
export async function wantsSilence(tx: Tx, clinicId: string, waId: string): Promise<boolean> {
  if (await tx.patient.count({ where: { clinicId, mobile: waId, remindersOptOut: true } })) return true;
  const last = await tx.message.findFirst({
    where: { conversation: { clinicId, waId }, direction: MessageDirection.IN, payload: { path: ['optSaved'], equals: true } },
    orderBy: { createdAt: 'desc' }, select: { content: true },
  });
  return !!last && optWord(last.content) === 'stop';
}
