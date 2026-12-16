import type { MetadataRoute } from 'next';

/**
 * Search engines may list the public website. Private pages (dashboards, the patient portal,
 * admin, sign-in) are kept out with a "noindex" header instead of being listed here, so this
 * file does not hand anyone a map of private addresses. Neither is a lock: the API checks the
 * session, portal and role on every request.
 */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/', disallow: ['/api/'] } };
}
