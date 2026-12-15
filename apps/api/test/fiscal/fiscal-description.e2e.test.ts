import {
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  FISCAL_DESCRIPTION_DEFAULT_FIELDS,
  FiscalDescriptionConfigSchema,
  FiscalDiagnosticsSchema,
  FiscalDocumentContentSchema,
  FiscalDocumentPageSchema,
  FiscalDpsStateSchema,
  FiscalPreviewSchema,
  FiscalTaxRulesSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { reserveDpsNumber } from '../../src/modules/fiscal/fiscal-dps-sequence.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { createTestApp, expectProblem, expectStatus, signIn, TestBrowser, type TestApp } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { chave, cpfValido, type Familia, nascidoHa, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const SENHA = 'senha do A1 de teste';
const DIA = 24 * 60 * 60 * 1000;

/**
 * ADR-0049, etapa 1: a descrição automática (vacina, lote e validade só com a aplicação registrada), o retrato fiscal
 * imutável, a numeração da DPS por ambiente e série, o IBS/CBS por vigência, a prévia e o diagnóstico. Contra a Sefin
 * FALSA local (XSD e assinatura conferidos a cada pedido). Dados, CNPJs e A1 sintéticos; nenhuma nota real.
 */
describe('fiscal: descrição automática, retrato, numeração e IBS/CBS (ADR-0049)', () => {
  let owner: PrismaClient;
  let appDb: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let cnpj: string;
  let outroCnpj: string;
  let familia: Familia;
  let sup: Suprimentos;

  beforeAll(async () => {
    owner = createOwnerClient();
    appDb = createAppClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await appDb.$disconnect();
    await owner.$disconnect();
  });

  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);

  beforeEach(async () => {
    sefin.emitPlan.length = 0;
    sefin.dpsReceived.length = 0;
    sefin.eventsReceived.length = 0;
    sefin.dpsLookups.length = 0;
    sefin.issued.clear();
    sefin.eventBehavior = 'ok';
    sefin.omitXml = false;
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_SEFIN_URL_HOMOLOGATION: sefin.url,
        NFSE_ADN_URL_HOMOLOGATION: sefin.adnUrl,
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = new TestBrowser(t);
    await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password });
    unidade = net.manager.unitIds[0]!;
    const unit = await db((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unidade }, include: { legalEntity: true } }),
    );
    cnpj = unit.legalEntityId;
    outroCnpj = (
      await db((tx) => tx.legalEntity.findFirstOrThrow({ where: { tenantId: net.tenantId, id: { not: cnpj } } }))
    ).id;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: unit.legalEntity.cnpj,
      password: SENHA,
      notBefore: new Date(agora - DIA),
      notAfter: new Date(agora + 365 * DIA),
    }).toString('base64');
    expectStatus(
      await admin.post(`/fiscal/settings/${cnpj}/certificate`, { pfxBase64, password: SENHA }, chave()),
      201,
    );
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });

  // ---------------------------------------------------------------- apoio

  /** Configuração nacional em Produção Restrita, com os dados comuns do pedido (sintéticos fora o código público). */
  const configurar = async (o: { wait?: number; series?: string; next?: number } = {}) => {
    const atual = await db((tx) =>
      tx.fiscalSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: net.tenantId, legalEntityId: cnpj } },
      }),
    );
    const res = await admin.put(`/fiscal/settings/${cnpj}`, {
      version: atual?.version ?? 0,
      enabled: true,
      municipalRegistration: '123456',
      municipalityCode: '2704302',
      taxRegime: 'lucro_real',
      serviceCode: '040303',
      serviceDescription: 'Serviços de vacinação e imunização humana',
      issRate: '3.00',
      national: {
        environment: 'homologation',
        nbsCode: '123011900',
        dpsSeries: o.series ?? '10001',
        dpsNextNumber: o.next ?? 1,
        approximateTaxes: { federal: '13.45', state: '0.00', municipal: '3.00' },
        ibsCbs: { cst: '200', classCode: '200029', operationIndicator: '030101' },
      },
      establishment: {
        cnae: '8630506',
        municipalTaxCode: '004',
        issWithheld: false,
        operationNature: 'taxable',
        incidenceMunicipalityCode: null,
        issuerChannel: 'national_api',
        applicationWaitMinutes: o.wait ?? 0,
      },
    });
    expectStatus(res, 200);
  };

  /** Regras do IBS/CBS de 2026 (LC 214/2025: CBS 0,9%, IBS UF 0,1%; redução de 60% da saúde humana). */
  const regrasDe2026 = async () => {
    expectStatus(
      await admin.post(
        '/fiscal/tax-rates',
        {
          validFrom: '2026-01-01',
          validTo: null,
          cbsRate: '0.90',
          ibsStateRate: '0.10',
          ibsMunicipalRate: '0.00',
          legalBasis: 'LC 214/2025, arts. 343 e 346 (ano de teste)',
        },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        '/fiscal/tax-classifications',
        {
          cst: '200',
          classCode: '200029',
          description: 'Serviços de saúde humana, redução de 60%',
          cbsReduction: '60.00',
          ibsStateReduction: '60.00',
          ibsMunicipalReduction: '60.00',
          nbsCodes: ['123011900'],
          validFrom: '2026-01-01',
          legalBasis: 'LC 214/2025, art. 130 (teste)',
        },
        chave(),
      ),
      201,
    );
  };

  /** Venda de 1 dose avulsa (aplicação imediata), confirmada e, se `paga`, paga em dinheiro. */
  const venda = async (o: { paga?: boolean; preco?: string; para?: string; confirmar?: boolean } = {}) => {
    const preco = o.preco ?? '150.00';
    const res = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: o.para ?? familia.filhoId,
            quantity: 1,
            intent: 'immediate',
          },
        ],
      },
      naUnidade(),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    if (o.confirmar === false) return rascunho;
    const confirmada = await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, naUnidade());
    expectStatus(confirmada, 200);
    if (o.paga === false) return SaleSchema.parse(confirmada.body);
    expectStatus(
      await admin.post(
        `/sales/${rascunho.id}/payments`,
        { method: 'cash', amount: preco, tendered: preco },
        naUnidade(),
      ),
      201,
    );
    return rascunho;
  };
  const notaDa = async (saleId: string) => {
    const res = await admin.get(`/fiscal/documents?unitId=${unidade}&saleId=${saleId}`, naUnidade());
    return FiscalDocumentPageSchema.parse(res.body).items[0]!.id;
  };
  const fila = () => t.app.get(FiscalQueueService).runOnce();
  const linha = (id: string) => db((tx) => tx.fiscalDocument.findUniqueOrThrow({ where: { id } }));
  const conteudo = async (id: string) =>
    FiscalDocumentContentSchema.parse((await admin.get(`/fiscal/documents/${id}/content`, naUnidade())).body);
  const descricaoEnviada = (i = -1) => {
    const xml = sefin.dpsReceived.at(i)!.xml;
    return /<xDescServ>([\s\S]*?)<\/xDescServ>/.exec(xml)![1]!;
  };

  /** O registro profissional do gerente (quem aplica); o lote é o que os suprimentos semeados receberam. */
  const aplicador = async () =>
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
  const aplicar = async (saleId: string) => {
    const dose = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${saleId}`, naUnidade())).body,
    ).items[0]!;
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${dose.id}`, naUnidade())).body,
    );
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: dose.id,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      naUnidade(),
    );
    expectStatus(res, 201);
    return { applicationId: (res.body as { id: string }).id, lotId: o.lots[0]!.lotId };
  };
  const brDate = (d: Date) => d.toISOString().slice(0, 10).split('-').reverse().join('/');

  // ---------------------------------------------------------------- descrição e retrato

  it('espera a aplicação, congela o retrato com o lote e a validade e manda à Sefin (série 10001, cTribMun)', async () => {
    await aplicador();
    await configurar({ wait: 60 });
    const sale = await venda();
    const id = await notaDa(sale.id);

    // Sem a aplicação, a nota espera (dentro do prazo) e nada é congelado nem enviado.
    expect(await fila()).toMatchObject({ authorized: 0, postponed: 1 });
    expect(await linha(id)).toMatchObject({ status: 'queued', snapshotId: null, dpsId: null });
    expect(sefin.dpsReceived).toHaveLength(0);
    expect((await conteudo(id)).snapshot).toBeNull();

    const { applicationId, lotId } = await aplicar(sale.id);
    t.clock.advance(5 * 60_000);
    expect(await fila()).toMatchObject({ authorized: 1 });

    const lot = await db((tx) => tx.stockLot.findUniqueOrThrow({ where: { id: lotId } }));
    const texto = descricaoEnviada();
    expect(texto).toContain('Serviços de vacinação e imunização humana');
    expect(texto).toContain('VACINAS APLICADAS:');
    expect(texto).toContain(`Lote: ${lot.lotNumber}`);
    expect(texto).toContain(`Validade: ${brDate(lot.expiresOn)}`);
    expect(texto).toContain('Valor total: R$ 150,00');
    expect(texto).not.toContain(familia.nomeMae);
    const dps = sefin.dpsReceived.at(-1)!.xml;
    expect(dps).toContain('<cTribNac>040303</cTribNac><cTribMun>004</cTribMun>');
    expect(dps).toContain('<xInfComp>Tributos aproximados conforme Lei nº 12.741/2012');
    const row = await linha(id);
    expect(row).toMatchObject({ dpsSeries: '10001', dpsNumber: 1n, dpsEnvironment: 'homologation' });
    expect(row.dpsId).toMatch(/^DPS27043022\d{14}10001000000000000001$/);

    // O retrato: uma linha por dose, com a aplicação e o lote; pela API, o mesmo conteúdo.
    const item = await db((tx) =>
      tx.fiscalDocumentSnapshotItem.findFirstOrThrow({ where: { snapshotId: row.snapshotId! } }),
    );
    expect(item).toMatchObject({ kind: 'vaccine', applicationId, lotId, lotNumber: lot.lotNumber, applied: true });
    const c = await conteudo(id);
    expect(c.snapshot).toMatchObject({ mode: 'full' });
    expect(c.snapshot!.description).toContain(`Lote: ${lot.lotNumber}`);
    expect(c.snapshot!.lines).toEqual([
      expect.objectContaining({
        lotNumber: lot.lotNumber,
        applied: true,
        quantity: 1,
        unitPrice: '150.00',
        total: '150.00',
      }),
    ]);

    // Imutável: a aplicação não altera nem apaga o retrato e as linhas (sem o privilégio); nem o dono do banco altera
    // (gatilho); a nota não troca de retrato.
    const snapshotId = row.snapshotId!;
    const comoApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
      runInTenantTransaction(appDb, { tenantId: net.tenantId, userId: net.admin.id }, fn);
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`UPDATE fiscal_document_snapshots SET description = 'x' WHERE id = ${snapshotId}::uuid`,
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`DELETE FROM fiscal_document_snapshot_items WHERE snapshot_id = ${snapshotId}::uuid`,
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await dbError(
        db(
          (tx) => tx.$executeRaw`UPDATE fiscal_document_snapshots SET description = 'x' WHERE id = ${snapshotId}::uuid`,
        ),
      ),
    ).toMatch(/somente inclusão/);
    expect(
      await dbError(
        db(
          (tx) =>
            tx.$executeRaw`UPDATE fiscal_document_snapshot_items SET name = 'x' WHERE snapshot_id = ${snapshotId}::uuid`,
        ),
      ),
    ).toMatch(/somente inclusão/);
    expect(
      await dbError(
        comoApp((tx) => tx.$executeRaw`UPDATE fiscal_documents SET snapshot_id = NULL WHERE id = ${id}::uuid`),
      ),
    ).toMatch(/fiscal_document_immutable/);
  });

  it('sem espera: a nota sai na hora com "VACINAS CONTRATADAS" e o lote "a registrar", sem inventar lote', async () => {
    await configurar({ wait: 0 });
    const id = await notaDa((await venda()).id);
    expect(await fila()).toMatchObject({ authorized: 1 });
    const texto = descricaoEnviada();
    expect(texto).toContain('VACINAS CONTRATADAS:');
    expect(texto).toContain('Lote: a registrar na aplicação');
    expect(texto).not.toContain('Validade:');
    const row = await linha(id);
    const item = await db((tx) =>
      tx.fiscalDocumentSnapshotItem.findFirstOrThrow({ where: { snapshotId: row.snapshotId! } }),
    );
    expect(item).toMatchObject({ applied: false, lotId: null, lotNumber: null, expiresOn: null, applicationId: null });
  });

  it('a espera tem prazo: passada a espera sem aplicação, a nota sai sem o lote', async () => {
    await configurar({ wait: 10 });
    const id = await notaDa((await venda()).id);
    expect(await fila()).toMatchObject({ postponed: 1 });
    t.clock.advance(5 * 60_000);
    expect(await fila()).toMatchObject({ postponed: 1 });
    expect((await linha(id)).snapshotId).toBeNull();
    t.clock.advance(6 * 60_000);
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(descricaoEnviada()).toContain('Lote: a registrar na aplicação');
  });

  it('reenvio da rejeitada: volta à fila sem o retrato e ganha um novo; o antigo continua guardado', async () => {
    await configurar();
    const id = await notaDa((await venda()).id);
    sefin.emitPlan.push('reject');
    expect(await fila()).toMatchObject({ rejected: 1 });
    const primeiro = (await linha(id)).snapshotId!;
    expect(primeiro).not.toBeNull();

    expectStatus(await admin.post(`/fiscal/documents/${id}/retry`, {}, naUnidade()), 200);
    expect((await linha(id)).snapshotId).toBeNull();
    expect(await fila()).toMatchObject({ authorized: 1 });
    const segundo = (await linha(id)).snapshotId!;
    expect(segundo).not.toBe(primeiro);
    expect(await db((tx) => tx.fiscalDocumentSnapshot.count({ where: { documentId: id } }))).toBe(2);
  });

  // ---------------------------------------------------------------- IBS/CBS por vigência

  it('IBS/CBS pela vigência: R$ 580,00 → ISS 17,40, base 562,60, CBS 2,03, IBS UF 0,23, total 2,26 (regressão)', async () => {
    await configurar();
    await regrasDe2026();
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: unidade, price: '580.00' },
        chave(),
      ),
      201,
    );

    // A prévia (venda confirmada, ainda sem pagamento) já mostra os mesmos tributos.
    const confirmada = await venda({ paga: false, preco: '580.00' });
    const previa = FiscalPreviewSchema.parse(
      (await admin.post('/fiscal/previews', { saleId: confirmada.id }, naUnidade())).body,
    );
    expect(previa.taxes?.ibsCbs).toMatchObject({ base: '562.60', total: '2.26' });

    const id = await notaDa((await venda({ preco: '580.00' })).id);
    expect(await fila()).toMatchObject({ authorized: 1 });
    const { snapshot } = await conteudo(id);
    expect(snapshot!.taxes.iss).toEqual({ base: '580.00', rate: '3.00', amount: '17.40', withheld: false });
    expect(snapshot!.taxes.ibsCbs).toMatchObject({
      base: '562.60',
      cbs: { nominalRate: '0.90', reduction: '60.00', amount: '2.03' },
      ibsState: { nominalRate: '0.10', reduction: '60.00', amount: '0.23' },
      ibsMunicipal: { amount: '0.00' },
      total: '2.26',
      cst: '200',
      classCode: '200029',
    });
    const row = await linha(id);
    expect([row.issAmount, row.cbsAmount, row.ibsAmount].map((d) => d.toFixed(2))).toEqual(['17.40', '2.03', '0.23']);
  });

  it('regras: a sobreposta é recusada, a revogação vale uma vez, depois o período fica livre; tudo auditado', async () => {
    const corpo = (validFrom: string, validTo: string | null) => ({
      validFrom,
      validTo,
      cbsRate: '0.90',
      ibsStateRate: '0.10',
      ibsMunicipalRate: '0.00',
      legalBasis: 'LC 214/2025 (teste)',
    });
    const primeira = await admin.post('/fiscal/tax-rates', corpo('2026-01-01', '2026-12-31'), chave());
    expectStatus(primeira, 201);
    const rateId = (primeira.body as { id: string }).id;
    expectProblem(
      await admin.post('/fiscal/tax-rates', corpo('2026-06-01', null), chave()),
      409,
      'fiscal.tax_rule_overlap',
    );
    // A regra de um município convive com a geral (sem município): a do município vale primeiro.
    expectStatus(
      await admin.post('/fiscal/tax-rates', { ...corpo('2026-06-01', null), municipalityCode: '2704302' }, chave()),
      201,
    );

    expectProblem(
      await admin.post(`/fiscal/tax-rates/${rateId}/revoke`, { reason: 'ok' }, chave()),
      400,
      'validation_failed',
    );
    expectStatus(
      await admin.post(`/fiscal/tax-rates/${rateId}/revoke`, { reason: 'Alíquota cadastrada errada' }, chave()),
      200,
    );
    expectProblem(
      await admin.post(`/fiscal/tax-rates/${rateId}/revoke`, { reason: 'Alíquota cadastrada errada' }, chave()),
      409,
      'fiscal.tax_rule_revoked',
    );
    expectStatus(await admin.post('/fiscal/tax-rates', corpo('2026-06-01', null), chave()), 201);

    const regras = FiscalTaxRulesSchema.parse((await admin.get('/fiscal/tax-rules')).body);
    expect(regras.rates).toHaveLength(3);
    expect(regras.rates.filter((r) => r.revoked !== null).map((r) => r.id)).toEqual([rateId]);

    // A classificação: o mesmo código no mesmo período é recusado; outro código, não.
    const classe = (classCode: string) => ({
      cst: '200',
      classCode,
      description: 'Classificação de teste',
      cbsReduction: '60.00',
      ibsStateReduction: '60.00',
      ibsMunicipalReduction: '60.00',
      validFrom: '2026-01-01',
      legalBasis: 'LC 214/2025 (teste)',
    });
    expectStatus(await admin.post('/fiscal/tax-classifications', classe('200029'), chave()), 201);
    expectProblem(
      await admin.post('/fiscal/tax-classifications', classe('200029'), chave()),
      409,
      'fiscal.tax_rule_overlap',
    );
    expectStatus(await admin.post('/fiscal/tax-classifications', classe('200030'), chave()), 201);
    expectProblem(
      await admin.post('/fiscal/tax-classifications', { ...classe('300001'), cst: '200' }, chave()),
      400,
      'validation_failed',
    );

    const acoes = (
      await db((tx) =>
        tx.auditEvent.findMany({
          where: { tenantId: net.tenantId, action: { startsWith: 'fiscal.tax_' } },
          orderBy: { id: 'asc' },
        }),
      )
    ).map((e) => e.action);
    expect(acoes).toEqual([
      'fiscal.tax_rate_created',
      'fiscal.tax_rate_created',
      'fiscal.tax_rate_revoked',
      'fiscal.tax_rate_created',
      'fiscal.tax_classification_created',
      'fiscal.tax_classification_created',
    ]);
  });

  // ---------------------------------------------------------------- numeração da DPS

  it('numeração por ambiente e série: sem reutilizar, a série nova começa do número pedido, o banco recusa voltar', async () => {
    await configurar({ series: '10001', next: 1 });
    await notaDa((await venda()).id);
    expect(await fila()).toMatchObject({ authorized: 1 });

    await configurar({ series: '10002', next: 1 });
    await notaDa((await venda()).id);
    expect(await fila()).toMatchObject({ authorized: 1 });

    // Volta à 10001 pedindo o número 1 de novo: o próximo continua o 2 (nunca reutiliza).
    await configurar({ series: '10001', next: 1 });
    const terceira = await notaDa((await venda()).id);
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(await linha(terceira)).toMatchObject({ dpsSeries: '10001', dpsNumber: 2n });

    const ids = sefin.dpsReceived.map((d) => /<infDPS Id="([^"]+)"/.exec(d.xml)![1]!);
    expect(new Set(ids).size).toBe(3);
    expect(ids.map((i) => i.slice(-20))).toEqual([
      '10001000000000000001',
      '10002000000000000001',
      '10001000000000000002',
    ]);

    const estado = FiscalDpsStateSchema.parse((await admin.get(`/fiscal/settings/${cnpj}/dps`)).body);
    const serie = (s: string) => estado.sequences.find((q) => q.environment === 'homologation' && q.series === s);
    expect(serie('10001')).toMatchObject({ nextNumber: 3, lastUsedNumber: 2, current: true });
    expect(serie('10001')!.lastAuthorized).toMatchObject({ dpsNumber: 2 });
    expect(serie('10002')).toMatchObject({ nextNumber: 2, lastUsedNumber: 1, current: false });
    // O número da DPS e o da NFS-e são campos separados.
    expect(estado.history).toHaveLength(3);
    for (const h of estado.history) expect(h.nfseNumber).not.toBeNull();

    // O banco recusa voltar o próximo número (a aplicação, com o privilégio de UPDATE, também).
    const voltar = await dbError(
      runInTenantTransaction(
        appDb,
        { tenantId: net.tenantId, userId: net.admin.id },
        (tx) =>
          tx.$executeRaw`UPDATE fiscal_dps_sequences SET next_number = 1 WHERE legal_entity_id = ${cnpj}::uuid AND series = '10001'`,
      ),
    );
    expect(voltar).toMatch(/fiscal_dps_sequence_backwards/);
    expect(
      await dbError(
        runInTenantTransaction(
          appDb,
          { tenantId: net.tenantId, userId: net.admin.id },
          (tx) => tx.$executeRaw`DELETE FROM fiscal_dps_sequences WHERE legal_entity_id = ${cnpj}::uuid`,
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it('concorrência: reservas ao mesmo tempo recebem números diferentes e seguidos', async () => {
    const reservar = () =>
      runInTenantTransaction(appDb, { tenantId: net.tenantId, userId: net.admin.id }, (tx) =>
        reserveDpsNumber(tx, {
          tenantId: net.tenantId,
          legalEntityId: cnpj,
          environment: 'homologation',
          series: '10001',
          floor: 1n,
          now: t.clock.now(),
        }),
      );
    const numeros = await Promise.all(Array.from({ length: 8 }, reservar));
    expect([...numeros].sort((a, b) => Number(a - b))).toEqual([1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n]);
  });

  // ---------------------------------------------------------------- prévia

  it('prévia: sem valor fiscal, CPF mascarado, não reserva número nem grava; recusa o rascunho; mostra a nota existente', async () => {
    await configurar();
    const rascunho = await venda({ confirmar: false });
    expectProblem(
      await admin.post('/fiscal/previews', { saleId: rascunho.id }, naUnidade()),
      422,
      'fiscal.preview_unavailable',
    );

    const confirmada = await venda({ paga: false });
    const res = await admin.post('/fiscal/previews', { saleId: confirmada.id }, naUnidade());
    expectStatus(res, 200);
    const previa = FiscalPreviewSchema.parse(res.body);
    expect(previa).toMatchObject({
      preview: true,
      environment: 'homologation',
      sale: { id: confirmada.id, paid: false },
      dps: { environment: 'homologation', series: '10001', nextNumber: 1 },
      existingDocument: null,
      canEmit: false,
      totals: { gross: '150.00', discount: '0.00', total: '150.00' },
    });
    // A máscara padrão do projeto (só os 2 últimos dígitos).
    expect(previa.taker?.document).toMatch(/^•••\.•••\.•••-\d{2}$/);
    expect(JSON.stringify(res.body)).not.toContain(familia.maeCpf);
    expect(previa.description).toContain('VACINAS CONTRATADAS:');
    expect(previa.lines).toHaveLength(1);
    // Nada gravado: nenhuma nota, nenhum retrato, a sequência não andou.
    expect(await db((tx) => tx.fiscalDocument.count({ where: { saleId: confirmada.id } }))).toBe(0);
    expect(await db((tx) => tx.fiscalDocumentSnapshot.count({ where: { tenantId: net.tenantId } }))).toBe(0);
    const seq = await db((tx) =>
      tx.fiscalDpsSequence.findFirst({ where: { tenantId: net.tenantId, legalEntityId: cnpj, series: '10001' } }),
    );
    expect(seq?.nextNumber ?? 1n).toBe(1n);

    const paga = await venda();
    const existente = FiscalPreviewSchema.parse(
      (await admin.post('/fiscal/previews', { saleId: paga.id }, naUnidade())).body,
    );
    expect(existente).toMatchObject({ sale: { paid: true }, existingDocument: { status: 'queued' }, canEmit: false });

    expectProblem(
      await admin.post('/fiscal/previews', { saleId: crypto.randomUUID() }, naUnidade()),
      404,
      'resource.not_found',
    );
  });

  // ---------------------------------------------------------------- configuração da descrição (LGPD)

  it('descrição por CNPJ: padrão sem dados do paciente; versão e variáveis conferidas; auditada; matriz e filial separadas', async () => {
    const padrao = FiscalDescriptionConfigSchema.parse((await admin.get(`/fiscal/settings/${cnpj}/description`)).body);
    expect(padrao).toMatchObject({ legalEntityId: cnpj, version: 0 });
    expect(padrao.fields).toEqual([...FISCAL_DESCRIPTION_DEFAULT_FIELDS]);
    expect(padrao.fields).not.toContain('patient_cpf');
    expect(padrao.fields).not.toContain('patient_name');

    const corpo = {
      version: 0,
      noteTemplate: padrao.noteTemplate,
      itemTemplate: padrao.itemTemplate,
      fields: [...FISCAL_DESCRIPTION_DEFAULT_FIELDS, 'manufacturer'],
      groupItems: false,
    };
    expectProblem(
      await admin.put(`/fiscal/settings/${cnpj}/description`, { ...corpo, itemTemplate: '{{senha_do_banco}}' }),
      400,
      'validation_failed',
    );
    const salvo = await admin.put(`/fiscal/settings/${cnpj}/description`, corpo);
    expectStatus(salvo, 200);
    expect(FiscalDescriptionConfigSchema.parse(salvo.body)).toMatchObject({ version: 1, groupItems: false });
    expectProblem(await admin.put(`/fiscal/settings/${cnpj}/description`, corpo), 409, 'resource.version_conflict');

    // A filial (outro CNPJ) continua com o padrão.
    const filial = FiscalDescriptionConfigSchema.parse(
      (await admin.get(`/fiscal/settings/${outroCnpj}/description`)).body,
    );
    expect(filial).toMatchObject({ legalEntityId: outroCnpj, version: 0, groupItems: true });
    expect(filial.fields).not.toContain('manufacturer');

    const [evento] = await db((tx) =>
      tx.auditEvent.findMany({ where: { tenantId: net.tenantId, action: 'fiscal.description_updated' } }),
    );
    expect(evento).toMatchObject({ entityId: cnpj });
    expect(JSON.stringify(evento!.changes)).toContain('manufacturer');
  });

  it('CPF do paciente ligado: a nota leva o CPF inteiro; o banco guarda a cópia mascarada e o texto completo cifrado', async () => {
    await configurar();
    const padrao = FiscalDescriptionConfigSchema.parse((await admin.get(`/fiscal/settings/${cnpj}/description`)).body);
    expectStatus(
      await admin.put(`/fiscal/settings/${cnpj}/description`, {
        version: 0,
        noteTemplate: padrao.noteTemplate,
        itemTemplate: padrao.itemTemplate,
        fields: [...FISCAL_DESCRIPTION_DEFAULT_FIELDS, 'patient_name', 'patient_cpf'],
      }),
      200,
    );
    // Paciente adulto com CPF (a criança da família semeada ainda não tem CPF).
    const cpf = cpfValido();
    const paciente = await admin.post(
      '/patients',
      {
        fullName: 'Paula Fiscal Teste',
        birthDate: nascidoHa(30, t.clock.now()),
        sex: 'female',
        cpf,
        motherName: 'Rita Fiscal Teste',
        phones: [{ number: '82 98877-1234', whatsapp: false }],
      },
      chave(),
    );
    expectStatus(paciente, 201);
    const id = await notaDa((await venda({ para: (paciente.body as { id: string }).id })).id);
    expect(await fila()).toMatchObject({ authorized: 1 });

    const formatado = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
    expect(descricaoEnviada()).toContain(`CPF: ${formatado}`);

    const row = await linha(id);
    const snap = await db((tx) => tx.fiscalDocumentSnapshot.findUniqueOrThrow({ where: { id: row.snapshotId! } }));
    expect(snap.description).not.toContain(formatado);
    expect(snap.description).toContain(`CPF: ***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`);
    expect(snap.sealedText).not.toBeNull();
    const cifrado = Buffer.from(snap.sealedText!);
    expect(cifrado.includes(Buffer.from(formatado))).toBe(false);
    expect(cifrado.includes(Buffer.from(cpf))).toBe(false);
    // A tela lê a cópia mascarada.
    expect(JSON.stringify(await conteudo(id))).not.toContain(formatado);
  });

  // ---------------------------------------------------------------- diagnóstico

  it('diagnóstico: um painel por CNPJ; sem configuração, desativado; Maceió avisado; regras de 2026 em verde', async () => {
    const antes = FiscalDiagnosticsSchema.parse((await admin.get('/fiscal/diagnostics')).body);
    expect(antes.items.map((i) => i.legalEntityId)).toEqual(expect.arrayContaining([cnpj, outroCnpj]));
    for (const i of antes.items) expect(i.status).toBe('disabled');

    await configurar();
    const check = (d: typeof antes, nome: string) =>
      d.items.find((i) => i.legalEntityId === cnpj)!.checks.find((c) => c.check === nome)!;
    const semRegras = FiscalDiagnosticsSchema.parse((await admin.get('/fiscal/diagnostics')).body);
    expect(check(semRegras, 'certificate').status).toBe('ok');
    expect(check(semRegras, 'dps_series')).toMatchObject({ status: 'ok' });
    expect(check(semRegras, 'ibs_cbs').status).toBe('warning');
    expect(check(semRegras, 'tax_classification').status).toBe('warning');
    expect(check(semRegras, 'description').status).toBe('ok');
    expect(check(semRegras, 'issuer_channel').status).toBe('ok');
    expect(check(semRegras, 'municipality')).toMatchObject({ status: 'warning' });
    expect(check(semRegras, 'municipality').message).toContain('GISS');
    expect(semRegras.items.find((i) => i.legalEntityId === outroCnpj)!.status).toBe('disabled');

    await regrasDe2026();
    const comRegras = FiscalDiagnosticsSchema.parse((await admin.get('/fiscal/diagnostics')).body);
    expect(check(comRegras, 'ibs_cbs').status).toBe('ok');
    expect(check(comRegras, 'tax_classification').status).toBe('ok');
    expect(check(comRegras, 'nbs').status).toBe('ok');
  });
});
