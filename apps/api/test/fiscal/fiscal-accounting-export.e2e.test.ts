import { createHash } from 'node:crypto';
import {
  FiscalDocumentPageSchema,
  FiscalDocumentSchema,
  FiscalExportOptionsSchema,
  fiscalMonthRange,
  formatCnpj,
  formatCpf,
} from '@sl/contracts';
import type request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  HOUR,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { readZip, unzipTest, type ZipEntryRead } from '../support/zip.js';
import { cadastrarEEntrar } from '../isolation/support.js';

const SENHA_A1 = 'senha do A1 de teste';
const DAY = 24 * HOUR;

/** O ZIP da resposta, em bytes (o supertest guarda o binário em `body`). */
const bytesOf = (res: request.Response): Buffer => {
  expect(
    Buffer.isBuffer(res.body),
    `o corpo do ZIP não veio como binário: ${String(res.status)} ${String(res.headers['content-type'])} ${typeof res.body} ${JSON.stringify(res.body).slice(0, 200)}`,
  ).toBe(true);
  return res.body as Buffer;
};

/** Leitor de CSV (RFC 4180, com `;`): aspas duplas escapam `;`, aspas e quebras de linha. */
const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ';') {
      row.push(field);
      field = '';
    } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else field += c;
  }
  expect(quoted, 'aspas sem fechar no CSV').toBe(false);
  if (field !== '' || row.length > 0) rows.push([...row, field]);
  return rows;
};

/** Um CSV do pacote: começa com o BOM, termina e quebra as linhas com CRLF, usa `;`; devolve cabeçalho e linhas. */
const csvOf = (entries: readonly ZipEntryRead[], name: string): { header: string[]; rows: string[][]; raw: string } => {
  const entry = entries.find((e) => e.name === name);
  expect(entry, `${name} no pacote`).toBeDefined();
  const raw = entry!.content.toString('utf8');
  expect(raw.startsWith('\uFEFF'), `${name} com BOM`).toBe(true);
  expect(raw.endsWith('\r\n'), `${name} termina com CRLF`).toBe(true);
  expect(raw.replaceAll('\r\n', '').includes('\n'), `${name} só com CRLF`).toBe(false);
  const [header, ...rows] = parseCsv(raw.slice(1));
  for (const row of rows) expect(row, `${name}: ${row.join(';')}`).toHaveLength(header!.length);
  return { header: header!, rows, raw };
};
/** As linhas como objetos `{ coluna: valor }`. */
const objetos = (csv: { header: string[]; rows: string[][] }) =>
  csv.rows.map((row) => Object.fromEntries(csv.header.map((h, i) => [h, row[i]!])));

/** O mês (`AAAA-MM`) e o dia de hoje em Maceió pelo relógio do BANCO, que data os lançamentos do financeiro. */
const mesDoBanco = async (owner: PrismaClient): Promise<{ mes: string; hoje: string }> => {
  const [row] = await owner.$queryRaw<{ mes: string; hoje: string }[]>`
    SELECT to_char(now() AT TIME ZONE 'America/Maceio', 'YYYY-MM') AS mes,
           (now() AT TIME ZONE 'America/Maceio')::date::text AS hoje`;
  return row!;
};
const mesSeguinte = (mes: string): string => {
  const [ano, m] = mes.split('-').map(Number) as [number, number];
  return m === 12 ? `${String(ano + 1)}-01` : `${String(ano)}-${String(m + 1).padStart(2, '0')}`;
};
/** Os dois CNPJs da rede de demonstração: o de Maceió e Recife (A) e o de Salvador e Fortaleza (B). */
const cnpjsDa = async (owner: PrismaClient, net: NetworkFixture) => {
  const unidades = await inTenant(owner, net.tenantId, (tx) =>
    tx.unit.findMany({ where: { code: { in: ['MCZ-01', 'SSA-01'] } }, select: { code: true, legalEntityId: true } }),
  );
  return {
    cnpjA: unidades.find((u) => u.code === 'MCZ-01')!.legalEntityId,
    cnpjB: unidades.find((u) => u.code === 'SSA-01')!.legalEntityId,
  };
};
const exportar = (nav: { get: TestBrowser['get'] }, legalEntityId: string, month: string) =>
  nav.get(`/fiscal/accounting-export?legalEntityId=${legalEntityId}&month=${month}`, { binary: true });

/** Uma hora depois, em passos de 10 minutos com uma leitura a cada passo (a sessão ociosa expira em 30 minutos). */
const umaHoraDepois = async (t: TestApp, nav: TestBrowser): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    t.clock.advance(HOUR / 6);
    expectStatus(await nav.get('/fiscal/accounting-export/options'), 200);
  }
};

const NOTE_HEADER = [
  'Número',
  'Chave de acesso',
  'Ambiente',
  'Situação',
  'Data de emissão',
  'Data do cancelamento',
  'Unidade',
  'Venda',
  'Código do serviço',
  'Valor do serviço',
  'Alíquota do ISS (%)',
  'ISS',
  'Alíquota da CBS (%)',
  'CBS',
  'Alíquota do IBS (%)',
  'IBS',
  'Tipo do tomador',
  'CPF ou CNPJ do tomador',
  'Nome do tomador (empresa)',
  'XML no pacote',
];

/**
 * M13 — Exportação contábil mensal por CNPJ (ADR-0027, F6). Dados e A1 sintéticos; a Sefin é a falsa local.
 */
describe('fiscal: exportação contábil do mês (pacote completo, emissor nacional)', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let cnpj: string;
  let cnpjNumero: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  let mes: string;
  let hoje: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });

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
    // As datas do financeiro vêm do relógio do banco; a nota sai com a mesma hora (dhProc da Sefin falsa).
    sefin.dhProc = t.clock.now().toISOString();
    ({ mes, hoje } = await mesDoBanco(owner));
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unidade = net.units.find((u) => u.code === 'MCZ-01')!.id;
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unidade }, include: { legalEntity: true } }),
    );
    cnpj = unit.legalEntityId;
    cnpjNumero = unit.legalEntity.cnpj;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: cnpjNumero,
      password: SENHA_A1,
      notBefore: new Date(agora - DAY),
      notAfter: new Date(agora + 365 * DAY),
    }).toString('base64');
    expectStatus(
      await admin.post(`/fiscal/settings/${cnpj}/certificate`, { pfxBase64, password: SENHA_A1 }, chave()),
      201,
    );
    expectStatus(
      await admin.put(`/fiscal/settings/${cnpj}`, {
        version: 0,
        enabled: true,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040301',
        serviceDescription: 'Aplicação de vacina',
        issRate: '2.00',
        national: {
          environment: 'homologation',
          nbsCode: '123012100',
          dpsSeries: '1',
          dpsNextNumber: 1,
          approximateTaxes: { federal: '13.45', state: '0.00', municipal: '2.00' },
          ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '030101' },
        },
      }),
      200,
    );
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });

  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const fila = () => t.app.get(FiscalQueueService).runOnce();
  /** Venda de uma dose (R$ 150,00) paga em dinheiro; devolve a venda e a nota (já processada pela fila). */
  const vendaComNota = async () => {
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 1,
            intent: 'immediate',
          },
        ],
      },
      naUnidade(),
    );
    expectStatus(rascunho, 201);
    const venda = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
    expectStatus(
      await admin.post(
        `/sales/${venda.id}/payments`,
        { method: 'cash', amount: '150.00', tendered: '150.00' },
        naUnidade(),
      ),
      201,
    );
    await fila();
    const res = await admin.get(`/fiscal/documents?unitId=${unidade}&saleId=${venda.id}`, naUnidade());
    const nota = FiscalDocumentPageSchema.parse(res.body).items[0]!;
    expect(nota.status).toBe('authorized');
    const { number } = await inTenant(owner, net.tenantId, (tx) =>
      tx.sale.findUniqueOrThrow({ where: { id: venda.id }, select: { number: true } }),
    );
    return { saleId: venda.id, saleNumber: number!, nota };
  };

  it('ZIP com os CSV do mês e os XML guardados: lido pelo unzip e pelo Python, sem nome de pessoa, auditado', async () => {
    // Três notas: a 1ª com XML e depois cancelada; a 2ª sem o XML na resposta da Sefin; a 3ª com XML.
    const v1 = await vendaComNota();
    sefin.omitXml = true;
    const v2 = await vendaComNota();
    sefin.omitXml = false;
    const v3 = await vendaComNota();
    const cancelada = await admin.post(
      `/fiscal/documents/${v1.nota.id}/cancel`,
      { reason: 'Tomador informado errado na venda' },
      naUnidade(),
    );
    expectStatus(cancelada, 200);
    expect(FiscalDocumentSchema.parse(cancelada.body).status).toBe('cancelled');

    // Financeiro do mês: receita recebida de empresa, despesa já paga a fornecedor, despesa e receita do caixa.
    const categorias = await inTenant(owner, net.tenantId, (tx) =>
      tx.financeCategory.findMany({
        where: { name: { in: ['Receitas A', 'Material A'] } },
        select: { id: true, name: true },
      }),
    );
    const receitaCat = categorias.find((c) => c.name === 'Receitas A')!.id;
    expectStatus(
      await admin.post(
        '/finance/titles/received',
        {
          unitId: unidade,
          counterparty: { kind: 'company', companyId: com.empresaId },
          categoryId: receitaCat,
          documentNumber: 'REC-77',
          description: 'Aluguel da sala de vacinas',
          amount: '40.00',
          accountId: com.contaBancoId,
          settledOn: hoje,
        },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        '/finance/titles/paid',
        {
          unitId: unidade,
          counterparty: { kind: 'supplier', supplierId: sup.fornecedorId },
          categoryId: com.categoriaId,
          documentNumber: 'NF 123',
          description: '=Material de escritório; papel "A4"',
          amount: '80.00',
          accountId: com.contaBancoId,
          settledOn: hoje,
        },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        `/cash/sessions/${com.sessaoId}/expenses`,
        { amount: '30.00', categoryId: com.categoriaId, description: 'Água mineral', documentNumber: 'CF-9' },
        naUnidade(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        `/cash/sessions/${com.sessaoId}/incomes`,
        { amount: '20.00', categoryId: receitaCat, description: 'Reembolso de cópia', documentNumber: 'RE-1' },
        naUnidade(),
      ),
      201,
    );

    // O mês seguinte ainda não começou em Maceió.
    expectProblem(await exportar(admin, cnpj, mesSeguinte(mes)), 400, 'validation_failed');
    const res = await exportar(admin, cnpj, mes);
    expectStatus(res, 200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="exportacao-contabil_${cnpjNumero}_${mes}.zip"`,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    const zip = bytesOf(res);
    expect(unzipTest(zip)).toContain('No errors detected');
    const entries = readZip(zip);

    // Os arquivos do pacote: os 2 XML guardados (a 1ª, cancelada; a 3ª), o LEIA-ME e os 5 CSV.
    const chaveDe = (n: { accessKey: string | null }) => n.accessKey!;
    const nota1 = FiscalDocumentSchema.parse((await admin.get(`/fiscal/documents/${v1.nota.id}`, naUnidade())).body);
    expect(entries.map((e) => e.name).sort()).toEqual(
      [
        'LEIA-ME.txt',
        'contas-a-pagar.csv',
        'livro-razao.csv',
        'notas-fiscais.csv',
        'recebimentos.csv',
        'saldos-das-contas.csv',
        `xml/canceladas/NFSe-${nota1.number}_${chaveDe(nota1)}.xml`,
        `xml/autorizadas/NFSe-${v3.nota.number}_${chaveDe(v3.nota)}.xml`,
      ].sort(),
    );
    // O XML do pacote é o que a Sefin autorizou, decifrado do banco.
    const emitida3 = [...sefin.issued.values()].find((n) => n.accessKey === v3.nota.accessKey)!;
    expect(entries.find((e) => e.name.startsWith('xml/autorizadas/'))!.content.toString('utf8')).toBe(emitida3.xml);

    // notas-fiscais.csv
    const notas = csvOf(entries, 'notas-fiscais.csv');
    expect(notas.header).toEqual(NOTE_HEADER);
    const porNumero = new Map(objetos(notas).map((n) => [n['Número'], n]));
    expect(porNumero.size).toBe(3);
    expect(porNumero.get(nota1.number!)).toEqual({
      Número: nota1.number,
      'Chave de acesso': nota1.accessKey,
      Ambiente: 'Produção Restrita (sem valor fiscal)',
      Situação: 'Cancelada',
      'Data de emissão': hoje,
      'Data do cancelamento': hoje,
      Unidade: 'MCZ-01',
      Venda: String(v1.saleNumber),
      'Código do serviço': '040301',
      'Valor do serviço': '150,00',
      'Alíquota do ISS (%)': '2,00',
      ISS: '3,00',
      'Alíquota da CBS (%)': '0,90',
      CBS: '1,35',
      'Alíquota do IBS (%)': '0,10',
      IBS: '0,15',
      'Tipo do tomador': 'Pessoa física',
      'CPF ou CNPJ do tomador': formatCpf(familia.maeCpf),
      'Nome do tomador (empresa)': '',
      'XML no pacote': 'Sim',
    });
    expect(porNumero.get(v2.nota.number!)).toMatchObject({ Situação: 'Autorizada', 'XML no pacote': 'Não' });
    expect(porNumero.get(v3.nota.number!)).toMatchObject({ Situação: 'Autorizada', 'XML no pacote': 'Sim' });

    // recebimentos.csv: os 4 pagamentos de venda do mês, a receita recebida da empresa e a receita extra do caixa.
    const recebimentos = objetos(csvOf(entries, 'recebimentos.csv'));
    const pagamentos = recebimentos.filter((r) => r['Tipo'] === 'Pagamento de venda');
    expect(pagamentos.map((p) => [p['Venda'], p['Valor'], p['Forma'], p['Situação']]).sort()).toEqual(
      [
        ['1', '300,00', 'Dinheiro', 'Válido'],
        [String(v1.saleNumber), '150,00', 'Dinheiro', 'Válido'],
        [String(v2.saleNumber), '150,00', 'Dinheiro', 'Válido'],
        [String(v3.saleNumber), '150,00', 'Dinheiro', 'Válido'],
      ].sort(),
    );
    // A nota da venda só quando autorizada (a da 1ª venda foi cancelada).
    expect(pagamentos.find((p) => p['Venda'] === String(v1.saleNumber))!['Nota fiscal']).toBe('');
    expect(pagamentos.find((p) => p['Venda'] === String(v3.saleNumber))!['Nota fiscal']).toBe(v3.nota.number);
    expect(recebimentos.find((r) => r['Tipo'] === 'Baixa de título a receber')).toMatchObject({
      Data: hoje,
      'Origem do título': 'Lançamento manual',
      Contraparte: com.empresaNome,
      'CPF ou CNPJ da contraparte': formatCnpj(com.empresaCnpj),
      Documento: 'REC-77',
      Valor: '40,00',
      Situação: 'Válida',
    });
    expect(recebimentos.find((r) => r['Tipo'] === 'Receita extra do caixa')).toMatchObject({
      Categoria: 'Receitas A',
      Descrição: 'Reembolso de cópia',
      Valor: '20,00',
      Situação: 'Válida',
    });
    // A baixa de janeiro (semente) fica fora do mês.
    const { from, to } = fiscalMonthRange(mes);
    expect(recebimentos.every((r) => r['Data']! >= from && r['Data']! <= to)).toBe(true);

    // contas-a-pagar.csv: a conta de energia da semente, a despesa já paga (lançamento e pagamento) e a do caixa.
    const pagar = csvOf(entries, 'contas-a-pagar.csv');
    const contas = objetos(pagar);
    expect(contas.find((c) => c['Descrição'] === 'Conta de energia A')).toMatchObject({
      Tipo: 'Lançamento',
      Contraparte: 'Concessionária A',
      Vencimento: '2026-12-31',
      Parcela: '1/1',
      Valor: '50,00',
    });
    const fornecedor = contas.filter((c) => c['Documento'] === 'NF 123');
    expect(fornecedor.map((c) => c['Tipo']).sort()).toEqual(['Lançamento', 'Pagamento']);
    for (const linha of fornecedor) {
      expect(linha).toMatchObject({
        Contraparte: sup.fornecedorNome,
        'CPF ou CNPJ da contraparte': formatCnpj(sup.fornecedorCnpj),
        Valor: '80,00',
        Categoria: 'Material A',
      });
    }
    // A proteção contra fórmula e as aspas do M12 no texto livre.
    expect(pagar.raw).toContain(`"'=Material de escritório; papel ""A4"""`);
    expect(contas.find((c) => c['Tipo'] === 'Despesa do caixa')).toMatchObject({
      Descrição: 'Água mineral',
      Documento: 'CF-9',
      Valor: '30,00',
      Situação: 'Válida',
    });

    // livro-razao.csv: os movimentos do mês das contas do CNPJ, com sinal; a baixa de janeiro fica fora.
    const razao = objetos(csvOf(entries, 'livro-razao.csv'));
    expect(razao.every((m) => m['Data']! >= from && m['Data']! <= to)).toBe(true);
    const recebidosNoCaixa = razao.filter((m) => m['Movimento'] === 'Recebimento de venda').map((m) => m['Valor']);
    expect(recebidosNoCaixa.sort()).toEqual(['150,00', '150,00', '150,00', '300,00']);
    expect(razao.find((m) => m['Movimento'] === 'Despesa do caixa')!['Valor']).toBe('-30,00');
    expect(
      razao
        .filter((m) => m['Conta'] === 'Conta A')
        .map((m) => m['Valor'])
        .sort(),
    ).toEqual(['-1,00', '-80,00', '40,00'].sort());
    expect(razao.find((m) => m['Conta'] === 'Conta A')).toMatchObject({
      'Tipo da conta': 'Conta bancária',
      Banco: '001',
      Agência: '1234',
      'Número da conta': '11111-1',
    });

    // saldos-das-contas.csv: saldo final = anterior + entradas − saídas; a baixa de janeiro está no saldo anterior.
    const saldos = objetos(csvOf(entries, 'saldos-das-contas.csv'));
    const centavos = (v: string) => Math.round(Number(v.replace(',', '.')) * 100);
    for (const s of saldos) {
      expect(centavos(s['Saldo final']!), s['Conta']).toBe(
        centavos(s['Saldo anterior']!) + centavos(s['Entradas']!) - centavos(s['Saídas']!),
      );
    }
    expect(saldos.find((s) => s['Conta'] === 'Conta A')).toMatchObject({
      'Saldo anterior': '40,00',
      Entradas: '40,00',
      Saídas: '81,00',
      'Saldo final': '-1,00',
    });

    // Nenhum nome de pessoa nos CSV nem no LEIA-ME (o tomador pessoa só pelo CPF).
    const pessoas = await inTenant(owner, net.tenantId, (tx) => tx.patient.findMany({ select: { fullName: true } }));
    const textos = entries.filter((e) => !e.name.startsWith('xml/')).map((e) => e.content.toString('utf8'));
    for (const { fullName } of pessoas) for (const texto of textos) expect(texto).not.toContain(fullName);

    // LEIA-ME
    const leiaMe = entries.find((e) => e.name === 'LEIA-ME.txt')!.content.toString('utf8');
    expect(leiaMe).toContain(`CNPJ: ${formatCnpj(cnpjNumero)}`);
    expect(leiaMe).toContain(`Competência: ${mes} (de ${from} a ${to})`);
    expect(leiaMe).toContain('Mês em andamento');
    expect(leiaMe).toContain('- notas-fiscais.csv: 3 notas (2 autorizadas, 1 cancelada)');
    expect(leiaMe).toContain('Notas autorizadas emitidas no mês (sem as canceladas): 2 notas, R$ 300,00');
    expect(leiaMe).toContain('1 nota sem XML guardado');

    // Auditoria: a exportação, com as contagens e o SHA-256 do ZIP, sem o conteúdo.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'fiscal.accounting_exported' }, orderBy: { id: 'asc' } }),
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({
      actorUserId: net.admin.id,
      entityType: 'legal_entity',
      entityId: cnpj,
      entityLabel: formatCnpj(cnpjNumero),
    });
    expect(eventos[0]!.changes).toEqual({
      month: mes,
      partialMonth: true,
      rows: {
        notes: 3,
        receipts: recebimentos.length,
        payables: contas.length,
        ledger: razao.length,
        balances: saldos.length,
      },
      xmlFiles: { authorized: 1, cancelled: 1 },
      withoutXml: 1,
      pending: 0,
      bytes: zip.length,
      sha256: createHash('sha256').update(zip).digest('hex'),
    });
    expect(JSON.stringify(eventos[0]!.changes)).not.toContain(familia.maeCpf);

    // O outro CNPJ da rede: nada do primeiro (nem nota, nem recebimento, nem conta).
    const segundo = await inTenant(owner, net.tenantId, (tx) =>
      tx.legalEntity.findFirstOrThrow({ where: { id: { not: cnpj } }, select: { id: true } }),
    );
    const outro = await exportar(admin, segundo.id, mes);
    expectStatus(outro, 200);
    const doOutro = readZip(bytesOf(outro));
    expect(csvOf(doOutro, 'notas-fiscais.csv').rows).toEqual([]);
    expect(csvOf(doOutro, 'recebimentos.csv').rows).toEqual([]);
    expect(csvOf(doOutro, 'contas-a-pagar.csv').rows).toEqual([]);
    expect(csvOf(doOutro, 'livro-razao.csv').rows).toEqual([]);
    const contasDoOutro = objetos(csvOf(doOutro, 'saldos-das-contas.csv')).map((c) => c['Conta']);
    for (const conta of ['Conta A', 'Cofre A', 'Caixa A']) expect(contasDoOutro).not.toContain(conta);
    expect(doOutro.some((e) => e.name.startsWith('xml/'))).toBe(false);
  });

  it('a nota conta no mês pelo fuso da unidade: emitida às 23h30 de 31/10 em Maceió (já novembro em UTC)', async () => {
    sefin.dhProc = '2026-11-01T02:30:00Z';
    const v = await vendaComNota();
    const outubro = await exportar(admin, cnpj, '2026-10');
    expectStatus(outubro, 200);
    const notasDeOutubro = objetos(csvOf(readZip(bytesOf(outubro)), 'notas-fiscais.csv'));
    expect(notasDeOutubro).toEqual([
      expect.objectContaining({ Número: v.nota.number, 'Data de emissão': '2026-10-31', Situação: 'Autorizada' }),
    ]);
    // O pagamento é de hoje: em outubro, nenhum recebimento; e a nota não está em novembro.
    expect(csvOf(readZip(bytesOf(outubro)), 'recebimentos.csv').rows).toEqual([]);
    const novembro = await exportar(admin, cnpj, '2026-11');
    expectStatus(novembro, 200);
    expect(csvOf(readZip(bytesOf(novembro)), 'notas-fiscais.csv').rows).toEqual([]);
  });
});

describe('fiscal: exportação contábil — permissão, CSRF, CNPJs separados e limite por hora', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let cnpjA: string;
  let cnpjB: string;
  let mes: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });
  beforeEach(async () => {
    t = await createTestApp();
    ({ mes } = await mesDoBanco(owner));
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    ({ cnpjA, cnpjB } = await cnpjsDa(owner, net));
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });

  const exportacoes = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'fiscal.accounting_exported' }, orderBy: { id: 'asc' } }),
    );

  it('cada CNPJ só com os seus lançamentos e contas; CNPJ inexistente ou de outra rede é 404', async () => {
    const unidade = (code: string) => net.units.find((u) => u.code === code)!.id;
    const categoria = (await admin.post('/finance/categories', { direction: 'expense', name: 'Limpeza' }, chave()))
      .body as { id: string };
    for (const [cnpj, conta, code, fornecedor] of [
      [cnpjA, 'Conta Alagoas', 'MCZ-01', 'Lavanderia Alagoas'],
      [cnpjB, 'Conta Bahia', 'SSA-01', 'Lavanderia Bahia'],
    ] as const) {
      expectStatus(
        await admin.post(
          '/finance/accounts',
          { kind: 'bank', name: conta, legalEntityId: cnpj, bankCode: '237', branch: '0001', accountNumber: '777-7' },
          chave(),
        ),
        201,
      );
      expectStatus(
        await admin.post(
          '/finance/titles',
          {
            direction: 'payable',
            unitId: unidade(code),
            counterparty: { kind: 'other', name: fornecedor },
            categoryId: categoria.id,
            description: 'Lavagem de jalecos',
            dueOn: '2030-01-10',
            amount: '25.00',
          },
          chave(),
        ),
        201,
      );
    }
    const a = readZip(bytesOf(await exportar(admin, cnpjA, mes)));
    const b = readZip(bytesOf(await exportar(admin, cnpjB, mes)));
    expect(objetos(csvOf(a, 'saldos-das-contas.csv')).map((c) => c['Conta'])).toContain('Conta Alagoas');
    expect(objetos(csvOf(a, 'saldos-das-contas.csv')).map((c) => c['Conta'])).not.toContain('Conta Bahia');
    expect(objetos(csvOf(b, 'saldos-das-contas.csv')).map((c) => c['Conta'])).toContain('Conta Bahia');
    expect(objetos(csvOf(b, 'saldos-das-contas.csv')).map((c) => c['Conta'])).not.toContain('Conta Alagoas');
    expect(objetos(csvOf(a, 'contas-a-pagar.csv'))).toEqual([
      expect.objectContaining({
        Tipo: 'Lançamento',
        Unidade: 'MCZ-01',
        Contraparte: 'Lavanderia Alagoas',
        Valor: '25,00',
      }),
    ]);
    expect(objetos(csvOf(b, 'contas-a-pagar.csv'))).toEqual([
      expect.objectContaining({
        Tipo: 'Lançamento',
        Unidade: 'SSA-01',
        Contraparte: 'Lavanderia Bahia',
        Valor: '25,00',
      }),
    ]);
    // Um id qualquer dá o mesmo 404 que o CNPJ de outra rede (provado na matriz de isolamento).
    expectProblem(await exportar(admin, '019abcde-0000-7000-8000-00000000abcd', mes), 404, 'resource.not_found');
    expectProblem(await exportar(admin, cnpjA, '2019-12'), 400, 'validation_failed');
    expectProblem(await exportar(admin, cnpjA, '2026-1'), 400, 'validation_failed');
    expect((await exportacoes()).map((e) => e.entityId)).toEqual([cnpjA, cnpjB]);
  });

  it('só quem tem fiscal.export de rede: o Gerente, a Recepção e o Auditor não; o Financeiro sim; CSRF na leitura', async () => {
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    for (const nav of [gerente, recepcao]) {
      expectProblem(await exportar(nav, cnpjA, mes), 403, 'access.forbidden');
      expectProblem(await nav.get('/fiscal/accounting-export/options'), 403, 'access.forbidden');
    }
    const papeis = await inTenant(owner, net.tenantId, (tx) =>
      tx.role.findMany({ where: { systemKey: { in: ['auditor', 'finance'] } }, select: { id: true, systemKey: true } }),
    );
    const papel = (key: string) => papeis.find((p) => p.systemKey === key)!.id;
    const auditor = await cadastrarEEntrar(t, admin, [{ roleId: papel('auditor'), unitId: null }]);
    expectProblem(await exportar(auditor.nav, cnpjA, mes), 403, 'access.forbidden');
    const financeiro = await cadastrarEEntrar(t, admin, [{ roleId: papel('finance'), unitId: null }]);
    const res = await exportar(financeiro.nav, cnpjA, mes);
    expectStatus(res, 200);
    expect(readZip(bytesOf(res)).map((e) => e.name)).toContain('LEIA-ME.txt');
    const opcoes = FiscalExportOptionsSchema.parse(
      (await financeiro.nav.get('/fiscal/accounting-export/options')).body,
    );
    expect(opcoes.legalEntities.map((e) => e.id).sort()).toEqual([cnpjA, cnpjB].sort());
    expect(opcoes).toMatchObject({ earliestMonth: '2020-01', exportsPerHour: 10 });

    // Sem o cabeçalho anti-CSRF (um link de outro site), a leitura com efeito é recusada.
    expectProblem(
      await admin.get(`/fiscal/accounting-export?legalEntityId=${cnpjA}&month=${mes}`, { csrf: false, binary: true }),
      403,
      'auth.csrf_failed',
    );
    expect((await exportacoes()).map((e) => e.actorUserId)).toEqual([financeiro.id]);
    expectNoInternalFields([...gerente.responses, ...recepcao.responses]);
  });

  it('até 10 exportações por pessoa por hora; a recusada não é auditada como exportação', async () => {
    for (let i = 0; i < 10; i += 1) expectStatus(await exportar(admin, i % 2 ? cnpjA : cnpjB, mes), 200);
    const barrada = expectProblem(await exportar(admin, cnpjA, mes), 429, 'fiscal.export_limit_reached');
    expect((barrada as { retryAfterSeconds?: number }).retryAfterSeconds).toBeGreaterThan(0);
    expect(await exportacoes()).toHaveLength(10);
    // As opções continuam liberadas.
    expectStatus(await admin.get('/fiscal/accounting-export/options'), 200);
    // Na hora seguinte, libera de novo.
    await umaHoraDepois(t, admin);
    expectStatus(await exportar(admin, cnpjA, mes), 200);
  });
});

describe('fiscal: exportação contábil — o mês corrente pelo fuso das unidades', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });
  afterEach(async () => {
    await t.close();
  });

  it('às 23h30 de 31/01/2030 em Maceió (já fevereiro em UTC), fevereiro ainda não começou; uma hora depois, sim', async () => {
    t = await createTestApp({ clock: new FakeClock(new Date('2030-02-01T02:30:00Z')) });
    net = await seedNetwork(owner, t.clock.now());
    const admin = await signInAdmin(t, net);
    const { cnpjA, cnpjB } = await cnpjsDa(owner, net);
    const opcoes = FiscalExportOptionsSchema.parse((await admin.get('/fiscal/accounting-export/options')).body);
    expect(opcoes.legalEntities.map((e) => [e.id, e.latestMonth, e.suggestedMonth]).sort()).toEqual(
      [
        [cnpjA, '2030-01', '2029-12'],
        [cnpjB, '2030-01', '2029-12'],
      ].sort(),
    );
    const futuro = expectProblem(await exportar(admin, cnpjA, '2030-02'), 400, 'validation_failed');
    expect(JSON.stringify(futuro)).toContain('month');
    const janeiro = readZip(bytesOf(await exportar(admin, cnpjA, '2030-01')));
    const leiaMe = janeiro.find((e) => e.name === 'LEIA-ME.txt')!.content.toString('utf8');
    expect(leiaMe).toContain('Mês em andamento');
    expect(leiaMe).toContain('Gerado em: 2030-01-31 23:30');

    await umaHoraDepois(t, admin);
    expectStatus(await exportar(admin, cnpjA, '2030-02'), 200);
    // Janeiro agora é um mês fechado.
    const fechado = readZip(bytesOf(await exportar(admin, cnpjA, '2030-01')));
    expect(fechado.find((e) => e.name === 'LEIA-ME.txt')!.content.toString('utf8')).not.toContain('Mês em andamento');
    expectNoInternalFields(admin.responses);
  });
});
