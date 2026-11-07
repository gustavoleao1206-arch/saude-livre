import { randomBytes } from 'node:crypto';
import { CursorSchema } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { ProblemException } from '../errors/problem.exception.js';
import { requestHash } from '../idempotency/idempotency.service.js';
import { escapeLike } from '../db/search.js';
import { CursorCodec, decodeAuditCursor, encodeCursor, pageFrom } from './cursor.js';

const ID = '019a5c1e-0000-7000-8000-000000000001';

const problemOf = (fn: () => unknown): ProblemException => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ProblemException) return error;
    throw error;
  }
  throw new Error('era esperado um erro');
};

describe('cursores opacos', () => {
  const codec = new CursorCodec(randomBytes(32));
  const OWNER = { tenantId: '019a5c1e-0000-7000-8000-0000000000a1', userId: '019a5c1e-0000-7000-8000-0000000000b1' };

  it('auditoria: ida e volta, em base64url aceito pelo contrato (CursorSchema)', () => {
    const auditCursor = encodeCursor('audit', ['2026-11-06T12:00:00.123456Z', ID]);
    expect(CursorSchema.safeParse(auditCursor).success).toBe(true);
    expect(decodeAuditCursor(auditCursor)).toEqual({ occurredAt: '2026-11-06T12:00:00.123456Z', id: ID });
  });

  it('listas por nome: guarda a posição (nome, id) cifrada — o nome não aparece no cursor', () => {
    const cursor = codec.encodeName('users', OWNER, { name: 'Ana Souza', id: ID });
    expect(CursorSchema.safeParse(cursor).success).toBe(true);
    expect(Buffer.from(cursor, 'base64url').toString('latin1')).not.toContain('Ana');
    expect(codec.decodeName('users', OWNER, cursor)).toEqual({ name: 'Ana Souza', id: ID });
    // Cifra com nonce aleatório: a mesma posição gera cursores diferentes.
    expect(codec.encodeName('users', OWNER, { name: 'Ana Souza', id: ID })).not.toBe(cursor);
  });

  it('o maior nome possível (200 caracteres de 3 bytes) cabe no CursorSchema', () => {
    const name = '€'.repeat(200);
    const cursor = codec.encodeName('legal_entities', OWNER, { name, id: ID });
    expect(CursorSchema.safeParse(cursor).success).toBe(true);
    expect(codec.decodeName('legal_entities', OWNER, cursor).name).toBe(name);
  });

  it('cursor alterado, de outra lista, de outro usuário ou tenant, ou de outra chave → validation_failed', () => {
    const cursor = codec.encodeName('users', OWNER, { name: 'Ana Souza', id: ID });
    const bytes = Buffer.from(cursor, 'base64url');
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1;
    const legacy = Buffer.from(JSON.stringify(['id', ID])).toString('base64url');
    const bad: [string, () => unknown][] = [
      ['alterado', () => codec.decodeName('users', OWNER, bytes.toString('base64url'))],
      ['outra lista', () => codec.decodeName('units', OWNER, cursor)],
      ['outro usuário', () => codec.decodeName('users', { ...OWNER, userId: ID }, cursor)],
      ['outro tenant', () => codec.decodeName('users', { ...OWNER, tenantId: ID }, cursor)],
      ['outra chave', () => new CursorCodec(randomBytes(32)).decodeName('users', OWNER, cursor)],
      ['formato antigo (só o id)', () => codec.decodeName('users', OWNER, legacy)],
      ['lixo', () => codec.decodeName('users', OWNER, 'nao-e-base64-json')],
      ['vazio', () => codec.decodeName('users', OWNER, Buffer.alloc(40).toString('base64url'))],
    ];
    for (const [label, fn] of bad) {
      const problem = problemOf(fn);
      expect(problem.code, label).toBe('validation_failed');
      expect(problem.toProblem().errors, label).toEqual([{ path: 'cursor', message: 'Cursor inválido' }]);
    }
  });

  it('chave derivada do DATA_ENCRYPTION_KEY (HKDF): diferente da chave original e estável', () => {
    const env = { DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') };
    const cursor = CursorCodec.fromEnv(env).encodeName('units', OWNER, { name: 'Unidade', id: ID });
    expect(CursorCodec.fromEnv(env).decodeName('units', OWNER, cursor)).toEqual({ name: 'Unidade', id: ID });
    const raw = new CursorCodec(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
    expect(problemOf(() => raw.decodeName('units', OWNER, cursor)).code).toBe('validation_failed');
  });

  it('auditoria: cursor malformado, de outro tipo ou com valores inválidos → validation_failed em cursor', () => {
    expect(problemOf(() => decodeAuditCursor(encodeCursor('audit', ['2026-11-06T12:00:00Z', ID]))).code).toBe(
      'validation_failed',
    );
    expect(problemOf(() => decodeAuditCursor(encodeCursor('audit', ['2026-11-06T12:00:00.123456Z', 'x']))).code).toBe(
      'validation_failed',
    );
    expect(problemOf(() => decodeAuditCursor('nao-e-base64-json')).code).toBe('validation_failed');
    expect(problemOf(() => decodeAuditCursor(Buffer.from('{"a":1}').toString('base64url'))).code).toBe(
      'validation_failed',
    );
  });

  it('página: limit + 1 linhas indicam próxima página', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(pageFrom(rows, 2, (r) => r.id)).toEqual({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'b' });
    expect(pageFrom(rows, 3, (r) => r.id)).toEqual({ items: rows, nextCursor: null });
    expect(pageFrom([], 3, (r: { id: string }) => r.id)).toEqual({ items: [], nextCursor: null });
  });
});

describe('utilitários de consulta', () => {
  it('escapa os curingas do ILIKE e a barra invertida', () => {
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b');
    expect(escapeLike('Ana Souza')).toBe('Ana Souza');
  });

  it('hash de idempotência independe da ordem das chaves do corpo', () => {
    const a = requestHash('POST', '/api/v1/units', { name: 'X', code: 'Y', nested: { b: 1, a: 2 } });
    const b = requestHash('POST', '/api/v1/units', { nested: { a: 2, b: 1 }, code: 'Y', name: 'X' });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(Buffer.from(a).equals(Buffer.from(requestHash('POST', '/api/v1/units', { name: 'Z', code: 'Y' })))).toBe(
      false,
    );
    expect(Buffer.from(requestHash('POST', '/a', null)).equals(Buffer.from(requestHash('POST', '/b', null)))).toBe(
      false,
    );
  });
});
