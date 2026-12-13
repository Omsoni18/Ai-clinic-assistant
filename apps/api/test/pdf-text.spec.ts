import { PdfService } from '../src/consultations/pdf.service';
import { runs } from '../src/consultations/pdf-text';

describe('prescription PDF in Hindi and Gujarati', () => {
  it('splits text into script runs, keeping spaces and punctuation readable', () => {
    expect(runs('1 tab | After food / खाने के बाद, 5 days')).toEqual([
      { script: 'latin', text: '1 tab | After food / ' },
      { script: 'deva', text: 'खाने के बाद' },
      { script: 'latin', text: ', 5 days' },
    ]);
    expect(runs('જમ્યા પછી.').map((r) => r.script)).toEqual(['gujr', 'latin']);
  });

  const input = (language: string, advice: string) => ({
    clinic: { name: 'Smile Dental Care' },
    doctor: { name: 'Dr. Test', qualification: 'BDS', registrationNumber: 'G-1', registrationCouncil: 'GSDC', specialty: 'Dentist' },
    patient: { name: 'Test', mobile: '919800000000', language },
    date: '2026-12-13',
    medicines: [{ name: 'Mox', strength: '500 mg', form: 'capsule', dose: '1', frequency: '1-0-1', timing: 'after_food', duration: '5 days' } as never],
    advice,
    tests: [],
    signedAt: new Date(),
    verifyUrl: 'https://example.test/v',
  });

  it('embeds the Gujarati font and labels for a Gujarati patient', async () => {
    const pdf = (await new PdfService().prescription(input('gu', 'ગરમ પાણીથી કોગળા કરો'))).toString('latin1');
    expect(pdf).toMatch(/NotoSansGujarati/);
    expect(pdf).not.toMatch(/NotoSansDevanagari/);
  });

  it('embeds the Devanagari font for a Hindi patient', async () => {
    const pdf = (await new PdfService().prescription(input('hi', 'नमक के पानी से कुल्ला करें'))).toString('latin1');
    expect(pdf).toMatch(/NotoSansDevanagari/);
  });

  it('uses no Indic font for an English-only prescription', async () => {
    const pdf = (await new PdfService().prescription(input('en', 'Warm saline rinses'))).toString('latin1');
    expect(pdf).not.toMatch(/NotoSans(Devanagari|Gujarati)/);
  });
});
