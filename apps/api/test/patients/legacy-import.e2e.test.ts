import { randomUUID } from 'node:crypto';
import { addDays, localDateTimeOf } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessService } from '../../src/core/access/access.service.js';
import { TenantContext } from '../../src/core/tenancy/tenant-context.js';
import { TenantDb } from '../../src/core/tenancy/tenant-db.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { readCsvRows } from '../../src/modules/patients/legacy-import/csv.js';
import { importAuth } from '../../src/modules/patients/legacy-import/import-auth.js';
import { runLegacyImport } from '../../src/modules/patients/legacy-import/importer.js';
import { mapLegacyRow } from '../../src/modules/patients/legacy-import/rows.js';
import { PatientStore } from '../../src/modules/patients/patient-store.js';
import { PatientsService } from '../../src/modules/patients/patients.service.js';
import { createTestApp, type TestApp } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { syntheticReport } from '../support/legacy-patients.js';

/** MIG-01 (ADR-0023): importação do cadastro de pacientes do SuaERPWeb, com um relatório sintético (sl_test). */
describe('MIG-01: importação de pacientes do SuaERPWeb (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let unitId: string;
  let today: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    unitId = net.reception.unitId;
    const unit = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unitId } }));
    today = localDateTimeOf(t.clock.now(), unit.timezone).date;
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const importar = async (
    csv: string,
    dryRun: boolean,
    by: { email: string; unitId: string } = { email: net.reception.email, unitId },
  ) => {
    const actor = await importAuth(t.app.get(TenantDb), t.app.get(AccessService), {
      tenantId: net.tenantId,
      actorEmail: by.email,
      unitId: by.unitId,
      runId: randomUUID(),
      now: t.clock.now(),
    });
    if ('error' in actor) throw new Error(actor.error);
    const { rows } = readCsvRows(new TextEncoder().encode(csv));
    return runLegacyImport(
      {
        service: t.app.get(PatientsService),
        store: t.app.get(PatientStore),
        db: t.app.get(TenantDb),
        context: t.app.get(TenantContext),
      },
      {
        auth: actor.auth,
        client: { ip: null, userAgent: 'patients:import (teste)', requestId: null },
        unitId: by.unitId,
        rows: rows.map((r) => mapLegacyRow(r.line, r.values, today)),
        dryRun,
      },
    );
  };
  const contar = () =>
    inTenant(owner, net.tenantId, async (tx) => ({
      patients: await tx.patient.count(),
      refs: await tx.patientLegacyRef.count(),
      consents: await tx.consentEvent.count(),
    }));

  it('simula, importa uma vez só e deixa a lista de revisão sem dados pessoais', async () => {
    const report = syntheticReport(today);
    const antes = await contar();

    // Simulação: só contagens, nada gravado.
    const simulacao = await importar(report.csv, true);
    expect(await contar()).toEqual(antes);
    expect(simulacao.counts).toMatchObject({ total: 16, linked: 1, cpfConflicts: 1, alreadyImported: 0 });
    expect(simulacao.counts.excluded).toMatchObject({
      sem_codigo: 1,
      codigo_repetido: 1,
      adulto_sem_cpf: 1,
      adulto_cpf_invalido: 1,
      sem_cpf_e_sem_nascimento: 1,
    });

    // Carga.
    const carga = await importar(report.csv, false);
    const c = carga.counts;
    expect(c).toMatchObject({
      total: 16,
      created: 9,
      createdMinors: 3,
      createdCpfPending: 3,
      linked: 1,
      cpfConflicts: 1,
      alreadyImported: 0,
      errors: {},
    });
    expect(c.created).toBe(simulacao.counts.created);
    expect(c.review).toMatchObject({
      obito_provavel: 1,
      cpf_situacao_receita: 1,
      menor_cpf_invalido: 1,
      adulto_sem_telefone: 1,
      duplicidade_provavel: 1,
      cpf_ja_cadastrado: 1,
      cpf_de_outro_cadastro: 1,
    });
    expect(c.warnings).toMatchObject({ email: 1, cartao_sus: 1 });
    const depois = await contar();
    expect(depois.patients - antes.patients).toBe(9);
    // Um código por cadastro novo e o do CPF repetido, ligado ao primeiro.
    expect(depois.refs - antes.refs).toBe(10);
    // Nenhum consentimento presumido.
    expect(depois.consents).toBe(antes.consents);

    // O cadastro: CPF cifrado com índice, sem sexo, nomes convertidos, celular antigo com o 9, sem WhatsApp.
    const ref = await inTenant(owner, net.tenantId, (tx) =>
      tx.patientLegacyRef.findMany({ where: { legacyCode: { in: ['101', '102'] } }, orderBy: { legacyCode: 'asc' } }),
    );
    expect(ref.map((r) => r.patientId)).toEqual([ref[0]!.patientId, ref[0]!.patientId]);
    expect(ref[0]!.legacyRegisteredOn?.toISOString().slice(0, 10)).toBe('2019-03-15');
    const p = await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.findUniqueOrThrow({ where: { id: ref[0]!.patientId } }),
    );
    expect(p).toMatchObject({
      fullName: 'Paciente Sintetico da Silva',
      motherName: 'Mae Sintetica da Silva',
      sex: null,
      phone1: '+5582988771100',
      phone1Whatsapp: false,
      phone2: '+558233221100',
      district: 'Ponta Verde',
      city: 'Maceio',
      registeredUnitId: unitId,
      cpfPending: false,
    });
    expect(p.cpfCiphertext).not.toBeNull();
    expect(p.cpfIndex).not.toBeNull();
    expect(JSON.stringify(p)).not.toContain(report.cpfs.adult);

    // Auditoria: um patient.created por cadastro, com a origem e a recepção como autora.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.created', actorUserId: net.reception.id } }),
    );
    expect(eventos).toHaveLength(9);
    expect(eventos.every((e) => (e.changes as { origin?: string }).origin === 'suaerpweb')).toBe(true);

    // A lista de revisão e as contagens não têm nome, CPF nem e-mail.
    const saida = JSON.stringify([simulacao, carga]);
    for (const secret of report.secrets) expect(saida).not.toContain(secret);
    expect(carga.review.every((r) => r.reasons.length > 0)).toBe(true);

    // Rodar de novo não duplica nada.
    const denovo = await importar(report.csv, false);
    expect(denovo.counts).toMatchObject({ created: 0, linked: 0, alreadyImported: 10 });
    expect(await contar()).toEqual(depois);
  });

  it('o mesmo relatório enviado por outra unidade não duplica; código igual de outra pessoa entra', async () => {
    const report = syntheticReport(today);
    await importar(report.csv, false);
    const depois = await contar();
    const recife = net.manager.unitIds.find((id) => id !== unitId)!;
    const outra = { email: net.manager.email, unitId: recife };

    // A mesma planilha com outra unidade ativa: tudo o que entrou conta como já importado, nada muda.
    const simulacao = await importar(report.csv, true, outra);
    expect(simulacao.counts).toMatchObject({ created: 0, linked: 0, cpfConflicts: 1, alreadyImported: 10 });
    const carga = await importar(report.csv, false, outra);
    expect(carga.counts).toMatchObject({ created: 0, linked: 0, cpfConflicts: 1, alreadyImported: 10, errors: {} });
    expect(await contar()).toEqual(depois);

    // Outro SuaERPWeb com o mesmo código (105) para outra criança: é coincidência e entra como cadastro novo.
    const nascimento = addDays(today, -3 * 365);
    const outraCrianca = `CLICODIGO;CLINOME;CLIDATANASCIMENTO\n105;CRIANCA SINTETICA DE RECIFE;${nascimento.slice(8, 10)}/${nascimento.slice(5, 7)}/${nascimento.slice(0, 4)}\n`;
    const coincidencia = await importar(outraCrianca, false, outra);
    expect(coincidencia.counts).toMatchObject({ created: 1, createdMinors: 1, alreadyImported: 0 });
    expect((await contar()).patients).toBe(depois.patients + 1);
  });

  it('o ator precisa de patients.write na unidade', async () => {
    const actor = await importAuth(t.app.get(TenantDb), t.app.get(AccessService), {
      tenantId: net.tenantId,
      actorEmail: 'ninguem@example.test',
      unitId,
      runId: randomUUID(),
      now: t.clock.now(),
    });
    expect('error' in actor ? actor.error : null).toMatch(/não encontrado/);
  });
});
