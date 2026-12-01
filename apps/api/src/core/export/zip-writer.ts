import { crc32, deflateRawSync } from 'node:zlib';

/**
 * Gerador de ZIP sem dependência (ADR-0027 §2), no formato clássico do PKWARE APPNOTE 6.3: cabeçalho local, dados,
 * diretório central e o registro final. Cada arquivo vai em *deflate* (`node:zlib`) ou em *store*, quando comprimir
 * não ajuda; o CRC-32 é o do `node:zlib`. Nomes em UTF-8 (bit 11), relativos e únicos. Sem ZIP64: mais de 65.535
 * arquivos ou de 4 GB é recusado. Tudo na memória: quem chama limita o tamanho.
 */

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
/** Versão 2.0: deflate e pastas. */
const VERSION = 20;
/** Bit 11: nome e comentário em UTF-8. */
const UTF8_FLAG = 0x0800;
const STORE = 0;
const DEFLATE = 8;
const MAX_ENTRIES = 0xffff;
const MAX_SIZE = 0xffffffff;

export class ZipLimitError extends Error {
  override readonly name = 'ZipLimitError';
}

interface CentralEntry {
  readonly name: Buffer;
  readonly method: number;
  readonly time: number;
  readonly date: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

/** Data e hora DOS (resolução de 2 s) do instante no fuso indicado; antes de 1980 vira 1980-01-01. */
export function dosDateTime(at: Date, timeZone: string): { date: number; time: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
  if (parts.year < 1980) return { date: (1 << 5) | 1, time: 0 };
  return {
    date: ((parts.year - 1980) << 9) | (parts.month << 5) | parts.day,
    time: (parts.hour << 11) | (parts.minute << 5) | Math.floor(parts.second / 2),
  };
}

/** Nome relativo, sem `..`, sem barra invertida, sem barra no começo nem no fim e sem caractere de controle. */
const validName = (name: string): boolean =>
  name.length > 0 &&
  name.length <= 255 &&
  !name.startsWith('/') &&
  !name.endsWith('/') &&
  !name.includes('\\') &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f]/.test(name) &&
  name.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

export class ZipWriter {
  private readonly chunks: Buffer[] = [];
  private readonly entries: CentralEntry[] = [];
  private readonly names = new Set<string>();
  private offset = 0;
  private done = false;

  /** `modifiedAt` e `timeZone`: a data e a hora DOS de todos os arquivos (a hora local de quem recebe). */
  constructor(private readonly stamp: { modifiedAt: Date; timeZone: string }) {}

  get entryCount(): number {
    return this.entries.length;
  }

  add(name: string, content: Buffer | string): void {
    if (this.done) throw new Error('ZIP já fechado');
    if (!validName(name)) throw new Error(`Nome inválido no ZIP: ${name}`);
    if (this.names.has(name)) throw new Error(`Nome repetido no ZIP: ${name}`);
    if (this.entries.length >= MAX_ENTRIES) throw new ZipLimitError('Arquivos demais para um ZIP sem ZIP64');
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const deflated = deflateRawSync(data, { level: 6 });
    const [method, stored] = deflated.length < data.length ? [DEFLATE, deflated] : [STORE, data];
    const nameBytes = Buffer.from(name, 'utf8');
    if (data.length > MAX_SIZE || this.offset + 30 + nameBytes.length + stored.length > MAX_SIZE) {
      throw new ZipLimitError('ZIP maior que 4 GB');
    }
    const { date, time } = dosDateTime(this.stamp.modifiedAt, this.stamp.timeZone);
    const crc = crc32(data);

    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_HEADER, 0);
    header.writeUInt16LE(VERSION, 4);
    header.writeUInt16LE(UTF8_FLAG, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(stored.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(0, 28);

    this.entries.push({
      name: nameBytes,
      method,
      time,
      date,
      crc,
      compressedSize: stored.length,
      size: data.length,
      offset: this.offset,
    });
    this.names.add(name);
    this.chunks.push(header, nameBytes, stored);
    this.offset += header.length + nameBytes.length + stored.length;
  }

  /** Fecha o ZIP: o diretório central e o registro final. Depois disso, não aceita mais arquivos. */
  finish(): Buffer {
    if (this.done) throw new Error('ZIP já fechado');
    this.done = true;
    const centralStart = this.offset;
    let centralSize = 0;
    for (const entry of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_HEADER, 0);
      // Feito por: MS-DOS (0), versão 2.0; os atributos externos ficam zerados.
      header.writeUInt16LE(VERSION, 4);
      header.writeUInt16LE(VERSION, 6);
      header.writeUInt16LE(UTF8_FLAG, 8);
      header.writeUInt16LE(entry.method, 10);
      header.writeUInt16LE(entry.time, 12);
      header.writeUInt16LE(entry.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(0, 30);
      header.writeUInt16LE(0, 32);
      header.writeUInt16LE(0, 34);
      header.writeUInt16LE(0, 36);
      header.writeUInt32LE(0, 38);
      header.writeUInt32LE(entry.offset, 42);
      this.chunks.push(header, entry.name);
      centralSize += header.length + entry.name.length;
    }
    if (centralStart + centralSize + 22 > MAX_SIZE) throw new ZipLimitError('ZIP maior que 4 GB');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_CENTRAL, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralStart, 16);
    end.writeUInt16LE(0, 20);
    this.chunks.push(end);
    return Buffer.concat(this.chunks);
  }
}
