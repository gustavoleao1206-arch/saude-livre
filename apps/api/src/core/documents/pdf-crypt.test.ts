import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { rc4 } from './pdf-crypt.js';
import { extractPdfText, parsePdf } from './pdf-text.js';

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...parts: Buffer[]) => createHash('md5').update(Buffer.concat(parts)).digest();
const sha256 = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest();
const padded = (password: string) => Buffer.concat([Buffer.from(password, 'latin1'), PAD]).subarray(0, 32);
const hex = (b: Buffer) => `<${b.toString('hex')}>`;
const PLAIN = Buffer.from('BT /F1 10 Tf 40 700 Td (Valor do documento 1.200,00) Tj ET', 'latin1');
const ID = Buffer.from('00112233445566778899aabbccddeeff', 'hex');

function pdf(encrypt: string, content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(
      '%PDF-1.6\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n' +
        `4 0 obj\n<< /Length ${String(content.length)} >>\nstream\n`,
      'latin1',
    ),
    content,
    Buffer.from(
      '\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n' +
        `6 0 obj\n<< /Filter /Standard ${encrypt} >>\nendobj\n` +
        `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [${hex(ID)} ${hex(ID)}] >>\n%%EOF\n`,
      'latin1',
    ),
  ]);
}

/** RC4 ou AES de 128 bits (revisões 3 e 4), com a senha de abertura dada; vazia = só a edição e a cópia travadas. */
function protect128(password: string, aes: boolean): Buffer {
  const owner = randomBytes(32);
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-3904);
  let key = md5(padded(password), owner, permissions, ID);
  for (let i = 0; i < 50; i++) key = md5(key);
  let user = rc4(key, md5(PAD, ID));
  for (let i = 1; i <= 19; i++)
    user = rc4(
      key.map((b) => b ^ i),
      user,
    );
  const objectKey = md5(key, Buffer.from([4, 0, 0, 0, 0]), aes ? Buffer.from('sAlT') : Buffer.alloc(0));
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-cbc', objectKey, iv);
  const content = aes ? Buffer.concat([iv, cipher.update(PLAIN), cipher.final()]) : rc4(objectKey, PLAIN);
  const filter = aes
    ? '/V 4 /R 4 /Length 128 /CF << /StdCF << /CFM /AESV2 /Length 16 >> >> /StmF /StdCF /StrF /StdCF'
    : '/V 2 /R 3 /Length 128';
  return pdf(`${filter} /P -3904 /O ${hex(owner)} /U ${hex(Buffer.concat([user, Buffer.alloc(16)]))}`, content);
}

/** AES de 256 bits (revisão 5): a chave do arquivo vem embrulhada pela senha. */
function protect256(password: string): Buffer {
  const [fileKey, check, salt] = [randomBytes(32), randomBytes(8), randomBytes(8)];
  const secret = Buffer.from(password, 'utf8');
  const wrap = createCipheriv('aes-256-cbc', sha256(secret, salt), Buffer.alloc(16));
  wrap.setAutoPadding(false);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', fileKey, iv);
  return pdf(
    '/V 5 /R 5 /Length 256 /CF << /StdCF << /CFM /AESV3 /Length 32 >> >> /StmF /StdCF /StrF /StdCF /P -3904 ' +
      `/O ${hex(randomBytes(48))} /U ${hex(Buffer.concat([sha256(secret, check), check, salt]))} ` +
      `/UE ${hex(Buffer.concat([wrap.update(fileKey), wrap.final()]))}`,
    Buffer.concat([iv, cipher.update(PLAIN), cipher.final()]),
  );
}

/** ADR-0064: o PDF travado só para edição abre em qualquer leitor, e aqui também; o que pede senha continua fechado. */
describe('PDF protegido', () => {
  it.each([
    ['RC4 de 128 bits', () => protect128('', false)],
    ['AES de 128 bits', () => protect128('', true)],
    ['AES de 256 bits', () => protect256('')],
  ])('%s sem senha de abertura: lê o texto', (_name, make) => {
    const read = extractPdfText(make());
    expect(read.ok && read.texts.join('\n')).toContain('Valor do documento 1.200,00');
  });

  it.each([
    ['RC4', () => protect128('segredo', false)],
    ['AES de 128 bits', () => protect128('segredo', true)],
    ['AES de 256 bits', () => protect256('segredo')],
  ])('%s com senha de abertura: encrypted, sem tentar adivinhar', (_name, make) => {
    expect(parsePdf(make())).toEqual({ ok: false, reason: 'encrypted' });
  });
});
