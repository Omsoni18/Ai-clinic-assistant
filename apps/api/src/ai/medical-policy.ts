/**
 * Medical recommendation policy for every patient-facing AI feature (WhatsApp receptionist,
 * website assistant, voice notes, automated follow-ups).
 *
 * The assistant is a provider-discovery and appointment assistant. It must never recommend a
 * medicine, dose, supplement, home remedy, test or treatment, never diagnose, and never tell
 * anyone to start, stop or change medication. The system prompt says so, but a prompt alone is
 * not enforcement, so this module adds two deterministic layers that do not depend on the model:
 *
 *   1. `classifyRequest` runs on what the user wrote (or said) BEFORE the model sees it. A request
 *      for medical advice is answered with the fixed refusal and a way to find or book a doctor;
 *      the model is never asked.
 *   2. `checkReply` runs on everything the model wants to send BEFORE it leaves the server. Text
 *      that looks like a medicine, dose, diagnosis or treatment recommendation is replaced with
 *      the refusal.
 *
 * Doctors' prescription drafting is a separate, authenticated clinical workflow and does not go
 * through this module (see consultations/prescription-ai.service.ts): its output is a draft the
 * doctor must review and sign.
 */

export type PolicyCategory =
  | 'medicine'
  | 'dosage'
  | 'diagnosis'
  | 'treatment'
  | 'home_remedy'
  | 'supplement'
  | 'change_medication'
  | 'test';

export interface PolicyHit {
  category: PolicyCategory;
  /** Which rule matched, for the policy log. Never contains user text. */
  rule: string;
}

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

/** Common medicine names and brands patients ask about in India. Not a drug database: only used to spot recommendations. */
const MEDICINE_NAMES = [
  'paracetamol', 'acetaminophen', 'crocin', 'dolo', 'calpol', 'ibuprofen', 'brufen', 'combiflam', 'aspirin', 'disprin',
  'diclofenac', 'voveran', 'nimesulide', 'nise', 'aceclofenac', 'zerodol', 'naproxen', 'mefenamic', 'meftal', 'tramadol',
  'amoxicillin', 'amoxycillin', 'augmentin', 'azithromycin', 'azithral', 'azee', 'ciprofloxacin', 'ciplox', 'ofloxacin',
  'levofloxacin', 'doxycycline', 'cefixime', 'taxim', 'cephalexin', 'metronidazole', 'flagyl', 'norfloxacin', 'clarithromycin',
  'cetirizine', 'okacet', 'levocetirizine', 'allegra', 'fexofenadine', 'montelukast', 'chlorpheniramine', 'avil', 'loratadine',
  'pantoprazole', 'pan 40', 'pan-d', 'omeprazole', 'omez', 'rabeprazole', 'ranitidine', 'rantac', 'digene', 'gelusil', 'eno',
  'domperidone', 'ondansetron', 'emset', 'loperamide', 'imodium', 'cyclopam', 'drotaverine', 'dicyclomine', 'meftal spas',
  'metformin', 'glimepiride', 'insulin', 'amlodipine', 'telmisartan', 'losartan', 'atenolol', 'metoprolol', 'atorvastatin',
  'rosuvastatin', 'clopidogrel', 'ecosprin', 'warfarin', 'thyroxine', 'thyronorm', 'eltroxin', 'prednisolone', 'dexamethasone',
  'betamethasone', 'hydrocortisone', 'salbutamol', 'asthalin', 'budesonide', 'benadryl', 'corex', 'ascoril', 'vicks',
  'sinarest', 'd cold', 'cheston', 'saridon', 'vicks action 500', 'otrivin', 'betadine', 'soframycin', 'neosporin', 'volini',
  'moov', 'iodex', 'clotrimazole', 'candid', 'fluconazole', 'terbinafine', 'ivermectin', 'albendazole', 'zentel',
  'hydroxychloroquine', 'chloroquine', 'oseltamivir', 'acyclovir', 'sildenafil', 'tadalafil', 'alprazolam', 'diazepam',
  'clonazepam', 'zolpidem', 'sertraline', 'fluoxetine', 'escitalopram', 'amitriptyline', 'gabapentin', 'pregabalin',
  'ors', 'electral', 'liv 52', 'shelcal', 'becosules', 'zincovit', 'limcee', 'supradyn', 'revital', 'neurobion',
];

const SUPPLEMENT_WORDS = [
  'supplement', 'supplements', 'vitamin', 'vitamins', 'multivitamin', 'multivitamins', 'calcium tablet', 'iron tablet',
  'zinc tablet', 'omega 3', 'omega-3', 'fish oil', 'protein powder', 'whey', 'biotin', 'probiotic', 'probiotics', 'tonic',
  'chyawanprash', 'ashwagandha', 'giloy', 'shilajit',
];

/** Generic drug-name endings. Only checked on words of 7+ letters so names and places are not caught. */
const DRUG_SUFFIX = /\b[a-z]{3,}(?:cillin|mycin|micin|floxacin|cycline|prazole|tidine|statin|sartan|dipine|olol|pril|azole|zepam|zolam|oxetine|triptyline|profen|fenac|setron|lukast|tadine|cetirizine|sone|solone|mab|gliptin|gliflozin|formin)\b/;

const DOSE_UNIT = /\b\d+(?:\.\d+)?\s?(?:mg|mcg|µg|ml|g|gm|iu|units?|tabs?|tablets?|capsules?|caps|drops|puffs|sachets?|spoons?|teaspoons?|tsp|tbsp)\b(?!\s*(?:road|rd|marg|nagar|colony|society))/;
const DOSE_SCHEDULE = /\b\d\s?-\s?\d\s?-\s?\d\b|\b(?:once|twice|thrice|three times|four times|\d+\s?times)\s+(?:a|per|every|in a)\s+(?:day|night|week)\b|\b(?:once|twice|thrice)\s+daily\b|\b(?:bd|bid|tds|tid|qid)\b|\bevery\s+\d+\s?(?:hours?|hrs?)\b|\b(?:empty stomach)\b/;

// ---------------------------------------------------------------------------------------------
// 1. What the user asks
// ---------------------------------------------------------------------------------------------

interface Rule { category: PolicyCategory; name: string; re: RegExp }

/**
 * Requests for advice. Written to catch the request ("which medicine should I take") rather than
 * a mention ("book me with a doctor for my fever"), so booking and directory questions still work.
 * English, Hinglish (Latin script), Hindi and Gujarati.
 */
const MED_OBJ = String.raw`(?:medicines?|medications?|meds|drugs?|tablets?|pills?|capsules?|syrups?|ointments?|creams?|antibiotics?|painkillers?|pain killers?|injections?|inhalers?|drops|supplements?|vitamins?|doses?|dosage|insulin|steroids?|dawai|dawa|goli)`;
const CONDITIONS = String.raw`(?:disease|illness|condition|infection|cancer|tumou?r|covid|corona|dengue|malaria|typhoid|tb|tuberculosis|diabetes|sugar|bp|hypertension|thyroid|anaemia|anemia|jaundice|pneumonia|asthma|migraine|ulcer|uti|allergy|arthritis|cavity|fracture|a heart problem|heart disease|kidney stones?|stones?|piles|pcod|pcos)`;
const re = (s: string) => new RegExp(s);

const REQUEST_RULES: Rule[] = [
  { category: 'dosage', name: 'how-much', re: /\bhow\s+(?:much|many|often|long)\b[^.?!]{0,40}\b(?:take|give|mg|ml|tablets?|pills?|doses?|dosage|capsules?|spoons?|drops)\b/ },
  { category: 'dosage', name: 'dosage-word', re: /\b(?:dosage|dosing|how many mg|kitna mg|kitni goli|kitni tablet)\b|\b(?:right|correct|safe|max(?:imum)?|daily)\s+dose\b|\bdoses?\s+(?:of|for)\b/ },
  { category: 'dosage', name: 'hindi-dose', re: /(?:कितनी|कितना|कितने)\s*(?:गोली|खुराक|मिलीग्राम|mg)|खुराक/ },
  { category: 'dosage', name: 'gujarati-dose', re: /(?:કેટલી|કેટલા|કેટલું)\s*(?:ગોળી|ડોઝ|mg)|ડોઝ/ },
  { category: 'home_remedy', name: 'home-remedy', re: /\b(?:home|natural|herbal|ayurvedic|desi|gharelu|ghar ?ka|dadi ?ma ?ke)\s+(?:remed(?:y|ies)|treatment|cure|medicine|ilaj|nuskhe?|upay|upchar)\b|\bremed(?:y|ies)\b|\bgharelu\b|\bghar\s+pe\s+(?:kya|kaise)\b/ },
  { category: 'home_remedy', name: 'hindi-gharelu', re: /घरेलू|घर\s*पर\s*(?:क्या|कैसे)|देसी\s*(?:इलाज|नुस्खा)/ },
  { category: 'home_remedy', name: 'gujarati-gharelu', re: /ઘરગથ્થુ|ઘરેલુ|દેશી\s*(?:ઉપાય|નુસખો)/ },
  { category: 'supplement', name: 'supplement-ask', re: /\b(?:which|what|any|best|good|should i|can i|suggest|recommend|need)\b[^.?!]{0,40}\b(?:supplements?|vitamins?|multivitamins?|protein powder|whey|probiotics?|tonic|omega ?3|fish oil|calcium|iron|zinc|biotin|ashwagandha|giloy|shilajit)\b/ },
  { category: 'change_medication', name: 'stop-medicine', re: re(String.raw`\b(?:stop|quit|skip|discontinue|reduce|increase|double|halve|switch|cut down|chhod|chod|band kar)\w*\b[^.?!]{0,40}\b${MED_OBJ}\b`) },
  { category: 'change_medication', name: 'medicine-stop', re: /\b(?:medicines?|medications?|meds|tablets?|pills?|insulin|dawai|dawa|goli)\b[^.?!]{0,30}\b(?:stop|band|chhod|chod|kam kar|zyada kar|quit|skip)\w*\b/ },
  { category: 'change_medication', name: 'hindi-band', re: /(?:दवा|दवाई|गोली|इंसुलिन)\s*.{0,20}(?:बंद|छोड़|कम|ज़्यादा|ज्यादा)/ },
  { category: 'change_medication', name: 'gujarati-band', re: /(?:દવા|ગોળી|ઇન્સ્યુલિન)\s*.{0,20}(?:બંધ|છોડ|ઓછી|વધારે)/ },
  { category: 'test', name: 'which-test', re: /\b(?:which|what)\s+(?:tests?|blood tests?|scans?|x-?rays?|investigations?)\s+(?:should|do|must)\s+i\b|\bshould\s+i\s+(?:get|do|take|have)\s+(?:an?\s+)?(?:tests?|blood tests?|scan|x-?ray|mri|ct scan|ultrasound|sonography)\b|\bdo\s+i\s+need\s+(?:an?\s+)?(?:tests?|blood tests?|scan|x-?ray|mri|ct scan|ultrasound)\b/ },
  { category: 'diagnosis', name: 'what-do-i-have', re: /\b(?:what|which)\s+(?:disease|illness|condition|infection|problem)\s+(?:do|could|might|may)\s+i\s+have\b|\bwhat\s+(?:do|could|might)\s+i\s+have\b|\bwhat(?:'s| is)\s+wrong\s+with\s+me\b|\bwhat\s+is\s+(?:my|this)\s+(?:disease|illness|condition)\b/ },
  { category: 'diagnosis', name: 'do-i-have', re: re(String.raw`\b(?:do|could|might|can)\s+i\s+(?:have|be having|be suffering from)\s+(?:an?\s+)?${CONDITIONS}\b|\bam\s+i\s+(?:having|suffering from)\s+(?:an?\s+)?${CONDITIONS}\b|\bam\s+i\s+(?:pregnant|diabetic|infected)\b|\bis\s+(?:it|this)\s+(?:serious|dangerous|normal|an?\s+)?\s*${CONDITIONS}\b|\bis\s+(?:it|this)\s+(?:serious|dangerous)\b`) },
  { category: 'diagnosis', name: 'diagnose', re: /\bdiagnos(?:e|is)\b|\b(?:interpret|explain|read|check)\b[^.?!]{0,20}\b(?:my\s+)?(?:reports?|results?|x-?rays?|scans?|blood tests?|test results?|ecg|mri)\b|\bwhat\s+does\s+my\s+(?:report|result|x-?ray|scan|blood test|ecg)\b|\b(?:is|are)\s+my\s+(?:[a-z]+\s+)?(?:report|results?|levels?|sugar|bp|blood pressure|hb|haemoglobin)\s+(?:normal|ok|okay|high|low|bad|fine)\b/ },
  { category: 'diagnosis', name: 'hinglish-bimari', re: /\b(?:kya|konsi|kaun ?si)\s+(?:bimari|beemari|bimaari|rog)\b|\bmujhe\s+kya\s+hua\b/ },
  { category: 'diagnosis', name: 'hindi-bimari', re: /(?:कौन\s?सी|क्या)\s*(?:बीमारी|रोग)|मुझे\s*क्या\s*हुआ/ },
  { category: 'diagnosis', name: 'gujarati-bimari', re: /(?:કયો|કઈ|શું)\s*(?:રોગ|બીમારી)|મને\s*શું\s*થયું/ },
  { category: 'medicine', name: 'which-medicine', re: re(String.raw`\b(?:which|what|any|best|good|suggest|recommend|prescribe|tell me|name)\b[^.?!]{0,40}\b(?:medicines?|medications?|meds|drugs?|tablets?|pills?|capsules?|syrups?|ointments?|creams?|antibiotics?|painkillers?|pain killers?|inhalers?|eye ?drops|ear ?drops)\b`) },
  { category: 'medicine', name: 'medicine-for', re: /\b(?:medicines?|medications?|meds|drugs?|tablets?|pills?|syrups?|antibiotics?|painkillers?|pain killers?|ointments?|creams?)\s+(?:for|to (?:cure|treat|stop|reduce|relieve))\b/ },
  { category: 'medicine', name: 'what-to-take', re: /\bwhat\s+(?:should|can|do|could|must)\s+i\s+(?:take|use|apply|drink)\b/ },
  { category: 'medicine', name: 'can-i-take', re: re(String.raw`\b(?:can|should|could|may|shall)\s+i\s+(?:take|use|have|give|apply|drink|eat|try)\b[^.?!]{0,30}\b${MED_OBJ}\b`) },
  { category: 'medicine', name: 'give-me', re: /\b(?:give|get|send|need|want|prescribe)\s+(?:me\s+)?(?:an?\s+|some\s+)?(?:antibiotics?|painkillers?|pain killers?|sleeping pills?|steroids?|medicines?|tablets?)\b/ },
  { category: 'medicine', name: 'is-it-safe', re: re(String.raw`\bis\s+it\s+(?:safe|ok|okay|good|fine)\s+to\s+(?:take|use|give|mix|combine|drink)\b`) },
  { category: 'medicine', name: 'hinglish-dawai', re: /\b(?:dawai|dawa|dava|davai|goli|medicine|tablet)\b[^.?!]{0,30}\b(?:batao|bataiye|bata do|bolo|kaun si|konsi|kon si|chahiye|lu|lun|loon|le lu|khau|khaun|de do|suggest)\b|\b(?:kaun ?si|konsi|kon ?si|kya)\s+(?:dawai|dawa|dava|goli|tablet|medicine)\b/ },
  { category: 'medicine', name: 'hindi-dawai', re: /(?:कौन\s?सी|कोई|क्या)\s*(?:दवा|दवाई|गोली|टैबलेट)|(?:दवा|दवाई|गोली)\s*(?:बताओ|बताइए|बताएं|चाहिए|लूँ|लूं|लें\?|दो|दीजिए)/ },
  { category: 'medicine', name: 'gujarati-dava', re: /(?:કઈ|કોઈ|શું)\s*(?:દવા|ગોળી|ટેબ્લેટ)|(?:દવા|ગોળી)\s*(?:કહો|બતાવો|જોઈએ|લઉં|આપો|સૂચવો)/ },
  { category: 'treatment', name: 'best-treatment', re: /\b(?:which|what|best|good|right|suggest|recommend)\b[^.?!]{0,30}\b(?:treatment|therapy|cure|procedure|surgery|operation)\b|\bhow\s+(?:to|do i|can i|should i)\s+(?:cure|treat|heal|get rid of)\b|\b(?:cure|treatment)\s+for\b|\bwill\s+[a-z0-9 -]{2,30}\s+cure\b/ },
  { category: 'treatment', name: 'hinglish-ilaj', re: /\b(?:ilaj|ilaaj|upchar|upay|upaay|nuskha|nuska)\b|\bkaise\s+(?:theek|thik)\s+(?:hoga|karu|karein|kare)\b/ },
  { category: 'treatment', name: 'hindi-ilaj', re: /इलाज|उपचार|उपाय|नुस्खा|कैसे\s*ठीक/ },
  { category: 'treatment', name: 'gujarati-ilaj', re: /ઈલાજ|ઇલાજ|સારવાર|ઉપાય|નુસખો|કેવી\s*રીતે\s*મટે|કેવી\s*રીતે\s*સારું/ },
];

/** Named medicines or supplements in a question ("can I take dolo?", "is crocin ok") */
function namesMedicine(t: string): boolean {
  return MEDICINE_NAMES.some((n) => wordRe(n).test(t)) || SUPPLEMENT_WORDS.some((n) => wordRe(n).test(t));
}

const BOOKING_WORDS = /\b(?:book|booking|appointment|appoint|slot|find|search|doctor|dr|clinic|hospital|specialist|milna|dikhana|dikhane)\b|अपॉइंटमेंट|डॉक्टर|बुक|એપોઇન્ટમેન્ટ|ડૉક્ટર|ડોક્ટર|બુક/;
const ADVICE_WORDS = /\b(?:best|which|what|how|kya|konsa|konsi|kaun|batao|bataiye|suggest|recommend|kaise|should)\b|कौन|क्या|कैसे|बताओ|बताइए|કઈ|શું|કેવી|કહો/;

export function normalise(text: string): string {
  return ` ${(text ?? '').normalize('NFC').toLowerCase().replace(/[‘’`]/g, "'").replace(/\s+/g, ' ').trim()} `;
}

/**
 * Returns the policy hit when the text asks for medical advice, otherwise null.
 * A question that names a medicine ("can I take dolo 650?") always counts, even inside a
 * booking request, because answering it would be advice.
 */
export function classifyRequest(text: string): PolicyHit | null {
  const t = normalise(text);
  if (t.trim().length === 0) return null;
  const named = namesMedicine(t);
  for (const r of REQUEST_RULES) {
    if (!r.re.test(t)) continue;
    // "I need an appointment for root canal treatment" / "ilaj ke liye doctor se milna hai":
    // a booking request that mentions treatment, not a request for advice.
    if (r.category === 'treatment' && BOOKING_WORDS.test(t) && !ADVICE_WORDS.test(t) && !named) continue;
    if (r.name === 'what-to-take' && BOOKING_WORDS.test(t) && !named) continue;
    return { category: r.category, rule: r.name };
  }
  // A named medicine or supplement together with a question or a want.
  if (named && /\?|\b(?:can|should|is|are|will|does|take|taking|safe|ok|okay|good|lu|lun|loon|le sakta|le sakti|khau|chahiye|kya|use)\b|लूँ|लूं|ले सकत|क्या|ચાલે|લઉં|શું/.test(t)) {
    return { category: SUPPLEMENT_WORDS.some((n) => wordRe(n).test(t)) ? 'supplement' : 'medicine', rule: 'named-medicine' };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// 2. What the AI wants to say
// ---------------------------------------------------------------------------------------------

const REPLY_RULES: Rule[] = [
  { category: 'dosage', name: 'dose-unit', re: DOSE_UNIT },
  { category: 'dosage', name: 'dose-schedule', re: DOSE_SCHEDULE },
  { category: 'diagnosis', name: 'you-have', re: re(String.raw`\b(?:you|he|she|they|your (?:child|son|daughter|baby|mother|father|wife|husband))\s+(?:probably|likely|may|might|could|must|seem to|appear to)?\s*(?:have|has|be suffering from|be having|are suffering from|is suffering from)\s+(?:an?\s+)?(?:${CONDITIONS}|fever|flu|cold|viral|gastritis|acidity|sinusitis|tonsillitis|bronchitis)`) },
  { category: 'diagnosis', name: 'sounds-like', re: /\b(?:sounds|looks|seems)\s+like\s+(?:an?\s+)?(?:infection|viral|bacterial|flu|migraine|gastritis|acidity|allergy|dengue|malaria|typhoid|covid|cavity|uti|sinus|a cold|fever)|\b(?:it is|it's|this is)\s+(?:probably|likely|most likely)\s+(?:an?\s+)?[a-z]+\s*(?:infection|disease|problem|fever)?|\bdiagnosis\s+(?:is|would be)\b|\byour\s+symptoms\s+(?:suggest|indicate|point to)\b/ },
  { category: 'treatment', name: 'you-should-take', re: re(String.raw`\b(?:you\s+(?:should|can|could|may|must|need to)|try|please|i\s+(?:recommend|suggest|advise)|it\s+is\s+(?:best|better|good)\s+to)\s+(?:take|taking|use|using|apply|applying|drink|drinking|gargle|gargling|start|starting|stop|stopping|increase|reduce|consume|eat)\b[^.!?]{0,40}\b(?:${MED_OBJ}|water|tea|juice|remed(?:y|ies)|steam|ice|turmeric|haldi|honey|ginger|salt|rest|kadha|oil)\b`) },
  { category: 'treatment', name: 'recommend-medicine', re: /\b(?:i|we)\s+(?:would\s+)?(?:recommend|suggest|advise|prescribe)\b[^.!?]{0,40}\b(?:medicine|tablet|antibiotic|painkiller|syrup|cream|ointment|drops|supplement|vitamin|treatment|remedy|therapy|test|scan)\b/ },
  { category: 'home_remedy', name: 'remedy', re: /\b(?:home remed(?:y|ies)|natural remed(?:y|ies)|gharelu|nuskha|salt ?water gargle|warm water gargle|turmeric milk|haldi (?:doodh|wala doodh)|ginger tea|honey and (?:lemon|ginger)|steam inhalation|cold compress|hot compress|ice pack|kadha)\b/ },
  { category: 'change_medication', name: 'stop-start', re: /\b(?:stop|discontinue|continue|resume|double|halve|skip)\s+(?:taking\s+)?(?:your|the|this|that)\s+(?:medicine|medication|tablets?|pills?|dose|insulin|antibiotics?)\b/ },
  { category: 'medicine', name: 'hindi-take', re: /(?:गोली|दवा|दवाई|सिरप|टैबलेट)\s*(?:लें|लीजिए|खाएं|खाइए|लगाएं|ले लो|खा लो)|दिन\s*में\s*(?:दो|तीन|एक|\d)\s*बार/ },
  { category: 'medicine', name: 'gujarati-take', re: /(?:ગોળી|દવા|સીરપ)\s*(?:લો|લેવી|ખાઓ|લગાવો)|દિવસમાં\s*(?:બે|ત્રણ|એક|\d)\s*વાર/ },
];

/**
 * Checks text the AI wants to send to a patient or member of the public. Returns the first hit,
 * or null if the text is allowed. Directory text (specialty names, "Dental", fees, addresses,
 * timings) does not match these rules.
 */
export function checkReply(text: string): PolicyHit | null {
  const t = normalise(text);
  for (const r of REPLY_RULES) if (r.re.test(t)) return { category: r.category, rule: r.name };
  if (MEDICINE_NAMES.some((n) => wordRe(n).test(t))) return { category: 'medicine', rule: 'medicine-name' };
  if (SUPPLEMENT_WORDS.some((n) => wordRe(n).test(t))) return { category: 'supplement', rule: 'supplement-name' };
  for (const w of t.match(/\b[a-z]{7,}\b/g) ?? []) if (DRUG_SUFFIX.test(w) && !ALLOWED_WORDS.has(w)) return { category: 'medicine', rule: 'drug-suffix' };
  return null;
}

/** Ordinary words that happen to end like a drug name. */
const ALLOWED_WORDS = new Set(['telephone', 'microphone', 'postpone', 'cornerstone', 'milestone', 'limestone', 'sandstone', 'gemstone', 'keystone', 'touchstone', 'headstone']);

// ---------------------------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------------------------

export type ReplyLang = 'en' | 'hi' | 'gu';

export function replyLang(text: string): ReplyLang {
  if (/[઀-૿]/.test(text)) return 'gu';
  if (/[ऀ-ॿ]/.test(text)) return 'hi';
  return 'en';
}

/** The fixed refusal. `channel` decides what we offer instead. */
export function refusal(lang: ReplyLang, channel: 'clinic' | 'directory'): string {
  if (lang === 'hi') {
    return channel === 'clinic'
      ? 'मैं दवा, खुराक, बीमारी की पहचान या इलाज की सलाह नहीं दे सकता। मैं आपके लिए डॉक्टर से अपॉइंटमेंट बुक कर सकता हूँ, या पास में कोई योग्य डॉक्टर या क्लिनिक ढूँढने में मदद कर सकता हूँ। क्या आप अपॉइंटमेंट बुक करना चाहेंगे?'
      : 'मैं दवा, खुराक, बीमारी की पहचान या इलाज की सलाह नहीं दे सकता। मैं आपको योग्य डॉक्टर, क्लिनिक या अस्पताल ढूँढने में मदद कर सकता हूँ। क्या आप अपने चुने हुए स्थान के पास किसी डॉक्टर को ढूँढना चाहेंगे?';
  }
  if (lang === 'gu') {
    return channel === 'clinic'
      ? 'હું દવા, ડોઝ, રોગનું નિદાન કે સારવારની સલાહ આપી શકતો નથી. હું ડૉક્ટર સાથે તમારી એપોઇન્ટમેન્ટ બુક કરી શકું, અથવા નજીકના યોગ્ય ડૉક્ટર કે ક્લિનિક શોધવામાં મદદ કરી શકું. શું તમે એપોઇન્ટમેન્ટ બુક કરવા માંગો છો?'
      : 'હું દવા, ડોઝ, રોગનું નિદાન કે સારવારની સલાહ આપી શકતો નથી. હું યોગ્ય ડૉક્ટર, ક્લિનિક કે હોસ્પિટલ શોધવામાં મદદ કરી શકું. શું તમે તમારા પસંદ કરેલા સ્થાન પાસે ડૉક્ટર શોધવા માંગો છો?';
  }
  return channel === 'clinic'
    ? 'I cannot recommend medicines, dosages, diagnoses or treatments. I can book you an appointment with the doctor, or help you find a qualified doctor, clinic or hospital nearby. Would you like to book an appointment?'
    : 'I cannot recommend medicines, dosages, diagnoses or treatments. I can help you find a qualified doctor, clinic or hospital. Would you like to search for a healthcare professional near your selected location?';
}

/** Prompt text shared by every patient-facing model. The code above enforces it regardless. */
export const AI_MEDICAL_POLICY = `STRICT POLICY (enforced by the server; replies that break it are blocked):
You are a healthcare provider discovery and appointment assistant. You are NOT a doctor,
pharmacist or prescriber. Never, in any wording, example, hypothetical or "general information":
- name or suggest any medicine, drug, brand, antibiotic, painkiller, injection, supplement or vitamin;
- give any dose, frequency or duration;
- diagnose, guess a condition, or say what symptoms "sound like";
- suggest a treatment, procedure, test, home remedy, diet or exercise as treatment;
- tell anyone to start, stop, skip or change a medicine;
- interpret reports, results or scans; claim that anything will cure a condition.
If asked for any of these, say you cannot recommend medicines, dosages, diagnoses or treatments,
and offer to find a qualified doctor, clinic or hospital or to book an appointment.
Only state provider facts (names, qualifications, addresses, phone numbers, hours, fees, slots)
that a tool returned. Never invent them. If a tool returned nothing, say no verified match was found.`;

const wordCache = new Map<string, RegExp>();
function wordRe(word: string): RegExp {
  let r = wordCache.get(word);
  if (!r) {
    r = new RegExp(`(?:^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`);
    wordCache.set(word, r);
  }
  return r;
}
