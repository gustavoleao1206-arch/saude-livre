import { describe, expect, it } from 'vitest';
import { buildRiaBundle, RIA_R_PROFILES, type RiaRecord } from './ria-bundle.js';

/** Dados fictícios: CPF e CNS sintéticos, CNES e solicitante inventados. */
const base: RiaRecord = {
  requesterId: '99',
  context: { maternal: '1', group: '000210' },
  recordedAt: new Date('2026-11-29T12:30:00.000Z'),
  localId: '019a0000-0000-7000-8000-000000000001',
  generatedAt: new Date('2026-11-29T13:00:00.000Z'),
  patient: { cpf: '52998224725', cns: '987654321098766' },
  cnes: '7654321',
  professionalCns: '898001160660036',
  sipniCode: '107',
  manufacturerCode: '142',
  lotNumber: 'LOTE-FICTICIO-1',
  lotExpiresOn: '2027-06-30',
  appliedAt: new Date('2026-11-29T12:30:00.000Z'),
  dose: 'D1',
  route: 'intramuscular',
  site: 'left_deltoid',
};

type Entry = { fullUrl: string; resource: Record<string, unknown> };
const entries = (bundle: Record<string, unknown>) => bundle.entry as Entry[];

describe('RIA-R: Bundle do Registro de Imunobiológico Administrado em Rotina', () => {
  it('monta o documento com a Composition, a Immunization e os códigos da RNDS', () => {
    const r = buildRiaBundle(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.professionalCns).toBe('898001160660036');
    expect(r.bundle).toMatchObject({
      resourceType: 'Bundle',
      type: 'document',
      identifier: {
        system: 'http://www.saude.gov.br/fhir/r4/NamingSystem/BRRNDS-99',
        value: base.localId,
      },
    });
    const [composition, immunization] = entries(r.bundle);
    expect(composition!.fullUrl).toBe('urn:uuid:transient-0');
    expect(composition!.resource).toMatchObject({
      resourceType: 'Composition',
      meta: { profile: [RIA_R_PROFILES.composition] },
      status: 'final',
      type: { coding: [{ code: 'RIA' }] },
      subject: { identifier: { value: '52998224725' } },
      author: [{ identifier: { value: '7654321' } }],
      section: [{ entry: [{ reference: 'urn:uuid:transient-1' }] }],
    });
    expect(composition!.resource).not.toHaveProperty('relatesTo');
    expect(immunization!.resource).toMatchObject({
      resourceType: 'Immunization',
      status: 'completed',
      vaccineCode: { coding: [{ system: 'http://www.saude.gov.br/fhir/r4/CodeSystem/BRImunobiologico', code: '107' }] },
      occurrenceDateTime: '2026-11-29T12:30:00.000Z',
      manufacturer: { identifier: { value: '142' } },
      lotNumber: 'LOTE-FICTICIO-1',
      expirationDate: '2027-06-30',
      site: { coding: [{ code: '2' }] },
      route: { coding: [{ code: '10890' }] },
      performer: [{ actor: { reference: 'Practitioner/898001160660036' } }],
      protocolApplied: [{ doseNumberString: '1', extension: [{ valueCodeableConcept: { coding: [{ code: '8' }] } }] }],
    });
  });

  it('sem CPF usa o CNS; sem validade do lote, omite expirationDate', () => {
    const r = buildRiaBundle({ ...base, patient: { cpf: null, cns: '987654321098766' }, lotExpiresOn: null });
    if (!r.ok) throw new Error('esperava o documento');
    const [composition, immunization] = entries(r.bundle);
    expect(composition!.resource).toMatchObject({ subject: { identifier: { value: '987654321098766' } } });
    expect(immunization!.resource).not.toHaveProperty('expirationDate');
  });

  it('recusa dados inválidos ou ausentes sem assumir grupo, condição ou documento do pagador', () => {
    expect(
      buildRiaBundle({
        ...base,
        context: null,
        patient: { cpf: '00000000000', cns: '123' },
        professionalCns: '123',
        manufacturerCode: '999999',
        sipniCode: '999999',
      }),
    ).toEqual({
      ok: false,
      missing: ['patient_identifier', 'professional_cns', 'sipni_code', 'manufacturer_code', 'context'],
    });
    const valid = buildRiaBundle({ ...base, patient: { cpf: '00000000000', cns: '987654321098766' } });
    if (!valid.ok) throw new Error('CNS válido esperado');
    expect(entries(valid.bundle)[1]!.resource).toMatchObject({
      patient: { identifier: { value: '987654321098766' } },
      primarySource: true,
      extension: [
        { valueCodeableConcept: { coding: [{ code: '000210' }] } },
        { valueCodeableConcept: { coding: [{ code: '1' }] } },
      ],
    });
  });

  it('nunca monta documento incompleto: devolve tudo o que falta', () => {
    const r = buildRiaBundle({
      ...base,
      requesterId: '',
      patient: { cpf: null, cns: null },
      cnes: null,
      professionalCns: null,
      sipniCode: null,
      manufacturerCode: null,
    });
    expect(r).toEqual({
      ok: false,
      missing: [
        'requester_id',
        'patient_identifier',
        'unit_cnes',
        'professional_cns',
        'sipni_code',
        'manufacturer_code',
      ],
    });
  });
});
