/**
 * Tira da foto o que não é imagem (ADR-0060 §2.10, LGPD): o celular grava no arquivo o lugar, a hora e o aparelho. Fica
 * só o que muda o desenho: os dados da imagem, o perfil de cor e, no JPEG, a orientação. Sem dependência nova. Devolve
 * nulo para o arquivo que não segue o formato: guardar sem conseguir limpar não é opção.
 */
export function stripImageMetadata(bytes: Buffer, type: string): Buffer | null {
  if (type === 'image/jpeg') return jpeg(bytes);
  if (type === 'image/png') return png(bytes);
  return type === 'image/webp' ? webp(bytes) : null;
}

const JFIF = 'JFIF\0';
const EXIF = 'Exif\0\0';
const ICC = 'ICC_PROFILE\0';
const startsWith = (segment: Buffer, text: string) => segment.toString('latin1', 4, 4 + text.length) === text;

/** Os segmentos do JPEG que ficam: todos, menos os de aplicação e comentário que não mudam o desenho. */
function keepsSegment(marker: number, segment: Buffer): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  return (
    (marker === 0xe0 && startsWith(segment, JFIF)) ||
    (marker === 0xe2 && startsWith(segment, ICC)) ||
    (marker === 0xee && startsWith(segment, 'Adobe'))
  );
}

function jpeg(bytes: Buffer): Buffer | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const head: Buffer[] = [bytes.subarray(0, 2)];
  const body: Buffer[] = [];
  let orientation = 1;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // O fim da imagem: o que vem depois (miniaturas, vídeo, dados do aparelho) fica de fora.
    if (marker === 0xd9) {
      body.push(bytes.subarray(at, at + 2));
      return Buffer.concat([...head, ...(orientation > 1 ? [orientationSegment(orientation)] : []), ...body]);
    }
    if (marker === 0xd8 || marker === 0x00 || at + 4 > bytes.length) return null;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      body.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    if (end < at + 4 || end > bytes.length) return null;
    const segment = bytes.subarray(at, end);
    if (marker === 0xe1 && startsWith(segment, EXIF)) orientation = orientationOf(segment.subarray(10));
    if (keepsSegment(marker, segment)) (marker === 0xe0 && !body.length ? head : body).push(segment);
    at = end;
    if (marker === 0xda) {
      const next = endOfScan(bytes, at);
      body.push(bytes.subarray(at, next));
      at = next;
    }
  }
  return null;
}

/** Depois do início da varredura vêm os dados comprimidos, até o próximo marcador de verdade. */
function endOfScan(bytes: Buffer, from: number): number {
  for (let at = from; at + 1 < bytes.length; at += 1) {
    const next = bytes[at + 1]!;
    if (bytes[at] === 0xff && next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;
  }
  return bytes.length;
}

/** A orientação do EXIF (1 a 8): sem ela, a foto tirada com o celular em pé aparece deitada. */
function orientationOf(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (directory + 2 > tiff.length) return 1;
  const entries = u16(directory);
  for (let i = 0; i < entries; i += 1) {
    const at = directory + 2 + i * 12;
    if (at + 12 > tiff.length) return 1;
    if (u16(at) !== 0x0112) continue;
    const value = u16(at + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** Um EXIF novo só com a orientação. */
function orientationSegment(value: number): Buffer {
  const out = Buffer.alloc(36);
  out.set([0xff, 0xe1, 0x00, 0x22]);
  out.write(EXIF, 4, 'latin1');
  out.write('MM', 10, 'latin1');
  out.writeUInt16BE(0x002a, 12);
  out.writeUInt32BE(8, 14);
  out.writeUInt16BE(1, 18);
  out.writeUInt16BE(0x0112, 20);
  out.writeUInt16BE(3, 22);
  out.writeUInt32BE(1, 24);
  out.writeUInt16BE(value, 28);
  return out;
}

/** Os blocos do PNG que mudam o desenho. Texto, data, EXIF e o que não se conhece ficam de fora. */
const PNG_CHUNKS = new Set('IHDR PLTE IDAT IEND tRNS gAMA cHRM sRGB iCCP cICP sBIT bKGD pHYs'.split(' '));

function png(bytes: Buffer): Buffer | null {
  const kept = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const type = bytes.toString('latin1', at + 4, at + 8);
    const end = at + 12 + bytes.readUInt32BE(at);
    if (end > bytes.length) return null;
    if (PNG_CHUNKS.has(type)) kept.push(bytes.subarray(at, end));
    if (type === 'IEND') return Buffer.concat(kept);
    at = end;
  }
  return null;
}

const WEBP_CHUNKS = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
/** No VP8X, os avisos de que há EXIF e XMP no arquivo. */
const WEBP_METADATA_FLAGS = 0x0c;

function webp(bytes: Buffer): Buffer | null {
  if (bytes.length < 12) return null;
  const size = Math.min(bytes.length, 8 + bytes.readUInt32LE(4));
  const kept = [Buffer.from(bytes.subarray(0, 12))];
  let at = 12;
  while (at + 8 <= size) {
    const type = bytes.toString('latin1', at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    const end = at + 8 + length + (length % 2);
    if (at + 8 + length > size) return null;
    if (WEBP_CHUNKS.has(type)) {
      const chunk = Buffer.from(bytes.subarray(at, Math.min(end, size)));
      if (type === 'VP8X') chunk[8] = chunk[8]! & ~WEBP_METADATA_FLAGS;
      kept.push(chunk);
    }
    at = end;
  }
  if (kept.length < 2) return null;
  const out = Buffer.concat(kept);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}
