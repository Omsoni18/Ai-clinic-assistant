/**
 * Takes personal data out of text before it is logged. The app holds patient records, and error
 * messages from the database, JSON parsing and outside services can quote what was sent to them.
 *
 * This is a safety net, not permission to log records: names and free text cannot be recognised
 * reliably, so code must log ids and outcomes only.
 */
const RULES: [RegExp, string][] = [
  // Tokens and keys.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [hidden]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[token]'],
  [/\b(key|token|secret|password|authkey|access_token)=[^&\s"']+/gi, '$1=[hidden]'],
  // user:password in connection strings.
  [/(\w+:\/\/)[^\s/@]+@/g, '$1[hidden]@'],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]'],
  // JSON.parse quotes the text it could not read.
  [/(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)? is not valid JSON/g, '[text hidden] is not valid JSON'],
  // Postgres quotes the values of a broken unique key or constraint.
  [/(Key \([^)]*\))=\([^\n]*?\)(?= (?:already|is|conflicts|still)|$)/gm, '$1=([hidden])'],
  [/(Failing row contains )\([^\n]*\)/g, '$1([hidden])'],
  [/(invalid input (?:syntax|value)[^:\n]*): "[^\n]*"/g, '$1: "[hidden]"'],
];
/** Ids stay readable; the digits inside them are not phone numbers. */
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Ten or more digits, also with spaces, dashes or +91: phone, Aadhaar and card numbers. */
const LONG_NUMBER = /\+?\d(?:[ -]?\d){9,}/g;

export function scrub(text: string): string {
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  const parts: string[] = [];
  let at = 0;
  for (const m of out.matchAll(UUID)) {
    parts.push(out.slice(at, m.index).replace(LONG_NUMBER, '[number]'), m[0]);
    at = m.index + m[0].length;
  }
  parts.push(out.slice(at).replace(LONG_NUMBER, '[number]'));
  return parts.join('');
}
