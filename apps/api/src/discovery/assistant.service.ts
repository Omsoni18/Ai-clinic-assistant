import { Injectable, Logger } from '@nestjs/common';
import { ThinkingLevel } from '@google/genai';
import { GeminiService, textOf } from '../ai/gemini.service';
import { AI_MEDICAL_POLICY, checkReply, classifyRequest, refusal, replyLang, type ReplyLang } from '../ai/medical-policy';
import { PolicyLogService } from '../ai/policy-log.service';
import { detectSafety } from '../whatsapp/safety';
import { DiscoveryService, type SearchParams } from './discovery.service';
import { SEARCH_SPECIALTIES, specialtiesIn, type Category } from './specialties';

export interface AssistantInput {
  message: string;
  city?: string;
  lat?: number;
  lng?: number;
  visitorKey: string;
  channel?: 'website' | 'voice';
}

export interface AssistantAnswer {
  kind: 'emergency' | 'refused' | 'results' | 'no_match' | 'need_location' | 'help';
  reply: string;
  search?: SearchParams;
  results?: Awaited<ReturnType<DiscoveryService['search']>>;
  /** What the visitor seems to want to do with the results */
  action?: 'book' | 'contact' | 'directions' | null;
}

const CATEGORY_WORDS: [Category, RegExp][] = [
  ['finance', /\b(?:ca|chartered accountants?|accountants?|accounting|tax|gst|auditors?|financial advis[eo]rs?|finance offices?|insurance advis[eo]rs?)\b/],
  ['company', /\b(?:compan(?:y|ies)|software|it services?|tech(?:nology)? (?:firm|company|services)|developers?|agency)\b/],
  ['hospital', /\b(?:hospitals?|emergency facility|multispeciality|multispecialty)\b|अस्पताल|હોસ્પિટલ|દવાખાનું/],
  ['clinic', /\b(?:clinics?|dispensary|diagnostic cent(?:re|er)s?|labs?|pathology)\b|क्लिनिक|ક્લિનિક/],
  ['doctor', /\b(?:doctors?|dr|specialists?|physicians?)\b|डॉक्टर|ડૉક્ટર|ડોક્ટર/],
];

function emergencyText(l: ReplyLang, selfHarm: boolean): string {
  if (selfHarm) {
    if (l === 'hi') return 'आप अकेले नहीं हैं। कृपया अभी Tele-MANAS 14416 पर कॉल करें (मुफ़्त, 24 घंटे)। तुरंत ख़तरा हो तो 112 पर कॉल करें।';
    if (l === 'gu') return 'તમે એકલા નથી. કૃપા કરીને હમણાં Tele-MANAS 14416 પર ફોન કરો (મફત, 24 કલાક). તાત્કાલિક જોખમ હોય તો 112 પર ફોન કરો.';
    return 'You are not alone. Please call Tele-MANAS on 14416 now (free, 24 hours). If you are in immediate danger, call 112.';
  }
  if (l === 'hi') return 'यह आपातकाल लग रहा है। तुरंत 108 (एम्बुलेंस) या 112 पर कॉल करें, या नज़दीकी इमरजेंसी विभाग में जाएँ। ऑनलाइन खोज के लिए इंतज़ार न करें।';
  if (l === 'gu') return 'આ ઇમરજન્સી લાગે છે. તરત 108 (એમ્બ્યુલન્સ) અથવા 112 પર ફોન કરો, અથવા નજીકના ઇમરજન્સી વિભાગમાં જાઓ. ઓનલાઇન શોધ માટે રાહ ન જુઓ.';
  return 'This sounds like an emergency. Call 108 (ambulance) or 112 now, or go to the nearest emergency department. Do not wait for an online search.';
}

/**
 * The public website assistant. It finds verified providers and helps people contact or book
 * them. It cannot see any patient data and has no medical tools. Requests for medical advice are
 * refused before any model is involved; the model, when there is one, only writes a short
 * introduction to search results the server already found, and that text is checked again.
 */
@Injectable()
export class AssistantService {
  private readonly log = new Logger(AssistantService.name);

  constructor(
    private readonly directory: DiscoveryService,
    private readonly policy: PolicyLogService,
    private readonly gemini: GeminiService,
  ) {}

  async answer(input: AssistantInput): Promise<AssistantAnswer> {
    const text = input.message.slice(0, 1000);
    const l = replyLang(text);
    const channel = input.channel ?? 'website';

    const safety = detectSafety(text);
    if (safety === 'emergency' || safety === 'self_harm') {
      return { kind: 'emergency', reply: emergencyText(l, safety === 'self_harm'), search: { category: 'hospital', city: input.city } };
    }

    const hit = classifyRequest(text);
    if (hit) {
      const count = await this.policy.record({ channel, direction: 'request', hit, visitorKey: input.visitorKey });
      const extra = count >= 3 ? (l === 'en' ? ' For questions about your health, please speak to a doctor directly.' : '') : '';
      return { kind: 'refused', reply: refusal(l, 'directory') + extra, search: { category: 'doctor', city: input.city } };
    }

    const search = await this.understand(text, input);
    const t = ` ${text.toLowerCase()} `;
    const action = /\b(?:book|appointment|slot)\b|बुक|अपॉइंटमेंट|બુક|એપોઇન્ટમેન્ટ/.test(t) ? 'book'
      : /\b(?:directions?|route|how (?:do i|to) (?:get|reach)|location|map)\b|रास्ता|રસ્તો/.test(t) ? 'directions'
      : /\b(?:contact|phone|number|call|whatsapp|email)\b|नंबर|નંબર/.test(t) ? 'contact' : null;

    if (!search.category && !search.specialty && !search.q && !search.city && !search.pincode && !(/near me|nearby|पास|નજીક/.test(t))) {
      return {
        kind: 'help',
        reply: l === 'hi'
          ? 'मैं सत्यापित डॉक्टर, क्लिनिक, अस्पताल, कंपनियाँ और फ़ाइनेंस ऑफ़िस ढूँढने, उनसे संपर्क करने और अपॉइंटमेंट बुक करने में मदद कर सकता हूँ। उदाहरण: "वडोदरा में दाँत के डॉक्टर"।'
          : l === 'gu'
            ? 'હું ચકાસાયેલા ડૉક્ટર, ક્લિનિક, હોસ્પિટલ, કંપનીઓ અને ફાઇનાન્સ ઓફિસ શોધવા, સંપર્ક કરવા અને એપોઇન્ટમેન્ટ બુક કરવામાં મદદ કરી શકું. ઉદાહરણ: "વડોદરામાં દાંતના ડૉક્ટર".'
            : 'I can find verified doctors, clinics, hospitals, companies and finance offices, show their contact details and directions, and help you book an appointment. Try "dentist in Vadodara" or "CA office near 390001".',
        action,
      };
    }
    if (/near me|nearby|पास में|નજીક/.test(t) && input.lat == null && !search.city && !search.pincode) {
      return { kind: 'need_location', reply: 'Please choose your city, enter a PIN code, or allow location access so I can find providers near you.', search, action };
    }

    let results = await this.directory.search({ ...search, pageSize: 5 });
    // A name the visitor typed ("contact Sunrise Dental") when the category search found nothing.
    if (!results.total && search.q === undefined) {
      const name = text.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\b(?:find|search|show|contact|phone|number|directions?|to|of|for|the|a|book|appointment|with|at|in|near|me|please|details|address|call|whatsapp)\b/gi, ' ').replace(/\s+/g, ' ').trim();
      if (name.length >= 3) {
        const retry = await this.directory.search({ q: name, pageSize: 5 });
        if (retry.total) {
          results = retry;
          search.q = name;
          delete search.category;
          delete search.specialty;
        }
      }
    }
    if (!results.total) {
      return { kind: 'no_match', reply: 'No verified match was found. Try another city or PIN code, or a broader search.', search, results, action };
    }
    return { kind: 'results', reply: await this.intro(results, search, action, l), search, results, action };
  }

  private async understand(text: string, input: AssistantInput): Promise<SearchParams> {
    const t = text.toLowerCase();
    const out: SearchParams = {};
    const spec = specialtiesIn(t)[0];
    if (spec) out.specialty = spec;
    for (const [cat, re] of CATEGORY_WORDS) {
      if (re.test(t)) { out.category = cat; break; }
    }
    if (spec && !out.category) out.category = spec === 'lab' ? 'clinic' : 'doctor';
    const pin = t.match(/\b[1-9]\d{5}\b/);
    if (pin) out.pincode = pin[0];
    const words = (w: string) => new RegExp(`(?:^|[^\\p{L}])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}])`, 'u');
    // A provider named in the message ("contact Sunrise Dental") is a name search.
    const { names, areas } = await this.directory.names();
    const named = names.filter((n) => words(n).test(t)).sort((a, b) => b.length - a.length)[0];
    if (named) return { q: named.toLowerCase() };
    const cities = await this.directory.cities();
    const city = cities.find((c) => words(c).test(t));
    const area = areas.find((a) => words(a).test(t));
    if (city) out.city = city;
    else if (area) out.area = area;
    else if (!pin) {
      // "in Surat" where no verified provider is listed: search there and find nothing, rather than elsewhere.
      const place = t.match(/\b(?:in|at)\s+([a-z][a-z]{2,24})\b/)?.[1];
      if (place && !/^(?:the|my|a|an|me|this|town|city|area|morning|evening|night|time|person|english|hindi|gujarati)$/.test(place)) out.city = place;
      else if (input.city) out.city = input.city;
    }
    if (input.lat != null && input.lng != null) {
      out.lat = input.lat;
      out.lng = input.lng;
      if (/near me|nearby|पास|નજીક/.test(t)) out.radiusKm = 15;
    }
    return out;
  }

  private template(results: AssistantAnswer['results'] & {}, search: SearchParams, action: AssistantAnswer['action']): string {
    const what = search.specialty ? SEARCH_SPECIALTIES[search.specialty]?.label.toLowerCase() + 's'
      : search.category === 'finance' ? 'finance offices' : search.category === 'company' ? 'companies'
      : search.category === 'hospital' ? 'hospitals' : search.category === 'clinic' ? 'clinics' : search.category === 'doctor' ? 'doctors' : 'providers';
    const where = search.city ? ` in ${search.city}` : search.pincode ? ` near ${search.pincode}` : search.lat != null ? ' near you' : '';
    const n = results.total;
    const next = action === 'book' ? ' Tap Book on a result to pick a time.' : action === 'directions' ? ' Tap Directions to open the route in Google Maps.' : action === 'contact' ? ' Their phone and WhatsApp are on each card.' : '';
    return `I found ${n} verified ${n === 1 ? what.replace(/s$/, '') : what}${where}.${next}`;
  }

  /** A short introduction. Written by the model when available, and only if it passes the checks. */
  private async intro(results: AssistantAnswer['results'] & {}, search: SearchParams, action: AssistantAnswer['action'], l: ReplyLang): Promise<string> {
    const fallback = this.template(results, search, action);
    if (l === 'en') return fallback;
    try {
      const res = await this.gemini.generate({
        contents: [{ role: 'user', parts: [{ text: `Translate into ${l === 'hi' ? 'Hindi (Devanagari)' : 'Gujarati'}, keeping numbers and names as they are. Reply with the translation only:\n${fallback}` }] }],
        config: { systemInstruction: { parts: [{ text: AI_MEDICAL_POLICY }] }, maxOutputTokens: 300, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } },
      });
      const out = textOf(res).trim();
      if (!out || out.length > 600 || checkReply(out) || /\d{7,}/.test(out.replace(/\s/g, ''))) return fallback;
      return out;
    } catch (e) {
      this.log.debug(`Assistant translation skipped: ${(e as Error).message}`);
      return fallback;
    }
  }
}
