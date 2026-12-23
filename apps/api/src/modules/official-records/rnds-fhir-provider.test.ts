import { describe, expect, it, vi } from 'vitest';
import type { ClockService } from '../../core/clock/clock.service.js';
import type { RndsChannelService } from './rnds-channel.service.js';
import { classifyRndsError, officialCodes, rndsIssue } from './rnds-errors.js';
import { FhirRndsProvider, rndsLocationId, tokenLifetimeMs } from './rnds-fhir-provider.js';

const clock = { now: () => new Date('2026-12-15T12:30:00Z') } as ClockService;
const recordConnection = vi.fn();
const channels = (open: unknown) =>
  ({
    environment: 'homologation',
    open: vi.fn().mockResolvedValue(open),
    recordConnection,
  }) as unknown as RndsChannelService;

describe('RNDS · validação sem transmitir dados', () => {
  it.each([
    ['/api/fhir/r4/Bundle/ficticio-01', 'ficticio-01'],
    ['https://example.invalid/api/fhir/r4/Composition/abc.123/_history/9', 'abc.123'],
    ['Bundle/abc.01', 'abc.01'],
    ['/api/fhir/r4/Bundle', null],
    ['/api/fhir/r4/Bundle/abc?token=privado', null],
    ['/api/fhir/r4/Bundle/id%20do%20paciente', null],
    ['/api/fhir/r4/Patient/abc', null],
    ['https://usuario:senha@example.invalid/Bundle/xyz', null],
    [undefined, null],
  ])('Location %s usa somente o identificador do documento', (value, expected) => {
    expect(rndsLocationId(value)).toBe(expected);
  });

  it('o prazo do token vem em milissegundos no guia oficial; em segundos também é entendido, sempre com folga', () => {
    const half = 30 * 60_000;
    for (const value of [1_800_000, 1800, '1800000']) {
      const life = tokenLifetimeMs(value);
      expect(life).toBeGreaterThan(20 * 60_000);
      expect(life).toBeLessThan(half);
    }
    for (const value of [undefined, null, -1, 'abc', Number.NaN]) {
      expect(tokenLifetimeMs(value)).toBeGreaterThanOrEqual(0);
      expect(tokenLifetimeMs(value)).toBeLessThan(half);
    }
  });

  it('só aceita endereço próprio com https, ou local', () => {
    const build = (servicesUrl: string) => () =>
      new FhirRndsProvider(channels(null), clock, { tokenUrl: 'https://127.0.0.1:1/token', servicesUrl });
    expect(build('https://127.0.0.1:1/api')).not.toThrow();
    expect(build('http://rnds.example/api')).toThrow();
    expect(build('https://rnds.example/api')).toThrow();
  });

  it('sem a unidade liberada, não abre canal nem pede token', async () => {
    const closed = channels(null);
    const provider = new FhirRndsProvider(closed, clock);
    expect(await provider.open('rede', 'unidade')).toBeNull();
    expect(await provider.test('rede', 'unidade')).toBeNull();
    expect(recordConnection).not.toHaveBeenCalled();
  });
});

describe('RNDS · respostas em português', () => {
  const body = (code: string, text = '') =>
    JSON.stringify({ issue: [{ details: { coding: [{ code }] }, diagnostics: text }] });

  it.each([
    [422, body('ERR895', 'CNS 987654321098766 de Fulana'), 'RNDS-PACIENTE'],
    [422, body('ERR866'), 'RNDS-DUPLICADA'],
    [422, body('ERR906'), 'RNDS-VINCULO'],
    [401, body('ERR883'), 'RNDS-ACESSO'],
    [401, '', 'RNDS-ACESSO'],
    [429, '', 'RNDS-INDISPONIVEL'],
    [503, '<html>', 'RNDS-INDISPONIVEL'],
    [500, body('ERR999'), 'RNDS-INDISPONIVEL'],
    [422, 'texto sem código', 'RNDS-RECUSADO'],
  ])('%s vira %s', (status, text, code) => {
    const found = classifyRndsError(status, text);
    expect(found.code).toBe(code);
    // Só o código sai daqui: o texto livre pode trazer documento e nome.
    expect(JSON.stringify(found)).not.toMatch(/Fulana|987654321098766/);
    expect(rndsIssue(found.code).message).toMatch(/[.]$/);
  });

  it('vários códigos: vale o mais específico, e todos ficam para o suporte', () => {
    const text = `${body('ERR802')}${body('ERR895')}`;
    expect(officialCodes(text)).toEqual(['ERR802', 'ERR895']);
    expect(classifyRndsError(422, text)).toEqual({ code: 'RNDS-PACIENTE', official: 'ERR802,ERR895' });
  });
});
