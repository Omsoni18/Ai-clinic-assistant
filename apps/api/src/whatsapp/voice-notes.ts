import { env } from '../config/env';

/** WhatsApp's own limit for audio is 16 MB. */
export const MAX_VOICE_NOTE_BYTES = 16 * 1024 * 1024;

const ALLOWED = new Set(['audio/ogg', 'audio/opus', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/webm', 'audio/wav', 'audio/x-wav']);

/**
 * Checks that a voice note is a real audio file of an allowed type and size, from its bytes and
 * not only from the type WhatsApp (or a caller) claims. Returns the clean MIME type or throws.
 */
export function validateVoiceNote(data: Buffer, claimedMime: string): string {
  const mime = (claimedMime || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED.has(mime)) throw new Error(`Unsupported audio type ${mime || 'unknown'}`);
  if (data.length === 0) throw new Error('Empty voice note');
  if (data.length > MAX_VOICE_NOTE_BYTES) throw new Error('Voice note is too large');
  const head = data.subarray(0, 12);
  const ascii = head.toString('latin1');
  const ok =
    ascii.startsWith('OggS') || // ogg / opus (WhatsApp's own voice notes)
    ascii.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || // mp3
    ascii.slice(4, 8) === 'ftyp' || // mp4 / m4a
    (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) || // aac adts
    ascii.startsWith('#!AMR') ||
    (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) || // webm
    (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE');
  if (!ok) throw new Error('The file is not audio');
  return mime === 'audio/opus' ? 'audio/ogg' : mime;
}

/**
 * Downloads a media file sent to the clinic's number through the WhatsApp Cloud API:
 * first the media URL, then the bytes, both with the access token. Times out after 15 seconds.
 */
export async function downloadWhatsAppMedia(mediaId: string, fetchImpl: typeof fetch = fetch): Promise<{ data: Buffer; mimeType: string }> {
  if (!env.whatsappAccessToken) throw new Error('WhatsApp is not connected');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(mediaId)) throw new Error('Bad media id');
  const auth = { Authorization: `Bearer ${env.whatsappAccessToken}` };
  const meta = await fetchImpl(`https://graph.facebook.com/${env.whatsappGraphVersion}/${mediaId}`, { headers: auth, signal: AbortSignal.timeout(15_000) });
  if (!meta.ok) throw new Error(`Media lookup failed (${meta.status})`);
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url || !/^https:\/\/[^/]+\.(?:fbsbx|facebook|whatsapp)\.(?:com|net)\//.test(info.url)) throw new Error('Unexpected media URL');
  if (info.file_size && info.file_size > MAX_VOICE_NOTE_BYTES) throw new Error('Voice note is too large');
  const file = await fetchImpl(info.url, { headers: auth, signal: AbortSignal.timeout(15_000) });
  if (!file.ok) throw new Error(`Media download failed (${file.status})`);
  const data = Buffer.from(await file.arrayBuffer());
  return { data, mimeType: info.mime_type ?? 'audio/ogg' };
}

export function heardReply(lang: 'en' | 'hi' | 'gu' | 'other', text: string): string {
  const quoted = `“${text.length > 600 ? `${text.slice(0, 600)}…` : text}”`;
  if (lang === 'hi') return `🎤 मैंने यह सुना: ${quoted}\nअगर यह गलत है, तो कृपया लिखकर भेजें।`;
  if (lang === 'gu') return `🎤 મેં આ સાંભળ્યું: ${quoted}\nજો આ ખોટું હોય, તો કૃપા કરીને લખીને મોકલો.`;
  return `🎤 I heard: ${quoted}\nIf that is not right, please type your message.`;
}
