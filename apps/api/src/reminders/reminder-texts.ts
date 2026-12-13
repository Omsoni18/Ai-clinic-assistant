import type { Choice } from '../whatsapp/whatsapp.sender';

/** Languages patients can choose. Anything else falls back to English. */
export type Lang = 'en' | 'hi' | 'gu';
export const lang = (l: string | null | undefined): Lang => (l === 'hi' || l === 'gu' ? l : 'en');

/** WhatsApp template language codes registered in Meta's WhatsApp Manager. */
export const TEMPLATE_LANG: Record<Lang, string> = { en: 'en', hi: 'hi', gu: 'gu' };

const LOCALE: Record<Lang, string> = { en: 'en-IN', hi: 'hi-IN', gu: 'gu-IN' };

/** "Mon, 14 Dec" in the patient's language, in IST. */
export function dayLabel(d: Date, l: Lang) {
  return new Intl.DateTimeFormat(LOCALE[l], { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(d);
}

/** "10:30 am" in the patient's language, in IST. */
export function timeLabel(d: Date, l: Lang) {
  return new Intl.DateTimeFormat(LOCALE[l], { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(d);
}

const fill = (t: string, p: string[]) => t.replace(/\{(\d)\}/g, (_, i) => p[Number(i) - 1] ?? '');

/**
 * Template bodies. Placeholders {1}…{5} match the variables of the WhatsApp template of the
 * same name, so the text shown in the inbox is what the patient receives. The README lists
 * the templates to register in Meta's WhatsApp Manager.
 */
const BODY = {
  appointment_reminder: {
    // {1} patient, {2} doctor, {3} clinic, {4} day, {5} time
    en: 'Hello {1}, this is a reminder of your appointment with {2} at {3} on {4} at {5}. Please confirm, or choose a new time.',
    hi: 'नमस्ते {1}, {3} में {2} के साथ आपका अपॉइंटमेंट {4} को {5} बजे है। कृपया पक्का करें या नया समय चुनें।',
    gu: 'નમસ્તે {1}, {3} માં {2} સાથે તમારી એપોઇન્ટમેન્ટ {4} ના રોજ {5} વાગ્યે છે. કૃપા કરીને કન્ફર્મ કરો અથવા નવો સમય પસંદ કરો.',
  },
  follow_up_reminder: {
    // {1} patient, {2} doctor, {3} clinic, {4} follow-up day
    en: 'Hello {1}, {2} at {3} asked you to come back for a follow-up on {4}. Tap below to book a time.',
    hi: 'नमस्ते {1}, {3} के {2} ने आपको {4} को फॉलो-अप के लिए बुलाया है। समय बुक करने के लिए नीचे टैप करें।',
    gu: 'નમસ્તે {1}, {3} ના {2} એ તમને {4} ના રોજ ફોલો-અપ માટે બોલાવ્યા છે. સમય બુક કરવા નીચે ટેપ કરો.',
  },
  follow_up_missed: {
    // {1} patient, {2} doctor, {3} clinic, {4} follow-up day
    en: 'Hello {1}, you were due for a follow-up with {2} at {3} on {4}. Would you like to book a visit?',
    hi: 'नमस्ते {1}, {3} में {2} के साथ आपका फॉलो-अप {4} को था। क्या आप विज़िट बुक करना चाहेंगे?',
    gu: 'નમસ્તે {1}, {3} માં {2} સાથે તમારું ફોલો-અપ {4} ના રોજ હતું. શું તમે વિઝિટ બુક કરવા માંગો છો?',
  },
  waitlist_offer: {
    // {1} patient, {2} doctor, {3} clinic, {4} day, {5} time
    en: 'Hello {1}, a time has opened up with {2} at {3} on {4} at {5}. Would you like it? It goes to the next person on the waitlist if we do not hear from you in 30 minutes.',
    hi: 'नमस्ते {1}, {3} में {2} के साथ {4} को {5} बजे का समय खाली हुआ है। क्या आप यह समय लेना चाहेंगे? 30 मिनट में जवाब न मिलने पर यह वेटलिस्ट के अगले व्यक्ति को दिया जाएगा।',
    gu: 'નમસ્તે {1}, {3} માં {2} સાથે {4} ના રોજ {5} વાગ્યાનો સમય ખાલી થયો છે. શું તમે આ સમય લેવા માંગો છો? 30 મિનિટમાં જવાબ ન મળે તો તે વેઇટલિસ્ટની આગલી વ્યક્તિને અપાશે.',
  },
  payment_link: {
    // {1} patient, {2} clinic, {3} bill number, {4} amount, {5} link, {6} days the link works
    en: 'Hello {1}, your bill {3} from {2} is {4}. Pay by UPI or card here: {5} The link works for {6} days.',
    hi: 'नमस्ते {1}, {2} का आपका बिल {3} {4} का है। UPI या कार्ड से यहाँ भुगतान करें: {5} यह लिंक {6} दिन तक चलेगा।',
    gu: 'નમસ્તે {1}, {2} નું તમારું બિલ {3} {4} નું છે. UPI અથવા કાર્ડથી અહીં ચુકવણી કરો: {5} આ લિંક {6} દિવસ ચાલશે.',
  },
  payment_receipt: {
    // {1} patient, {2} clinic, {3} amount, {4} bill number
    en: 'Hello {1}, {2} has received {3} for bill {4}. Thank you.',
    hi: 'नमस्ते {1}, {2} को बिल {4} के लिए {3} मिल गए हैं। धन्यवाद।',
    gu: 'નમસ્તે {1}, {2} ને બિલ {4} માટે {3} મળી ગયા છે. આભાર.',
  },
} as const;

export type TemplateName = keyof typeof BODY;

const BUTTONS: Record<string, Record<Lang, string>> = {
  confirm: { en: 'Confirm', hi: 'पक्का करें', gu: 'કન્ફર્મ કરો' },
  resched: { en: 'Change time', hi: 'समय बदलें', gu: 'સમય બદલો' },
  cancel: { en: 'Cancel', hi: 'रद्द करें', gu: 'રદ કરો' },
  book: { en: 'Book a time', hi: 'समय बुक करें', gu: 'સમય બુક કરો' },
  take: { en: 'Book it', hi: 'बुक करें', gu: 'બુક કરો' },
  skip: { en: 'Not this time', hi: 'यह समय नहीं', gu: 'આ સમય નહીં' },
  leave: { en: 'Leave waitlist', hi: 'वेटलिस्ट छोड़ें', gu: 'વેઇટલિસ્ટ છોડો' },
};

/** Buttons on a waitlist offer: book the slot, pass on it, or leave the waitlist. */
export function waitlistButtons(offerId: string, l: Lang): Choice[] {
  return (['take', 'skip', 'leave'] as const).map((k) => ({ id: `wl:${k}:${offerId}`, title: BUTTONS[k][l] }));
}

export function render(name: TemplateName, l: Lang, params: string[]) {
  return fill(BODY[name][l], params);
}

/**
 * A message as an approved WhatsApp template, so it reaches the patient even outside the
 * 24-hour window. Set WHATSAPP_TEMPLATE_<NAME> if it is registered under another name.
 */
export function templateMessage(name: TemplateName, l: Lang, params: string[], choices: Choice[] = []) {
  return {
    kind: 'template' as const,
    name: process.env[`WHATSAPP_TEMPLATE_${name.toUpperCase()}`] || name,
    language: TEMPLATE_LANG[l],
    // WhatsApp rejects template variables with new lines, tabs or more than four spaces in a row.
    params: params.map((p) => p.replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, '   ')),
    text: render(name, l, params),
    choices,
  };
}

export function appointmentButtons(appointmentId: string, l: Lang): Choice[] {
  return (['confirm', 'resched', 'cancel'] as const).map((k) => ({ id: `rem:${k}:${appointmentId}`, title: BUTTONS[k][l] }));
}

export function followUpButtons(prescriptionId: string, l: Lang): Choice[] {
  return [{ id: `rem:book:${prescriptionId}`, title: BUTTONS.book[l] }];
}

/** Replies to the one-tap buttons and to STOP/START. */
export const REPLY = {
  confirmed: {
    en: (day: string, time: string) => `Thank you, your appointment on ${day} at ${time} is confirmed. See you then.`,
    hi: (day: string, time: string) => `धन्यवाद, ${day} को ${time} बजे का आपका अपॉइंटमेंट पक्का है।`,
    gu: (day: string, time: string) => `આભાર, ${day} ના રોજ ${time} વાગ્યાની તમારી એપોઇન્ટમેન્ટ કન્ફર્મ છે.`,
  },
  cancelled: {
    en: 'Your appointment is cancelled. Message us any time to book again.',
    hi: 'आपका अपॉइंटमेंट रद्द कर दिया गया है। दोबारा बुक करने के लिए कभी भी मैसेज करें।',
    gu: 'તમારી એપોઇન્ટમેન્ટ રદ કરવામાં આવી છે. ફરી બુક કરવા માટે ગમે ત્યારે મેસેજ કરો.',
  },
  notActive: {
    en: 'This appointment is no longer active. Message us if you would like to book a new one.',
    hi: 'यह अपॉइंटमेंट अब सक्रिय नहीं है। नया अपॉइंटमेंट बुक करने के लिए मैसेज करें।',
    gu: 'આ એપોઇન્ટમેન્ટ હવે સક્રિય નથી. નવી એપોઇન્ટમેન્ટ બુક કરવા મેસેજ કરો.',
  },
  waitlistBooked: {
    en: (day: string, time: string, token: number) => `Done. Your appointment is booked for ${day} at ${time}, token ${token}.`,
    hi: (day: string, time: string, token: number) => `हो गया। आपका अपॉइंटमेंट ${day} को ${time} बजे बुक है, टोकन ${token}।`,
    gu: (day: string, time: string, token: number) => `થઈ ગયું. તમારી એપોઇન્ટમેન્ટ ${day} ના રોજ ${time} વાગ્યે બુક છે, ટોકન ${token}.`,
  },
  waitlistGone: {
    en: 'Sorry, that time has just been taken. You are still on the waitlist and we will message you if another time opens up.',
    hi: 'माफ़ कीजिए, यह समय अभी-अभी किसी और ने ले लिया। आप वेटलिस्ट पर हैं, दूसरा समय खाली होने पर हम मैसेज करेंगे।',
    gu: 'માફ કરશો, આ સમય હમણાં જ કોઈએ લઈ લીધો. તમે વેઇટલિસ્ટ પર છો, બીજો સમય ખાલી થશે તો અમે મેસેજ કરીશું.',
  },
  waitlistSkipped: {
    en: 'Okay. You are still on the waitlist and we will message you if another time opens up.',
    hi: 'ठीक है। आप वेटलिस्ट पर हैं, दूसरा समय खाली होने पर हम मैसेज करेंगे।',
    gu: 'સારું. તમે વેઇટલિસ્ટ પર છો, બીજો સમય ખાલી થશે તો અમે મેસેજ કરીશું.',
  },
  waitlistLeft: {
    en: 'You are off the waitlist. Message us any time to book.',
    hi: 'आपको वेटलिस्ट से हटा दिया गया है। बुक करने के लिए कभी भी मैसेज करें।',
    gu: 'તમને વેઇટલિસ્ટમાંથી કાઢી નાખ્યા છે. બુક કરવા ગમે ત્યારે મેસેજ કરો.',
  },
  waitlistClosed: {
    en: 'This offer is no longer open. Message us if you would like to book.',
    hi: 'यह ऑफ़र अब खुला नहीं है। बुक करने के लिए मैसेज करें।',
    gu: 'આ ઑફર હવે ખુલ્લી નથી. બુક કરવા મેસેજ કરો.',
  },
  stopped: {
    en: 'You will no longer get automatic reminders from this clinic. Reply START to turn them back on.',
    hi: 'अब आपको इस क्लिनिक से अपने-आप रिमाइंडर नहीं मिलेंगे। दोबारा चालू करने के लिए START लिखें।',
    gu: 'હવે તમને આ ક્લિનિક તરફથી આપમેળે રિમાઇન્ડર નહીં મળે. ફરી ચાલુ કરવા START લખો.',
  },
  started: {
    en: 'Reminders are on again. Reply STOP at any time to turn them off.',
    hi: 'रिमाइंडर फिर से चालू हैं। बंद करने के लिए कभी भी STOP लिखें।',
    gu: 'રિમાઇન્ડર ફરી ચાલુ છે. બંધ કરવા ગમે ત્યારે STOP લખો.',
  },
};
