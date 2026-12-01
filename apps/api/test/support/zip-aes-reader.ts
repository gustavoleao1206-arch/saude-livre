import { createHmac, timingSafeEqual } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { winZipAesKeys, winZipCtr } from '../../src/scripts/platform/tenant-export/zip-aes.js';

/**
 * Leitor mínimo do ZIP AES-256 (WinZip AE-2) para os testes: percorre o diretório central, confere o verificador da
 * senha e a autenticação HMAC de cada arquivo, decifra e descompacta. A conferência com o 7-Zip fica no teste do
 * gravador, quando o `7zz` existe na máquina.
 */
export interface ZipFileEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly externalMode: number;
  readonly content: Buffer;
}

export class ZipReadError extends Error {
  override readonly name = 'ZipReadError';
}

export function readZipAes(zip: Buffer, password: string): ZipFileEntry[] {
  const endAt = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new ZipReadError('Fim do diretório central ausente');
  const total = zip.readUInt16LE(endAt + 10);
  let at = zip.readUInt32LE(endAt + 16);
  const out: ZipFileEntry[] = [];
  for (let i = 0; i < total; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new ZipReadError('Cabeçalho central inválido');
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressedSize = zip.readUInt32LE(at + 20);
    const uncompressedSize = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const externalMode = zip.readUInt32LE(at + 38) >>> 16;
    const offset = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;

    if (zip.readUInt32LE(offset) !== 0x04034b50) throw new ZipReadError(`Cabeçalho local inválido: ${name}`);
    if (zip.readUInt32LE(offset + 18) !== compressedSize || zip.readUInt32LE(offset + 22) !== uncompressedSize) {
      throw new ZipReadError(`Tamanhos do cabeçalho local diferentes do central: ${name}`);
    }
    const localName = zip.readUInt16LE(offset + 26);
    const localExtra = zip.readUInt16LE(offset + 28);
    const dataAt = offset + 30 + localName + localExtra;
    const data = zip.subarray(dataAt, dataAt + compressedSize);
    const salt = data.subarray(0, 16);
    const verifier = data.subarray(16, 18);
    const encrypted = data.subarray(18, data.length - 10);
    const auth = data.subarray(data.length - 10);
    const keys = winZipAesKeys(password, salt);
    if (!timingSafeEqual(keys.verifier, verifier)) throw new ZipReadError(`Senha errada: ${name}`);
    const mac = createHmac('sha1', keys.hmacKey).update(encrypted).digest().subarray(0, 10);
    if (!timingSafeEqual(mac, auth)) throw new ZipReadError(`Autenticação inválida: ${name}`);
    const content = inflateRawSync(winZipCtr(Buffer.from(keys.aesKey), encrypted));
    if (content.length !== uncompressedSize) throw new ZipReadError(`Tamanho descompactado errado: ${name}`);
    out.push({ name, method, flags, crc, externalMode, content });
  }
  return out;
}

/** CSV do padrão da exportação: todo valor não nulo entre aspas; nulo = campo vazio sem aspas; linhas com CRLF. */
export function parseExportCsv(text: string): { header: string[]; rows: (string | null)[][] } {
  const rows: (string | null)[][] = [];
  let row: (string | null)[] = [];
  let i = 0;
  const pushField = (value: string | null) => row.push(value);
  while (i < text.length) {
    if (text[i] === '"') {
      let value = '';
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) throw new Error('Aspas sem fechamento no CSV');
        value += text.slice(i, q);
        if (text[q + 1] === '"') {
          value += '"';
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      pushField(value);
    } else {
      let j = i;
      while (j < text.length && text[j] !== ',' && text[j] !== '\r') j++;
      const raw = text.slice(i, j);
      pushField(raw === '' ? null : raw);
      i = j;
    }
    if (text[i] === ',') {
      i++;
      if (i === text.length || text[i] === '\r') pushField(null);
    }
    if (text[i] === '\r' && text[i + 1] === '\n') {
      rows.push(row);
      row = [];
      i += 2;
    }
  }
  if (row.length > 0) rows.push(row);
  const [header = [], ...rest] = rows;
  return { header: header.map((h) => h ?? ''), rows: rest };
}
