/** An Indian mobile number, with or without 91: the same rule the server uses. Text with letters is not one. */
export const isMobile = (v: string) => !/[^\d\s()+.-]/.test(v) && /^(91)?[6-9]\d{9}$/.test(v.replace(/\D/g, ''));
