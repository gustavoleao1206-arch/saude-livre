import {
  ApplicationOptionsSchema,
  AppointmentDetailSchema,
  type ApplicationDose,
  type ApplicationOptions,
  DoseEntitlementPageSchema,
  SaleSchema,
  VaccinationDoseContextSchema,
  VaccinationHistoryPageSchema,
  type VaccinationHistoryRequest,
  VaccinationQueuePageSchema,
  type VaccinationQueueRequest,
  VaccinationReturnsPageSchema,
  type VaccinationReturnsRequest,
  VaccinationSummarySchema,
  type VaccineApplication,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
} from '@sl/contracts';
import type request from 'supertest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { adulto, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { type Agenda, agendaDe, GRADE, naUnidade, soUnidade } from '../appointments/support.js';

type Papel = 'network_admin' | 'vaccinator' | 'unit_manager' | 'reception' | 'cashier' | 'auditor';

/** O mundo dos testes da Central: uma rede com duas unidades de CNPJs diferentes e cada perfil já logado. */
export interface Central {
  readonly owner: PrismaClient;
  readonly t: TestApp;
  readonly net: NetworkFixture;
  admin: TestBrowser;
  /** Gerente da unidade, com registro profissional: aplica, corrige e estorna. */
  gerente: TestBrowser;
  /** Aplicadora da unidade, com registro: aplica, sem ler vendas nem o cadastro. */
  aplicadora: TestBrowser;
  readonly aplicadoraId: string;
  recepcao: TestBrowser;
  /** A unidade de trabalho e outra, de outro CNPJ da mesma rede. */
  readonly unidade: string;
  readonly outra: string;
  readonly familia: Familia;
  readonly sup: Suprimentos;
  readonly ag: Agenda;
  db<T>(fn: Parameters<typeof inTenant<T>>[2]): Promise<T>;
  pessoa(over?: Record<string, unknown>): Promise<string>;
  usuario(
    papel: Papel,
    unitId: string,
    registro?: boolean,
  ): Promise<{ nav: TestBrowser; id: string; email: string; password: string }>;
  /** Pacote com as doses pedidas da vacina, vendido e, por padrão, pago. Devolve os direitos em ordem. */
  venderPacote(input: {
    pessoaId: string;
    doses: number;
    intervalo?: number | null;
    pagar?: boolean;
    unidades?: string[];
  }): Promise<{ vendaId: string; direitos: string[] }>;
  agendar(pessoaId: string, direitos: string[], startsAt: string): Promise<{ id: string; version: number }>;
  opcoes(nav: TestBrowser, direito: string, unidade?: string): Promise<ApplicationOptions>;
  tentar(nav: TestBrowser, direito: string, over?: Record<string, unknown>): Promise<request.Response>;
  aplicar(nav: TestBrowser, direito: string, over?: Record<string, unknown>): Promise<VaccineApplication>;
  fila(
    nav: TestBrowser,
    filtros?: VaccinationQueueRequest,
  ): Promise<ReturnType<typeof VaccinationQueuePageSchema.parse>>;
  resumo(nav: TestBrowser, unitId?: string | null): Promise<ReturnType<typeof VaccinationSummarySchema.parse>>;
  retornos(
    nav: TestBrowser,
    filtros?: VaccinationReturnsRequest,
  ): Promise<ReturnType<typeof VaccinationReturnsPageSchema.parse>>;
  historico(
    nav: TestBrowser,
    filtros?: VaccinationHistoryRequest,
  ): Promise<ReturnType<typeof VaccinationHistoryPageSchema.parse>>;
  conferir(
    nav: TestBrowser,
    direito: string,
    unidade?: string,
  ): Promise<ReturnType<typeof VaccinationDoseContextSchema.parse>>;
  /** Saldo físico, reservado e movimentos do lote na unidade. */
  estoque(
    loteId: string,
    unidade?: string,
  ): Promise<{ onHand: number; reserved: number; blocked: number; movimentos: number }>;
  /** Depois de o relógio andar, as sessões paradas expiram: gerente, aplicadora e recepção entram de novo. */
  entrarDeNovo(): Promise<void>;
  /** O mesmo para a administração da rede. */
  entrarAdmin(): Promise<void>;
  fechar(): Promise<void>;
}

const REGISTRO = { council: 'COREN', number: '123456', uf: 'al' };

export async function montarCentral(
  owner: PrismaClient,
  opcoesDoMundo: Parameters<typeof createTestApp>[0] = {},
): Promise<Central> {
  const t = await createTestApp(opcoesDoMundo);
  const net = await seedNetwork(owner, t.clock.now());
  const admin = new TestBrowser(t);
  // Quem tem segundo fator precisa do segredo no login seguinte.
  const segredos = new Map<string, string>();
  const entrar = async (quem: { email: string; password: string }) => {
    const nav = new TestBrowser(t);
    const { secret } = await signIn(nav, t.clock, { ...quem, secret: segredos.get(quem.email) });
    if (secret) segredos.set(quem.email, secret);
    return nav;
  };
  const doAdmin = { email: net.admin.email, password: PASSWORDS.adminNew };
  const primeiro = await signIn(admin, t.clock, {
    email: net.admin.email,
    password: net.admin.temporaryPassword,
    newPassword: PASSWORDS.adminNew,
  });
  if (primeiro.secret) segredos.set(net.admin.email, primeiro.secret);
  const gerente = await entrar(net.manager);
  const recepcao = await entrar(net.reception);
  const unidade = net.reception.unitId;
  const db: Central['db'] = (fn) => inTenant(owner, net.tenantId, fn);
  const unit = await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }));
  const outra = (
    await db((tx) =>
      tx.unit.findFirstOrThrow({ where: { legalEntityId: { not: unit.legalEntityId }, status: 'active' } }),
    )
  ).id;
  const papeis = await systemRoleIds(owner, net.tenantId);
  const navegadores = [admin, gerente, recepcao];
  /** A administração da rede com a sessão que vale agora (a última que entrou). */
  let doTopo = admin;
  const rede = () => doTopo;
  const registrar = async (id: string) =>
    expectStatus(await rede().put(`/users/${id}/professional-registry`, { registry: REGISTRO }), 200);
  const usuario: Central['usuario'] = async (papel, unitId, registro = false) => {
    const { created, browser, password } = await createUser(
      t,
      rede(),
      {
        memberships: [
          { roleId: papeis[papel], unitId: papel === 'network_admin' || papel === 'auditor' ? null : unitId },
        ],
      },
      { login: true },
    );
    if (registro) await registrar(created.user.id);
    navegadores.push(browser!);
    return { nav: browser!, id: created.user.id, email: created.user.email, password };
  };
  await registrar(net.manager.id);
  const aplicadora = await usuario('vaccinator', unidade, true);
  const familia = await semearFamilia(admin, 'A', t.clock.now());
  const sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
  // A linha do cartão: o pacote exige, e o calendário calcula por ela (influenza tem regra para adultos).
  const vacina = (await admin.get(`/vaccines/${sup.vacinaId}`)).body as { version: number };
  expectStatus(
    await admin.patch(`/vaccines/${sup.vacinaId}`, { version: vacina.version, cardGroup: 'influenza' }),
    200,
  );
  await semearComercial(admin, 'A', unidade, unit.legalEntityId, sup.vacinaId, familia);
  const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
  expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
  const ag = agendaDe(t.clock, unit.timezone);
  const parse = async <T>(res: Promise<request.Response>, schema: { parse(v: unknown): T }, status = 200) => {
    const r = await res;
    expectStatus(r, status);
    return schema.parse(r.body);
  };

  const c: Central = {
    owner,
    t,
    net,
    admin,
    gerente,
    aplicadora: aplicadora.nav,
    aplicadoraId: aplicadora.id,
    recepcao,
    unidade,
    outra,
    familia,
    sup,
    ag,
    db,
    usuario,
    async pessoa(over = {}) {
      const res = await rede().post('/patients', adulto(t.clock.now(), over), naUnidade(unidade));
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    },
    async venderPacote({ pessoaId, doses, intervalo = 30, pagar = true, unidades }) {
      const pacote = await parse(
        rede().post(
          '/vaccine-packages',
          {
            name: `Pacote de teste ${crypto.randomUUID().slice(0, 8)}`,
            ...(unidades ? { unitIds: unidades } : {}),
            items: [{ vaccineId: sup.vacinaId, doses, ...(intervalo ? { intervalDays: intervalo } : {}) }],
          },
          naUnidade(unidade),
        ),
        VaccinePackageDetailSchema,
        201,
      );
      expectStatus(
        await rede().post(
          '/sale-prices',
          { itemKind: 'package', itemId: pacote.id, unitId: null, price: '300.00' },
          naUnidade(unidade),
        ),
        201,
      );
      const rascunho = await parse(
        rede().post(
          '/sales',
          {
            unitId: unidade,
            payerPersonId: familia.maeId,
            items: [{ itemKind: 'package', itemId: pacote.id, beneficiaryPersonId: pessoaId, quantity: 1 }],
          },
          naUnidade(unidade),
        ),
        SaleSchema,
        201,
      );
      expectStatus(
        await rede().post(`/sales/${rascunho.id}/confirm`, { version: rascunho.version }, naUnidade(unidade)),
        200,
      );
      if (pagar)
        expectStatus(
          await rede().post(
            `/sales/${rascunho.id}/payments`,
            { method: 'cash', amount: '300.00', tendered: '300.00' },
            naUnidade(unidade),
          ),
          201,
        );
      const direitos = await parse(
        rede().get(`/dose-entitlements?unitId=${unidade}&saleId=${rascunho.id}`, soUnidade(unidade)),
        DoseEntitlementPageSchema,
      );
      return {
        vendaId: rascunho.id,
        direitos: direitos.items.sort((a, b) => a.doseIndex - b.doseIndex).map((d) => d.id),
      };
    },
    async agendar(pessoaId, direitos, startsAt) {
      const a = await parse(
        c.recepcao.post(
          '/appointments',
          {
            unitId: unidade,
            patientId: pessoaId,
            startsAt,
            items: direitos.map((entitlementId) => ({ entitlementId })),
          },
          naUnidade(unidade),
        ),
        AppointmentDetailSchema,
        201,
      );
      return { id: a.id, version: a.version };
    },
    opcoes: (nav, direito, onde = unidade) =>
      parse(
        nav.get(`/applications/options?unitId=${onde}&entitlementId=${direito}`, soUnidade(onde)),
        ApplicationOptionsSchema,
      ),
    async tentar(nav, direito, over = {}) {
      const onde = (over.unitId as string | undefined) ?? unidade;
      const o = await c.opcoes(nav, direito, onde);
      return nav.post(
        '/applications',
        {
          unitId: onde,
          entitlementId: direito,
          lotId: o.lots[0]?.lotId ?? sup.loteId,
          dose: 'D1' satisfies ApplicationDose,
          route: 'intramuscular',
          site: 'left_deltoid',
          screeningVersion: o.screening.version,
          screening: o.screening.questions.map((q) => ({
            questionId: q.id,
            answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
          })),
          ...(o.patient.isMinor ? { guardianId: o.patient.guardians![0]!.id } : {}),
          ...over,
        },
        naUnidade(onde),
      );
    },
    aplicar: (nav, direito, over) => parse(c.tentar(nav, direito, over), VaccineApplicationSchema, 201),
    fila: (nav, filtros = { unitId: unidade, period: 'all' }) =>
      parse(nav.post('/vaccination-center/doses/query', filtros), VaccinationQueuePageSchema),
    resumo: (nav, unitId = unidade) =>
      parse(nav.post('/vaccination-center/summary', { unitId }), VaccinationSummarySchema),
    retornos: (nav, filtros = { unitId: unidade, view: 'all' }) =>
      parse(nav.post('/vaccination-center/returns/query', filtros), VaccinationReturnsPageSchema),
    historico: (nav, filtros = { unitId: unidade }) =>
      parse(nav.post('/vaccination-center/applications/query', filtros), VaccinationHistoryPageSchema),
    conferir: (nav, direito, onde = unidade) =>
      parse(
        nav.get(`/vaccination-center/doses/${direito}?unitId=${onde}`, { csrf: true, ...soUnidade(onde) }),
        VaccinationDoseContextSchema,
      ),
    estoque: (loteId, onde = unidade) =>
      db(async (tx) => {
        const s = await tx.stockBalance.findFirst({ where: { unitId: onde, lotId: loteId } });
        return {
          onHand: s?.onHand ?? 0,
          reserved: s?.reserved ?? 0,
          blocked: s?.blocked ?? 0,
          movimentos: await tx.stockMovement.count({ where: { unitId: onde, lotId: loteId } }),
        };
      }),
    async entrarDeNovo() {
      c.gerente = await entrar(net.manager);
      c.recepcao = await entrar(net.reception);
      c.aplicadora = await entrar(aplicadora);
      navegadores.push(c.gerente, c.recepcao, c.aplicadora);
    },
    async entrarAdmin() {
      doTopo = await entrar(doAdmin);
      c.admin = doTopo;
      navegadores.push(c.admin);
    },
    async fechar() {
      expectNoInternalFields(navegadores.flatMap((n) => n.responses));
      await t.close();
    },
  };
  return c;
}

/** Quem usa a agenda precisa da grade da unidade aberta. */
export async function abrirAgenda(c: Central): Promise<void> {
  const res = await c.gerente.put(`/appointment-schedules/${c.unidade}`, GRADE, soUnidade(c.unidade));
  expectStatus(res, 200);
}
