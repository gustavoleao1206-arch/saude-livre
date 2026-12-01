import { randomUUID } from 'node:crypto';
import {
  DATA_IMPORT_CSV_TYPE,
  DATA_IMPORT_MAX_BYTES,
  DATA_IMPORT_XLSX_TYPE,
  type DataImport,
  type DataImportList,
  DataImportSchema,
  localDateTimeOf,
  UNIT_HEADER,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { DATA_IMPORT_POLICY, dataImportPolicy } from '../../src/modules/data-imports/data-import-policy.js';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import { DataImportsService } from '../../src/modules/data-imports/data-imports.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import type { RequestAuth } from '../../src/core/auth/request-auth.js';
import { decodeCsv, parseCsvRecords } from '../../src/modules/patients/legacy-import/csv.js';
import { SuppliersService } from '../../src/modules/suppliers/suppliers.service.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { createTenant } from '../../src/scripts/platform/platform-ops.js';
import { cnpjFrom, createUser, signInAdmin, signInWith, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, TestBrowser, type TestApp } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { syntheticReport } from '../support/legacy-patients.js';
import { chave } from '../support/patients.js';
import { buildXlsx, type XlsxCell } from '../support/xlsx.js';

// ADR-0033: a importação de planilhas pela tela, com planilhas SINTÉTICAS (nomes inventados, CNPJs e CPFs só com o
// dígito verificador certo), contra o banco de teste.

const OPERATOR = 'Operador Fictício da Plataforma';
/** CNPJ fictício que começa com 0: o Excel guarda como número e perde o zero. */
const CNPJ_ZERO = cnpjFrom('042520110001');
const CNPJ_EXISTE = cnpjFrom('112223330001');
const CNPJ_NOVO = cnpjFrom('223334440001');
const CNPJ_OUTRO = cnpjFrom('334445550001');
const CNPJ_RUIM = '11.222.333/0001-82';

/** O formato da rede: o primeiro "Nome" é o contato e o segundo, o nome fantasia. */
const HEADER = ['Nome', 'telefone', 'E-mail', 'Nome', 'Razão Social', 'CNPJ'];
const fornecedores = (): XlsxCell[][] => [
  HEADER,
  // 2: novo, com o CNPJ como número (sem o zero) e o telefone como número.
  [
    'Ana Representante Fictícia',
    82988776655,
    'ana.rep@exemplo.test',
    'Vacinas Fictícias',
    'Fictícia Distribuidora Ltda',
    Number(CNPJ_ZERO),
  ],
  // 3: já cadastrado na rede (pula, sem alterar).
  ['Bruno Contato Fictício', '(82) 3322-1100', 'bruno@exemplo.test', 'Já Existe', 'Já Existe Ltda', CNPJ_EXISTE],
  // 4: CNPJ inválido.
  ['Carla Fictícia', null, null, null, 'CNPJ Errado Ltda', CNPJ_RUIM],
  // 5: o mesmo CNPJ da linha 2.
  ['Duda Fictícia', null, null, null, 'Repetida Ltda', CNPJ_ZERO],
  // 6: novo, com o e-mail inválido (entra sem ele).
  ['Edu Fictício', '82 98888-7777', 'sem-arroba', 'Imunes', 'Imunes Fictícios S.A.', CNPJ_NOVO],
  // 7: sem razão social.
  ['Fábio Fictício', null, null, 'Sem Razão', null, CNPJ_OUTRO],
];
const SEGREDOS = [
  'Ana Representante',
  'ana.rep@exemplo.test',
  '82988776655',
  'Bruno Contato',
  'bruno@exemplo.test',
  'Edu Fictício',
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('importação de planilhas pela tela (ADR-0033)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unit: string;

  const enviar = (
    browser: TestBrowser,
    kind: string,
    body: Buffer,
    type: string,
    options: { unit?: string; fileName?: string } = {},
  ) =>
    browser.post(`/imports/${kind}`, body, {
      headers: {
        'Content-Type': type,
        ...(options.unit ? { [UNIT_HEADER]: options.unit } : {}),
        ...(options.fileName ? { 'X-File-Name': encodeURIComponent(options.fileName) } : {}),
      },
    });

  /** Espera a conferência ou a carga terminar (o trabalho é em segundo plano). */
  const esperar = async (browser: TestBrowser, id: string): Promise<DataImport> => {
    for (let i = 0; i < 1000; i++) {
      const res = await browser.get(`/imports/${id}`);
      expectStatus(res, 200);
      const item = DataImportSchema.parse(res.body);
      if (item.status !== 'checking' && item.status !== 'running') return item;
      await sleep(15);
    }
    throw new Error('a importação não terminou');
  };

  const enviarEEsperar = async (browser: TestBrowser, kind: string, body: Buffer, type: string, unitId?: string) => {
    const res = await enviar(browser, kind, body, type, { unit: unitId });
    expectStatus(res, 202);
    return esperar(browser, (res.body as DataImport).id);
  };

  const cadastrar = async (browser: TestBrowser, id: string, key = randomUUID()) => {
    const res = await browser.post(`/imports/${id}/confirm`, undefined, { headers: { 'Idempotency-Key': key } });
    expectStatus(res, 200);
    expect((res.body as DataImport).status).toMatch(/^(running|done)$/);
    return esperar(browser, id);
  };

  const fornecedoresDaRede = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.supplier.findMany({
        select: { cnpj: true, corporateName: true, contactEmail: true },
        orderBy: { cnpj: 'asc' },
      }),
    );
  const eventos = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action },
        orderBy: { id: 'asc' },
        select: { actorUserId: true, changes: true },
      }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
  });

  beforeEach(async () => {
    net = await seedNetwork(owner, t.clock.now());
    // Inatividade longa (dentro do contrato): o teste do prazo avança o relógio em horas.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.tenant.update({ where: { id: net.tenantId }, data: { sessionIdleMinutes: 240, sessionMaxHours: 24 } }),
    );
    admin = await signInAdmin(t, net);
    unit = net.reception.unitId;
    // Um fornecedor que já existe na rede.
    expectStatus(
      await admin.post('/suppliers', { cnpj: CNPJ_EXISTE, corporateName: 'Já Existe Original Ltda' }, chave()),
      201,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('fornecedores por XLSX: prévia sem gravar, carga pelo serviço, auditoria e rodar de novo não duplica', async () => {
    const xlsx = buildXlsx(fornecedores());
    const antes = await fornecedoresDaRede();
    const res = await enviar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE, {
      fileName: 'C:\\Planilhas\\Fornecedores março.xlsx',
    });
    expectStatus(res, 202);
    const criada = DataImportSchema.parse(res.body);
    expect(criada).toMatchObject({
      kind: 'suppliers',
      status: 'checking',
      format: 'xlsx',
      fileName: 'Fornecedores março.xlsx',
      rows: 6,
      unit: null,
      createdBy: { userId: net.admin.id },
      preview: null,
    });

    const pronta = await esperar(admin, criada.id);
    expect(pronta.status).toBe('ready');
    expect(pronta.can).toEqual({ confirm: true, cancel: true });
    expect(pronta.preview).toMatchObject({
      kind: 'suppliers',
      total: 6,
      created: 2,
      alreadyRegistered: 1,
      invalid: 3,
      invalidReasons: { cnpj_invalido: 1, cnpj_repetido: 1, razao_social_ausente: 1 },
      warnings: { email: 1 },
    });
    expect(pronta.issues).toEqual([
      { line: 3, reasons: ['ja_cadastrado'] },
      { line: 4, reasons: ['cnpj_invalido'] },
      { line: 5, reasons: ['cnpj_repetido'] },
      { line: 6, reasons: ['email'] },
      { line: 7, reasons: ['razao_social_ausente'] },
    ]);
    // A prévia não grava nada.
    expect(await fornecedoresDaRede()).toEqual(antes);
    // Uma aberta por rede.
    expectProblem(await enviar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE), 409, 'data_import.already_open');
    // "Cadastrar" pede o Idempotency-Key.
    expectProblem(await admin.post(`/imports/${criada.id}/confirm`), 400, 'validation_failed');

    const key = randomUUID();
    const feita = await cadastrar(admin, criada.id, key);
    expect(feita).toMatchObject({
      status: 'done',
      confirmed: { userId: net.admin.id },
      result: { kind: 'suppliers', total: 6, created: 2, alreadyRegistered: 1, invalid: 3 },
      can: { confirm: false, cancel: false },
    });
    expect(feita.finishedAt).not.toBeNull();
    const depois = await fornecedoresDaRede();
    expect(depois).toEqual(
      [
        ...antes,
        { cnpj: CNPJ_ZERO, corporateName: 'Fictícia Distribuidora Ltda', contactEmail: 'ana.rep@exemplo.test' },
        { cnpj: CNPJ_NOVO, corporateName: 'Imunes Fictícios S.A.', contactEmail: null },
      ].sort((a, b) => a.cnpj.localeCompare(b.cnpj)),
    );
    // O cadastro que já existia não mudou.
    expect(depois.find((s) => s.cnpj === CNPJ_EXISTE)?.corporateName).toBe('Já Existe Original Ltda');
    const zero = await inTenant(owner, net.tenantId, (tx) =>
      tx.supplier.findFirstOrThrow({ where: { cnpj: CNPJ_ZERO } }),
    );
    expect(zero).toMatchObject({
      tradeName: 'Vacinas Fictícias',
      contactName: 'Ana Representante Fictícia',
      contactPhone: '+5582988776655',
    });

    // Auditoria: um supplier.created por fornecedor (pelo serviço) e o início e o fim da carga, só com números.
    expect((await eventos('supplier.created')).filter((e) => e.actorUserId === net.admin.id)).toHaveLength(3);
    const [inicio] = await eventos('data_import.started');
    expect(inicio?.changes).toEqual({ kind: 'suppliers', format: 'xlsx', rows: 6 });
    const [fim] = await eventos('data_import.completed');
    expect(fim).toMatchObject({
      actorUserId: net.admin.id,
      changes: { kind: 'suppliers', rows: 6, created: 2, alreadyRegistered: 1, invalid: 3, warnings: 1, errors: 0 },
    });

    // A mesma chave relê a importação (sem rodar de novo).
    const repetida = await admin.post(`/imports/${criada.id}/confirm`, undefined, {
      headers: { 'Idempotency-Key': key },
    });
    expectStatus(repetida, 200);
    expect((repetida.body as DataImport).status).toBe('done');
    expect(await fornecedoresDaRede()).toEqual(depois);

    // Rodar de novo: tudo já cadastrado, nada muda.
    const denovo = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    expect(denovo.preview).toMatchObject({ created: 0, alreadyRegistered: 3, invalid: 3 });
    const denovoFeita = await cadastrar(admin, denovo.id);
    expect(denovoFeita.result).toMatchObject({ created: 0, alreadyRegistered: 3 });
    expect(await fornecedoresDaRede()).toEqual(depois);

    // A lista traz as duas, da mais nova; nenhuma resposta tem nome, e-mail ou telefone da planilha.
    const lista = (await admin.get('/imports')).body as DataImportList;
    expect(lista.items.map((i) => i.id)).toEqual([denovo.id, criada.id]);
    const respostas = JSON.stringify(
      admin.responses.filter((r) => r.route.includes('/imports')).map((r) => r.res.body as unknown),
    );
    for (const segredo of SEGREDOS) expect(respostas).not.toContain(segredo);
  });

  it('fornecedores por CSV do Excel (Windows-1252, separador ;) com os cabeçalhos explícitos', async () => {
    const csv = Buffer.from(
      `CNPJ;Razão social;Nome fantasia;Contato;Email;Telefone\r\n` +
        `${CNPJ_NOVO};Ótica e Vacinas Fictícias Ltda;Ótica Fictícia;João Fictício;joao@exemplo.test;(82) 3322-4455\r\n` +
        `${CNPJ_EXISTE};Já Existe Ltda;;;;\r\n`,
      'latin1',
    );
    const pronta = await enviarEEsperar(admin, 'suppliers', csv, `${DATA_IMPORT_CSV_TYPE}; charset=windows-1252`);
    expect(pronta).toMatchObject({ format: 'csv', rows: 2, preview: { created: 1, alreadyRegistered: 1, invalid: 0 } });
    const feita = await cadastrar(admin, pronta.id);
    expect(feita.result).toMatchObject({ created: 1, alreadyRegistered: 1 });
    const novo = await inTenant(owner, net.tenantId, (tx) =>
      tx.supplier.findFirstOrThrow({ where: { cnpj: CNPJ_NOVO } }),
    );
    expect(novo).toMatchObject({
      corporateName: 'Ótica e Vacinas Fictícias Ltda',
      tradeName: 'Ótica Fictícia',
      contactName: 'João Fictício',
      contactPhone: '+558233224455',
    });
  });

  it('pacientes: prévia, carga pelo serviço de pacientes na unidade ativa e rodar de novo (XLSX) não duplica', async () => {
    const unitRow = await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unit } }));
    const report = syntheticReport(localDateTimeOf(t.clock.now(), unitRow.timezone).date);
    const contar = () =>
      inTenant(owner, net.tenantId, async (tx) => ({
        patients: await tx.patient.count(),
        refs: await tx.patientLegacyRef.count(),
      }));
    const antes = await contar();

    // Sem a unidade da sessão no cabeçalho, vale a ativa; aqui ela vai explícita.
    const pronta = await enviarEEsperar(admin, 'patients', Buffer.from(report.csv), DATA_IMPORT_CSV_TYPE, unit);
    expect(pronta).toMatchObject({
      kind: 'patients',
      status: 'ready',
      rows: 16,
      unit: { id: unit, name: unitRow.name },
      preview: { kind: 'patients', total: 16, created: 9, linked: 1, cpfConflicts: 1, alreadyImported: 0 },
    });
    expect(pronta.preview).toMatchObject({
      excluded: {
        sem_codigo: 1,
        codigo_repetido: 1,
        adulto_sem_cpf: 1,
        adulto_cpf_invalido: 1,
        sem_cpf_e_sem_nascimento: 1,
      },
    });
    expect(await contar()).toEqual(antes);
    // Por linha, só o número e os códigos (a linha 4 é o adulto sem CPF; a 13, os campos inválidos descartados).
    expect(pronta.issues.find((i) => i.line === 4)?.reasons).toEqual(['adulto_sem_cpf']);
    expect(pronta.issues.find((i) => i.line === 10)?.reasons).toEqual(['sem_codigo']);
    expect(pronta.issues.find((i) => i.line === 13)?.reasons).toEqual(expect.arrayContaining(['email', 'cartao_sus']));
    expect(pronta.issuesTotal).toBe(pronta.issues.length);

    const feita = await cadastrar(admin, pronta.id);
    expect(feita.result).toMatchObject({ kind: 'patients', created: 9, linked: 1, createdMinors: 3, errors: {} });
    const depois = await contar();
    expect(depois.patients - antes.patients).toBe(9);
    expect(depois.refs - antes.refs).toBe(10);
    // Os cadastros pelo serviço: na unidade ativa, com a origem, e o administrador como autor.
    const criados = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.created', actorUserId: net.admin.id } }),
    );
    expect(criados).toHaveLength(9);
    expect(criados.every((e) => (e.changes as { origin?: string }).origin === 'suaerpweb')).toBe(true);
    expect(criados.every((e) => e.unitId === unit)).toBe(true);
    const registrados = await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.count({ where: { registeredUnitId: unit, createdBy: net.admin.id } }),
    );
    expect(registrados).toBe(9);
    const [fim] = await eventos('data_import.completed');
    expect(fim?.changes).toMatchObject({
      kind: 'patients',
      rows: 16,
      created: 9,
      linked: 1,
      conflicts: 1,
      excluded: 5,
    });

    // O mesmo relatório, agora em XLSX: tudo já importado.
    const records = parseCsvRecords(decodeCsv(Buffer.from(report.csv)));
    const xlsx = buildXlsx(records.map((r) => r.map((c) => (c === '' ? null : c))));
    const denovo = await enviarEEsperar(admin, 'patients', xlsx, DATA_IMPORT_XLSX_TYPE, unit);
    expect(denovo.preview).toMatchObject({ created: 0, linked: 0, alreadyImported: 10 });
    const denovoFeita = await cadastrar(admin, denovo.id);
    expect(denovoFeita.result).toMatchObject({ created: 0, alreadyImported: 10 });
    expect(await contar()).toEqual(depois);

    const respostas = JSON.stringify(
      admin.responses.filter((r) => r.route.includes('/imports')).map((r) => r.res.body as unknown),
    );
    for (const segredo of report.secrets) expect(respostas).not.toContain(segredo);
  });

  it('pacientes fora do ambiente preparado para dados reais: recusa clara; fornecedores continuam', async () => {
    for (const env of [
      { NODE_ENV: 'development', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: t.env.APP_ORIGIN },
      { NODE_ENV: 'production', DATA_ENVIRONMENT: 'demonstration', APP_ORIGIN: 'https://crm.exemplo.test' },
    ] as const) {
      const outra = await createTestApp({
        clock: t.clock,
        overrides: [{ provide: DATA_IMPORT_POLICY, useValue: dataImportPolicy(env) }],
      });
      try {
        // A mesma sessão do administrador (o banco é o mesmo), noutra instância da API.
        const browser = new TestBrowser(outra);
        for (const [name, value] of admin.cookies) browser.cookies.set(name, value);
        const report = syntheticReport('2026-12-01');
        const recusa = expectProblem(
          await enviar(browser, 'patients', Buffer.from(report.csv), DATA_IMPORT_CSV_TYPE, { unit }),
          409,
          'data_import.real_data_not_ready',
        );
        expect(recusa.title).toMatch(/Antes de dados reais/);
        const ok = await enviar(browser, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
        expectStatus(ok, 202);
        const pronta = await esperar(browser, (ok.body as DataImport).id);
        expectStatus(await browser.post(`/imports/${pronta.id}/cancel`), 200);
      } finally {
        await outra.close();
      }
    }
  });

  it('sem a permissão: Gerente, Recepção e um papel só com a importação (sem fornecedores nem pacientes)', async () => {
    const xlsx = buildXlsx(fornecedores());
    for (const [email, password] of [
      [net.manager.email, net.manager.password],
      [net.reception.email, net.reception.password],
    ] as const) {
      const browser = await signInWith(t, email, password);
      expectProblem(await enviar(browser, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE), 403, 'access.forbidden');
      expectProblem(
        await enviar(browser, 'patients', Buffer.from('CLICODIGO;CLINOME\n1;X\n'), DATA_IMPORT_CSV_TYPE, { unit }),
        403,
        'access.forbidden',
      );
      expectProblem(await browser.get('/imports'), 403, 'access.forbidden');
    }
    // Um papel de rede só com `admin.data.import`: a importação também pede o que o cadastro pede.
    const role = await admin.post(
      '/roles',
      { name: 'Só importação', scope: 'network', permissions: ['admin.data.import'] },
      chave(),
    );
    expectStatus(role, 201);
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: (role.body as { id: string }).id, unitId: null }] },
      { login: true },
    );
    const recusas = (await eventos('auth.access_denied')).length;
    expectProblem(await enviar(browser!, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE), 403, 'access.forbidden');
    expectProblem(
      await enviar(browser!, 'patients', Buffer.from('CLICODIGO;CLINOME\n1;X\n'), DATA_IMPORT_CSV_TYPE, { unit }),
      403,
      'access.forbidden',
    );
    const negadas = (await eventos('auth.access_denied')).slice(recusas);
    expect(negadas.map((e) => (e.changes as { permission?: string }).permission)).toEqual([
      'suppliers.manage',
      'patients.write',
    ]);
    expect(((await browser!.get('/imports')).body as DataImportList).items).toEqual([]);
  });

  it('trava, cancelamento, prazo de 30 minutos e "cadastrar" só por quem enviou', async () => {
    const xlsx = buildXlsx(fornecedores());
    const primeira = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    // A trava é da rede, para qualquer tipo.
    const report = syntheticReport('2026-12-01');
    expectProblem(
      await enviar(admin, 'patients', Buffer.from(report.csv), DATA_IMPORT_CSV_TYPE, { unit }),
      409,
      'data_import.already_open',
    );

    // Outro administrador da rede vê e pode cancelar, mas não cadastra a planilha de outra pessoa.
    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser: outroAdmin } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.network_admin, unitId: null }] },
      { login: true },
    );
    const vista = DataImportSchema.parse((await outroAdmin!.get(`/imports/${primeira.id}`)).body);
    expect(vista.can).toEqual({ confirm: false, cancel: true });
    expectProblem(
      await outroAdmin!.post(`/imports/${primeira.id}/confirm`, undefined, chave()),
      403,
      'data_import.not_owner',
    );

    const cancelada = await admin.post(`/imports/${primeira.id}/cancel`);
    expectStatus(cancelada, 200);
    expect(cancelada.body).toMatchObject({ status: 'canceled', can: { confirm: false, cancel: false } });
    expectProblem(
      await admin.post(`/imports/${primeira.id}/confirm`, undefined, chave()),
      409,
      'data_import.not_ready',
    );
    expectProblem(await admin.post(`/imports/${primeira.id}/cancel`), 409, 'data_import.not_cancelable');
    const [cancelamento] = await eventos('data_import.canceled');
    expect(cancelamento?.changes).toEqual({ kind: 'suppliers', previousStatus: 'ready', rows: 6 });

    // Cancelada, a rede pode enviar outra; pronta há mais de 30 minutos, vence.
    const segunda = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    t.clock.advance(29 * 60_000);
    expect(DataImportSchema.parse((await admin.get(`/imports/${segunda.id}`)).body).status).toBe('ready');
    t.clock.advance(2 * 60_000);
    const vencida = DataImportSchema.parse((await admin.get(`/imports/${segunda.id}`)).body);
    expect(vencida).toMatchObject({ status: 'expired', can: { confirm: false, cancel: false } });
    expectProblem(await admin.post(`/imports/${segunda.id}/confirm`, undefined, chave()), 409, 'data_import.not_ready');
    expectProblem(await admin.post(`/imports/${segunda.id}/cancel`), 409, 'data_import.not_cancelable');
    // Vencida não trava a rede; e nada foi cadastrado.
    const terceira = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    expect(terceira.status).toBe('ready');
    expect((await fornecedoresDaRede()).map((s) => s.cnpj)).toEqual([CNPJ_EXISTE]);
    // O resumo sai da memória depois de algumas horas (de 2 em 2 horas, para a sessão não vencer por inatividade).
    for (let h = 0; h < 3; h++) {
      t.clock.advance(2 * 60 * 60_000);
      expectStatus(await admin.get('/imports'), 200);
    }
    expectProblem(await admin.get(`/imports/${primeira.id}`), 404, 'resource.not_found');
    expect(((await admin.get('/imports')).body as DataImportList).items.map((i) => i.id)).toEqual([terceira.id]);
  });

  it('outra rede não vê, não cadastra nem cancela (404); a importação continua pronta', async () => {
    const pronta = await enviarEEsperar(admin, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
    const other = await createTenant(
      owner,
      buildBootstrapPlan({
        tenantName: 'Rede C Fictícia',
        cnpj: '11.444.777/0001-61',
        corporateName: 'Rede C Vacinas Ltda',
        unitName: 'Unidade C Centro',
        unitCode: 'c-01',
        unitCity: 'Penedo',
        unitUf: 'al',
        adminEmail: 'admin@rede-c.test',
      }),
      { operator: OPERATOR },
    );
    const otherAdmin = new TestBrowser(t);
    await signIn(otherAdmin, t.clock, {
      email: 'admin@rede-c.test',
      password: other.credentials.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    expect(((await otherAdmin.get('/imports')).body as DataImportList).items).toEqual([]);
    expectProblem(await otherAdmin.get(`/imports/${pronta.id}`), 404, 'resource.not_found');
    expectProblem(
      await otherAdmin.post(`/imports/${pronta.id}/confirm`, undefined, chave()),
      404,
      'resource.not_found',
    );
    expectProblem(await otherAdmin.post(`/imports/${pronta.id}/cancel`), 404, 'resource.not_found');
    // A trava é por rede: a outra rede envia a dela.
    const daOutra = await enviar(otherAdmin, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
    expectStatus(daOutra, 202);
    await esperar(otherAdmin, (daOutra.body as DataImport).id);
    expect(DataImportSchema.parse((await admin.get(`/imports/${pronta.id}`)).body).status).toBe('ready');
    expect(((await admin.get('/imports')).body as DataImportList).items.map((i) => i.id)).toEqual([pronta.id]);
  });

  it('arquivo e cabeçalho inválidos: 422 sem citar valores; acima de 5 MB, 413', async () => {
    const semCnpj = expectProblem(
      await enviar(
        admin,
        'suppliers',
        Buffer.from('Nome;Telefone\nZé Fictício Segredo;82988776655\n'),
        DATA_IMPORT_CSV_TYPE,
      ),
      422,
      'data_import.header_invalid',
    );
    expect(semCnpj.detail).toMatch(/CNPJ e Razão social/);
    expect(JSON.stringify(semCnpj)).not.toContain('Segredo');
    const semPacientes = expectProblem(
      await enviar(admin, 'patients', Buffer.from('Código;Nome\n1;Fulano Segredo\n'), DATA_IMPORT_CSV_TYPE, { unit }),
      422,
      'data_import.header_invalid',
    );
    expect(JSON.stringify(semPacientes)).not.toContain('Segredo');
    expectProblem(
      await enviar(admin, 'suppliers', Buffer.from('CNPJ;Razão social\n'), DATA_IMPORT_CSV_TYPE),
      422,
      'data_import.no_rows',
    );
    const xlsx = buildXlsx(fornecedores());
    expectProblem(
      await enviar(admin, 'suppliers', xlsx.subarray(0, xlsx.length - 40), DATA_IMPORT_XLSX_TYPE),
      422,
      'data_import.file_invalid',
    );
    const doctype = buildXlsx([], {
      sheetXml: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><worksheet><sheetData/></worksheet>',
    });
    expectProblem(await enviar(admin, 'suppliers', doctype, DATA_IMPORT_XLSX_TYPE), 422, 'data_import.file_invalid');
    expectProblem(await admin.post('/imports/suppliers', {}), 422, 'data_import.file_invalid');
    expectProblem(await admin.post('/imports/clientes', {}), 400, 'validation_failed');
    const grande = Buffer.alloc(DATA_IMPORT_MAX_BYTES + 1, 0x41);
    const recusa = await enviar(admin, 'suppliers', grande, DATA_IMPORT_CSV_TYPE);
    expect(recusa.status).toBe(413);
    expect((recusa.body as { code?: string }).code).toBe('validation_failed');
    // Nada ficou aberto: a rede envia normalmente.
    expect(((await admin.get('/imports')).body as DataImportList).items).toEqual([]);
  });

  it('falha inesperada no meio: para em "failed" só com o tipo; o que entrou fica e rodar de novo pula', async () => {
    const xlsx = buildXlsx(fornecedores());
    const pronta = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    const service = t.app.get(SuppliersService);
    const original = service.create.bind(service);
    vi.spyOn(service, 'create')
      .mockImplementationOnce(original)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('Failing row contains (Imunes Fictícios S.A., Edu Fictício)'), {
          name: 'PrismaClientKnownRequestError',
          code: 'P2010',
        });
      });
    const falhou = await cadastrar(admin, pronta.id);
    expect(falhou).toMatchObject({
      status: 'failed',
      failureType: 'PrismaClientKnownRequestError P2010',
      result: { kind: 'suppliers', created: 1 },
    });
    expect(JSON.stringify(falhou)).not.toContain('Failing row');
    const [falha] = await eventos('data_import.failed');
    expect(falha?.changes).toMatchObject({ kind: 'suppliers', errorType: 'PrismaClientKnownRequestError P2010' });
    expect(JSON.stringify(falha)).not.toContain('Edu');
    expect((await fornecedoresDaRede()).map((s) => s.cnpj).sort()).toEqual([CNPJ_ZERO, CNPJ_EXISTE].sort());

    vi.restoreAllMocks();
    const denovo = await enviarEEsperar(admin, 'suppliers', xlsx, DATA_IMPORT_XLSX_TYPE);
    expect(denovo.preview).toMatchObject({ created: 1, alreadyRegistered: 2 });
    const feita = await cadastrar(admin, denovo.id);
    expect(feita.result).toMatchObject({ created: 1, alreadyRegistered: 2 });
    expect((await fornecedoresDaRede()).map((s) => s.cnpj).sort()).toEqual([CNPJ_ZERO, CNPJ_EXISTE, CNPJ_NOVO].sort());
  });

  it('a API desligando no meio da carga: para como falha, nunca como concluída', async () => {
    const outra = await createTestApp({ clock: t.clock });
    const browser = new TestBrowser(outra);
    for (const [name, value] of admin.cookies) browser.cookies.set(name, value);
    const pronta = await enviarEEsperar(browser, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
    const service = outra.app.get(SuppliersService);
    const original = service.create.bind(service);
    let liberar = () => {};
    const portao = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    vi.spyOn(service, 'create').mockImplementation(async (...args) => {
      await portao;
      return original(...args);
    });
    const res = await browser.post(`/imports/${pronta.id}/confirm`, undefined, chave());
    expectStatus(res, 200);
    expect((res.body as DataImport).status).toBe('running');
    const imports = outra.app.get(DataImportsService);
    const fechando = outra.close();
    liberar();
    await fechando;
    const auth = { session: { tenantId: net.tenantId }, user: { id: net.admin.id } } as unknown as RequestAuth;
    const item = imports.get(auth, pronta.id);
    expect(item.status).toBe('failed');
    expect(item.result).not.toBeNull();
  });

  it('a rede suspensa no meio da carga: para como falha antes da próxima linha, e o que entrou fica', async () => {
    const pronta = await enviarEEsperar(admin, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = row!.slug;
    const operator = 'Operador Fictício da Plataforma';
    const service = t.app.get(SuppliersService);
    const original = service.create.bind(service);
    vi.spyOn(service, 'create').mockImplementationOnce(async (...args) => {
      const created = await original(...args);
      await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
      return created;
    });
    const res = await admin.post(`/imports/${pronta.id}/confirm`, undefined, chave());
    expectStatus(res, 200);
    // A sessão de quem confirmou caiu na suspensão: a situação é lida no próprio serviço.
    const imports = t.app.get(DataImportsService);
    const auth = { session: { tenantId: net.tenantId }, user: { id: net.admin.id } } as unknown as RequestAuth;
    let item = imports.get(auth, pronta.id);
    for (let i = 0; i < 1000 && item.status === 'running'; i++) {
      await sleep(15);
      item = imports.get(auth, pronta.id);
    }
    expect(item).toMatchObject({
      status: 'failed',
      failureType: 'TenantSuspendedError',
      result: { kind: 'suppliers', created: 1 },
    });
    expect((await fornecedoresDaRede()).map((s) => s.cnpj).sort()).toEqual([CNPJ_ZERO, CNPJ_EXISTE].sort());
    const [falha] = await eventos('data_import.failed');
    expect(falha?.changes).toMatchObject({ kind: 'suppliers', errorType: 'TenantSuspendedError' });
    await reactivateTenant(owner, { slug, operator });
  });

  it('a rede suspensa no meio da prévia: a importação falha em vez de ficar pronta pela metade', async () => {
    const jobTenants = t.app.get(JobTenantsService);
    // A suspensão chega depois da primeira linha da prévia (a conferência lê a situação da rede antes de cada linha).
    const situacao = vi.spyOn(jobTenants, 'isActive').mockResolvedValueOnce(true).mockResolvedValue(false);
    try {
      const res = await enviar(admin, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
      expectStatus(res, 202);
      const item = await esperar(admin, (res.body as DataImport).id);
      expect(item).toMatchObject({ status: 'failed', failureType: 'TenantSuspendedError' });
    } finally {
      situacao.mockRestore();
    }
    // Terminada a falha, a rede pode enviar outra planilha na hora.
    const outra = await enviarEEsperar(admin, 'suppliers', buildXlsx(fornecedores()), DATA_IMPORT_XLSX_TYPE);
    expect(outra.status).toBe('ready');
  });
});
