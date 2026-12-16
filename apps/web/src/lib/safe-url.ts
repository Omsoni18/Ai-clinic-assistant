/**
 * Links that come from data (a clinic's map link, a website, a document) are opened only when they
 * are http(s). A javascript: or data: link would run script in this site when clicked.
 */
export function safeHref(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}
