import { createHmac, randomInt } from 'node:crypto';
import { categoryOf } from '../discovery/specialties';
import { env } from '../config/env';

/** The five portals on the login page. Choosing one is a request; the server decides what opens. */
export const PORTALS = ['patient', 'client', 'hospital', 'clinic', 'admin'] as const;
export type Portal = (typeof PORTALS)[number];

export type CodeType = 'HOSPITAL' | 'CLINIC' | 'CLIENT' | 'ADMIN';
export type OrgPortal = 'hospital' | 'clinic' | 'client';

/** Every code starts with its type, so people can tell them apart. The type is also checked on the server. */
export const PREFIX: Record<CodeType, string> = { HOSPITAL: 'HSP', CLINIC: 'CLN', CLIENT: 'CLT', ADMIN: 'ADM' };

/** Crockford base32: no I, L, O or U, so codes read aloud or copied by hand do not get confused. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BODY = 16; // 80 random bits

/** A new random code, e.g. HSP-7K2Q-9XWM-4D8T-B3NA. */
export function newCode(type: CodeType): string {
  let body = '';
  for (let i = 0; i < BODY; i++) body += ALPHABET[randomInt(ALPHABET.length)];
  return [PREFIX[type], body.slice(0, 4), body.slice(4, 8), body.slice(8, 12), body.slice(12)].join('-');
}

/**
 * The canonical form of what someone typed: capitals, no spaces or dashes, look-alike letters
 * mapped (O to 0, I and L to 1). A code typed without its prefix gets the prefix of the portal
 * it was typed into. Null when it cannot be a code at all.
 */
export function normalize(input: string, portalType: CodeType): string | null {
  let s = input.toUpperCase().replace(/[\s\-_.]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length === BODY) s = PREFIX[portalType] + s;
  if (s.length !== BODY + 3) return null;
  const prefix = s.slice(0, 3);
  // The prefix was mapped too (e.g. CLN stays CLN, but a typed "C1N" is fixed back).
  const fixed = (Object.values(PREFIX) as string[]).find((p) => p.replace(/O/g, '0').replace(/[IL]/g, '1') === prefix);
  if (!fixed) return null;
  const body = s.slice(3);
  if (![...body].every((c) => ALPHABET.includes(c))) return null;
  return fixed + body;
}

/** Keyed hash of a normalised code. Only this is stored. */
export function hashCode(normalized: string): string {
  return createHmac('sha256', env.accessCodePepper).update(`access-code:${normalized}`).digest('hex');
}

/** Which portal an organisation belongs to: hospital, clinic, or client (every other business). Each has its own code type. */
export function orgPortal(org: { specialty: string; facilityType: string }): OrgPortal {
  const c = categoryOf(org.specialty, org.facilityType);
  return c === 'hospital' ? 'hospital' : c === 'clinic' ? 'clinic' : 'client';
}

export const codeTypeFor = (portal: OrgPortal): 'HOSPITAL' | 'CLINIC' | 'CLIENT' =>
  portal === 'hospital' ? 'HOSPITAL' : portal === 'clinic' ? 'CLINIC' : 'CLIENT';

export const portalLabel = (portal: OrgPortal) => (portal === 'hospital' ? 'hospital' : portal === 'clinic' ? 'clinic' : 'client');

/**
 * True when staff of this organisation must enter its access code to open it. Every organisation
 * does: hospitals use a hospital code, clinics a clinic code and client businesses a client code.
 */
export const orgNeedsCode = (_org: { specialty: string; facilityType: string }) => true;

/** The sentence shown whenever a sign-in worked but the portal asked for is not this account's. */
export const PORTAL_DENIED = 'You do not have permission to access this portal. Please select an authorized account or contact your organization administrator.';
export const INVALID_CODE = 'That access code is not valid for this portal, or it has expired or been revoked.';
