import { randomBytes, randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

/** Tabelas do M02 (dados pessoais e rastros de acesso). */
const M02_TABLES = [
  'patients',
  'patient_guardians',
  'consent_terms',
  'consent_events',
  'patient_recent_views',
  'usage_counters',
  'usage_subjects',
] as const;

/**
 * Esquema do M02 no BANCO (seções 3.1 e 3.5): privilégio mínimo, livros-razão com dupla barreira,
 * unicidade dos identificadores por rede, coerência por CHECK e a função de limpeza. Conectado como
 * sl_app (sujeito ao RLS); o dono (sl_owner) só onde o teste precisa provar o gatilho.
 */
describe('M02: esquema de pacientes e consentimentos (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const asTenant = <T>(fixture: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: fixture.tenantId, userId: fixture.userId }, fn);
  const ownerIn = <T>(fixture: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(owner, { tenantId: fixture.tenantId }, fn);

  const person = (t: TenantFixture, extra: Record<string, unknown> = {}) => ({
    tenantId: t.tenantId,
    id: randomUUIDv7(),
    fullName: 'Pessoa Sintética',
    nameKey: 'pessoa sintetica',
    searchName: 'pessoa sintetica',
    registeredUnitId: t.unitId,
    ...extra,
  });
  /** Par texto cifrado + índice com o formato que a API grava (o conteúdo aqui é aleatório). */
  const cpfPair = (index = randomBytes(32)) => ({ cpfCiphertext: randomBytes(40), cpfIndex: index });

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  describe('privilégios', () => {
    it('sl_readonly não tem acesso a nenhuma tabela do M02 (nem por coluna)', async () => {
      const rows = await app.$queryRaw<{ t: string; any_table: boolean; any_column: boolean }[]>`
        SELECT t,
               has_table_privilege('sl_readonly', t, 'SELECT,INSERT,UPDATE,DELETE') AS any_table,
               has_any_column_privilege('sl_readonly', t, 'SELECT,INSERT,UPDATE') AS any_column
        FROM unnest(${[...M02_TABLES]}::text[]) AS t`;
      expect(rows).toHaveLength(M02_TABLES.length);
      for (const row of rows) expect(row, row.t).toMatchObject({ any_table: false, any_column: false });
    });

    it('sl_app: sem exclusão de pessoas e vínculos; consentimentos só INSERT/SELECT; termo só publica', async () => {
      const check = (table: string, privilege: string) =>
        app.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('sl_app', ${table}, ${privilege}) AS ok`.then(
          (r) => r[0]!.ok,
        );
      expect(await check('patients', 'DELETE')).toBe(false);
      expect(await check('patients', 'UPDATE')).toBe(true);
      expect(await check('patient_guardians', 'DELETE')).toBe(false);
      expect(await check('consent_events', 'UPDATE')).toBe(false);
      expect(await check('consent_events', 'DELETE')).toBe(false);
      expect(await check('consent_events', 'INSERT')).toBe(true);
      expect(await check('consent_terms', 'DELETE')).toBe(false);
      const [columns] = await app.$queryRaw<{ status: boolean; body: boolean; purpose: boolean }[]>`
        SELECT has_column_privilege('sl_app', 'consent_terms', 'status', 'UPDATE') AS status,
               has_column_privilege('sl_app', 'consent_terms', 'body', 'UPDATE') AS body,
               has_column_privilege('sl_app', 'consent_terms', 'purpose', 'UPDATE') AS purpose`;
      expect(columns).toEqual({ status: true, body: false, purpose: false });
    });

    it('a aplicação não apaga pessoa nem consentimento, nem dentro do próprio tenant', async () => {
      expect(await dbError(asTenant(a, (tx) => tx.patient.delete({ where: { id: a.patientId } })))).toMatch(
        /permission denied/,
      );
      expect(
        await dbError(
          asTenant(a, (tx) => tx.consentEvent.update({ where: { id: a.consentEventId }, data: { method: 'digital' } })),
        ),
      ).toMatch(/permission denied/);
    });
  });

  describe('livros-razão e gatilhos (valem também para o dono)', () => {
    it('consentimento: nem o dono altera ou apaga', async () => {
      expect(
        await dbError(
          ownerIn(a, (tx) => tx.consentEvent.update({ where: { id: a.consentEventId }, data: { channels: ['sms'] } })),
        ),
      ).toMatch(/somente inserção/);
      expect(await dbError(ownerIn(a, (tx) => tx.consentEvent.delete({ where: { id: a.consentEventId } })))).toMatch(
        /somente inserção/,
      );
    });

    it('termo: nasce rascunho, só passa a publicado, o texto não muda e não se exclui', async () => {
      const published = await dbError(
        asTenant(a, (tx) =>
          tx.consentTerm.create({
            data: {
              tenantId: a.tenantId,
              purpose: 'promotions',
              version: 1,
              body: 'Texto publicado direto.',
              status: 'published',
              publishedAt: new Date(),
            },
          }),
        ),
      );
      expect(published).toMatch(/nasce como rascunho/);

      const now = new Date();
      await asTenant(a, (tx) =>
        tx.consentTerm.update({
          where: { id: a.consentTermId },
          data: {
            status: 'published',
            publishedAt: now,
            publishedBy: a.userId,
            controllers: [{ cnpj: '11222333000181', corporateName: 'Empresa a Ltda' }],
          },
        }),
      );
      expect(
        await dbError(
          ownerIn(a, (tx) =>
            tx.consentTerm.update({ where: { id: a.consentTermId }, data: { body: 'Texto trocado depois.' } }),
          ),
        ),
      ).toMatch(/só muda de rascunho para publicado/);
      expect(
        await dbError(
          ownerIn(a, (tx) =>
            tx.consentTerm.update({
              where: { id: a.consentTermId },
              data: { status: 'published', publishedAt: new Date() },
            }),
          ),
        ),
      ).toMatch(/só muda de rascunho para publicado/);
      expect(await dbError(ownerIn(a, (tx) => tx.consentTerm.delete({ where: { id: a.consentTermId } })))).toMatch(
        /não são excluídos/,
      );
    });

    it('pessoa: versão sobe de 1 em 1, identidade e autoria fixas, sem exclusão (nem pelo dono)', async () => {
      const id = a.guardianPatientId;
      await asTenant(a, (tx) => tx.patient.update({ where: { id }, data: { socialName: 'Responsa', version: 2 } }));
      expect(
        await dbError(
          asTenant(a, (tx) => tx.patient.update({ where: { id }, data: { notes: 'pulou versão', version: 4 } })),
        ),
      ).toMatch(/subir de 1 em 1/);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.patient.update({ where: { id }, data: { registeredUnitId: randomUUIDv7(), version: 3 } }),
          ),
        ),
      ).toMatch(/não podem ser alterados|foreign key/);
      expect(await dbError(ownerIn(a, (tx) => tx.patient.delete({ where: { id } })))).toMatch(/não são excluídos/);
    });

    it('vínculo encerrado não reabre nem muda; as pessoas do vínculo são fixas', async () => {
      const [p, g] = await asTenant(a, async (tx) => [
        await tx.patient.create({ data: person(a, { cpfPending: true }) }),
        await tx.patient.create({
          data: person(a, {
            isPatient: false,
            fullName: 'Avó Sintética',
            nameKey: 'avo sintetica',
            searchName: 'avo sintetica',
          }),
        }),
      ]);
      const link = await asTenant(a, (tx) =>
        tx.patientGuardian.create({
          data: {
            tenantId: a.tenantId,
            patientId: p.id,
            guardianId: g.id,
            relationship: 'grandparent',
            isLegal: false,
            isFinancial: true,
          },
        }),
      );
      expect(
        await dbError(
          asTenant(a, (tx) => tx.patientGuardian.update({ where: { id: link.id }, data: { guardianId: a.patientId } })),
        ),
      ).toMatch(/não podem ser alteradas/);
      await asTenant(a, (tx) =>
        tx.patientGuardian.update({
          where: { id: link.id },
          data: { endedAt: new Date(), endedBy: a.userId, endReason: 'Teste de encerramento' },
        }),
      );
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.patientGuardian.update({
              where: { id: link.id },
              data: { endedAt: null, endedBy: null, endReason: null },
            }),
          ),
        ),
      ).toMatch(/encerrado não pode ser alterado/);
    });
  });

  describe('unicidade e coerência', () => {
    it('o mesmo índice de CPF não se repete na rede (também com inativo), mas vale em outra rede', async () => {
      const index = randomBytes(32);
      await asTenant(a, (tx) => tx.patient.create({ data: person(a, cpfPair(index)) }));
      expect(await dbError(asTenant(a, (tx) => tx.patient.create({ data: person(a, cpfPair(index)) })))).toMatch(
        /patients_tenant_cpf_index_key|unique/i,
      );
      const other = await asTenant(b, (tx) =>
        tx.patient.create({ data: person(b, cpfPair(index)), select: { id: true } }),
      );
      expect(other.id).toBeTruthy();
    });

    it('identificador: cifrado e índice juntos; "ainda sem CPF" não convive com CPF', async () => {
      expect(
        await dbError(asTenant(a, (tx) => tx.patient.create({ data: person(a, { cpfIndex: randomBytes(32) }) }))),
      ).toMatch(/patients_cpf_pair_check|check/i);
      expect(
        await dbError(asTenant(a, (tx) => tx.patient.create({ data: person(a, { ...cpfPair(), cpfPending: true }) }))),
      ).toMatch(/patients_cpf_pending_check|check/i);
    });

    it('inativação coerente: óbito com data, duplicado aponta outro cadastro', async () => {
      const inactive = { status: 'inactive', inactivatedAt: new Date() };
      expect(
        await dbError(
          asTenant(a, (tx) => tx.patient.create({ data: person(a, { ...inactive, inactivationReason: 'deceased' }) })),
        ),
      ).toMatch(/patients_deceased_check|check/i);
      const self = randomUUIDv7();
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.patient.create({
              data: person(a, { id: self, ...inactive, inactivationReason: 'duplicate', duplicateOfId: self }),
            }),
          ),
        ),
      ).toMatch(/patients_duplicate_check|check|foreign key/i);
      expect(
        await dbError(asTenant(a, (tx) => tx.patient.create({ data: person(a, { inactivationReason: 'other' }) }))),
      ).toMatch(/patients_inactivation_coherence_check|check/i);
    });

    it('vínculo: avó nunca é responsável legal; ninguém é responsável de si mesmo', async () => {
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.patientGuardian.create({
              data: {
                tenantId: a.tenantId,
                patientId: a.patientId,
                guardianId: a.guardianPatientId,
                relationship: 'grandparent',
                isLegal: true,
                isFinancial: false,
              },
            }),
          ),
        ),
      ).toMatch(/patient_guardians_legal_relationship_check|patient_guardians_active_pair_key|check|unique/i);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.patientGuardian.create({
              data: {
                tenantId: a.tenantId,
                patientId: a.patientId,
                guardianId: a.patientId,
                relationship: 'other',
                isLegal: false,
                isFinancial: true,
              },
            }),
          ),
        ),
      ).toMatch(/patient_guardians_not_self_check|check/i);
    });

    it('consentimento: canal exige termo, canais sem repetição e termo da mesma finalidade', async () => {
      const base = { tenantId: a.tenantId, patientId: a.patientId, givenBy: 'self', method: 'digital' };
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.consentEvent.create({ data: { ...base, purpose: 'vaccination_reminders', channels: ['sms'] } }),
          ),
        ),
      ).toMatch(/consent_events_term_check|check/i);
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.consentEvent.create({
              data: { ...base, purpose: 'vaccination_reminders', channels: ['sms', 'sms'], termId: a.consentTermId },
            }),
          ),
        ),
      ).toMatch(/consent_events_channels_check|check/i);
      // O termo da fixture é de lembretes: apontá-lo num consentimento de promoções viola a FK composta.
      expect(
        await dbError(
          asTenant(a, (tx) =>
            tx.consentEvent.create({
              data: { ...base, purpose: 'promotions', channels: ['sms'], termId: a.consentTermId },
            }),
          ),
        ),
      ).toMatch(/foreign key|consent_events_tenant_id_term_id_purpose_fkey/i);
    });
  });

  describe('limpeza das linhas operacionais vencidas', () => {
    it('sl_app executa a função; ela apaga só o que venceu, em todos os tenants', async () => {
      const past = new Date(Date.now() - 2 * 86_400_000);
      const oldWindow = new Date(Math.floor(past.getTime() / 3_600_000) * 3_600_000);
      for (const t of [a, b]) {
        await ownerIn(t, async (tx) => {
          await tx.idempotencyKey.create({
            data: {
              tenantId: t.tenantId,
              userId: t.userId,
              key: `vencida-${t.label}-0001`,
              method: 'POST',
              path: '/x',
              requestHash: randomBytes(32),
              createdAt: new Date(past.getTime() - 1000),
              expiresAt: past,
            },
          });
          await tx.usageCounter.create({
            data: {
              tenantId: t.tenantId,
              userId: t.user2Id,
              bucket: 'patient_search',
              windowStart: oldWindow,
              count: 3,
            },
          });
          await tx.usageSubject.create({
            data: {
              tenantId: t.tenantId,
              userId: t.user2Id,
              bucket: 'patient_view',
              subjectId: t.guardianPatientId,
              countedAt: past,
            },
          });
        });
      }
      const [result] = await app.$queryRaw<
        { idempotency_keys: bigint; usage_counters: bigint; usage_subjects: bigint }[]
      >`
        SELECT * FROM cleanup_expired_operational_rows()`;
      expect(result).toEqual({ idempotency_keys: 2n, usage_counters: 2n, usage_subjects: 2n });
      // As linhas vigentes da fixture continuam.
      const left = await asTenant(a, async (tx) => ({
        keys: await tx.idempotencyKey.count(),
        counters: await tx.usageCounter.count(),
        subjects: await tx.usageSubject.count(),
      }));
      expect(left).toEqual({ keys: 1, counters: 1, subjects: 1 });
    });

    it('sl_readonly não executa a função de limpeza', async () => {
      const [row] = await app.$queryRaw<{ ok: boolean }[]>`
        SELECT has_function_privilege('sl_readonly', 'cleanup_expired_operational_rows()', 'EXECUTE') AS ok`;
      expect(row!.ok).toBe(false);
    });
  });
});
