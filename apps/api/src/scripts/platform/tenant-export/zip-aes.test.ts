import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readZipAes, ZipReadError } from '../../../../test/support/zip-aes-reader.js';
import { generateExportPassword, ZipAesWriter, type ZipSink } from './zip-aes.js';

/** Destino em memória: os cabeçalhos guardam a posição para a reescrita. */
class MemorySink implements ZipSink {
  private parts: Buffer[] = [];
  private size = 0;
  private readonly headers = new Map<number, number>();

  append(bytes: Buffer): Promise<void> {
    this.parts.push(Buffer.from(bytes));
    this.size += bytes.length;
    return Promise.resolve();
  }

  appendHeader(bytes: Buffer): Promise<number> {
    const ref = this.headers.size;
    this.headers.set(ref, this.size);
    return this.append(bytes).then(() => ref);
  }

  rewriteHeader(ref: number, bytes: Buffer): Promise<void> {
    const all = this.bytes();
    bytes.copy(all, this.headers.get(ref));
    this.parts = [all];
    return Promise.resolve();
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }
}

async function build(password: string, files: [string, Buffer][]): Promise<Buffer> {
  const sink = new MemorySink();
  const zip = new ZipAesWriter(sink, password, new Date('2026-12-01T12:34:56Z'));
  for (const [name, content] of files) {
    await zip.start(name);
    // Em pedaços desiguais, para cruzar os lotes de compactação e os blocos do contador.
    for (let at = 0; at < content.length; at += 70_001) await zip.write(content.subarray(at, at + 70_001));
    await zip.end();
  }
  const size = await zip.finish();
  const bytes = sink.bytes();
  expect(bytes.length).toBe(size);
  return bytes;
}

const sevenZip = (() => {
  const found = spawnSync('7zz', ['i'], { stdio: 'ignore' });
  return found.status === 0 ? '7zz' : null;
})();

describe('ZIP AES-256 da exportação (ADR-0027)', () => {
  const password = generateExportPassword();
  // Texto repetitivo (compacta) e bytes aleatórios (não compactam), com mais de um lote de 512 KiB.
  const csv = Buffer.from('"id","nome"\r\n'.concat('"019a","Pessoa Fictícia Ção"\r\n'.repeat(60_000)), 'utf8');
  const noise = randomBytes(1_300_000);
  const files: [string, Buffer][] = [
    ['dados/pacientes.csv', csv],
    ['dados/vazia.csv', Buffer.alloc(0)],
    ['binario.bin', noise],
  ];

  it('gera a senha com 24 símbolos sem ambiguidade, em seis grupos', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const p = generateExportPassword();
      expect(p).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){5}$/);
      seen.add(p);
    }
    expect(seen.size).toBe(50);
  });

  it('cifra, autentica e devolve o mesmo conteúdo, com AE-2 e permissão 0600', async () => {
    const zip = await build(password, files);
    // Nada do conteúdo às claras.
    expect(zip.includes(Buffer.from('Pessoa Fictícia'))).toBe(false);
    const entries = readZipAes(zip, password);
    expect(entries.map((e) => e.name)).toEqual(files.map(([n]) => n));
    for (const [i, e] of entries.entries()) {
      expect(e.content.equals(files[i]![1])).toBe(true);
      expect(e.method).toBe(99);
      expect(e.flags & 1).toBe(1);
      expect(e.crc).toBe(0);
      expect(e.externalMode).toBe(0o100600);
    }
  });

  it('recusa a senha errada e o conteúdo adulterado', async () => {
    const zip = await build(password, files.slice(0, 1));
    expect(() => readZipAes(zip, generateExportPassword())).toThrow(ZipReadError);
    const tampered = Buffer.from(zip);
    tampered[200] = tampered[200]! ^ 0x01;
    expect(() => readZipAes(tampered, password)).toThrow(/Autenticação inválida/);
  });

  it.skipIf(!sevenZip)('abre no 7-Zip com a senha e recusa sem ela', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sl-zip-aes-'));
    try {
      const file = join(dir, 'exportacao.zip');
      writeFileSync(file, await build(password, files));
      const test = spawnSync(sevenZip!, ['t', `-p${password}`, file], { encoding: 'utf8' });
      expect(test.status, test.stdout + test.stderr).toBe(0);
      expect(test.stdout).toMatch(/Everything is Ok/);
      const listed = execFileSync(sevenZip!, ['l', '-slt', `-p${password}`, file], { encoding: 'utf8' });
      expect(listed).toMatch(/Method = AES-256 Deflate/);
      const extracted = execFileSync(sevenZip!, ['x', '-so', `-p${password}`, file, 'dados/pacientes.csv'], {
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(extracted.equals(csv)).toBe(true);
      const wrong = spawnSync(sevenZip!, ['t', '-pSENHA-ERRADA-1234567890', file], { encoding: 'utf8' });
      expect(wrong.status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
