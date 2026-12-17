import { describe, expect, it, vi } from 'vitest';
import type { ClockService } from '../../core/clock/clock.service.js';
import type { RiaAssembler } from './ria-assembler.js';
import { FhirRndsProvider, rndsLocationId, type RndsFhirConfig } from './rnds-fhir-provider.js';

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

  it('não tenta autenticar credencial ausente, expirada ou de outra unidade ou ambiente', async () => {
    const day = new Date('2026-12-15T12:30:00Z');
    const clock = { now: () => day } as ClockService;
    const assembler = {
      load: vi.fn().mockResolvedValue({ unitId: 'unidade', appliedAt: day }),
    } as unknown as RiaAssembler;
    const config: RndsFhirConfig = {
      environment: 'homologation',
      requesterId: '1',
      authUrl: 'http://127.0.0.1:1/token',
      bundleUrl: 'http://127.0.0.1:1/api/fhir/r4/Bundle',
    };
    const until = new Date('2026-12-31T00:00:00Z');
    const approval: NonNullable<RndsFhirConfig['approval']> = {
      cnes: '1111111',
      requesterId: '1',
      tenantId: 'rede',
      unitId: 'unidade',
      environment: 'homologation',
      soleTransmitter: true,
      from: new Date(0),
      until,
      credentialUntil: until,
      combinations: [],
    };
    for (const change of [
      { unitId: 'outra' },
      { tenantId: 'outra' },
      { credentialUntil: day },
      { requesterId: '2' },
      { soleTransmitter: false },
      { environment: 'production' as const },
      { from: until },
      null,
    ]) {
      const provider = new FhirRndsProvider(
        { ...config, ...(change ? { approval: { ...approval, ...change } } : {}) },
        assembler,
        clock,
      );
      expect(
        await provider.submit({
          tenantId: 'rede',
          applicationId: 'app',
          outboxId: 'id',
          kind: 'register',
          lotNumber: 'TESTE',
          attempt: 1,
          registeredId: null,
        }),
      ).toMatchObject({ ok: false, retryable: false, code: 'RNDS-CREDENCIAMENTO' });
    }
  });
});
