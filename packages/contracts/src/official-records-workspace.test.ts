import { describe, expect, it } from 'vitest';
import {
  type APPLICATION_DOSES,
  NOTIFICATION_ROUTINE_CATALOG,
  NotificationKeySchema,
  NotificationSchema,
  OFFICIAL_RECORD_ALERT_KINDS,
  OFFICIAL_RECORD_CHANNEL_MESSAGES,
  OFFICIAL_RECORD_CHANNEL_STATES,
  OFFICIAL_RECORD_GROUPS,
  OFFICIAL_RECORD_STATE_GROUP,
  OFFICIAL_RECORD_STATE_LABELS,
  OFFICIAL_RECORD_STATES,
  OfficialRecordDecisionRequestSchema,
  OfficialRecordExternalBatchRequestSchema,
  officialRecordLabel,
  OfficialRecordOverviewRequestSchema,
  OfficialRecordSettingsUpdateSchema,
  officialRecordStatesOf,
  RiaClinicalContextSchema,
  RNDS_IMMUNOBIOLOGICALS,
  RNDS_PRIVATE_COMBINATIONS,
  RNDS_PRIVATE_DOSES,
  rndsPrivateDose,
} from './index.js';

const uuid = '0193a4c2-1111-7000-8000-000000000001';

describe('Envio ao DATASUS (0.88.0, ADR-0066)', () => {
  it('cada situação tem rótulo e no máximo um grupo, e os grupos não se repetem', () => {
    expect(Object.keys(OFFICIAL_RECORD_STATE_LABELS)).toEqual([...OFFICIAL_RECORD_STATES]);
    expect(Object.keys(OFFICIAL_RECORD_STATE_GROUP)).toEqual([...OFFICIAL_RECORD_STATES]);
    expect(Object.keys(OFFICIAL_RECORD_CHANNEL_MESSAGES)).toEqual([...OFFICIAL_RECORD_CHANNEL_STATES]);
    const grouped = OFFICIAL_RECORD_GROUPS.flatMap(officialRecordStatesOf);
    expect(new Set(grouped).size).toBe(grouped.length);
    // "Confirmado pela RNDS" é só a produção: homologação e simulação dizem o que são.
    expect(OFFICIAL_RECORD_STATE_LABELS.homologated).toMatch(/homologação/);
    expect(OFFICIAL_RECORD_STATE_LABELS.simulated).toMatch(/sem valor oficial/);
  });

  it('o prazo do envio entra na central de avisos com origem, chave e rotina próprias (0.95.0, ADR-0072)', () => {
    const key = `official_records:send_late:20261223-t8a1b2-${uuid.slice(-12)}`;
    expect(NotificationKeySchema.safeParse(key).success).toBe(true);
    const notice = {
      source: 'official_records',
      kind: 'send_late',
      entityType: null,
      key,
      severity: 'critical',
      unitId: uuid,
      unitName: 'Unidade Fictícia',
      message: '2 registros fora do prazo de envio ao DATASUS',
      refId: null,
      at: '2026-12-23T12:00:00.000Z',
      seen: false,
    };
    expect(NotificationSchema.safeParse(notice).success).toBe(true);
    expect(NotificationSchema.safeParse({ ...notice, kind: 'title_overdue' }).success).toBe(false);
    const routines = Object.values(NOTIFICATION_ROUTINE_CATALOG).filter((r) => r.source === 'official_records');
    expect(routines.map((r) => r.kind)).toEqual([...OFFICIAL_RECORD_ALERT_KINDS]);
    // O prazo é o oficial: a rede liga ou desliga, mas não escolhe os dias.
    expect(routines.every((r) => r.days === null && r.enabledByDefault)).toBe(true);
  });

  it('a dose só tem código quando o significado é o mesmo e a tabela do PNI a admite para a vacina', () => {
    expect(rndsPrivateDose('93', 'D1')).toBe('1');
    expect(rndsPrivateDose('15', 'DU')).toBe('9');
    // Reforço: 38 quando existe; senão o 1º reforço do esquema.
    expect(rndsPrivateDose('57', 'REF')).toBe('38');
    expect(rndsPrivateDose('29', 'REF')).toBe('6');
    expect(rndsPrivateDose('29', 'REF2')).toBe('7');
    // Sem linha na tabela, sem código parecido.
    for (const [vaccine, dose] of [
      ['93', 'REF'],
      ['33', 'DA'],
      ['999', 'D1'],
      [null, 'D1'],
    ] as const)
      expect(rndsPrivateDose(vaccine, dose), `${String(vaccine)}:${dose}`).toBeNull();
    for (const pair of RNDS_PRIVATE_COMBINATIONS) {
      const [vaccine, dose] = pair.split(':') as [string, (typeof APPLICATION_DOSES)[number]];
      expect(RNDS_PRIVATE_DOSES[vaccine], pair).toContain(rndsPrivateDose(vaccine, dose));
    }
    const known = new Set(RNDS_IMMUNOBIOLOGICALS.map((i) => i.code));
    expect(Object.keys(RNDS_PRIVATE_DOSES).filter((c) => !known.has(c))).toEqual([]);
  });

  it('decidir exige motivo e confirmação; excluir exige também a causa oficial', () => {
    const base = { reason: 'Registro conferido no portal', confirm: true };
    const ok = (input: object) => OfficialRecordDecisionRequestSchema.safeParse(input).success;
    expect(ok({ decision: 'keep', ...base })).toBe(true);
    expect(ok({ decision: 'exclude', ...base, cause: 'wrong_patient' })).toBe(true);
    expect(ok({ decision: 'exclude', ...base })).toBe(false);
    expect(ok({ decision: 'exclude', ...base, cause: 'desistencia' })).toBe(false);
    expect(ok({ decision: 'replace', ...base, reason: 'curto' })).toBe(false);
    expect(ok({ decision: 'replace', ...base, confirm: false })).toBe(false);
    expect(ok({ decision: 'delete', ...base })).toBe(false);
    const batch = { unitId: uuid, applicationIds: [uuid], ...base };
    expect(OfficialRecordExternalBatchRequestSchema.safeParse(batch).success).toBe(true);
    expect(OfficialRecordExternalBatchRequestSchema.safeParse({ ...batch, applicationIds: [] }).success).toBe(false);
  });

  it('ligar a unidade pede o início e a declaração de que só o CRM envia; pausada, não', () => {
    const base = { requesterId: '99', authorizedCnes: '7654321' };
    const ok = (input: object) => OfficialRecordSettingsUpdateSchema.safeParse({ ...base, ...input }).success;
    const sendsFrom = '2026-12-22T12:00:00.000Z';
    expect(ok({})).toBe(true);
    expect(ok({ enabled: true, sendsFrom, soleSender: true })).toBe(true);
    expect(ok({ enabled: true, sendsFrom, soleSender: false })).toBe(false);
    expect(ok({ enabled: true, soleSender: true })).toBe(false);
    expect(ok({ authorizedCnes: '123' })).toBe(false);
  });

  it('filtros: busca com duas letras; contexto da BCG opcional; rótulos das novas situações', () => {
    expect(OfficialRecordOverviewRequestSchema.safeParse({ search: 'a' }).success).toBe(false);
    expect(OfficialRecordOverviewRequestSchema.parse({})).toEqual({});
    expect(RiaClinicalContextSchema.parse({ group: '000210', maternal: '1' })).not.toHaveProperty('leprosyContact');
    expect(officialRecordLabel({ status: 'skipped', environment: null, resolution: 'external' })).toBe(
      'Registrada por outra via',
    );
    expect(officialRecordLabel({ status: 'pending', environment: null, awaitingDecision: true })).toMatch(/decisão/);
    expect(officialRecordLabel({ status: 'confirmed', environment: 'homologation' })).toMatch(/sem valor oficial/);
  });
});
