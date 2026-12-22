import { randomUUID } from 'node:crypto';
import {
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  IntercompanyBalanceSchema,
  IntercompanyClosingSchema,
  IntercompanyEntryPageSchema,
  IntercompanyPositionSchema,
  IntercompanySettingsSchema,
  nfeAccessKeyCheckDigit,
  SaleSchema,
  type StockTransfer,
  StockTransferSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  signIn,
  type TestApp,
  TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;
const MINUTO = 60 * 1000;
/** Todas as unidades da rede de teste estão em UTC−3 (Maceió, Recife, Salvador e Fortaleza). */
const FUSO_MS = 3 * 60 * MINUTO;

/**
 * Começo do teste 25 minutos antes do fim do mês anterior ao de hoje (em UTC−3): os fatos caem nesse mês, e o relógio
 * avança até o mês seguinte para o fechamento. Fica no passado do banco (as conferências de data dele continuam valendo).
 */
function antesDaVirada(): { inicio: Date; virada: number; competencia: string } {
  const local = new Date(Date.now() - FUSO_MS);
  const virada = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + FUSO_MS;
  const inicio = new Date(virada - 25 * MINUTO);
  return { inicio, virada, competencia: new Date(inicio.getTime() - FUSO_MS).toISOString().slice(0, 7) };
}

/**
 * M10c (ADR-0030, decisões M10-4 a M10-7): operações entre CNPJs da mesma rede. MCZ-01 e REC-01 são de um CNPJ;
 * SSA-01 e FOR-01, de outro (sl_*_test). A chave da rede começa desligada.
 */
describe('Entre CNPJs: chave da rede, repasse, extrato e fechamento mensal', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  /** Gerente da SSA (outro CNPJ), com o registro profissional: aplica e recebe na SSA. */
  let gerenteSsa: TestBrowser;
  let mcz: string;
  let ssa: string;
  let familia: Familia;
  let sup: Suprimentos;
  let competencia: string;
  let virada: number;

  const na = (unidade: string, chaveFixa?: string) => ({
    headers: { 'Idempotency-Key': chaveFixa ?? randomUUID(), 'X-Unit-Id': unidade },
  });
  const unidades = async () =>
    ((await admin.get('/me')).body as { units: { id: string; legalEntityId: string; legalEntityCnpj: string }[] })
      .units;
  const cnpjDe = async (unidade: string) => (await unidades()).find((u) => u.id === unidade)!.legalEntityCnpj;
  const entidadeDe = async (unidade: string) => (await unidades()).find((u) => u.id === unidade)!.legalEntityId;
  const ligar = async (corpo: object = { crossEntityEnabled: true, feePerDose: '2.50' }) => {
    const atual = IntercompanySettingsSchema.parse((await admin.get('/finance/intercompany/settings')).body);
    const res = await admin.patch('/finance/intercompany/settings', { version: atual.version, ...corpo });
    expectStatus(res, 200);
    return IntercompanySettingsSchema.parse(res.body);
  };
  const extrato = async (filtro = '') =>
    IntercompanyEntryPageSchema.parse((await admin.get(`/finance/intercompany/entries?limit=100${filtro}`)).body).items;
  const divergencias = () =>
    inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$queryRaw<unknown[]>`SELECT * FROM intercompany_divergences() UNION ALL
        SELECT 'transfer', line_id, role FROM stock_transfer_divergences()`,
    );
  const comoApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: net.tenantId, userId: net.admin.id }, fn);

  /** Venda de 1 dose avulsa para o filho na MCZ, confirmada e paga em dinheiro. */
  const vendaPaga = async () => {
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 1,
            intent: 'scheduled',
          },
        ],
      },
      na(mcz),
    );
    expectStatus(res, 201);
    const rascunho = SaleSchema.parse(res.body);
    expectStatus(await admin.post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, na(mcz)), 200);
    expectStatus(
      await admin.post(
        `/sales/${rascunho.id}/payments`,
        { method: 'cash', amount: '150.00', tendered: '150.00' },
        na(mcz),
      ),
      201,
    );
    const doses = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${mcz}&saleId=${rascunho.id}`, na(mcz))).body,
    );
    return doses.items[0]!;
  };
  /** Recebimento de 5 doses por R$ 10,00 (R$ 2,0000 por dose) de um lote da vacina na SSA. */
  const estoqueNaSsa = async () => {
    const first43 = `272611${sup.fornecedorCnpj}55001${String(905).padStart(9, '0')}112345678`;
    const dia = (n: number) => new Date(t.clock.now().getTime() + n * DIA).toISOString().slice(0, 10);
    expectStatus(
      await admin.post(
        '/stock/receipts',
        {
          unitId: ssa,
          supplierId: sup.fornecedorId,
          invoice: {
            accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
            number: 905,
            series: 1,
            issuedOn: dia(-1),
            issuerCnpj: sup.fornecedorCnpj,
            recipientCnpj: await cnpjDe(ssa),
            total: '10.00',
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Estoque da SSA no teste do M10c',
          items: [
            {
              productId: sup.apresentacaoId,
              commercialUnit: 'dose',
              quantity: 5,
              costs: { product: '10.00' },
              lots: [{ lotNumber: 'LSSA10', expiresOn: dia(365), doses: 5 }],
            },
          ],
        },
        na(ssa),
      ),
      201,
    );
  };
  const aplicarNaSsa = async (entitlementId: string) => {
    const o = ApplicationOptionsSchema.parse(
      (await gerenteSsa.get(`/applications/options?unitId=${ssa}&entitlementId=${entitlementId}`, na(ssa))).body,
    );
    const res = await gerenteSsa.post(
      '/applications',
      {
        unitId: ssa,
        entitlementId,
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
      na(ssa),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const chaveDaNota = (cnpj: string, numero: number) => {
    const first43 = `272611${cnpj}55001${String(numero).padStart(9, '0')}112345678`;
    return first43 + String(nfeAccessKeyCheckDigit(first43));
  };
  const enviarParaSsa = async (doses: number, numero: number): Promise<StockTransfer> => {
    const res = await admin.post(
      '/stock/transfers',
      {
        fromUnitId: mcz,
        toUnitId: ssa,
        lines: [{ lotId: sup.loteId, doses }],
        temperature: 5,
        nfeKey: chaveDaNota(await cnpjDe(mcz), numero),
      },
      na(mcz),
    );
    expectStatus(res, 201);
    return StockTransferSchema.parse(res.body);
  };
  const receberNaSsa = async (nav: TestBrowser, tr: StockTransfer, doses: number) => {
    const res = await nav.post(
      `/stock/transfers/${tr.id}/receive`,
      { version: tr.version, temperature: 5, counts: [{ lineId: tr.lines[0]!.id, doses }] },
      na(ssa),
    );
    expectStatus(res, 200);
    return StockTransferSchema.parse(res.body);
  };
  /** Financeiro de rede novo, já logado. */
  const financeiroDeRede = async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true }))
      .browser!;
  };

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });

  const montar = async (clock?: FakeClock) => {
    t = await createTestApp(clock ? { clock } : {});
    net = await seedNetwork(owner, t.clock.now());
    admin = new TestBrowser(t);
    await signIn(admin, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    gerente = new TestBrowser(t);
    await signIn(gerente, t.clock, { email: net.manager.email, password: net.manager.password });
    const codigo = (code: string) => net.units.find((u) => u.code === code)!.id;
    [mcz, ssa] = [codigo('MCZ-01'), codigo('SSA-01')];
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    await semearComercial(admin, 'A', mcz, await entidadeDe(mcz), sup.vacinaId, familia);
    const roles = await systemRoleIds(owner, net.tenantId);
    const criado = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.unit_manager, unitId: ssa }] },
      { login: true },
    );
    gerenteSsa = criado.browser!;
    expectStatus(
      await admin.put(`/users/${criado.created.user.id}/professional-registry`, {
        registry: { council: 'COREN', number: '654321', uf: 'ba' },
      }),
      200,
    );
  };

  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses, ...gerenteSsa.responses]);
    await t.close();
  });
  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  describe('no dia a dia', () => {
    beforeEach(() => montar());

    it('a chave começa desligada: dose e transferência de outro CNPJ são recusadas; só a rede a liga', async () => {
      expect(IntercompanySettingsSchema.parse((await admin.get('/finance/intercompany/settings')).body)).toEqual({
        crossEntityEnabled: false,
        feePerDose: '0.00',
        version: 0,
        updated: null,
      });
      const dose = await vendaPaga();
      expectProblem(
        await admin.get(`/applications/options?unitId=${ssa}&entitlementId=${dose.id}`, na(ssa)),
        409,
        'dose.other_entity',
      );
      const naSsa = DoseEntitlementPageSchema.parse(
        (await admin.get(`/dose-entitlements?unitId=${ssa}&personId=${familia.filhoId}`, na(ssa))).body,
      );
      expect(naSsa.items.map((d) => d.id)).not.toContain(dose.id);
      expectProblem(
        await admin.post(
          '/stock/transfers/requests',
          { fromUnitId: mcz, toUnitId: ssa, items: [{ productId: sup.apresentacaoId, doses: 1 }] },
          na(ssa),
        ),
        409,
        'stock.transfer_other_entity',
      );

      // O Gerente (papel de unidade) não lê nem grava a configuração da rede.
      expectProblem(
        await gerente.get('/finance/intercompany/settings', { headers: { 'X-Unit-Id': mcz } }),
        403,
        'access.forbidden',
      );
      expectProblem(
        await gerente.patch(
          '/finance/intercompany/settings',
          { version: 0, crossEntityEnabled: true },
          { headers: { 'X-Unit-Id': mcz } },
        ),
        403,
        'access.forbidden',
      );
      // O Financeiro de rede muda a taxa, mas não a chave (é do Administrador).
      const financeiro = await financeiroDeRede();
      expectProblem(
        await financeiro.patch('/finance/intercompany/settings', { version: 0, crossEntityEnabled: true }),
        403,
        'access.forbidden',
      );
      expectStatus(await financeiro.patch('/finance/intercompany/settings', { version: 0, feePerDose: '1.5' }), 200);

      const ligada = await ligar({ crossEntityEnabled: true });
      expect(ligada).toMatchObject({ crossEntityEnabled: true, feePerDose: '1.50', version: 2 });
      expect(ligada.updated?.userId).toBe(net.admin.id);
      expectProblem(
        await admin.patch('/finance/intercompany/settings', { version: 1, feePerDose: '3.00' }),
        409,
        'resource.version_conflict',
      );
      // Ligada: a dose da MCZ vale na SSA (lista, opções e agenda pela guarda do banco).
      const agora = DoseEntitlementPageSchema.parse(
        (await admin.get(`/dose-entitlements?unitId=${ssa}&personId=${familia.filhoId}`, na(ssa))).body,
      );
      expect(agora.items.map((d) => d.id)).toContain(dose.id);
      await estoqueNaSsa();
      expectStatus(await admin.get(`/applications/options?unitId=${ssa}&entitlementId=${dose.id}`, na(ssa)), 200);

      const eventos = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { action: 'intercompany.settings_changed' },
          select: { changes: true, actorUserId: true },
          orderBy: { id: 'asc' },
        }),
      );
      expect(eventos.map((e) => e.changes)).toEqual([
        {
          before: { crossEntityEnabled: false, feePerDose: '0.00' },
          after: { crossEntityEnabled: false, feePerDose: '1.50' },
        },
        {
          before: { crossEntityEnabled: false, feePerDose: '1.50' },
          after: { crossEntityEnabled: true, feePerDose: '1.50' },
        },
      ]);
    });

    it('repasse da dose aplicada em outro CNPJ (custo do lote + taxa) e o estorno pela linha contrária', async () => {
      await ligar();
      const dose = await vendaPaga();
      await estoqueNaSsa();
      const aplicacao = await aplicarNaSsa(dose.id);
      const [ssaEnt, mczEnt] = [await entidadeDe(ssa), await entidadeDe(mcz)];

      const [linha, ...resto] = await extrato();
      expect(resto).toEqual([]);
      expect(linha).toMatchObject({
        kind: 'dose',
        reversal: false,
        creditor: { legalEntityId: ssaEnt, unit: { id: ssa } },
        debtor: { legalEntityId: mczEnt, unit: { id: mcz } },
        doses: 1,
        unitCost: '2.0000',
        feePerDose: '2.50',
        amount: '4.50',
        transferNumber: null,
        closing: null,
      });
      // Sem pessoa: nem a criança, nem a mãe, nem a aplicação.
      const corpo = JSON.stringify(await extrato());
      for (const id of [familia.filhoId, familia.maeId, aplicacao]) expect(corpo).not.toContain(id);
      expect(await divergencias()).toEqual([]);

      // Mudar a taxa depois não muda o que foi lançado.
      await ligar({ feePerDose: '9.00' });
      expect((await extrato())[0]).toMatchObject({ feePerDose: '2.50', amount: '4.50' });

      // O estorno da aplicação é de outra pessoa com `applications.reverse` na SSA (o Administrador da rede).
      expectStatus(
        await admin.post(`/applications/${aplicacao}/reversal`, { reason: 'Registro na pessoa errada' }, na(ssa)),
        200,
      );
      const depois = await extrato();
      expect(depois).toHaveLength(2);
      expect(depois[0]).toMatchObject({
        kind: 'dose',
        reversal: true,
        reversesEntryId: linha!.id,
        doses: -1,
        unitCost: '2.0000',
        feePerDose: '2.50',
        amount: '-4.50',
      });
      expect(await divergencias()).toEqual([]);

      // O razão do acerto é só de inclusão, e a guarda recusa a linha que não confere.
      expect(await dbError(comoApp((tx) => tx.$executeRaw`UPDATE intercompany_entries SET doses = 2`))).toMatch(
        /permission denied|insufficient_privilege|só de inclusão/,
      );
      expect(await dbError(comoApp((tx) => tx.$executeRaw`DELETE FROM intercompany_entries`))).toMatch(
        /permission denied|insufficient_privilege|só de inclusão/,
      );
      const original = await inTenant(owner, net.tenantId, (tx) =>
        tx.intercompanyEntry.findUniqueOrThrow({ where: { id: linha!.id } }),
      );
      // A mesma aplicação com as partes trocadas (quem aplicou como devedor).
      expect(
        await dbError(
          comoApp(
            (tx) => tx.$executeRaw`
            INSERT INTO intercompany_entries (tenant_id, kind, creditor_legal_entity_id, debtor_legal_entity_id,
              creditor_unit_id, debtor_unit_id, application_id, stock_movement_id, lot_id, doses, unit_cost,
              fee_per_dose, amount, competence, occurred_at, recorded_by)
            VALUES (${net.tenantId}::uuid, 'dose', ${mczEnt}::uuid, ${ssaEnt}::uuid, ${mcz}::uuid, ${ssa}::uuid,
              ${aplicacao}::uuid, ${randomUUID()}::uuid, ${original.lotId}::uuid, 1, 2, 0, 2,
              ${original.competence}, ${original.occurredAt}, ${net.admin.id}::uuid)`,
          ),
        ),
      ).toMatch(/intercompany_entry_context|foreign key/);
    });

    it('transferência entre CNPJs: o destino deve à origem o custo do que entrou (recebido e encontrado)', async () => {
      await ligar();
      const enviada = await enviarParaSsa(3, 801);
      // Nada no acerto enquanto viaja.
      expect(await extrato()).toEqual([]);
      const recebida = await receberNaSsa(gerenteSsa, enviada, 2);
      expect(recebida.status).toBe('discrepancy');
      const [mczEnt, ssaEnt] = [await entidadeDe(mcz), await entidadeDe(ssa)];
      const [entrada, ...outras] = await extrato();
      expect(outras).toEqual([]);
      expect(entrada).toMatchObject({
        kind: 'transfer',
        creditor: { legalEntityId: mczEnt, unit: { id: mcz } },
        debtor: { legalEntityId: ssaEnt, unit: { id: ssa } },
        doses: 2,
        unitCost: '1.0000',
        feePerDose: '0.00',
        amount: '2.00',
        transferNumber: enviada.number,
      });
      // A dose que faltava foi encontrada no destino (outra pessoa resolve): mais 1 dose no acerto.
      expectStatus(
        await gerente.post(
          `/stock/transfers/${enviada.id}/resolve`,
          {
            version: recebida.version,
            note: 'Achada na caixa térmica',
            lines: [{ lineId: enviada.lines[0]!.id, resolution: 'found' }],
          },
          na(mcz),
        ),
        200,
      );
      const linhas = await extrato('&kind=transfer');
      expect(linhas.map((l) => [l.doses, l.amount])).toEqual([
        [1, '1.00'],
        [2, '2.00'],
      ]);
      expect(await divergencias()).toEqual([]);
    });
  });

  describe('no fim do mês', () => {
    beforeEach(async () => {
      const relogio = antesDaVirada();
      competencia = relogio.competencia;
      virada = relogio.virada;
      await montar(new FakeClock(relogio.inicio));
    });

    it('quem deve a quem (ADR-0064): a posição soma o que falta fechar e o que falta pagar, e o acerto baixa os dois lados', async () => {
      await ligar();
      const financeiro = await financeiroDeRede();
      const dose = await vendaPaga();
      await estoqueNaSsa();
      await aplicarNaSsa(dose.id);
      await receberNaSsa(gerenteSsa, await enviarParaSsa(3, 803), 3);
      const [mczEnt, ssaEnt] = [await entidadeDe(mcz), await entidadeDe(ssa)];
      const posicao = async (nav: TestBrowser = admin) =>
        IntercompanyPositionSchema.parse((await nav.get('/finance/intercompany/position')).body).pairs;
      // Antes de fechar: a MCZ deve R$ 4,50 da dose e tem R$ 3,00 a receber da transferência.
      const [aberta, ...outras] = await posicao();
      expect(outras).toEqual([]);
      expect(aberta).toMatchObject({
        debtor: { legalEntityId: mczEnt },
        creditor: { legalEntityId: ssaEnt },
        total: '1.50',
        toClose: { amount: '1.50', dose: { amount: '4.50', doses: 1 }, transfer: { amount: '-3.00', doses: -3 } },
        closings: [],
      });
      expect(await extrato(`&legalEntityId=${mczEnt}&otherLegalEntityId=${ssaEnt}`)).toHaveLength(2);
      expect(await extrato(`&legalEntityId=${mczEnt}&otherLegalEntityId=${mczEnt}`)).toHaveLength(2);
      expectProblem(await gerente.get('/finance/intercompany/position'), 403, 'access.forbidden');

      for (const nav of [admin, gerente, gerenteSsa, financeiro]) expectStatus(await nav.get('/me'), 200);
      t.clock.advance(virada + 5 * MINUTO - t.clock.now().getTime());
      const vencimento = new Date(t.clock.now().getTime() + 10 * DIA).toISOString().slice(0, 10);
      const res = await admin.post(
        '/finance/intercompany/closings',
        { competence: competencia, dueOn: vencimento },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
      expectStatus(res, 201);
      const fechado = IntercompanyClosingSchema.parse(res.body);
      const par = fechado.pairs[0]!;
      expect(par.payable).toEqual({
        titleId: par.payableTitleId,
        status: 'to_review',
        openAmount: '1.50',
        blocked: true,
      });
      expect(par.receivable).toMatchObject({ openAmount: '1.50', blocked: false });
      expect((await posicao())[0]).toMatchObject({
        total: '1.50',
        toClose: { amount: '0.00', since: null },
        closings: [{ id: fechado.id, open: '1.50', unmatched: null }],
      });

      const conta = async (entidade: string, numero: string) =>
        (
          (
            await admin.post(
              '/finance/accounts',
              {
                kind: 'bank',
                name: `Banco fictício ${numero}`,
                legalEntityId: entidade,
                bankCode: '001',
                branch: '1234-5',
                accountNumber: numero,
              },
              { headers: { 'Idempotency-Key': randomUUID() } },
            )
          ).body as { id: string }
        ).id;
      const [contaMcz, contaSsa] = [await conta(mczEnt, '11111-1'), await conta(ssaEnt, '22222-2')];
      const hoje = new Date(t.clock.now().getTime() - FUSO_MS).toISOString().slice(0, 10);
      const acertar = (corpo: object, chaveFixa = randomUUID()) =>
        admin.post(
          `/finance/intercompany/closings/${fechado.id}/settlements`,
          {
            creditorLegalEntityId: ssaEnt,
            debtorLegalEntityId: mczEnt,
            amount: '1.00',
            settledOn: hoje,
            debtorAccountId: contaMcz,
            creditorAccountId: contaSsa,
            ...corpo,
          },
          { headers: { 'Idempotency-Key': chaveFixa } },
        );
      // A conta a pagar continua precisando da conferência e da aprovação de outra pessoa.
      expectProblem(await acertar({}), 409, 'finance.invalid_transition');
      expectStatus(await admin.post(`/finance/titles/${par.payableTitleId}/review`, { version: 1 }, na(mcz)), 200);
      expectProblem(await acertar({}), 409, 'finance.title_not_approved');
      expectStatus(
        await financeiro.post(`/finance/titles/${par.payableTitleId}/approve`, { version: 2 }, na(mcz)),
        200,
      );
      // Contas trocadas, valor acima do que falta e papéis invertidos são recusados sem deixar um lado só.
      expect(
        expectProblem(
          await acertar({ debtorAccountId: contaSsa, creditorAccountId: contaMcz }),
          400,
          'validation_failed',
        ).errors?.[0]?.path,
      ).toBe('debtorAccountId');
      expect(
        expectProblem(await acertar({ creditorAccountId: contaMcz }), 400, 'validation_failed').errors?.[0]?.path,
      ).toBe('creditorAccountId');
      expect(
        expectProblem(await acertar({ amount: '1.51' }), 422, 'finance.settlement_exceeds_open').errors?.[0]?.path,
      ).toBe('amount');
      expectProblem(
        await acertar({ creditorLegalEntityId: mczEnt, debtorLegalEntityId: ssaEnt }),
        400,
        'validation_failed',
      );
      const baixas = () =>
        inTenant(owner, net.tenantId, (tx) =>
          tx.financeSettlementBatch.findMany({ where: { linkKind: 'intercompany' }, orderBy: { direction: 'asc' } }),
        );
      expect(await baixas()).toEqual([]);

      const chaveDoAcerto = randomUUID();
      const parcial = await acertar({}, chaveDoAcerto);
      expectStatus(parcial, 201);
      const depois = IntercompanyClosingSchema.parse(parcial.body).pairs[0]!;
      expect([depois.payable?.openAmount, depois.receivable?.openAmount]).toEqual(['0.50', '0.50']);
      expectStatus(await acertar({}, chaveDoAcerto), 201);
      const ligadas = await baixas();
      expect(ligadas.map((b) => [b.direction, b.accountId, b.amount.toFixed(2)])).toEqual([
        ['payable', contaMcz, '1.00'],
        ['receivable', contaSsa, '1.00'],
      ]);
      expect(new Set(ligadas.map((b) => b.linkId)).size).toBe(1);
      expect((await posicao())[0]).toMatchObject({ total: '0.50', closings: [{ open: '0.50', unmatched: null }] });

      // O estorno de um lado, por outra pessoa, desfaz os dois; depois, o acerto inteiro encerra a dívida.
      const linha = await inTenant(owner, net.tenantId, (tx) =>
        tx.financeSettlement.findFirstOrThrow({ where: { batchId: ligadas[0]!.id }, select: { id: true } }),
      );
      expectStatus(
        await financeiro.post(`/finance/settlements/${linha.id}/reversal`, { reason: 'Conta errada' }, na(mcz)),
        200,
      );
      expect((await posicao())[0]).toMatchObject({ total: '1.50', closings: [{ open: '1.50', unmatched: null }] });
      expectStatus(await acertar({ amount: '1.50' }), 201);
      expect(await posicao()).toEqual([]);
      expect(await divergencias()).toEqual([]);
      expect(
        await inTenant(
          owner,
          net.tenantId,
          (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM finance_ledger_divergences()`,
        ),
      ).toEqual([]);
    });

    it('fecha o mês pelo saldo líquido do par (M10-7), com os títulos no M06, a idempotência e o estorno', async () => {
      await ligar();
      const financeiro = await financeiroDeRede();
      // SSA aplicou a dose da MCZ (a MCZ deve R$ 4,50) e recebeu 3 doses da MCZ (a SSA deve R$ 3,00).
      const dose = await vendaPaga();
      await estoqueNaSsa();
      await aplicarNaSsa(dose.id);
      await receberNaSsa(gerenteSsa, await enviarParaSsa(3, 802), 3);
      const [mczEnt, ssaEnt] = [await entidadeDe(mcz), await entidadeDe(ssa)];
      expect((await extrato()).every((l) => l.competence === competencia)).toBe(true);

      // O mês ainda não terminou.
      const antes = IntercompanyBalanceSchema.parse(
        (await admin.get(`/finance/intercompany/balances?competence=${competencia}`)).body,
      );
      expect(antes).toMatchObject({ monthEnded: false, closable: false, entries: 2, closing: null });
      const vencimento = new Date(t.clock.now().getTime() + 10 * DIA).toISOString().slice(0, 10);
      const fechar = (nav: TestBrowser, chaveFixa?: string, corpo: object = {}) =>
        nav.post(
          '/finance/intercompany/closings',
          { competence: competencia, dueOn: vencimento, ...corpo },
          { headers: { 'Idempotency-Key': chaveFixa ?? randomUUID() } },
        );
      expectProblem(await fechar(admin), 409, 'intercompany.month_open');

      // Vira o mês: 5 minutos depois da meia-noite (as sessões continuam, com menos de 30 minutos sem uso).
      for (const nav of [admin, gerente, gerenteSsa, financeiro]) expectStatus(await nav.get('/me'), 200);
      const salto = virada + 5 * MINUTO - t.clock.now().getTime();
      expect(salto).toBeGreaterThan(0);
      expect(salto).toBeLessThan(29 * MINUTO);
      t.clock.advance(salto);
      const previa = IntercompanyBalanceSchema.parse(
        (await admin.get(`/finance/intercompany/balances?competence=${competencia}`)).body,
      );
      expect(previa).toMatchObject({ monthEnded: true, closable: true, entries: 2 });
      expect(previa.pairs).toHaveLength(1);
      expect(previa.pairs[0]).toMatchObject({
        creditor: { legalEntityId: ssaEnt },
        debtor: { legalEntityId: mczEnt },
        creditAmount: '4.50',
        debitAmount: '3.00',
        netAmount: '1.50',
        entries: 2,
      });

      // O Gerente não fecha (só de rede); o vencimento é hoje ou depois.
      expectProblem(await fechar(gerente), 403, 'access.forbidden');
      expectProblem(await fechar(admin, undefined, { dueOn: '2020-01-01' }), 400, 'validation_failed');

      // Idempotência: a mesma chave devolve o mesmo fechamento; com outro corpo, é recusada.
      const chaveDoFechamento = randomUUID();
      const res = await fechar(admin, chaveDoFechamento);
      expectStatus(res, 201);
      const fechado = IntercompanyClosingSchema.parse(res.body);
      const repetido = await fechar(admin, chaveDoFechamento);
      expectStatus(repetido, 201);
      expect(IntercompanyClosingSchema.parse(repetido.body).id).toBe(fechado.id);
      expectProblem(await fechar(admin, chaveDoFechamento, { note: 'Outro corpo' }), 409, 'conflict.idempotency');
      expectProblem(await fechar(admin), 409, 'intercompany.already_closed');

      expect(fechado).toMatchObject({ number: 1, competence: competencia, status: 'closed', entries: 2 });
      expect(fechado.can.reverse).toBe(false);
      const par = fechado.pairs[0]!;
      expect(par).toMatchObject({
        netAmount: '1.50',
        creditorUnit: { id: ssa },
        debtorUnit: { id: mcz },
      });
      const titulos = await inTenant(owner, net.tenantId, (tx) =>
        tx.financeTitle.findMany({
          where: { intercompanyClosingId: fechado.id },
          select: {
            id: true,
            direction: true,
            status: true,
            unitId: true,
            legalEntityId: true,
            counterpartyKind: true,
            counterpartyLegalEntityId: true,
            amount: true,
            dueOn: true,
            categoryId: true,
          },
          orderBy: { direction: 'asc' },
        }),
      );
      const categorias = new Map(
        (
          await inTenant(owner, net.tenantId, (tx) =>
            tx.financeCategory.findMany({ where: { systemKey: { not: null } }, select: { id: true, systemKey: true } }),
          )
        ).map((c) => [c.id, c.systemKey]),
      );
      expect(
        titulos.map(({ categoryId, ...x }) => ({
          ...x,
          amount: x.amount.toFixed(2),
          dueOn: x.dueOn?.toISOString().slice(0, 10),
          category: categoryId ? categorias.get(categoryId) : null,
        })),
      ).toEqual([
        {
          id: par.payableTitleId,
          direction: 'payable',
          status: 'to_review',
          unitId: mcz,
          legalEntityId: mczEnt,
          counterpartyKind: 'legal_entity',
          counterpartyLegalEntityId: ssaEnt,
          amount: '1.50',
          dueOn: vencimento,
          category: 'intercompany_expense',
        },
        {
          id: par.receivableTitleId,
          direction: 'receivable',
          status: 'open',
          unitId: ssa,
          legalEntityId: ssaEnt,
          counterpartyKind: 'legal_entity',
          counterpartyLegalEntityId: mczEnt,
          amount: '1.50',
          dueOn: vencimento,
          category: 'intercompany_income',
        },
      ]);
      // O M06 mostra os títulos com o outro CNPJ como contraparte; o a pagar passa pela conferência e pela aprovação
      // de outra pessoa (decisão 12), e não se cancela pelo M06.
      const lista = (
        await admin.get('/finance/titles?origin=intercompany&limit=100', { headers: { 'X-Unit-Id': mcz } })
      ).body as { items: { id: string; counterparty: { kind: string; id: string }; approvalRequired: boolean }[] };
      expect(lista.items.map((x) => `${x.counterparty.kind}:${x.counterparty.id}`).sort()).toEqual(
        [`legal_entity:${ssaEnt}`, `legal_entity:${mczEnt}`].sort(),
      );
      const conferido = await admin.post(`/finance/titles/${par.payableTitleId}/review`, { version: 1 }, na(mcz));
      expectStatus(conferido, 200);
      expectProblem(
        await admin.post(`/finance/titles/${par.payableTitleId}/approve`, { version: 2 }, na(mcz)),
        403,
        'finance.self_approval',
      );
      expectStatus(
        await financeiro.post(`/finance/titles/${par.payableTitleId}/approve`, { version: 2 }, na(mcz)),
        200,
      );
      expectProblem(
        await financeiro.post(
          `/finance/titles/${par.receivableTitleId}/cancel`,
          { version: 1, reason: 'Teste do M06' },
          na(ssa),
        ),
        409,
        'finance.invalid_transition',
      );

      // As linhas entraram no fechamento; nada fica em aberto.
      expect((await extrato()).every((l) => l.closing?.id === fechado.id)).toBe(true);
      expect(await extrato('&open=true')).toEqual([]);
      expect(await divergencias()).toEqual([]);

      // Estorno: quem fechou não estorna; outra pessoa com `finance.approve`, sim, e as linhas voltam ao próximo.
      const estornar = (nav: TestBrowser, versao: number, chaveFixa?: string) =>
        nav.post(
          `/finance/intercompany/closings/${fechado.id}/reverse`,
          { version: versao, reason: 'Fechado com a transferência errada' },
          { headers: { 'Idempotency-Key': chaveFixa ?? randomUUID() } },
        );
      expectProblem(await estornar(admin, 1), 403, 'intercompany.self_reversal');
      const chaveDoEstorno = randomUUID();
      const estornado = IntercompanyClosingSchema.parse((await estornar(financeiro, 1, chaveDoEstorno)).body);
      expect(estornado).toMatchObject({
        status: 'reversed',
        version: 2,
        reversed: { reason: 'Fechado com a transferência errada' },
      });
      // A mesma chave devolve a mesma resposta, sem estornar de novo.
      expect(IntercompanyClosingSchema.parse((await estornar(financeiro, 1, chaveDoEstorno)).body).version).toBe(2);
      expectProblem(await estornar(financeiro, 2), 409, 'intercompany.closing_state');
      const cancelados = await inTenant(owner, net.tenantId, (tx) =>
        tx.financeTitle.findMany({ where: { intercompanyClosingId: fechado.id }, select: { status: true } }),
      );
      expect(cancelados.map((x) => x.status)).toEqual(['cancelled', 'cancelled']);
      expect(await extrato('&open=true')).toHaveLength(2);
      expect(await divergencias()).toEqual([]);

      // Refeito, o novo fechamento pega as mesmas linhas; com baixa num título, não se estorna mais.
      const refeito = IntercompanyClosingSchema.parse((await fechar(admin)).body);
      expect(refeito).toMatchObject({ number: 2, entries: 2, pairs: [expect.objectContaining({ netAmount: '1.50' })] });
      await inTenant(
        owner,
        net.tenantId,
        (
          tx,
        ) => tx.$executeRaw`UPDATE finance_titles SET settled_amount = 1, status = 'partially_settled', version = version + 1
                                WHERE id = ${refeito.pairs[0]!.receivableTitleId}::uuid`,
      );
      expectProblem(
        await financeiro.post(
          `/finance/intercompany/closings/${refeito.id}/reverse`,
          { version: 1, reason: 'Tentativa com baixa' },
          { headers: { 'Idempotency-Key': randomUUID() } },
        ),
        409,
        'intercompany.closing_settled',
      );

      // A guarda: a linha já fechada não entra em outro fechamento, nem um título do acerto nasce sem fechamento novo.
      expect(
        await dbError(
          comoApp(
            (tx) => tx.$executeRaw`INSERT INTO intercompany_closing_entries (tenant_id, closing_id, entry_id)
              SELECT tenant_id, ${fechado.id}::uuid, entry_id FROM intercompany_closing_entries
               WHERE closing_id = ${refeito.id}::uuid LIMIT 1`,
          ),
        ),
      ).toMatch(/intercompany_closing_context|duplicate key/);
      const fechamentos = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { action: { in: ['intercompany.closed', 'intercompany.closing_reversed'] } },
          select: { action: true },
          orderBy: { id: 'asc' },
        }),
      );
      expect(fechamentos.map((e) => e.action)).toEqual([
        'intercompany.closed',
        'intercompany.closing_reversed',
        'intercompany.closed',
      ]);
    });
  });
});
