/** An Indian mobile number, with or without 91: the same rule the server uses. */
export const isMobile = (v: string) => /^(91)?[6-9]\d{9}$/.test(v.replace(/\D/g, ''));
