import {
  CompanyContractSchema,
  FinanceTitleSchema,
  type FiscalWithholdingReport,
  FiscalWithholdingReportSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createUser, expectNoInternalFields, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { readZip, unzipTest } from '../support/zip.js';

const SEM = { irrf: '0', csll: '0', pis: '0', cofins: '0', iss: '0' };

/** ADR-0057 §4 a §6 (contratos 0.76.0): retenções na fonte no contrato, na conta a pagar, na baixa e no relatório. */
describe('Retenções na fonte (ADR-0057, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let financeiro: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const hoje = () => todayIn('America/Maceio', t.clock.now());
  const mes = () => hoje().slice(0, 7);
  const titulo = async (id: string) => {
    const res = await admin.get(`/finance/titles/${id}`);
    expectStatus(res, 200);
    return FinanceTitleSchema.parse(res.body);
  };
  const contrato = async (id = com.contratoId) =>
    CompanyContractSchema.parse((await admin.get(`/company-contracts/${id}`)).body);
  const reter = (corpo: object, quem = admin) =>
    quem.put(`/company-contracts/${com.contratoId}/withholding`, {
      sphere: 'private',
      onSite: false,
      rates: SEM,
      ...corpo,
    });
  const aPagar = (valor: string, withholdings: object[], resto: object = {}) =>
    admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: unidade,
        counterparty: { kind: 'other', name: 'Limpeza Fictícia' },
        categoryId: com.categoriaId,
        description: 'Limpeza da clínica',
        documentNumber: 'NF 77',
        dueOn: hoje(),
        amount: valor,
        withholdings,
        ...resto,
      },
      chave(),
    );
  const aprovar = async (id: string) =>
    expectStatus(
      await financeiro.post(`/finance/titles/${id}/approve`, { version: (await titulo(id)).version }, chave()),
      200,
    );
  const baixar = (titleId: string, linha: object) =>
    admin.post(
      '/finance/settlement-batches',
      { accountId: com.contaBancoId, settledOn: hoje(), lines: [{ titleId, ...linha }] },
      chave(),
    );
  const relatorio = async (quem = admin, resto = ''): Promise<FiscalWithholdingReport> => {
    const res = await quem.get(`/fiscal/withholdings?month=${mes()}${resto}`);
    expectStatus(res, 200);
    return FiscalWithholdingReportSchema.parse(res.body);
  };
  const erros = (res: { body: unknown }) =>
    (res.body as { errors: { path: string; message: string }[] }).errors.map((e) => e.path);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    const papeis = await systemRoleIds(owner, net.tenantId);
    financeiro = (
      await createUser(t, admin, { memberships: [{ roleId: papeis.finance, unitId: null }] }, { login: true })
    ).browser!;
    unidade = net.manager.unitIds[0]!;
    const unit = await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, unit.legalEntityId, sup.vacinaId, familia);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    expectNoInternalFields(financeiro.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('o contrato nasce sem retenção; ligar pede o motivo, fica no histórico e vira sugestão na fatura', async () => {
    expect((await contrato()).withholding).toBeNull();
    const semMotivo = await reter({ rates: { ...SEM, iss: '5.00' } });
    expectProblem(semMotivo, 400, 'validation_failed');
    expect(erros(semMotivo)).toEqual(['reason']);
    expectProblem(await reter({ rates: { ...SEM, iss: '5.00' }, reason: 'Pedido' }, gerente), 403, 'access.forbidden');

    const regra = { rates: { ...SEM, irrf: '1.50', csll: '1.00', iss: '5.00' }, reason: 'Cláusula 8 do contrato' };
    const ligada = await reter(regra);
    expectStatus(ligada, 200);
    expect(CompanyContractSchema.parse(ligada.body).withholding).toMatchObject({
      sphere: 'private',
      onSite: false,
      rates: { irrf: '1.50', csll: '1.00', pis: '0.00', cofins: '0.00', iss: '5.00' },
      reason: 'Cláusula 8 do contrato',
      recorded: { userId: net.admin.id },
    });
    expect((await reter(regra)).status).toBe(400);
    const eventos = await db((tx) =>
      tx.auditEvent.findMany({ where: { action: 'company_contract.withholding_updated' } }),
    );
    expect(eventos.map((e) => e.changes)).toMatchObject([
      { after: { sphere: 'private', onSite: false, rates: { irrf: '1.50', iss: '5.00' } } },
    ]);

    // A fatura da empresa: 10 doses por R$ 120,00.
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        customerKind: 'company',
        contractId: com.contratoId,
        items: [{ itemKind: 'vaccine', itemId: sup.vacinaId, quantity: 10, intent: 'scheduled' }],
      },
      na(),
    );
    expectStatus(rascunho, 201);
    const { id, version } = SaleSchema.parse(rascunho.body);
    expectStatus(await admin.post(`/sales/${id}/confirm`, { version }, na()), 200);
    const { id: fatura } = await db((tx) => tx.financeTitle.findFirstOrThrow({ where: { saleId: id } }));
    expect((await titulo(fatura)).withholdings).toEqual({
      source: 'contract',
      items: [
        { tax: 'irrf', amount: '18.00' },
        { tax: 'csll', amount: '12.00' },
        { tax: 'iss', amount: '60.00' },
      ],
    });

    // O cliente reteve diferente da sugestão: vale o que ele fez, por tributo, e a soma precisa bater.
    const semSeparar = await baixar(fatura, { principal: '600.00', withheld: '30.00' });
    expectProblem(semSeparar, 400, 'validation_failed');
    const retida = (iss: string, irrf: string, withheld: string) =>
      baixar(fatura, {
        principal: '600.00',
        withheld,
        withholdings: [
          { tax: 'iss', amount: iss },
          { tax: 'irrf', amount: irrf },
        ],
      });
    // Acima de 5% do recebido, outra pessoa autoriza antes (decisão 29), como em qualquer desconto.
    expectProblem(await retida('30.00', '9.00', '39.00'), 422, 'finance.charges_not_authorized');
    expectStatus(await retida('24.00', '6.00', '30.00'), 201);
    // O resto da fatura segue com a sugestão sobre o saldo.
    expect((await titulo(fatura)).withholdings?.items).toContainEqual({ tax: 'iss', amount: '30.00' });

    const r = await relatorio();
    expect(r.made).toMatchObject({ total: '0.00', count: 0, due: [] });
    expect(r.suffered).toMatchObject({
      total: '30.00',
      totals: [
        { tax: 'irrf', amount: '6.00' },
        { tax: 'iss', amount: '24.00' },
      ],
      unspecified: '0.00',
      count: 1,
      rows: [
        { titleId: fatura, gross: '600.00', withheld: '30.00', party: { cnpj: com.empresaCnpj }, settledOn: hoje() },
      ],
    });
  });

  it('a conta a pagar guarda o que será retido; aprova-se o líquido, e não se retém além do previsto', async () => {
    const IRRF = { tax: 'irrf', amount: '15.00' };
    const INSS = { tax: 'inss', amount: '110.00' };
    expect(erros(await aPagar('1000.00', [IRRF, IRRF]))).toEqual(['withholdings']);
    expect(erros(await aPagar('100.00', [INSS]))).toEqual(['withholdings']);
    expect(erros(await aPagar('1000.00', [IRRF], { installments: 2 }))).toEqual(['withholdings']);
    const criada = await aPagar('1000.00', [IRRF]);
    expectStatus(criada, 201);
    const { id } = (criada.body as { items: { id: string }[] }).items[0]!;
    expect(await titulo(id)).toMatchObject({
      amount: '1000.00',
      withholdingAmount: '15.00',
      withholdings: { source: 'title', items: [IRRF] },
    });

    const mudar = async (corpo: object) =>
      admin.patch(`/finance/titles/${id}`, { version: (await titulo(id)).version, ...corpo });
    expectStatus(await mudar({ withholdings: [IRRF, INSS] }), 200);
    const mudanca = await db((tx) => tx.auditEvent.findFirstOrThrow({ where: { action: 'finance.title_updated' } }));
    expect(mudanca.changes).toMatchObject({
      before: { withholdings: { irrf: '15.00' } },
      after: { withholdings: { irrf: '15.00', inss: '110.00' } },
    });
    await aprovar(id);
    expectProblem(await mudar({ withholdings: [] }), 409, 'finance.invalid_transition');

    const alem = await baixar(id, {
      principal: '1000.00',
      withheld: '16.00',
      withholdings: [{ tax: 'irrf', amount: '16.00' }],
    });
    expectProblem(alem, 409, 'finance.withholding_exceeds');
    expectProblem(
      await baixar(id, { principal: '1000.00', withheld: '5.00', withholdings: [{ tax: 'iss', amount: '5.00' }] }),
      409,
      'finance.withholding_exceeds',
    );
    const saldoDe = async () =>
      Number(
        (await db((tx) => tx.financeBalance.findFirstOrThrow({ where: { accountId: com.contaBancoId } }))).balance,
      );
    const antes = await saldoDe();
    expectStatus(
      await baixar(id, {
        principal: '400.00',
        withheld: '115.00',
        withholdings: [INSS, { tax: 'irrf', amount: '5.00' }],
      }),
      201,
    );
    expect(antes - (await saldoDe())).toBe(285);
    expect((await titulo(id)).withholdings).toEqual({ source: 'title', items: [{ tax: 'irrf', amount: '10.00' }] });
    expectProblem(
      await baixar(id, { principal: '600.00', withheld: '110.00', withholdings: [INSS] }),
      409,
      'finance.withholding_exceeds',
    );
    const ultima = await baixar(id, {
      principal: '600.00',
      withheld: '10.00',
      withholdings: [{ tax: 'irrf', amount: '10.00' }],
    });
    expectStatus(ultima, 201);
    expect(await titulo(id)).toMatchObject({ status: 'settled', withholdings: null });

    const r = await relatorio();
    expect(r.made.total).toBe('125.00');
    expect(r.made.count).toBe(2);
    const [ano = 0, mesDoAno = 0] = mes().split('-').map(Number);
    const vinte = new Date(Date.UTC(ano, mesDoAno, 20)).toISOString().slice(0, 10);
    expect(r.made.due.map((d) => [d.taxes, d.amount])).toEqual([
      [['irrf'], '15.00'],
      [['inss'], '110.00'],
    ]);
    for (const grupo of r.made.due) expect(grupo.dueOn! <= vinte).toBe(true);

    // A baixa estornada sai do relatório, e o previsto volta.
    expectStatus(
      await financeiro.post(
        `/finance/settlements/${(ultima.body as { lines: { id: string }[] }).lines[0]!.id}/reversal`,
        { reason: 'Paguei a conta errada' },
        chave(),
      ),
      200,
    );
    expect((await relatorio()).made.total).toBe('115.00');
    expect((await titulo(id)).withholdings?.items).toEqual([{ tax: 'irrf', amount: '10.00' }]);
  });

  it('o relatório segue as unidades da pessoa, e a exportação é de rede, auditada, em CSV e em Excel', async () => {
    const criada = await aPagar('1000.00', [{ tax: 'iss', amount: '50.00' }], {
      counterparty: { kind: 'other', name: '=Fornecedor "Fictício"' },
    });
    expectStatus(criada, 201);
    const { id } = (criada.body as { items: { id: string }[] }).items[0]!;
    await aprovar(id);
    expectStatus(
      await baixar(id, { principal: '1000.00', withheld: '50.00', withholdings: [{ tax: 'iss', amount: '50.00' }] }),
      201,
    );
    expect((await relatorio()).made.due).toEqual([{ taxes: ['iss'], amount: '50.00', dueOn: null }]);
    expect((await relatorio(gerente)).made.count).toBe(1);
    expect((await relatorio(gerente, `&unitId=${net.manager.unitIds[1]!}`)).made.count).toBe(0);
    expectProblem(
      await gerente.get(`/fiscal/withholdings?month=${mes()}&unitId=${net.tenantId}`),
      400,
      'validation_failed',
    );

    const url = (format: string) => `/fiscal/withholdings/export?month=${mes()}&side=made&format=${format}`;
    expectProblem(await gerente.get(url('csv'), { csrf: true }), 403, 'access.forbidden');
    const csv = await admin.get(url('csv'), { csrf: true });
    expectStatus(csv, 200);
    expect(csv.headers['content-disposition']).toContain(`retencoes-de-fornecedores_${mes()}.csv`);
    const [cabecalho, linha, ...resto] = csv.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split(/\r?\n/);
    expect(cabecalho).toContain('IRRF (R-4020)');
    expect(cabecalho).toContain('INSS (R-2010)');
    expect(linha).toContain('1000,00');
    expect(linha).toContain('50,00');
    // Texto que começa com "=" não vira fórmula na planilha.
    expect(linha).not.toMatch(/(^|;)"?=/);
    expect(resto).toEqual([]);

    const xlsx = await admin.get(url('xlsx'), { csrf: true, binary: true });
    expectStatus(xlsx, 200);
    expect(unzipTest(xlsx.body as Buffer)).toContain('No errors detected');
    expect(readZip(xlsx.body as Buffer).length).toBeGreaterThan(3);

    const eventos = await db((tx) => tx.auditEvent.findMany({ where: { action: 'fiscal.withholdings_exported' } }));
    expect(eventos.map((e) => e.changes)).toMatchObject([
      { side: 'made', format: 'csv', rows: 1 },
      { side: 'made', format: 'xlsx', rows: 1 },
    ]);
  });

  it('o banco confere a soma e a lista dos tributos, e a retenção do contrato é só de inclusão', async () => {
    const { items } = (await aPagar('1000.00', [{ tax: 'iss', amount: '50.00' }])).body as { items: { id: string }[] };
    const mudar = (json: string) =>
      dbError(
        db(
          (tx) => tx.$executeRaw`UPDATE finance_titles SET withholdings = ${json}::jsonb, version = version + 1
                                  WHERE id = ${items[0]!.id}::uuid`,
        ),
      );
    for (const json of ['{"iss": "1000.00"}', '{"outro": "1.00"}', '{"iss": "-1.00"}', '{"iss": 1}', '[]']) {
      expect(await mudar(json), json).toContain('withholding');
    }
    expectStatus(await reter({ sphere: 'municipal' }), 200);
    expect(await dbError(db((tx) => tx.$executeRaw`UPDATE company_contract_withholdings SET iss = 1`))).not.toBe('');
  });
});
