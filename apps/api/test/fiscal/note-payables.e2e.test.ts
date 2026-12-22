import {
  FinanceTitlePageSchema,
  FinanceTitleSchema,
  type FiscalDistributionNoteDetail,
  FiscalDistributionNoteDetailSchema,
  FiscalDistributionNotePageSchema,
  FiscalDistributionSyncListSchema,
  type NfeDocumentDetail,
  NfeDocumentDetailSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalDistributionSyncService } from '../../src/modules/fiscal/fiscal-distribution-sync.service.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { cnpjFrom, createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { eventXml, type FakeNote, noteXml } from '../support/distribution-fixture.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { type FakeNfe, nfeKey, nfeXml } from '../support/nfe.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SENHA = 'senha do A1 de teste';
const PRESTADOR = cnpjFrom('998887770001');

/** ADR-0054 §13 (contratos 0.72.0): a nota recebida vira conta a pagar a conferir. Tudo sintético, em sl_test. */
describe('nota recebida vira conta a pagar (sl_test)', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let financeiro: TestBrowser;
  let unitId: string;
  let empresa: { id: string; cnpj: string };
  let nsu: number;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });
  beforeEach(async () => {
    const fila = sefin.distribution;
    fila.queue.length = 0;
    fila.requests.length = 0;
    fila.plan.length = 0;
    fila.environment = 'HOMOLOGACAO';
    fila.batchSize = 50;
    fila.before = null;
    nsu = 0;
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_ADN_URL_HOMOLOGATION: sefin.adnUrl,
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    const unit = await inT((tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unitId }, include: { legalEntity: true } }),
    );
    empresa = { id: unit.legalEntityId, cnpj: unit.legalEntity.cnpj };
    const roles = await systemRoleIds(owner, net.tenantId);
    financeiro = (
      await createUser(t, admin, { memberships: [{ roleId: roles.finance, unitId: null }] }, { login: true })
    ).browser!;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    expectNoInternalFields(financeiro.responses);
    await t.close();
  });

  const inT = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  const dia = (n: number) => new Date(t.clock.now().getTime() - 3 * HOUR + n * DAY).toISOString().slice(0, 10);
  const titulos = () =>
    inT((tx) => tx.financeTitle.findMany({ orderBy: [{ createdAt: 'asc' }, { installmentNumber: 'asc' }] }));
  const titulo = async (id: string) => FinanceTitleSchema.parse((await financeiro.get(`/finance/titles/${id}`)).body);
  const categoria = async () =>
    (
      (await admin.post('/finance/categories', { direction: 'expense', name: 'Serviços de terceiros' }, chave()))
        .body as {
        id: string;
      }
    ).id;
  const eventos = (action: string) =>
    inT((tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }));
  const avancar = async (ms: number) => {
    t.clock.advance(ms);
    const until = new Date(t.clock.now().getTime() + HOUR);
    await inT((tx) => tx.session.updateMany({ data: { idleExpiresAt: until, expiresAt: until } }));
  };

  // ------------------------------------------------------------------ NFS-e do Ambiente Nacional

  describe('NFS-e recebida', () => {
    const ligar = async () => {
      const agora = t.clock.now().getTime();
      const pfxBase64 = syntheticA1({
        cnpj: empresa.cnpj,
        password: SENHA,
        notBefore: new Date(agora - DAY),
        notAfter: new Date(agora + 30 * DAY),
      }).toString('base64');
      expectStatus(
        await admin.post(`/fiscal/settings/${empresa.id}/certificate`, { pfxBase64, password: SENHA }, chave()),
        201,
      );
      expectStatus(await admin.put(`/fiscal/distribution/${empresa.id}`, { enabled: true, version: 0 }), 200);
    };
    const buscar = () => t.app.get(FiscalDistributionSyncService).runOnce();
    const chega = (over: Partial<FakeNote> & { number: number }) => {
      const nota = noteXml({
        provider: { cnpj: PRESTADOR, name: 'Limpeza de Teste' },
        taker: { cnpj: empresa.cnpj },
        amount: '1000.00',
        issuedAt: `${dia(0)}T00:30:00-03:00`,
        ...over,
      });
      nsu += 1;
      sefin.distribution.queue.push({ nsu, type: 'NFSE', ...nota });
      return nota.accessKey;
    };
    const cancela = (accessKey: string, code = '101101') => {
      nsu += 1;
      sefin.distribution.queue.push({ nsu, type: 'EVENTO', accessKey, xml: eventXml(code, accessKey, PRESTADOR) });
    };
    const notas = async (filtro = '', nav = admin) =>
      FiscalDistributionNotePageSchema.parse(
        (await nav.get(`/fiscal/distribution/notes?legalEntityId=${empresa.id}${filtro}`)).body,
      ).items;
    const notaDe = async (number: string) => (await notas(`&number=${number}`))[0]!.id;
    const detalhe = async (id: string, nav = financeiro): Promise<FiscalDistributionNoteDetail> =>
      FiscalDistributionNoteDetailSchema.parse((await nav.get(`/fiscal/distribution/notes/${id}`)).body);
    const lancar = (id: string, nav = financeiro) => nav.post(`/fiscal/distribution/notes/${id}/payable`, {}, chave());

    it('a emitida a partir do dia em que a busca foi ligada vira conta a conferir; o resto, não', async () => {
      await ligar();
      const { items } = FiscalDistributionSyncListSchema.parse((await admin.get('/fiscal/distribution')).body);
      expect(items.find((s) => s.legalEntity.id === empresa.id)!.payablesFrom).toBe(dia(0));
      expect(items.find((s) => s.legalEntity.id !== empresa.id)?.payablesFrom ?? null).toBeNull();
      const daRede = await inT((tx) => tx.legalEntity.findFirst({ where: { id: { not: empresa.id } } }));

      // O ISS retido na nota já vem separado: a conta é de R$ 1.000,00, e o que se paga ao prestador é R$ 950,00 (ADR-0057 §5).
      chega({ number: 900, net: '950.00', iss: '50.00', retention: 2 });
      chega({ number: 901, issuedAt: `${dia(-1)}T23:59:00-03:00` });
      chega({ number: 902, provider: { cnpj: empresa.cnpj }, taker: { cnpj: PRESTADOR } });
      const antes = chega({ number: 903 });
      cancela(antes);
      if (daRede) chega({ number: 904, provider: { cnpj: daRede.cnpj, name: 'Outra da rede' } });
      expect(await buscar()).toMatchObject({ failed: 0, events: 1 });

      const contas = await titulos();
      expect(contas).toHaveLength(1);
      const conta = await titulo(contas[0]!.id);
      const nota = await notaDe('900');
      expect(conta).toMatchObject({
        direction: 'payable',
        origin: 'received_note',
        status: 'to_review',
        approvalRequired: true,
        legalEntityId: empresa.id,
        counterparty: { kind: 'other', name: 'Limpeza de Teste' },
        documentNumber: '900',
        description: 'Nota de serviço nº 900',
        amount: '1000.00',
        withholdings: { source: 'title', items: [{ tax: 'iss', amount: '50.00' }] },
        dueOn: null,
        issuedOn: dia(0),
        flags: [],
        created: { userId: null, name: '' },
        note: { kind: 'service', id: nota },
      });
      expect((await detalhe(nota)).payables).toEqual([
        { id: conta.id, status: 'to_review', dueOn: null, amount: '1000.00', installment: 1, installments: 1 },
      ]);
      const [lancada] = await eventos('finance.title_created');
      expect(lancada).toMatchObject({ actorUserId: null, entityId: conta.id });
      expect(lancada!.changes).toMatchObject({
        origin: 'received_note',
        distributionDocumentId: nota,
        amount: '1000.00',
      });

      // Na conferência, o valor não fica menor que a retenção; tirar a retenção libera.
      const mudar = (corpo: object) => financeiro.patch(`/finance/titles/${conta.id}`, { version: 1, ...corpo });
      expectProblem(await mudar({ amount: '40.00' }), 400, 'validation_failed');
      expect(FinanceTitleSchema.parse((await mudar({ amount: '40.00', withholdings: [] })).body)).toMatchObject({
        amount: '40.00',
        withholdingAmount: '0.00',
        withholdings: null,
      });

      // A fila que volta a trazer a mesma nota não lança de novo.
      await avancar(HOUR);
      chega({ number: 900, net: '950.00' });
      await buscar();
      expect(await titulos()).toHaveLength(1);
      // Sem conta: a antiga (a cancelada e a emitida ficam de fora do filtro).
      expect((await notas('&withoutPayable=true')).map((n) => n.number).sort()).toEqual(
        daRede ? ['901', '904'] : ['901'],
      );
    });

    it('ADR-0064: a nota de serviço dividida nos dois boletos; a busca não lança de novo, e o cancelamento alcança as duas', async () => {
      await ligar();
      const nota = chega({ number: 950 });
      await buscar();
      const [conta] = await titulos();
      const detalheDaConta = await titulo(conta!.id);
      const total = Number(detalheDaConta.amount);
      const partes = [(total - 100).toFixed(2), '100.00'];
      const ligada = await financeiro.post(
        '/finance/titles/link-document',
        {
          titles: [
            {
              titleId: conta!.id,
              version: detalheDaConta.version,
              parcels: partes.map((amount, i) => ({ dueOn: dia(30 * (i + 1)), amount })),
            },
          ],
        },
        chave(),
      );
      expectStatus(ligada, 200);
      const contas = await titulos();
      expect(contas.map((c) => c.distributionDocumentId)).toEqual([
        conta!.distributionDocumentId,
        conta!.distributionDocumentId,
      ]);
      expect((await detalhe(conta!.distributionDocumentId!)).payables!.map((p) => p.amount).sort()).toEqual(
        [...partes].sort(),
      );

      await avancar(HOUR);
      chega({ number: 950 });
      await buscar();
      expect(await titulos()).toHaveLength(2);
      await avancar(HOUR);
      cancela(nota);
      await buscar();
      expect((await titulos()).map((c) => c.status)).toEqual(['cancelled', 'cancelled']);
    });

    it('a antiga entra pelo botão, uma vez; conferida e aprovada como as outras; cancelada, entra de novo', async () => {
      const supplier = await admin.post(
        '/suppliers',
        { cnpj: PRESTADOR, corporateName: 'Limpeza de Teste Ltda' },
        chave(),
      );
      expectStatus(supplier, 201);
      await ligar();
      chega({ number: 70, issuedAt: `${dia(-20)}T10:00:00-03:00` });
      chega({ number: 71, provider: { cnpj: empresa.cnpj }, taker: { cnpj: PRESTADOR } });
      await buscar();
      expect(await titulos()).toEqual([]);
      const nota = await notaDe('70');
      expect((await detalhe(nota)).payables).toEqual([]);

      // Quem só vê o fiscal não lança; a emitida não é conta a pagar.
      const gerente = await systemRoleIds(owner, net.tenantId).then((roles) =>
        createUser(t, admin, { memberships: [{ roleId: roles.auditor, unitId: null }] }, { login: true }),
      );
      expectProblem(await lancar(nota, gerente.browser!), 403, 'access.forbidden');
      expectProblem(await lancar(await notaDe('71')), 422, 'fiscal.note_not_payable');
      expectProblem(await lancar('019b0000-0000-7000-8000-000000000000'), 404, 'resource.not_found');

      const chaves = chave();
      const primeira = await financeiro.post(`/fiscal/distribution/notes/${nota}/payable`, {}, chaves);
      expectStatus(primeira, 201);
      const repetida = await financeiro.post(`/fiscal/distribution/notes/${nota}/payable`, {}, chaves);
      expectStatus(repetida, 201);
      expect(repetida.body).toEqual(primeira.body);
      expectProblem(await lancar(nota), 409, 'fiscal.note_payable_exists');
      const [conta] = FiscalDistributionNoteDetailSchema.parse(primeira.body).payables!;
      expect(await titulo(conta!.id)).toMatchObject({
        counterparty: { kind: 'supplier', name: 'Limpeza de Teste Ltda' },
        created: { name: expect.any(String) as string },
      });

      // Categoria e vencimento são do Financeiro; quem conferiu não aprova.
      const categoryId = await categoria();
      const alterada = await financeiro.patch(`/finance/titles/${conta!.id}`, {
        version: 1,
        categoryId,
        dueOn: dia(5),
      });
      expectStatus(alterada, 200);
      const conferida = await financeiro.post(`/finance/titles/${conta!.id}/review`, { version: 2 }, chave());
      expect(FinanceTitleSchema.parse(conferida.body)).toMatchObject({ status: 'open', approvalRequired: true });
      expectProblem(
        await financeiro.post(`/finance/titles/${conta!.id}/approve`, { version: 3 }, chave()),
        403,
        'finance.self_approval',
      );
      // Lançada por engano: cancelada, a nota volta a poder ser lançada, e a nova não se confunde com a cancelada.
      expectStatus(
        await admin.post(`/finance/titles/${conta!.id}/cancel`, { version: 3, reason: 'Lançada por engano' }, chave()),
        200,
      );
      expect((await detalhe(nota)).payables).toEqual([]);
      const nova = FiscalDistributionNoteDetailSchema.parse((await lancar(nota)).body);
      expect(nova.payables).toHaveLength(1);
      expect((await titulo(nova.payables![0]!.id)).flags).toEqual([]);
      const lista = await financeiro.get('/finance/titles?origin=received_note&openOnly=true');
      expect(FinanceTitlePageSchema.parse(lista.body).items.map((i) => i.id)).toEqual([nova.payables![0]!.id]);
    });

    it('nota cancelada depois: a conta por pagar se cancela sozinha; a paga em parte ganha o aviso', async () => {
      await ligar();
      const a = chega({ number: 80 });
      const b = chega({ number: 81, amount: '300.00' });
      await buscar();
      const [contaA, contaB] = await titulos();
      // Baixa de uma parte, como o gatilho das linhas deixa o título.
      await inT(async (tx) => {
        await tx.$executeRaw`UPDATE finance_titles SET status = 'open', version = version + 1 WHERE id = ${contaB!.id}::uuid`;
        await tx.$executeRaw`UPDATE finance_titles SET status = 'partially_settled', settled_amount = 100, version = version + 1
                              WHERE id = ${contaB!.id}::uuid`;
      });
      await avancar(HOUR);
      cancela(a);
      cancela(b, '105102');
      await buscar();
      expect(await titulo(contaA!.id)).toMatchObject({
        status: 'cancelled',
        cancelled: { userId: null, name: '', reason: 'Nota cancelada no Ambiente Nacional' },
      });
      expect(await titulo(contaB!.id)).toMatchObject({ status: 'partially_settled', flags: ['note_cancelled'] });
      expect(await eventos('finance.title_cancelled')).toMatchObject([{ actorUserId: null, entityId: contaA!.id }]);
      expectProblem(await lancar(await notaDe('80')), 422, 'fiscal.note_not_payable');
      const alertas = await financeiro.get('/finance/alerts');
      expectStatus(alertas, 200);
      expect(JSON.stringify(alertas.body)).toContain('Nota cancelada ou substituída com a conta já paga');
      // O mesmo evento de novo não muda mais nada.
      await avancar(HOUR);
      cancela(b, '105102');
      await buscar();
      expect((await titulo(contaB!.id)).flags).toEqual(['note_cancelled']);
    });

    it('avisa quando a despesa parece já lançada à mão', async () => {
      const categoryId = await categoria();
      const manual = (name: string, amount: string, dueOn: string) =>
        financeiro.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId,
            categoryId,
            description: 'Contabilidade do mês',
            counterparty: { kind: 'other', name },
            amount,
            dueOn,
          },
          chave(),
        );
      expectStatus(await manual('Contabilidade', '700.00', dia(10)), 201);
      expectStatus(await manual('Aluguel', '800.00', dia(90)), 201);
      await ligar();
      chega({ number: 60, amount: '700.00' });
      chega({ number: 61, amount: '800.00' });
      await buscar();
      const marcas = (await titulos()).filter((x) => x.origin === 'received_note');
      expect(marcas.map((x) => [x.documentNumber, x.flags])).toEqual([
        ['60', ['possible_duplicate']],
        ['61', []],
      ]);
    });

    it('banco: a conta só nasce da nota recebida e válida do mesmo CNPJ, uma por nota, e a nota não muda', async () => {
      await ligar();
      chega({ number: 50 });
      chega({ number: 51, provider: { cnpj: empresa.cnpj }, taker: { cnpj: PRESTADOR } });
      await buscar();
      const [conta] = await titulos();
      const emitida = await notaDe('51');
      const copia = (over: string) =>
        inT((tx) =>
          tx.$executeRawUnsafe(
            `INSERT INTO finance_titles (tenant_id, direction, unit_id, legal_entity_id, origin, counterparty_kind,
             counterparty_name, description, issued_on, amount, status, distribution_document_id)
           SELECT tenant_id, direction, unit_id, legal_entity_id, origin, counterparty_kind, counterparty_name, description,
             issued_on, amount, 'to_review', ${over} FROM finance_titles WHERE id = '${conta!.id}'`,
          ),
        );
      await expect(copia('distribution_document_id')).rejects.toThrow(/finance_titles_distribution_note_once/);
      await expect(copia(`'${emitida}'::uuid`)).rejects.toThrow(/finance_received_note/);
      await expect(copia('NULL')).rejects.toThrow(/finance_titles_received_note_check/);
      await expect(
        inT((tx) =>
          tx.$executeRawUnsafe(
            `UPDATE finance_titles SET distribution_document_id = '${emitida}', version = version + 1 WHERE id = '${conta!.id}'`,
          ),
        ),
      ).rejects.toThrow(/commerce_identity_immutable/);
    });
  });

  // ------------------------------------------------------------------ NF-e de compra

  describe('NF-e de compra sem recebimento no estoque', () => {
    let sup: Suprimentos;
    beforeEach(async () => {
      sup = await semearSuprimentos(admin, 'A', unitId, t.clock.now());
    });
    const guardar = async (over: Partial<FakeNfe> & { number: number }): Promise<string> => {
      const xml = nfeXml({ issuer: sup.fornecedorCnpj, recipient: empresa.cnpj, issuedOn: dia(-2), ...over });
      const res = await admin.post(`/fiscal/nfe-documents?unitId=${unitId}`, Buffer.from(xml, 'utf8'), {
        headers: { 'Content-Type': 'application/xml' },
      });
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const nota = async (id: string, nav = financeiro): Promise<NfeDocumentDetail> =>
      NfeDocumentDetailSchema.parse((await nav.get(`/fiscal/nfe-documents/${id}`)).body);
    const lancar = (id: string, nav = financeiro) => nav.post(`/fiscal/nfe-documents/${id}/payable`, {}, chave());
    const receber = (number: number, over: object = {}) =>
      admin.post(
        '/stock/receipts',
        {
          unitId,
          supplierId: sup.fornecedorId,
          invoice: {
            accessKey: nfeKey(sup.fornecedorCnpj, number),
            number,
            series: 1,
            issuedOn: dia(-2),
            issuerCnpj: sup.fornecedorCnpj,
            recipientCnpj: empresa.cnpj,
            total: '100.00',
          },
          arrivalTemperatureC: 5,
          withoutOrderReason: 'Urgência sintética',
          items: [
            {
              productId: sup.apresentacaoId,
              commercialUnit: 'dose',
              quantity: 10,
              costs: { product: '100.00' },
              lots: [{ lotNumber: `N${String(number)}`, expiresOn: dia(400), doses: 10 }],
            },
          ],
          ...over,
        },
        chave(),
      );

    it('uma conta por duplicata, com o vencimento; sem duplicata, uma pelo total', async () => {
      const id = await guardar({
        number: 301,
        total: '100.00',
        installments: [
          { number: '001', dueOn: dia(28), amount: '60.00' },
          { number: '002', dueOn: dia(58), amount: '40.00' },
        ],
      });
      expect((await nota(id)).payables).toEqual([]);
      // A gerente vê as contas (tem a leitura do Financeiro na unidade) e não lança.
      const gerente = await systemRoleIds(owner, net.tenantId).then((roles) =>
        createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId }] }, { login: true }),
      );
      expectProblem(await lancar(id, gerente.browser!), 403, 'access.forbidden');
      const res = await lancar(id);
      expectStatus(res, 201);
      const { payables } = NfeDocumentDetailSchema.parse(res.body);
      expect(payables).toMatchObject([
        { dueOn: dia(28), amount: '60.00', installment: 1, installments: 2, status: 'to_review' },
        { dueOn: dia(58), amount: '40.00', installment: 2, installments: 2, status: 'to_review' },
      ]);
      expect((await nota(id, gerente.browser!)).payables).toEqual(payables);
      const primeira = await titulo(payables![0]!.id);
      expect(primeira).toMatchObject({
        unitId,
        origin: 'received_note',
        counterparty: { kind: 'supplier', id: sup.fornecedorId },
        documentNumber: '301/001',
        description: 'Nota fiscal nº 301 (série 1) · duplicata 1/2',
        flags: [],
        note: { kind: 'goods', id },
      });
      expect(primeira.groupId).not.toBeNull();
      expectProblem(await lancar(id), 409, 'fiscal.note_payable_exists');

      const semDuplicata = await guardar({ number: 302, total: '75.50' });
      const unica = NfeDocumentDetailSchema.parse((await lancar(semDuplicata)).body).payables;
      expect(unica).toMatchObject([{ dueOn: null, amount: '75.50', installments: 1 }]);

      // A soma das duplicatas não fecha com a nota: lança e avisa.
      const diferente = await guardar({
        number: 303,
        total: '90.00',
        installments: [{ number: '001', dueOn: dia(28), amount: '50.00' }],
      });
      const aviso = NfeDocumentDetailSchema.parse((await lancar(diferente)).body).payables!;
      expect((await titulo(aviso[0]!.id)).flags).toEqual(['duplicates_mismatch']);
    });

    it('a nota que já virou conta não vira outra no recebimento, e a recebida não vira outra pelo botão', async () => {
      const id = await guardar({ number: 310, total: '100.00' });
      expectStatus(await lancar(id), 201);
      expectStatus(await receber(310), 201);
      expect((await titulos()).filter((c) => c.documentNumber === '310').map((c) => c.origin)).toEqual([
        'received_note',
      ]);
      expect((await nota(id)).payables).toHaveLength(1);
      expect((await nota(id)).link).toMatchObject({ type: 'receipt' });

      // Na ordem contrária, as contas são as do recebimento, e aparecem na nota.
      expectStatus(await receber(311), 201);
      const outra = await guardar({ number: 311, total: '100.00' });
      expect((await nota(outra)).payables).toMatchObject([{ amount: '100.00', status: 'to_review' }]);
      expectProblem(await lancar(outra), 409, 'fiscal.note_payable_exists');
      // Cancelada no Financeiro, a conta da nota recebida no estoque não renasce pelo botão.
      const doRecebimento = (await titulos()).find((c) => c.documentNumber === '311')!;
      await inT(
        (tx) => tx.$executeRaw`
          UPDATE finance_titles SET status = 'cancelled', cancelled_at = now(), cancelled_by = ${net.manager.id}::uuid,
                 cancel_reason = 'Teste', version = version + 1 WHERE id = ${doRecebimento.id}::uuid`,
      );
      expectProblem(await lancar(outra), 422, 'fiscal.note_not_payable');
    });
  });
});
