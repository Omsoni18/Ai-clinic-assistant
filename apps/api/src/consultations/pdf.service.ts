import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { MatchedMedicine } from '../drugs/drugs.service';
import { istDate, istTime } from '../common/time';
import { mixedText, registerFonts } from './pdf-text';

export interface RxPdfInput {
  clinic: { name: string; address?: string | null; city?: string | null; phone?: string | null };
  doctor: { name: string; qualification: string; registrationNumber: string; registrationCouncil: string; specialty: string };
  patient: { name: string; ageYears?: number | null; gender?: string | null; mobile: string; language?: string | null };
  date: string;
  complaints?: string | null;
  findings?: string | null;
  diagnosis?: string | null;
  vitals?: Record<string, unknown> | null;
  medicines: MatchedMedicine[];
  advice?: string | null;
  tests: string[];
  followUpDate?: string | null;
  signedAt: Date;
  verifyUrl: string;
}

type Lang = 'en' | 'hi' | 'gu';

/** Patient-facing labels. English stays first so pharmacists and other doctors can read it. */
const L: Record<Exclude<Lang, 'en'>, Record<string, string>> = {
  hi: {
    Advice: 'सलाह', Tests: 'जाँच', 'Follow-up': 'दोबारा दिखाएँ', 'Scan to verify this prescription': 'पर्चे की जाँच के लिए स्कैन करें',
    before_food: 'खाने से पहले', after_food: 'खाने के बाद', with_food: 'खाने के साथ', empty_stomach: 'खाली पेट', bedtime: 'सोते समय',
  },
  gu: {
    Advice: 'સલાહ', Tests: 'તપાસ', 'Follow-up': 'ફરી બતાવવા આવો', 'Scan to verify this prescription': 'પ્રિસ્ક્રિપ્શન ચકાસવા સ્કેન કરો',
    before_food: 'જમ્યા પહેલાં', after_food: 'જમ્યા પછી', with_food: 'જમતી વખતે', empty_stomach: 'ખાલી પેટે', bedtime: 'સૂતી વખતે',
  },
};

/** "Advice" → "Advice / सलाह" for a Hindi-speaking patient. */
function both(lang: Lang, en: string, key = en): string {
  const local = lang === 'en' ? undefined : L[lang][key];
  return local ? `${en} / ${local}` : en;
}

const TIMING: Record<string, string> = {
  before_food: 'Before food',
  after_food: 'After food',
  with_food: 'With food',
  empty_stomach: 'Empty stomach',
  bedtime: 'At bedtime',
  any: '',
};

/**
 * Prescription PDF. Carries the fields the National Medical Commission expects: doctor's name,
 * qualification and registration number, generic name next to brand, legible print.
 * Text the doctor types in Hindi or Gujarati prints in Noto fonts, and the parts the patient
 * acts on (how to take each medicine, advice, tests, follow-up) are also labelled in the
 * patient's language.
 */
@Injectable()
export class PdfService {
  async prescription(i: RxPdfInput): Promise<Buffer> {
    const qr = await QRCode.toBuffer(i.verifyUrl, { margin: 0, width: 160 });
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Prescription - ${i.patient.name}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((res) => doc.on('end', () => res(Buffer.concat(chunks))));

    const width = doc.page.width - 80;
    registerFonts(doc);
    const lang: Lang = i.patient.language === 'hi' || i.patient.language === 'gu' ? i.patient.language : 'en';
    const right = { width: width - 260, align: 'right' as const };

    // Header: doctor left, clinic right
    mixedText(doc, `Dr. ${i.doctor.name.replace(/^dr\.?\s*/i, '')}`, 'bold', 16, 40, 40);
    doc.font('Helvetica').fontSize(10)
      .text(i.doctor.qualification)
      .text(i.doctor.specialty)
      .text(`Reg. No. ${i.doctor.registrationNumber} (${i.doctor.registrationCouncil})`);
    mixedText(doc, i.clinic.name, 'bold', 12, 300, 40, right);
    mixedText(doc, [i.clinic.address, i.clinic.city].filter(Boolean).join(', ') || ' ', 'regular', 9, undefined, undefined, right);
    doc.font('Helvetica').fontSize(9).text(i.clinic.phone ? `Ph: ${i.clinic.phone}` : '', right);

    doc.moveTo(40, 110).lineTo(40 + width, 110).stroke();

    // Patient line
    const who = [i.patient.name, i.patient.ageYears != null ? `${i.patient.ageYears} y` : null, i.patient.gender]
      .filter(Boolean).join(' / ');
    doc.font('Helvetica-Bold').fontSize(10).text('Patient: ', 40, 120, { continued: true });
    mixedText(doc, who, 'regular', 10, undefined, undefined, { continued: true });
    doc.font('Helvetica').fontSize(10).text(`     Date: ${i.date}`, { align: 'right' });

    doc.moveDown(0.8);
    const section = (title: string, body?: string | null) => {
      if (!body) return;
      mixedText(doc, title, 'bold', 10, 40);
      mixedText(doc, body, 'regular', 10, undefined, undefined, { width });
      doc.moveDown(0.4);
    };
    if (i.vitals && Object.keys(i.vitals).length) section('Vitals', formatVitals(i.vitals));
    section('Complaints', i.complaints);
    section('Findings', i.findings);
    section('Diagnosis', i.diagnosis);

    if (i.medicines.length) {
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(18).text('Rx', 40);
      i.medicines.forEach((m, n) => {
        const title = [m.form ? cap(m.form) : null, m.name, m.strength].filter(Boolean).join(' ');
        mixedText(doc, `${n + 1}. ${title}`, 'bold', 10, 40, undefined, { width });
        if (m.generic && m.generic.toLowerCase() !== m.name.toLowerCase()) {
          doc.font('Helvetica-Oblique').fontSize(9).text(`   (${m.generic})`);
        }
        const timing = m.timing && TIMING[m.timing] ? both(lang, TIMING[m.timing], m.timing) : null;
        const how = [m.dose, m.frequency, timing, m.duration ? `for ${m.duration}` : null]
          .filter(Boolean).join('  |  ');
        mixedText(doc, `   ${how}`, 'regular', 10, undefined, undefined, { width });
        if (m.instructions) mixedText(doc, `   ${m.instructions}`, 'regular', 9, undefined, undefined, { width });
        doc.moveDown(0.3);
      });
    }
    section(both(lang, 'Advice'), i.advice);
    section(both(lang, 'Tests'), i.tests.length ? i.tests.map((t) => `• ${t}`).join('\n') : null);
    section(both(lang, 'Follow-up'), i.followUpDate ? `On ${i.followUpDate}` : null);

    // Footer: signature line + QR
    const footY = doc.page.height - 150;
    doc.image(qr, 40, footY, { width: 80 });
    mixedText(doc, both(lang, 'Scan to verify this prescription'), 'regular', 8, 130, footY + 30, { width: 150 });
    mixedText(doc, `Dr. ${i.doctor.name.replace(/^dr\.?\s*/i, '')}`, 'bold', 10, 300, footY + 20, right);
    doc.font('Helvetica').fontSize(8)
      .text(`Digitally signed ${istDate(i.signedAt)} ${istTime(i.signedAt)} IST`, right)
      .text(`Reg. No. ${i.doctor.registrationNumber}`, right);
    doc.fontSize(7).fillColor('#666')
      .text('Prepared from the doctor’s dictation and reviewed and signed by the doctor.', 40, doc.page.height - 50, { width, align: 'center' });

    doc.end();
    return done;
  }
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatVitals(v: Record<string, unknown>): string {
  const parts: string[] = [];
  if (v.bpSystolic && v.bpDiastolic) parts.push(`BP ${v.bpSystolic}/${v.bpDiastolic} mmHg`);
  if (v.pulse) parts.push(`Pulse ${v.pulse}/min`);
  if (v.tempC) parts.push(`Temp ${v.tempC} °C`);
  if (v.spo2) parts.push(`SpO2 ${v.spo2}%`);
  if (v.weightKg) parts.push(`Wt ${v.weightKg} kg`);
  if (v.heightCm) parts.push(`Ht ${v.heightCm} cm`);
  if (v.sugarMgDl) parts.push(`Sugar ${v.sugarMgDl} mg/dL`);
  return parts.join(', ');
}
