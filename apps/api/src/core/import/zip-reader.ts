import { crc32, inflateRawSync } from 'node:zlib';

/**
 * Leitor de ZIP sem dependência (ADR-0033), para o XLSX enviado pela tela: lê o diretório central (nunca confia nos
 * cabeçalhos locais para os tamanhos), descompacta só as partes pedidas com o `inflateRaw` do `node:zlib` e confere o
 * tamanho e o CRC-32 de cada uma. Contra a "bomba de ZIP": o número de partes e a SOMA dos tamanhos descompactados
 * declarados têm teto, e cada parte só descompacta até o tamanho declarado (`maxOutputLength`): passar disso é erro.
 * Recusa ZIP64, ZIP cifrado, em vários discos, com nome repetido e qualquer método além de *store* e *deflate*.
 *
 * Os erros dizem só o motivo (nunca o conteúdo do arquivo).
 */

const END_OF_CENTRAL = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const STORE = 0;
const DEFLATE = 8;

export type ZipReadReason = 'corrupt' | 'too_large' | 'unsupported';

export class ZipReadError extends Error {
  override readonly name = 'ZipReadError';
  constructor(readonly reason: ZipReadReason) {
    super(
      reason === 'too_large'
        ? 'ZIP grande demais'
        : reason === 'unsupported'
          ? 'ZIP em formato não aceito'
          : 'ZIP corrompido',
    );
  }
}

export interface ZipLimits {
  /** Partes no diretório central. */
  readonly maxEntries: number;
  /** Soma dos tamanhos descompactados de TODAS as partes. */
  readonly maxTotalBytes: number;
}

interface ZipEntry {
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
}

export class ZipReader {
  private constructor(
    private readonly buf: Buffer,
    private readonly entries: ReadonlyMap<string, ZipEntry>,
    private readonly centralStart: number,
  ) {}

  /** Nomes das partes, na ordem do diretório central. */
  get names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  static open(input: Uint8Array, limits: ZipLimits): ZipReader {
    const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    if (buf.length < 22) throw new ZipReadError('corrupt');
    // O registro final fica nos últimos 22 bytes mais o comentário (até 65.535 bytes).
    let end = -1;
    for (let i = buf.length - 22, min = Math.max(0, buf.length - 22 - 0xffff); i >= min; i--) {
      if (buf.readUInt32LE(i) === END_OF_CENTRAL) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new ZipReadError('corrupt');
    const disk = buf.readUInt16LE(end + 4);
    const centralDisk = buf.readUInt16LE(end + 6);
    const onDisk = buf.readUInt16LE(end + 8);
    const total = buf.readUInt16LE(end + 10);
    const centralSize = buf.readUInt32LE(end + 12);
    const centralStart = buf.readUInt32LE(end + 16);
    const commentLength = buf.readUInt16LE(end + 20);
    if (total === 0xffff || centralSize === 0xffffffff || centralStart === 0xffffffff) {
      throw new ZipReadError('unsupported');
    }
    if (disk !== 0 || centralDisk !== 0 || onDisk !== total) throw new ZipReadError('unsupported');
    if (end + 22 + commentLength > buf.length) throw new ZipReadError('corrupt');
    if (total > limits.maxEntries) throw new ZipReadError('too_large');
    if (centralStart + centralSize > end) throw new ZipReadError('corrupt');

    const entries = new Map<string, ZipEntry>();
    const centralEnd = centralStart + centralSize;
    let declared = 0;
    let p = centralStart;
    for (let i = 0; i < total; i++) {
      if (p + 46 > centralEnd || buf.readUInt32LE(p) !== CENTRAL_HEADER) throw new ZipReadError('corrupt');
      const flags = buf.readUInt16LE(p + 8);
      const method = buf.readUInt16LE(p + 10);
      const crc = buf.readUInt32LE(p + 16);
      const compressedSize = buf.readUInt32LE(p + 20);
      const size = buf.readUInt32LE(p + 24);
      const nameLength = buf.readUInt16LE(p + 28);
      const extraLength = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      const localOffset = buf.readUInt32LE(p + 42);
      const next = p + 46 + nameLength + extraLength + commentLen;
      if (next > centralEnd) throw new ZipReadError('corrupt');
      // Bit 0: cifrado (o XLSX com senha do Excel nem é ZIP, mas um ZIP cifrado também não serve).
      if (flags & 0x1) throw new ZipReadError('unsupported');
      if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
        throw new ZipReadError('unsupported');
      }
      const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
      if (entries.has(name)) throw new ZipReadError('corrupt');
      declared += size;
      if (declared > limits.maxTotalBytes) throw new ZipReadError('too_large');
      if (localOffset + 30 > centralStart) throw new ZipReadError('corrupt');
      entries.set(name, { method, crc, compressedSize, size, localOffset });
      p = next;
    }
    return new ZipReader(buf, entries, centralStart);
  }

  /** O conteúdo descompactado da parte, ou nulo se ela não existe. */
  read(name: string): Buffer | null {
    const entry = this.entries.get(name);
    if (!entry) return null;
    const { buf } = this;
    const p = entry.localOffset;
    if (buf.readUInt32LE(p) !== LOCAL_HEADER) throw new ZipReadError('corrupt');
    const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
    const end = start + entry.compressedSize;
    if (end > this.centralStart) throw new ZipReadError('corrupt');
    const data = buf.subarray(start, end);
    let out: Buffer;
    if (entry.method === STORE) {
      if (entry.compressedSize !== entry.size) throw new ZipReadError('corrupt');
      out = Buffer.from(data);
    } else if (entry.method === DEFLATE) {
      try {
        // Nunca além do tamanho declarado (que já passou pelo teto da soma): a bomba para aqui.
        out = inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        throw new ZipReadError(code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'corrupt');
      }
    } else {
      throw new ZipReadError('unsupported');
    }
    if (out.length !== entry.size || crc32(out) >>> 0 !== entry.crc) throw new ZipReadError('corrupt');
    return out;
  }
}
