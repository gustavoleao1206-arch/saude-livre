import { CursorSchema } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { ProblemException } from '../errors/problem.exception.js';
import { requestHash } from '../idempotency/idempotency.service.js';
import { escapeLike } from '../db/search.js';
import { decodeAuditCursor, decodeIdCursor, encodeCursor, pageFrom } from './cursor.js';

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
  it('ida e volta, em base64url aceito pelo contrato (CursorSchema)', () => {
    const idCursor = encodeCursor('id', [ID]);
    expect(CursorSchema.safeParse(idCursor).success).toBe(true);
    expect(decodeIdCursor(idCursor)).toBe(ID);
    const auditCursor = encodeCursor('audit', ['2026-11-06T12:00:00.123456Z', ID]);
    expect(CursorSchema.safeParse(auditCursor).success).toBe(true);
    expect(decodeAuditCursor(auditCursor)).toEqual({ occurredAt: '2026-11-06T12:00:00.123456Z', id: ID });
  });

  it('cursor malformado, de outro tipo ou com valores inválidos → validation_failed em cursor', () => {
    const bad = [
      'nao-e-base64-json',
      Buffer.from('{"a":1}').toString('base64url'),
      encodeCursor('audit', ['2026-11-06T12:00:00.123456Z', ID]),
      encodeCursor('id', ['nao-e-uuid']),
      encodeCursor('id', [ID, ID]),
    ];
    for (const cursor of bad) {
      const problem = problemOf(() => decodeIdCursor(cursor));
      expect(problem.code).toBe('validation_failed');
      expect(problem.toProblem().errors).toEqual([{ path: 'cursor', message: 'Cursor inválido' }]);
    }
    expect(problemOf(() => decodeAuditCursor(encodeCursor('audit', ['2026-11-06T12:00:00Z', ID]))).code).toBe(
      'validation_failed',
    );
    expect(problemOf(() => decodeAuditCursor(encodeCursor('id', [ID]))).code).toBe('validation_failed');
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
