import { describe, expect, it } from 'vitest';
import {
  APPLICATION_DOSE_LABELS,
  APPLICATION_DOSES,
  APPLICATION_SITE_LABELS,
  APPLICATION_SITES,
  ApplicationCreateRequestSchema,
  ApplicationReversalRequestSchema,
  isApprovalPermission,
  isNetworkOnlyPermission,
  PERMISSION_CATALOG,
  problemCodeInfo,
  ProfessionalRegistrySchema,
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
