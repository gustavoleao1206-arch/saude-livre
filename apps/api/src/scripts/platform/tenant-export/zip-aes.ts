import { createCipheriv, createHmac, type Hmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { constants, deflateRawSync } from 'node:zlib';

/**
 * ZIP com cifragem AES-256 no padrão WinZip AE-2 (ADR-0027), só com `node:crypto` e `node:zlib`, sem dependência nova.
 * Abre no 7-Zip (Windows e Linux), no Keka e no The Unarchiver (macOS) com a senha entregue por outro canal.
 *
 * Por arquivo do ZIP: `sal(16) | verificador(2) | dados cifrados | autenticação(10)`.
 * - Chaves: PBKDF2-HMAC-SHA1(senha, sal, 1000 iterações) → 32 bytes da chave AES, 32 da chave HMAC e 2 do verificador.
 *   As 1000 iterações são fixas no padrão: por isso a senha é SEMPRE aleatória, com cerca de 119 bits (`generateExportPassword`).
 * - Cifra: AES-256 em modo contador, com o contador em little-endian começando em 1 (o do padrão WinZip).
 * - Autenticação: HMAC-SHA1 sobre os dados cifrados, truncado em 10 bytes (cifrar e depois autenticar).
 * - AE-2: o CRC-32 fica zerado (a autenticação o substitui e não vaza informação do conteúdo).
 *
 * Os nomes dos arquivos e os tamanhos ficam às claras (é assim no padrão): só nomes de tabela, nenhum dado.
 * Sem ZIP64: mais de 65.535 arquivos ou 4 GiB recusa (`ZipLimitError`).
 */

/** Destino dos bytes do ZIP. O cabeçalho local é reescrito no fim do arquivo, com o mesmo tamanho. */
export interface ZipSink {
  /** Acrescenta ao fim. */
  append(bytes: Buffer): Promise<void>;
  /** Acrescenta um cabeçalho e devolve a referência para reescrevê-lo. */
  appendHeader(bytes: Buffer): Promise<number>;
  /** Reescreve o cabeçalho (mesmo tamanho) com os tamanhos finais. */
  rewriteHeader(ref: number, bytes: Buffer): Promise<void>;
}

export class ZipLimitError extends Error {
  override readonly name = 'ZipLimitError';
}

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
const METHOD_AES = 99;
const METHOD_DEFLATE = 8;
/** 5.1: a versão mínima do formato com AES. */
const VERSION_NEEDED = 51;
/** Feito em Unix (3), versão 5.1: os atributos externos levam a permissão 0600. */
const VERSION_MADE_BY = (3 << 8) | VERSION_NEEDED;
/** Bit 0 (cifrado) e bit 11 (nomes em UTF-8). */
const FLAGS = 0x0001 | 0x0800;
const SALT_BYTES = 16;
const VERIFIER_BYTES = 2;
const AUTH_BYTES = 10;
const PBKDF2_ITERATIONS = 1000;
const MAX_32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;
/** Tamanho do lote compactado de cada vez (o dicionário recomeça a cada lote; a perda de compactação é mínima). */
const DEFLATE_BATCH = 512 * 1024;
/** Arquivo comum com permissão rw------- (o 7-Zip e o unzip do Unix a aplicam ao extrair). */
const EXTERNAL_ATTRS = (0o100600 << 16) >>> 0;

/** Campo extra do AES (0x9901): AE-2, fornecedor "AE", força 3 (AES-256), método real deflate. */
function aesExtraField(): Buffer {
  const extra = Buffer.alloc(11);
  extra.writeUInt16LE(0x9901, 0);
  extra.writeUInt16LE(7, 2);
  extra.writeUInt16LE(2, 4);
  extra.write('AE', 6, 'latin1');
  extra.writeUInt8(3, 8);
  extra.writeUInt16LE(METHOD_DEFLATE, 9);
  return extra;
}

/** Data e hora no formato do MS-DOS (UTC; o manifesto traz o instante exato em ISO 8601). */
function dosDateTime(at: Date): { date: number; time: number } {
  const year = Math.min(Math.max(at.getUTCFullYear(), 1980), 2107);
  return {
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
  };
}

/** AES-256 em modo contador do WinZip: contador de 16 bytes em little-endian, o primeiro bloco com 1. */
class WinZipCtr {
  private readonly counter = Buffer.alloc(16);
  private keystream = Buffer.alloc(0);
  private used = 0;

  constructor(private readonly key: Buffer) {
    this.counter[0] = 1;
  }

  private increment(): void {
    for (let i = 0; i < 16; i++) {
      this.counter[i] = (this.counter[i]! + 1) & 0xff;
      if (this.counter[i] !== 0) return;
    }
  }

  transform(data: Buffer): Buffer {
    const out = Buffer.allocUnsafe(data.length);
    let i = 0;
    while (i < data.length && this.used < this.keystream.length) out[i] = data[i++]! ^ this.keystream[this.used++]!;
    if (i === data.length) return out;
    const remaining = data.length - i;
    const blocks = Math.ceil(remaining / 16);
    const counters = Buffer.allocUnsafe(blocks * 16);
    for (let b = 0; b < blocks; b++) {
      this.counter.copy(counters, b * 16);
      this.increment();
    }
    const ecb = createCipheriv('aes-256-ecb', this.key, null);
    ecb.setAutoPadding(false);
    this.keystream = Buffer.concat([ecb.update(counters), ecb.final()]);
    for (let j = 0; j < remaining; j++) out[i + j] = data[i + j]! ^ this.keystream[j]!;
    this.used = remaining;
    return out;
  }
}

/** Chaves do arquivo a partir da senha e do sal (PBKDF2-HMAC-SHA1, 66 bytes). */
export function winZipAesKeys(password: string, salt: Buffer) {
  const derived = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, PBKDF2_ITERATIONS, 32 * 2 + VERIFIER_BYTES, 'sha1');
  return {
    aesKey: derived.subarray(0, 32),
    hmacKey: derived.subarray(32, 64),
    verifier: derived.subarray(64, 66),
  };
}

/** Decifra um trecho no modo contador do WinZip (usado pelos testes para conferir o formato). */
export const winZipCtr = (key: Buffer, data: Buffer): Buffer => new WinZipCtr(key).transform(data);

interface CentralEntry {
  readonly name: Buffer;
  readonly offset: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly date: number;
  readonly time: number;
}

interface OpenEntry {
  readonly name: Buffer;
  readonly offset: number;
  readonly headerRef: number;
  readonly ctr: WinZipCtr;
  readonly hmac: Hmac;
  readonly date: number;
  readonly time: number;
  pending: Buffer[];
  pendingBytes: number;
  compressedSize: number;
  uncompressedSize: number;
}

/**
 * Gravador do ZIP cifrado, um arquivo de cada vez: `start(nome)`, `write(...)`, `end()`, e `finish()` no fim.
 * A compactação é feita em lotes de 512 KiB (deflate com `Z_SYNC_FLUSH` em cada lote e `Z_FINISH` no último): a
 * memória fica limitada, e o conteúdo vai cifrado para o destino à medida que sai.
 */
export class ZipAesWriter {
  private position = 0;
  private readonly entries: CentralEntry[] = [];
  private current: OpenEntry | null = null;
  private finished = false;

  constructor(
    private readonly sink: ZipSink,
    private readonly password: string,
    private readonly modifiedAt: Date = new Date(),
  ) {
    if (password.length < 20) throw new Error('A senha da exportação precisa ser aleatória e longa');
  }

  get bytesWritten(): number {
    return this.position;
  }

  private localHeader(name: Buffer, compressedSize: number, uncompressedSize: number, date: number, time: number) {
    const extra = aesExtraField();
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_HEADER, 0);
    header.writeUInt16LE(VERSION_NEEDED, 4);
    header.writeUInt16LE(FLAGS, 6);
    header.writeUInt16LE(METHOD_AES, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(0, 14); // CRC-32 zerado (AE-2)
    header.writeUInt32LE(compressedSize, 18);
    header.writeUInt32LE(uncompressedSize, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(extra.length, 28);
    return Buffer.concat([header, name, extra]);
  }

  private async emit(bytes: Buffer): Promise<void> {
    if (bytes.length === 0) return;
    await this.sink.append(bytes);
    this.position += bytes.length;
  }

  async start(fileName: string): Promise<void> {
    if (this.current || this.finished) throw new Error('Feche o arquivo anterior do ZIP antes de abrir outro');
    if (this.entries.length >= MAX_ENTRIES) throw new ZipLimitError('Mais de 65.535 arquivos no ZIP (sem ZIP64)');
    const name = Buffer.from(fileName, 'utf8');
    const { date, time } = dosDateTime(this.modifiedAt);
    const offset = this.position;
    const header = this.localHeader(name, 0, 0, date, time);
    const headerRef = await this.sink.appendHeader(header);
    this.position += header.length;
    const salt = randomBytes(SALT_BYTES);
    const keys = winZipAesKeys(this.password, salt);
    await this.emit(Buffer.concat([salt, keys.verifier]));
    this.current = {
      name,
      offset,
      headerRef,
      ctr: new WinZipCtr(Buffer.from(keys.aesKey)),
      hmac: createHmac('sha1', keys.hmacKey),
      date,
      time,
      pending: [],
      pendingBytes: 0,
      compressedSize: SALT_BYTES + VERIFIER_BYTES,
      uncompressedSize: 0,
    };
  }

  private async sealBatch(entry: OpenEntry, final: boolean): Promise<void> {
    const plain = Buffer.concat(entry.pending);
    entry.pending = [];
    entry.pendingBytes = 0;
    const compressed = deflateRawSync(plain, {
      level: 6,
      finishFlush: final ? constants.Z_FINISH : constants.Z_SYNC_FLUSH,
    });
    const encrypted = entry.ctr.transform(compressed);
    entry.hmac.update(encrypted);
    entry.compressedSize += encrypted.length;
    await this.emit(encrypted);
  }

  async write(data: string | Buffer): Promise<void> {
    const entry = this.current;
    if (!entry) throw new Error('Nenhum arquivo do ZIP aberto');
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    if (bytes.length === 0) return;
    entry.pending.push(bytes);
    entry.pendingBytes += bytes.length;
    entry.uncompressedSize += bytes.length;
    if (entry.uncompressedSize > MAX_32) throw new ZipLimitError('Arquivo do ZIP maior que 4 GiB (sem ZIP64)');
    if (entry.pendingBytes >= DEFLATE_BATCH) await this.sealBatch(entry, false);
  }

  async end(): Promise<{ compressedSize: number; uncompressedSize: number }> {
    const entry = this.current;
    if (!entry) throw new Error('Nenhum arquivo do ZIP aberto');
    await this.sealBatch(entry, true);
    const auth = entry.hmac.digest().subarray(0, AUTH_BYTES);
    await this.emit(auth);
    entry.compressedSize += AUTH_BYTES;
    if (entry.compressedSize > MAX_32 || this.position > MAX_32) {
      throw new ZipLimitError('Exportação maior que 4 GiB (sem ZIP64)');
    }
    await this.sink.rewriteHeader(
      entry.headerRef,
      this.localHeader(entry.name, entry.compressedSize, entry.uncompressedSize, entry.date, entry.time),
    );
    this.entries.push({
      name: entry.name,
      offset: entry.offset,
      compressedSize: entry.compressedSize,
      uncompressedSize: entry.uncompressedSize,
      date: entry.date,
      time: entry.time,
    });
    this.current = null;
    return { compressedSize: entry.compressedSize, uncompressedSize: entry.uncompressedSize };
  }

  /** Grava o diretório central e o fim do ZIP. Devolve o tamanho total. */
  async finish(): Promise<number> {
    if (this.current) throw new Error('Feche o último arquivo do ZIP antes de terminar');
    if (this.finished) return this.position;
    const extra = aesExtraField();
    const start = this.position;
    const parts: Buffer[] = [];
    for (const e of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_HEADER, 0);
      header.writeUInt16LE(VERSION_MADE_BY, 4);
      header.writeUInt16LE(VERSION_NEEDED, 6);
      header.writeUInt16LE(FLAGS, 8);
      header.writeUInt16LE(METHOD_AES, 10);
      header.writeUInt16LE(e.time, 12);
      header.writeUInt16LE(e.date, 14);
      header.writeUInt32LE(0, 16);
      header.writeUInt32LE(e.compressedSize, 20);
      header.writeUInt32LE(e.uncompressedSize, 24);
      header.writeUInt16LE(e.name.length, 28);
      header.writeUInt16LE(extra.length, 30);
      header.writeUInt16LE(0, 32); // comentário
      header.writeUInt16LE(0, 34); // disco
      header.writeUInt16LE(0, 36); // atributos internos
      header.writeUInt32LE(EXTERNAL_ATTRS, 38);
      header.writeUInt32LE(e.offset, 42);
      parts.push(header, e.name, extra);
    }
    const central = Buffer.concat(parts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_CENTRAL, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(start, 16);
    end.writeUInt16LE(0, 20);
    if (start + central.length + end.length > MAX_32) throw new ZipLimitError('Exportação maior que 4 GiB (sem ZIP64)');
    await this.emit(Buffer.concat([central, end]));
    this.finished = true;
    return this.position;
  }
}

const charRange = (first: string, last: string): string[] =>
  Array.from({ length: last.charCodeAt(0) - first.charCodeAt(0) + 1 }, (_, i) =>
    String.fromCharCode(first.charCodeAt(0) + i),
  );

/** Símbolos sem ambiguidade ao ditar (sem 0/O nem 1/I/L): A a Z e 2 a 9, 31 ao todo. */
const SYMBOLS = [...charRange('A', 'Z'), ...charRange('2', '9')].filter((c) => !'ILO'.includes(c)).join('');

/**
 * Senha da exportação: 24 símbolos aleatórios (cerca de 119 bits) em seis grupos de quatro, para ditar por telefone
 * (`ABCD-EFGH-…`; os hífens fazem parte da senha). Nunca escolhida por pessoa: o padrão fixa só 1000 iterações.
 */
export function generateExportPassword(): string {
  const symbols: string[] = [];
  while (symbols.length < 24) {
    for (const byte of randomBytes(32)) {
      // 248 = 31 × 8: descarta o resto para não enviesar a escolha.
      if (byte < 248 && symbols.length < 24) symbols.push(SYMBOLS[byte % SYMBOLS.length]!);
    }
  }
  return [0, 4, 8, 12, 16, 20].map((i) => symbols.slice(i, i + 4).join('')).join('-');
}
