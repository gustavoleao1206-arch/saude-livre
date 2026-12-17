import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openersFrom, planColumns } from './export-catalog.js';

describe('Exportação AES da rede, contexto da RIA', () => {
  it('abre somente com a rede, o paciente e o identificador da aplicação original', () => {
    const openers = openersFrom({ DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
    const owner = { tenantId: randomUUID(), patientId: randomUUID() };
    const applicationId = randomUUID();
    const context = JSON.stringify({ applicationId, group: '000101', maternal: '3' });
    const sealed = openers.pii.sealNote(owner, 'application_note', context);
    const [column] = planColumns('rnds_outbox', [{ name: 'context_sealed', type: 'bytea' }]);
    expect(column?.as).toBe('ria_context');
    const decrypt = column!.decrypt!;
    const row = { application_id: applicationId, patient_person_id: owner.patientId };
    expect(decrypt.open(openers, owner.tenantId, row, sealed)).toBe(context);
    expect(() => decrypt.open(openers, owner.tenantId, { ...row, application_id: randomUUID() }, sealed)).toThrow();
    expect(() => decrypt.open(openers, owner.tenantId, { ...row, patient_person_id: randomUUID() }, sealed)).toThrow();
    expect(() => decrypt.open(openers, randomUUID(), row, sealed)).toThrow();
  });
});
