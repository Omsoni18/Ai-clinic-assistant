import { existsSync } from 'fs';
import { resolve } from 'path';

/**
 * Hindi and Gujarati in PDFs. Noto Sans Devanagari / Gujarati (SIL Open Font License, see
 * assets/fonts/OFL.txt) carry only their own script, so text is split into runs and each run
 * gets a font that has its glyphs. PDFKit's font engine shapes the conjuncts and vowel signs.
 */
const FONT_DIR = [resolve(__dirname, '../../assets/fonts'), resolve(__dirname, '../../../assets/fonts')].find(existsSync);

type Weight = 'regular' | 'bold' | 'italic';
type Script = 'latin' | 'deva' | 'gujr';

const FILES: Record<Exclude<Script, 'latin'>, Record<'regular' | 'bold', string>> = {
  deva: { regular: 'NotoSansDevanagari-Regular.ttf', bold: 'NotoSansDevanagari-Bold.ttf' },
  gujr: { regular: 'NotoSansGujarati-Regular.ttf', bold: 'NotoSansGujarati-Bold.ttf' },
};
const LATIN: Record<Weight, string> = { regular: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique' };

/** Registers the Indic fonts on a document. Returns false if the font files are missing. */
export function registerFonts(doc: PDFKit.PDFDocument): boolean {
  if (!FONT_DIR) return false;
  for (const [script, files] of Object.entries(FILES)) {
    doc.registerFont(`${script}-regular`, resolve(FONT_DIR, files.regular));
    doc.registerFont(`${script}-bold`, resolve(FONT_DIR, files.bold));
  }
  return true;
}

function scriptOf(ch: string): Script | null {
  const c = ch.codePointAt(0)!;
  if (c >= 0x0900 && c <= 0x097f) return 'deva';
  if (c >= 0x0a80 && c <= 0x0aff) return 'gujr';
  // Spaces join whichever run they are in; everything else is Latin (Helvetica).
  if (/\s/.test(ch)) return null;
  return 'latin';
}

/** Splits text into runs of one script. */
export function runs(text: string): { script: Script; text: string }[] {
  const out: { script: Script; text: string }[] = [];
  for (const ch of text) {
    const s = scriptOf(ch) ?? out.at(-1)?.script ?? 'latin';
    const last = out.at(-1);
    if (last && last.script === s) last.text += ch;
    else out.push({ script: s, text: ch });
  }
  return out;
}

export const hasIndic = (text: string) => /[ऀ-ॿ઀-૿]/.test(text);

/**
 * Like doc.text(), but each script gets its own font. Latin-only text takes the plain path so
 * alignment options behave exactly as before.
 */
export function mixedText(
  doc: PDFKit.PDFDocument,
  text: string,
  weight: Weight,
  size: number,
  x?: number,
  y?: number,
  opts: PDFKit.Mixins.TextOptions = {},
) {
  const parts = hasIndic(text) && FONT_DIR ? runs(text) : [{ script: 'latin' as Script, text }];
  parts.forEach((p, i) => {
    const font = p.script === 'latin' ? LATIN[weight] : `${p.script}-${weight === 'bold' ? 'bold' : 'regular'}`;
    // Noto's Indic letters look smaller than Helvetica at the same size.
    doc.font(font).fontSize(p.script === 'latin' ? size : size * 1.1);
    const continued = i < parts.length - 1;
    if (i === 0 && x !== undefined) doc.text(p.text, x, y, { ...opts, continued });
    else doc.text(p.text, { ...opts, continued });
  });
  return doc;
}
