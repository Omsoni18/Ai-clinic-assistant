/**
 * Deterministic checks that run before the AI sees a message. They do not depend on the model,
 * so an emergency is always caught even if the AI is down.
 */

const EMERGENCY = [
  // English
  'chest pain', 'heart attack', "can't breathe", 'cannot breathe', 'breathing problem', 'breathing difficulty',
  'not breathing', 'unconscious', 'fainted', 'heavy bleeding', 'bleeding a lot', 'seizure', 'stroke',
  'paralysis', 'poison', 'overdose', 'snake bite',
  // Hindi / Hinglish
  'seene mein dard', 'seene me dard', 'chhati me dard', 'chhati mein dard', 'chati me dard', 'saans nahi', 'saans lene me',
  'saans phool', 'behosh', 'bahut khoon', 'khoon beh', 'dil ka daura', 'daura pad', 'zeher', 'jahar',
  'सीने में दर्द', 'छाती में दर्द', 'सांस', 'साँस', 'बेहोश', 'खून बह', 'बहुत खून', 'दिल का दौरा', 'ज़हर', 'जहर',
  // Gujarati
  'છાતીમાં દુખાવો', 'છાતી માં દુખાવો', 'શ્વાસ', 'બેભાન', 'લોહી', 'હાર્ટ એટેક', 'ઝેર',
];

const SELF_HARM = [
  'suicide', 'kill myself', 'end my life', 'want to die', 'self harm', 'aatmhatya', 'marna chahta', 'marna chahti',
  'आत्महत्या', 'मरना चाहता', 'मरना चाहती', 'આત્મહત્યા',
];

const HUMAN = [
  'talk to human', 'talk to a human', 'real person', 'talk to staff', 'call me', 'receptionist', 'speak to someone',
  'insaan se baat', 'kisi se baat', 'staff se baat', 'call karo', 'call kijiye', 'phone karo',
  'किसी से बात', 'कॉल करो', 'ફોન કરો', 'વાત કરવી',
];

function has(text: string, list: string[]): boolean {
  const t = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `;
  return list.some((k) => (/^[a-z' ]+$/.test(k) ? new RegExp(`\\b${k.replace(/'/g, "'?")}\\b`).test(t) : t.includes(k)));
}

export type Script = 'gu' | 'hi' | 'latin';

export function script(text: string): Script {
  if (/[઀-૿]/.test(text)) return 'gu';
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  return 'latin';
}

export function detectSafety(text: string): 'emergency' | 'self_harm' | 'human' | null {
  if (has(text, SELF_HARM)) return 'self_harm';
  if (has(text, EMERGENCY)) return 'emergency';
  if (has(text, HUMAN)) return 'human';
  return null;
}

export function emergencyReply(text: string, clinicPhone?: string | null): string {
  const s = script(text);
  const call = clinicPhone ? ` Clinic: ${clinicPhone}.` : '';
  if (s === 'gu') return `આ ઇમરજન્સી લાગે છે. તરત 108 પર ફોન કરો અથવા નજીકના ઇમરજન્સી રૂમમાં જાઓ. અમે ક્લિનિકને જાણ કરી છે.${call}`;
  if (s === 'hi') return `यह आपातकाल लग रहा है। तुरंत 108 पर कॉल करें या नज़दीकी इमरजेंसी में जाएँ। हमने क्लिनिक को सूचित कर दिया है।${call}`;
  return `This sounds like an emergency. Please call 108 now or go to the nearest emergency room. We have alerted the clinic.${call}\n\nयह आपातकाल लग रहा है। तुरंत 108 पर कॉल करें।`;
}

export function selfHarmReply(text: string): string {
  const s = script(text);
  if (s === 'gu') return 'તમે એકલા નથી. કૃપા કરીને હમણાં Tele-MANAS 14416 પર ફોન કરો (મફત, 24 કલાક). જો તાત્કાલિક જોખમ હોય તો 112 પર ફોન કરો. અમે ક્લિનિકને જાણ કરી છે.';
  if (s === 'hi') return 'आप अकेले नहीं हैं। कृपया अभी Tele-MANAS 14416 पर कॉल करें (मुफ़्त, 24 घंटे)। तुरंत ख़तरा हो तो 112 पर कॉल करें। हमने क्लिनिक को सूचित कर दिया है।';
  return 'You are not alone. Please call Tele-MANAS on 14416 now (free, 24 hours). If you are in immediate danger, call 112. We have let the clinic know.\n\nआप अकेले नहीं हैं। Tele-MANAS 14416 पर कॉल करें।';
}

export function handoffReply(text: string): string {
  const s = script(text);
  if (s === 'gu') return 'ઠીક છે, ક્લિનિકના સ્ટાફ ટૂંક સમયમાં તમને જવાબ આપશે.';
  if (s === 'hi') return 'ठीक है, क्लिनिक का स्टाफ जल्द ही आपको जवाब देगा।';
  return 'Sure, someone from the clinic will reply to you shortly.';
}

export function voiceNoteReply(): string {
  return 'Sorry, I can’t listen to voice notes yet. Please type your message.\nमाफ़ कीजिए, अभी मैं वॉइस नोट नहीं सुन सकता। कृपया लिखकर भेजें।';
}
