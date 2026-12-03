import { describe, expect, it } from 'vitest';
import {
  APPLICATION_DOSE_LABELS,
  APPLICATION_DOSES,
  APPLICATION_SITE_LABELS,
  APPLICATION_SITES,
  ApplicationCreateRequestSchema,
  ApplicationGuardianOptionSchema,
  ApplicationOptionsSchema,
  ApplicationReversalRequestSchema,
  DoseEntitlementListQuerySchema,
  isApprovalPermission,
  isNetworkOnlyPermission,
  PERMISSION_CATALOG,
  problemCodeInfo,
  maskCns,
  RNDS_DOSE_CODES,
  RNDS_IMMUNOBIOLOGICALS,
  RNDS_PRIVATE_SERVICE_STRATEGY,
  RNDS_ROUTE_CODES,
  RNDS_SITE_CODES,
  SipniCodeSchema,
  ProfessionalRegistrySchema,
  ProfessionalRegistryUpdateRequestSchema,
  ProfessionalRegistryViewSchema,
} from './index.js';

const uuid = '0193a4c2-1111-7000-8000-000000000001';

describe('M08 (0.8.0): registro de aplicações (ADR-0013)', () => {
  it('aplicação: padrões nulos, triagem obrigatória e motivos limpos', () => {
    const parsed = ApplicationCreateRequestSchema.parse({
      unitId: uuid,
      entitlementId: uuid,
      lotId: uuid,
      dose: 'D1',
      route: 'intramuscular',
      site: 'left_deltoid',
      screeningVersion: 1,
      screening: [{ questionId: uuid, answer: 'no' }],
      lotReason: '   ',
    });
    expect(parsed).toMatchObject({ riskConfirmation: null, lotReason: null, guardianId: null });
    expect(ApplicationCreateRequestSchema.safeParse({ ...parsed, screening: [] }).success).toBe(false);
    expect(ApplicationCreateRequestSchema.safeParse({ ...parsed, dose: 'D9' }).success).toBe(false);
    expect(ApplicationReversalRequestSchema.safeParse({ reason: 'ok' }).success).toBe(false);
  });

  it('registro profissional: conselho, número e UF válidos', () => {
    expect(ProfessionalRegistrySchema.parse({ council: 'COREN', number: '123.456', uf: 'al' })).toEqual({
      council: 'COREN',
      number: '123.456',
      uf: 'AL',
    });
    expect(ProfessionalRegistrySchema.safeParse({ council: 'COREN', number: '12', uf: 'AL' }).success).toBe(false);
    expect(ProfessionalRegistrySchema.safeParse({ council: 'COREN', number: '12345', uf: 'XX' }).success).toBe(false);
  });

  it('códigos da RNDS (0.22.2): só imunobiológico ativo da tabela; dose, via e local com código para cada valor', () => {
    expect(SipniCodeSchema.parse(' 107 ')).toBe('107');
    for (const code of ['18', '999', '', 'VPC20']) expect(SipniCodeSchema.safeParse(code).success).toBe(false);
    expect(new Set(RNDS_IMMUNOBIOLOGICALS.map((i) => i.code)).size).toBe(RNDS_IMMUNOBIOLOGICALS.length);
    expect(Object.keys(RNDS_DOSE_CODES)).toEqual([...APPLICATION_DOSES]);
    expect(Object.keys(RNDS_SITE_CODES).sort()).toEqual([...APPLICATION_SITES].sort());
    expect(RNDS_ROUTE_CODES.intramuscular.code).toBe('10890');
    expect(RNDS_PRIVATE_SERVICE_STRATEGY.code).toBe('8');
  });

  it('CNES repetido entre as unidades ativas (0.22.1): 409 no campo cnes', () => {
    expect(problemCodeInfo('organization.unit_cnes_duplicate')).toMatchObject({ status: 409, field: 'cnes' });
  });

  it('CNS do vacinador (0.22.0): ausente mantém, vazio ou nulo remove, inválido recusa; a saída só traz a dica', () => {
    const base = { council: 'COREN', number: '123456', uf: 'AL' } as const;
    const registry = (cns?: unknown) =>
      ProfessionalRegistryUpdateRequestSchema.parse({ registry: cns === undefined ? base : { ...base, cns } }).registry;
    expect(registry()).not.toHaveProperty('cns');
    expect(registry('987 6543 2109 8766')).toMatchObject({ cns: '987654321098766' });
    expect(registry('')).toMatchObject({ cns: null });
    expect(registry(null)).toMatchObject({ cns: null });
    for (const cns of ['987654321098767', '12345', '3'.repeat(15)])
      expect(ProfessionalRegistryUpdateRequestSchema.safeParse({ registry: { ...base, cns } }).success).toBe(false);
    expect(ProfessionalRegistryUpdateRequestSchema.parse({ registry: null })).toEqual({ registry: null });

    const view = { registry: { ...base, cnsHint: maskCns('987654321098766') } };
    expect(ProfessionalRegistryViewSchema.parse(view).registry?.cnsHint).toBe('••• •••• •••• ••66');
    expect(
      ProfessionalRegistryViewSchema.safeParse({ registry: { ...base, cnsHint: '987654321098766' } }).success,
    ).toBe(false);
  });

  it('rótulos para todas as doses e locais; permissões e problemas novos', () => {
    expect(Object.keys(APPLICATION_DOSE_LABELS)).toEqual([...APPLICATION_DOSES]);
    expect(Object.keys(APPLICATION_SITE_LABELS)).toEqual([...APPLICATION_SITES]);
    const entry = (code: string) => PERMISSION_CATALOG.find((p) => p.code === code);
    expect(entry('applications.write')).toMatchObject({ sensitive: false, networkOnly: false });
    expect(entry('applications.reverse')).toMatchObject({ sensitive: true, networkOnly: false });
    expect(isApprovalPermission('applications.reverse')).toBe(true);
    expect(isNetworkOnlyPermission('applications.configure')).toBe(true);
    for (const code of [
      'application.entitlement_unavailable',
      'application.lot_unavailable',
      'application.screening_outdated',
      'application.screening_blocked',
      'application.registry_required',
      'application.guardian_required',
      'application.self_reversal',
      'application.already_reversed',
    ] as const) {
      expect(problemCodeInfo(code), code).toBeDefined();
    }
  });
});

describe('(0.37.0) correções da aplicação: a dose do link e os responsáveis do menor', () => {
  const unitId = '0193a4c2-1111-7000-8000-000000000002';

  it('a lista de doses aceita só aquela dose (entitlementId), um uuid, junto dos outros filtros', () => {
    expect(DoseEntitlementListQuerySchema.parse({ unitId, entitlementId: uuid })).toMatchObject({
      unitId,
      entitlementId: uuid,
      limit: 25,
    });
    expect(DoseEntitlementListQuerySchema.parse({ unitId, entitlementId: uuid, status: 'scheduled' })).toMatchObject({
      status: 'scheduled',
    });
    expect(DoseEntitlementListQuerySchema.parse({ unitId })).not.toHaveProperty('entitlementId');
    for (const entitlementId of ['abc', '', 123])
      expect(DoseEntitlementListQuerySchema.safeParse({ unitId, entitlementId }).success, String(entitlementId)).toBe(
        false,
      );
  });

  it('as opções da aplicação trazem só o id e o nome dos responsáveis; ausentes só nos dados fictícios', () => {
    const base = {
      entitlementId: uuid,
      patient: { personId: uuid, name: 'Bia Menor', isMinor: true },
      vaccine: { id: uuid, name: 'Vacina', route: 'intramuscular' },
      lots: [],
      screening: { version: 1, questions: [] },
      previousDoses: [],
    };
    expect(ApplicationOptionsSchema.parse(base).patient).not.toHaveProperty('guardians');
    const guardians = [{ id: unitId, displayName: 'Mãe Exemplo' }];
    const parsed = ApplicationOptionsSchema.parse({ ...base, patient: { ...base.patient, guardians } });
    expect(parsed.patient.guardians).toEqual(guardians);
    // Nada além do id e do nome (nem CPF, nem o vínculo): o que sobra é descartado.
    expect(
      ApplicationGuardianOptionSchema.parse({ id: unitId, displayName: 'Mãe Exemplo', cpf: '12345678909' }),
    ).toEqual({ id: unitId, displayName: 'Mãe Exemplo' });
    expect(ApplicationGuardianOptionSchema.safeParse({ id: 'x', displayName: 'Mãe' }).success).toBe(false);
  });

  it('a rede suspensa é um 403 com a mensagem para quem estava na tela', () => {
    expect(problemCodeInfo('auth.tenant_suspended')).toMatchObject({
      status: 403,
      message: 'Esta rede está suspensa. Fale com a equipe responsável pelo sistema.',
    });
  });
});
