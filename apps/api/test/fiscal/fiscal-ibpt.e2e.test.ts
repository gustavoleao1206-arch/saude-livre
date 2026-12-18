import {
  FiscalDiagnosticsSchema,
  type FiscalIbptState,
  FiscalIbptStateSchema,
  FiscalIbptSyncSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import {
  IBPT_PROVIDER,
  IbptError,
  type IbptFailure,
  type IbptProvider,
  type IbptQuote,
  type IbptRequest,
} from '../../src/modules/fiscal/ibpt/ibpt-provider.js';
import { IbptSyncJobService } from '../../src/modules/fiscal/ibpt/ibpt-sync-job.service.js';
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
import { expectNoInternalFields } from '../support/admin.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';
import { chave } from '../support/patients.js';

const DIA = 86_400_000;
const HORA = 3_600_000;
const TOKEN = 'token-ficticio-da-matriz';
const TOKEN_FILIAL = 'token-ficticio-da-filial';

/** O IBPT do teste: percentuais sintéticos (11,11 e 2,22), sem rede. Guarda o que recebeu. */
class FakeIbpt implements IbptProvider {
  readonly enabled = true;
  readonly asked: IbptRequest[] = [];
  fail: IbptFailure | null = null;
  table: Partial<IbptQuote> = {};
  constructor(
    private readonly validFrom: string,
    private readonly validTo: string,
  ) {}
  quote(request: IbptRequest): Promise<IbptQuote> {
    this.asked.push(request);
    if (this.fail) return Promise.reject(new IbptError(this.fail));
    return Promise.resolve({
      serviceCode: request.serviceCode,
      uf: request.uf,
      federal: '11.11',
      state: '0.00',
      municipal: '2.22',
      validFrom: this.validFrom,
      validTo: this.validTo,
      tableVersion: '99.1.A',
      tableKey: 'CHAVE1',
      ...this.table,
    });
  }
}

/** ADR-0049 etapa 2: tributos aproximados pelo IBPT, por CNPJ (sl_test; nenhum percentual, CNPJ ou token real). */
describe('fiscal: tributos aproximados pela tabela do IBPT', () => {
  let owner: PrismaClient;
  let appDb: PrismaClient;
  let t: TestApp;
  let ibpt: FakeIbpt;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let matriz: string;
  let filial: string;
  let mfa: string | undefined;

  const dia = (n: number) => new Date(t.clock.now().getTime() + n * DIA).toISOString().slice(0, 10);

  beforeAll(() => {
    owner = createOwnerClient();
    appDb = createAppClient();
  });
  beforeEach(async () => {
    // Meio-dia em Brasília: "hoje" é o mesmo dia em UTC, a qualquer hora em que o teste rode.
    const clock = new FakeClock(new Date(`${new Date().toISOString().slice(0, 10)}T15:00:00Z`));
    const daqui = (n: number) => new Date(clock.now().getTime() + n * DIA).toISOString().slice(0, 10);
    ibpt = new FakeIbpt(daqui(-10), daqui(20));
    t = await createTestApp({ clock, overrides: [{ provide: IBPT_PROVIDER, useValue: ibpt }] });
    net = await seedNetwork(owner, clock.now());
    mfa = undefined;
    await entrar();
    const entities = await db((tx) =>
      tx.legalEntity.findMany({ where: { tenantId: net.tenantId }, orderBy: { cnpj: 'asc' } }),
    );
    [matriz, filial] = [entities[0]!.id, entities[1]!.id];
    await configurar(matriz);
    await configurar(filial);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    // O token nunca volta, em resposta nenhuma.
    expect(JSON.stringify(admin.responses.map((r) => r.res.body as unknown))).not.toMatch(/token-ficticio/);
    await t.close();
  });
  afterAll(async () => {
    await appDb.$disconnect();
    await owner.$disconnect();
  });

  // ---------------------------------------------------------------- apoio

  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]) => inTenant(owner, net.tenantId, fn);
  /** O administrador entra (na segunda vez, com a senha definitiva e o mesmo MFA). */
  const entrar = async () => {
    admin = new TestBrowser(t);
    const { email, temporaryPassword } = net.admin;
    const credenciais = mfa
      ? { email, password: PASSWORDS.adminNew, secret: mfa }
      : { email, password: temporaryPassword, newPassword: PASSWORDS.adminNew };
    mfa = (await signIn(admin, t.clock, credenciais)).secret;
  };
  const caminho = (id = matriz) => `/fiscal/settings/${id}/ibpt`;
  const configurar = async (id: string, nbsCode: string | null = '123019900') =>
    expectStatus(
      await admin.put(`/fiscal/settings/${id}`, {
        version: (await db((tx) => tx.fiscalSettings.findFirst({ where: { legalEntityId: id } })))?.version ?? 0,
        enabled: false,
        municipalRegistration: '123456',
        municipalityCode: '2704302',
        taxRegime: 'lucro_real',
        serviceCode: '040303',
        serviceDescription: 'Serviços de vacinação',
        issRate: '3.00',
        national: {
          environment: 'disabled',
          nbsCode,
          dpsSeries: null,
          dpsNextNumber: 1,
          approximateTaxes: null,
          ibsCbs: { cst: null, classCode: null, operationIndicator: null },
        },
      }),
      200,
    );
  const estado = async (id = matriz): Promise<FiscalIbptState> => {
    const res = await admin.get(caminho(id));
    expectStatus(res, 200);
    return FiscalIbptStateSchema.parse(res.body);
  };
  const ligar = async (id = matriz, token = TOKEN) => {
    const res = await admin.put(caminho(id), { version: (await estado(id)).version, enabled: true, token });
    expectStatus(res, 200);
    return FiscalIbptStateSchema.parse(res.body);
  };
  const consultar = (mode: 'test' | 'sync' = 'sync', id = matriz) => admin.post(`${caminho(id)}/sync`, { mode });
  const tabelas = (id = matriz) =>
    db((tx) => tx.fiscalIbptRate.findMany({ where: { legalEntityId: id }, orderBy: { createdAt: 'asc' } }));
  const manual = (extra: object = {}) =>
    admin.post(
      `${caminho()}/rates`,
      {
        federal: '7.77',
        state: '0.00',
        municipal: '1.11',
        validFrom: dia(-5),
        validTo: dia(25),
        tableVersion: '99.1.M',
        reason: 'Tabela sintética do teste, API fora do ar',
        ...extra,
      },
      chave(),
    );
  const csv = (o: { version?: string; ate?: string; codigo?: string } = {}) => {
    const br = (iso: string) => iso.split('-').reverse().join('/');
    return Buffer.from(
      [
        'codigo;ex;tipo;descricao;nacionalfederal;importadosfederal;estadual;municipal;vigenciainicio;vigenciafim;chave;versao;fonte',
        `${o.codigo ?? '123019900'};;1;Serviço de teste;8.88;9.99;0.00;3.33;${br(dia(-10))};${br(o.ate ?? dia(20))};K1;${o.version ?? '99.1.C'};IBPT`,
      ].join('\n'),
    );
  };
  const importar = (body: Buffer, nome = 'TabelaIBPTaxAL99.1.C.csv') =>
    admin.post(`${caminho()}/import`, body, { headers: { 'Content-Type': 'text/csv', 'X-File-Name': nome } });
  const rotina = () => t.app.get(IbptSyncJobService).runOnce();
  const diagnostico = async (id = matriz) =>
    FiscalDiagnosticsSchema.parse((await admin.get('/fiscal/diagnostics')).body)
      .items.find((i) => i.legalEntityId === id)!
      .checks.find((c) => c.check === 'approximate_taxes')!;
  const eventos = (action: string) =>
    db((tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }));

  // ---------------------------------------------------------------- token e ligação

  it('nasce desligado; ligar exige o token, que fica cifrado, some das respostas e da auditoria', async () => {
    expect(await estado()).toMatchObject({
      enabled: false,
      tokenConfigured: false,
      serviceCode: '123019900',
      uf: 'AL',
      status: 'missing',
      current: null,
      version: 0,
      updated: null,
    });
    expectProblem(await admin.put(caminho(), { version: 0, enabled: true }), 422, 'fiscal.ibpt_token_required');

    const ligado = await ligar();
    expect(ligado).toMatchObject({ enabled: true, tokenConfigured: true, version: 1 });
    expect(ligado.updated!.userId).toBe(net.admin.id);
    const linha = await db((tx) => tx.fiscalIbptSettings.findFirstOrThrow({ where: { legalEntityId: matriz } }));
    expect(Buffer.from(linha.tokenSealed!).toString('latin1')).not.toContain(TOKEN);
    const [evento] = await eventos('fiscal.ibpt_settings_updated');
    expect(evento!.changes).toEqual({ enabled: true, accessChanged: true });

    // Versão antiga é recusada; desligar guarda o token; apagar com a consulta ligada é recusado.
    expectProblem(await admin.put(caminho(), { version: 0, enabled: false }), 409, 'resource.version_conflict');
    expectProblem(
      await admin.put(caminho(), { version: 1, enabled: true, token: null }),
      422,
      'fiscal.ibpt_token_required',
    );
    expectStatus(await admin.put(caminho(), { version: 1, enabled: false }), 200);
    expect(await estado()).toMatchObject({ enabled: false, tokenConfigured: true, nextCheckAt: null });
    expectStatus(await admin.put(caminho(), { version: 2, enabled: false, token: null }), 200);
    expect(await estado()).toMatchObject({ tokenConfigured: false, tokenUpdatedAt: null });
  });

  it('matriz e filial não se misturam: cada CNPJ com o seu token, a sua consulta e a sua tabela', async () => {
    await ligar(matriz, TOKEN);
    await ligar(filial, TOKEN_FILIAL);
    expectStatus(await consultar('sync', filial), 200);
    const cnpjs = await db((tx) => tx.legalEntity.findMany({ select: { id: true, cnpj: true } }));
    expect(ibpt.asked).toEqual([
      {
        token: TOKEN_FILIAL,
        cnpj: cnpjs.find((c) => c.id === filial)!.cnpj,
        serviceCode: '123019900',
        uf: 'AL',
      },
    ]);
    expect((await estado(filial)).current).toMatchObject({ federal: '11.11', source: 'api' });
    expect(await estado(matriz)).toMatchObject({ current: null, history: [], status: 'missing' });

    // O token cifrado da filial não abre na matriz (dados associados ao CNPJ).
    await db(async (tx) => {
      const f = await tx.fiscalIbptSettings.findFirstOrThrow({ where: { legalEntityId: filial } });
      await tx.fiscalIbptSettings.updateMany({
        where: { legalEntityId: matriz },
        data: { tokenSealed: f.tokenSealed },
      });
    });
    expectStatus(await consultar('sync', matriz), 500);
    expect(ibpt.asked).toHaveLength(1);
  });

  // ---------------------------------------------------------------- consulta

  it('testar só mostra; sincronizar guarda uma vez; a mesma tabela não se repete', async () => {
    expectProblem(await consultar('test'), 422, 'fiscal.ibpt_token_required');
    await ligar();
    const teste = FiscalIbptSyncSchema.parse((await consultar('test')).body);
    expect(teste).toMatchObject({ outcome: 'tested', quote: { federal: '11.11', municipal: '2.22' } });
    expect(teste.state).toMatchObject({ current: null, lastResult: null });
    expect(await tabelas()).toHaveLength(0);

    const primeira = FiscalIbptSyncSchema.parse((await consultar()).body);
    expect(primeira).toMatchObject({ outcome: 'updated', state: { status: 'valid', lastResult: 'updated' } });
    expect(primeira.state.current).toMatchObject({
      source: 'api',
      tableVersion: '99.1.A',
      tableKey: 'CHAVE1',
      created: { userId: net.admin.id },
    });
    const segunda = FiscalIbptSyncSchema.parse((await consultar()).body);
    expect(segunda).toMatchObject({ outcome: 'unchanged', state: { lastResult: 'unchanged' } });
    expect(await tabelas()).toHaveLength(1);
    expect((await eventos('fiscal.ibpt_checked')).map((e) => e.changes)).toEqual([
      { mode: 'test', result: 'ok' },
      { mode: 'sync', result: 'updated' },
      { mode: 'sync', result: 'unchanged' },
    ]);
    // O histórico da configuração é por CNPJ: a carga fica no nome dele, com a linha nas mudanças.
    const cargas = await eventos('fiscal.ibpt_rate_saved');
    expect(cargas).toHaveLength(1);
    expect(cargas[0]).toMatchObject({
      entityType: 'fiscal_ibpt_rate',
      entityId: matriz,
      changes: { rateId: primeira.state.current!.id, tableVersion: '99.1.A' },
    });
  });

  it('sem o NBS ou o município, não consulta', async () => {
    await ligar();
    await configurar(matriz, null);
    expectProblem(await consultar(), 422, 'fiscal.ibpt_config_incomplete');
    expectProblem(await importar(csv()), 422, 'fiscal.ibpt_config_incomplete');
    expectProblem(await manual(), 422, 'fiscal.ibpt_config_incomplete');
    expect(ibpt.asked).toHaveLength(0);
  });

  it('IBPT fora do ar: a tabela guardada continua valendo, e a situação registra a falha', async () => {
    await ligar();
    expectStatus(await consultar(), 200);
    ibpt.fail = 'unavailable';
    expectProblem(await consultar(), 503, 'fiscal.ibpt_unavailable');
    expect(await estado()).toMatchObject({
      status: 'valid',
      current: { federal: '11.11' },
      lastResult: 'unavailable',
    });
    expect(await tabelas()).toHaveLength(1);
    for (const [motivo, status, codigo] of [
      ['token_rejected', 422, 'fiscal.ibpt_token_rejected'],
      ['code_not_found', 422, 'fiscal.ibpt_code_not_found'],
      ['invalid_response', 503, 'fiscal.ibpt_unavailable'],
    ] as const) {
      ibpt.fail = motivo;
      expectProblem(await consultar(), status, codigo);
      expect((await estado()).lastResult).toBe(motivo);
    }
    // Tabela vencida na resposta não entra.
    ibpt.fail = null;
    ibpt.table = { validTo: dia(-1), tableVersion: '98.2.Z' };
    expectProblem(await consultar(), 422, 'fiscal.ibpt_table_expired');
    expect(await tabelas()).toHaveLength(1);
  });

  // ---------------------------------------------------------------- rotina

  it('rotina: consulta uma vez por dia, guarda a versão nova sem autor e espera mais a cada falha', async () => {
    expect(await rotina()).toEqual({ checked: 0, updated: 0, failed: 0 });
    await ligar();
    expect(await rotina()).toEqual({ checked: 1, updated: 1, failed: 0 });
    expect((await estado()).current!.created).toMatchObject({ userId: null, name: 'Rotina automática' });
    expect((await eventos('fiscal.ibpt_rate_saved'))[0]).toMatchObject({ actorUserId: null });
    t.clock.advance(23 * HORA);
    expect((await rotina()).checked).toBe(0);
    t.clock.advance(HORA);
    expect(await rotina()).toEqual({ checked: 1, updated: 0, failed: 0 });

    ibpt.fail = 'unavailable';
    t.clock.advance(DIA);
    expect(await rotina()).toEqual({ checked: 1, updated: 0, failed: 1 });
    expect((await rotina()).checked).toBe(0);
    t.clock.advance(HORA);
    expect((await rotina()).failed).toBe(1);
    t.clock.advance(HORA);
    expect((await rotina()).checked).toBe(0);
    t.clock.advance(HORA);
    ibpt.fail = null;
    ibpt.table = { federal: '12.12', tableVersion: '99.2.A' };
    expect((await rotina()).updated).toBe(1);
    expect((await tabelas()).map((r) => r.tableVersion)).toEqual(['99.1.A', '99.2.A']);

    await entrar();
    expect((await estado()).current).toMatchObject({ federal: '12.12', tableVersion: '99.2.A' });
    expectStatus(await admin.put(caminho(), { version: 1, enabled: false }), 200);
    const antes = ibpt.asked.length;
    t.clock.advance(2 * DIA);
    expect((await rotina()).checked).toBe(0);
    expect(ibpt.asked).toHaveLength(antes);
  });

  // ---------------------------------------------------------------- CSV e manual

  it('CSV: guarda só a linha do NBS, sem repetir; recusa outro estado, tabela vencida e outro arquivo', async () => {
    const res = FiscalIbptSyncSchema.parse((await importar(csv())).body);
    expect(res).toMatchObject({
      outcome: 'updated',
      quote: { federal: '8.88', state: '0.00', municipal: '3.33', tableVersion: '99.1.C' },
      state: { status: 'valid', current: { source: 'csv' } },
    });
    expect(FiscalIbptSyncSchema.parse((await importar(csv())).body).outcome).toBe('unchanged');
    expect(await tabelas()).toHaveLength(1);
    expectProblem(await importar(csv(), 'TabelaIBPTaxSP99.1.C.csv'), 422, 'fiscal.ibpt_file_other_uf');
    expectProblem(await importar(csv(), 'planilha.csv'), 422, 'fiscal.ibpt_file_other_uf');
    expectProblem(await importar(csv({ ate: dia(-1) })), 422, 'fiscal.ibpt_table_expired');
    expectProblem(await importar(csv({ codigo: '123011900' })), 422, 'fiscal.ibpt_code_not_found');
    expectProblem(await importar(Buffer.from('a;b\n1;2')), 422, 'fiscal.ibpt_file_invalid');
    expectProblem(await admin.post(`${caminho()}/import`, {}), 422, 'fiscal.ibpt_file_invalid');
    expectStatus(await importar(Buffer.alloc(5 * 1024 * 1024 + 1, 'a')), 413);
    expect(await tabelas()).toHaveLength(1);
  });

  it('manual: vale antes da automática, o novo encerra o anterior e restaurar volta à automática', async () => {
    await ligar();
    expectStatus(await consultar(), 200);
    const pedido = chave();
    const corpo = {
      federal: '7.77',
      state: '0.00',
      municipal: '1.11',
      validFrom: dia(-5),
      validTo: dia(25),
      tableVersion: '99.1.M',
      reason: 'Tabela sintética do teste, API fora do ar',
    };
    expectStatus(await admin.post(`${caminho()}/rates`, corpo, pedido), 201);
    // O mesmo pedido repetido não grava outra linha.
    expectStatus(await admin.post(`${caminho()}/rates`, corpo, pedido), 201);
    expect((await tabelas()).filter((r) => r.source === 'manual')).toHaveLength(1);
    expect((await estado()).current).toMatchObject({ source: 'manual', federal: '7.77', tableKey: null });

    expectStatus(await manual({ federal: '7.78' }), 201);
    const { current, history } = await estado();
    expect(current).toMatchObject({ federal: '7.78' });
    expect(history.filter((h) => h.source === 'manual').map((h) => !!h.revoked)).toEqual([false, true]);
    expectProblem(await manual({ validTo: dia(-1), validFrom: dia(-5) }), 422, 'fiscal.ibpt_table_expired');

    const restaurar = () => admin.post(`${caminho()}/restore`, { reason: 'A API voltou a responder' }, chave());
    expectStatus(await restaurar(), 200);
    expect((await estado()).current).toMatchObject({ source: 'api', federal: '11.11' });
    expectProblem(await restaurar(), 409, 'fiscal.ibpt_no_manual_rate');
    const restauradas = await eventos('fiscal.ibpt_rate_restored');
    expect(restauradas).toHaveLength(1);
    expect(restauradas[0]).toMatchObject({ entityType: 'fiscal_ibpt_rate', entityId: matriz });
  });

  it('banco: a tabela guardada não muda nem se apaga, e só o manual é encerrado', async () => {
    await ligar();
    expectStatus(await consultar(), 200);
    const [api] = await tabelas();
    const comoApp = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
      runInTenantTransaction(appDb, { tenantId: net.tenantId, userId: net.admin.id }, fn);
    expect(
      await dbError(
        comoApp((tx) => tx.$executeRaw`UPDATE fiscal_ibpt_rates SET federal_rate = 1 WHERE id = ${api!.id}::uuid`),
      ),
    ).toMatch(/permission denied/);
    expect(
      await dbError(comoApp((tx) => tx.$executeRaw`DELETE FROM fiscal_ibpt_rates WHERE id = ${api!.id}::uuid`)),
    ).toMatch(/permission denied/);
    expect(
      await dbError(
        comoApp(
          (tx) =>
            tx.$executeRaw`UPDATE fiscal_ibpt_rates SET revoked_at = now(), revoked_by = ${net.admin.id}::uuid, revoke_reason = 'teste' WHERE id = ${api!.id}::uuid`,
        ),
      ),
    ).toMatch(/só o preenchimento manual/);
    expect(
      await dbError(
        db((tx) => tx.$executeRaw`UPDATE fiscal_ibpt_rates SET federal_rate = 1 WHERE id = ${api!.id}::uuid`),
      ),
    ).toMatch(/só o preenchimento manual/);
  });

  // ---------------------------------------------------------------- diagnóstico

  it('diagnóstico: diz a fonte, a versão e o prazo, avisa perto do fim e quando vence', async () => {
    expect(await diagnostico()).toMatchObject({ status: 'warning', message: 'Sem os percentuais aproximados' });
    await ligar();
    expectStatus(await consultar(), 200);
    const ok = await diagnostico();
    expect(ok.status).toBe('ok');
    expect(ok.message).toContain('IBPT, versão 99.1.A, vale até');
    expect(ok.message).toContain('Federal 11,11%');
    t.clock.advance(15 * DIA);
    await entrar();
    expect(await diagnostico()).toMatchObject({ status: 'warning' });
    expect((await estado()).status).toBe('expiring');
    t.clock.advance(10 * DIA);
    await entrar();
    expect((await diagnostico()).message).toContain('A tabela do IBPT venceu');
    expect(await estado()).toMatchObject({ status: 'expired', current: null });
  });
});
