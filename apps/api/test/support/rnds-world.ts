import {
  type ApplicationDose,
  ApplicationOptionsSchema,
  DoseEntitlementPageSchema,
  nfeAccessKeyCheckDigit,
  OfficialRecordApplicationPageSchema,
  type OfficialRecordDetail,
  OfficialRecordDetailSchema,
  type OfficialRecordOverview,
  OfficialRecordOverviewSchema,
  type OfficialRecordUnitSettings,
  OfficialRecordUnitSettingsSchema,
  SaleSchema,
  type VaccineApplication,
  VaccineApplicationSchema,
  VaccinePackageDetailSchema,
} from '@sl/contracts';
import type { Env } from '../../src/core/config/env.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import type { Response } from 'supertest';
import { signInAdmin, signInWith } from './admin.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from './auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from './auth-fixtures.js';
import { syntheticA1 } from './a1-fixture.js';
import { semearComercial } from './commerce.js';
import type { FakeRnds } from './fake-rnds.js';
import { chave, cnsValido, type Familia, semearFamilia } from './patients.js';
import { semearSuprimentos, type Suprimentos } from './supplies.js';

/** Números fictícios, só com o formato certo. */
export const CNES = { mcz: '7654321', rec: '7654322' } as const;
const SENHA_A1 = 'senha-sintetica';
/** HPV nonavalente e influenza trivalente: códigos oficiais com D1 na estratégia do serviço privado. */
export const HPV = '93';
export const FABRICANTE = '27880';

export interface Dose {
  readonly entitlementId: string;
  readonly saleId: string;
}

/**
 * Uma rede com tudo o que o envio ao DATASUS exige: CNES, certificado A1 sintético, credencial fictícia, códigos da
 * vacina e CNS de quem aplica e de quem recebe. O transmissor é o oficial, apontado para a RNDS falsa.
 */
export class RndsWorld {
  readonly professionalCns = cnsValido();
  childCns = '';
  private receipts = 910;

  private constructor(
    readonly owner: PrismaClient,
    readonly t: TestApp,
    readonly net: NetworkFixture,
    readonly admin: TestBrowser,
    readonly gerente: TestBrowser,
    readonly mcz: string,
    readonly rec: string,
    readonly familia: Familia,
    readonly sup: Suprimentos,
  ) {}

  static async create(owner: PrismaClient, rnds: FakeRnds, env: Partial<Env> = {}): Promise<RndsWorld> {
    const t = await createTestApp({
      env: {
        RNDS_PROVIDER: 'fhir',
        RNDS_ENVIRONMENT: 'homologation',
        RNDS_AUTH_URL: rnds.tokenUrl,
        RNDS_SERVICES_URL: rnds.servicesUrl,
        RNDS_CA_FILE: rnds.caFile,
        ...env,
      },
    });
    const net = await seedNetwork(owner, t.clock.now());
    const admin = await signInAdmin(t, net);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const [mcz, rec] = net.manager.unitIds as [string, string];
    const familia = await semearFamilia(admin, 'A', t.clock.now());
    const sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const w = new RndsWorld(owner, t, net, admin, gerente, mcz, rec, familia, sup);
    await semearComercial(admin, 'A', mcz, await w.companyOf(mcz), sup.vacinaId, familia);
    return w;
  }

  db<T>(fn: Parameters<typeof inTenant<T>>[2]): Promise<T> {
    return inTenant(this.owner, this.net.tenantId, fn);
  }

  close(): Promise<void> {
    return this.t.close();
  }

  private async companyOf(unitId: string): Promise<string> {
    return (await this.db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unitId } }))).legalEntityId;
  }

  queue() {
    return this.t.app.get(RndsQueueService).runOnce();
  }

  // ---------------------------------------------------------------- cadastro

  async setCnes(unitId: string, cnes: string): Promise<void> {
    expectStatus(await this.admin.patch(`/units/${unitId}`, { cnes }), 200);
  }

  async setProfessionalCns(cns: string | null): Promise<void> {
    expectStatus(
      await this.admin.put(`/users/${this.net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'AL', ...(cns ? { cns } : {}) },
      }),
      200,
    );
  }

  async setChildCns(cns = cnsValido()): Promise<string> {
    const { version } = (await this.admin.get(`/patients/${this.familia.filhoId}`)).body as { version: number };
    expectStatus(await this.admin.patch(`/patients/${this.familia.filhoId}`, { version, cns }), 200);
    this.childCns = cns;
    return cns;
  }

  setVaccineCode(vaccineId: string, sipniCode: string | null): Promise<unknown> {
    return this.db((tx) =>
      tx.vaccine.update({ where: { id: vaccineId }, data: { sipniCode, version: { increment: 1 } } }),
    );
  }

  setManufacturer(productId: string, rndsManufacturerCode: string | null): Promise<unknown> {
    return this.db((tx) =>
      tx.vaccineProduct.update({
        where: { id: productId },
        data: { rndsManufacturerCode, version: { increment: 1 } },
      }),
    );
  }

  /** O cadastro inteiro da vacina, da pessoa, do profissional e da unidade. */
  async completeRegistry(options: { childCns?: boolean } = {}): Promise<void> {
    await this.setCnes(this.mcz, CNES.mcz);
    await this.setProfessionalCns(this.professionalCns);
    if (options.childCns !== false) await this.setChildCns();
    await this.setVaccineCode(this.sup.vacinaId, HPV);
    await this.setManufacturer(this.sup.apresentacaoId, FABRICANTE);
  }

  // ---------------------------------------------------------------- canal

  async uploadCertificate(unitId: string, notAfter?: Date): Promise<void> {
    const legalEntityId = await this.companyOf(unitId);
    const { cnpj } = await this.db((tx) => tx.legalEntity.findUniqueOrThrow({ where: { id: legalEntityId } }));
    const pfx = syntheticA1({ cnpj, password: SENHA_A1, ...(notAfter ? { notAfter } : {}) });
    expectStatus(
      await this.admin.post(
        `/fiscal/settings/${legalEntityId}/certificate`,
        { pfxBase64: pfx.toString('base64'), password: SENHA_A1 },
        chave(),
      ),
      201,
    );
  }

  saveSettings(unitId: string, input: Record<string, unknown>): Promise<Response> {
    return this.admin.put(`/official-records/settings/${unitId}`, input, chave());
  }

  /** O caminho da tela: certificado, credencial, teste de conexão e só então ligar. */
  async enableUnit(
    unitId: string,
    cnes: string,
    requesterId = '99',
    certificateUntil?: Date,
  ): Promise<OfficialRecordUnitSettings> {
    await this.uploadCertificate(unitId, certificateUntil);
    const current = await this.db((tx) =>
      tx.rndsUnitSettings.findFirst({ where: { unitId, environment: this.t.env.RNDS_ENVIRONMENT } }),
    );
    const version = current ? { version: current.version } : {};
    let res = await this.saveSettings(unitId, { ...version, requesterId, authorizedCnes: cnes });
    expectStatus(res, 200);
    expectStatus(await this.admin.post(`/official-records/settings/${unitId}/test`), 200);
    const { credential } = OfficialRecordUnitSettingsSchema.parse(res.body);
    res = await this.saveSettings(unitId, {
      version: credential!.version,
      requesterId,
      authorizedCnes: cnes,
      sendsFrom: this.t.clock.now().toISOString(),
      enabled: true,
      soleSender: true,
    });
    expectStatus(res, 200);
    // A hora da aplicação é a do banco, e o relógio do teste corre adiantado (os logins o avançam): o início acompanha.
    await this.db(
      (tx) => tx.$executeRaw`UPDATE rnds_unit_settings SET sends_from = now() WHERE unit_id = ${unitId}::uuid`,
    );
    return OfficialRecordUnitSettingsSchema.parse(res.body);
  }

  /** Passa o tempo sem derrubar as sessões abertas. */
  async advance(ms: number): Promise<void> {
    this.t.clock.advance(ms);
    const later = new Date(this.t.clock.now().getTime() + 7 * 86_400_000);
    await this.db((tx) => tx.session.updateMany({ data: { idleExpiresAt: later, expiresAt: later } }));
  }

  // ---------------------------------------------------------------- venda e aplicação

  /** Outra vacina com preço e doses na unidade. */
  async vaccine(name: string, sipniCode: string, unitId = this.mcz): Promise<{ vaccineId: string; productId: string }> {
    const post = async <T>(path: string, body: object): Promise<T> => {
      const res = await this.admin.post(path, body, chave());
      expectStatus(res, 201);
      return res.body as T;
    };
    const { id: vaccineId } = await post<{ id: string }>('/vaccines', { name, route: 'intramuscular' });
    const { id: productId } = await post<{ id: string }>('/vaccine-products', {
      vaccineId,
      manufacturer: 'Fabricante Fictício',
      tradeName: `${name} produto`,
      anvisaRegistration: `10${String(++this.receipts).padStart(11, '0')}`,
      dosesPerVial: 1,
      vialsPerPack: 1,
    });
    await post('/sale-prices', { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '80.00' });
    await this.setVaccineCode(vaccineId, sipniCode);
    await this.setManufacturer(productId, FABRICANTE);
    await this.receive(productId, unitId);
    return { vaccineId, productId };
  }

  async receive(productId: string, unitId: string, lotNumber?: string): Promise<string> {
    this.receipts += 1;
    const number = this.receipts;
    const me = (await this.admin.get('/me')).body as { units: { id: string; legalEntityCnpj: string }[] };
    const first43 = `272611${this.sup.fornecedorCnpj}55001${String(number).padStart(9, '0')}112345678`;
    const day = (n: number) => new Date(this.t.clock.now().getTime() + n * 86_400_000).toISOString().slice(0, 10);
    const res = await this.admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId: this.sup.fornecedorId,
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number,
          series: 1,
          issuedOn: day(-1),
          issuerCnpj: this.sup.fornecedorCnpj,
          recipientCnpj: me.units.find((u) => u.id === unitId)!.legalEntityCnpj,
          total: '10.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Lote do teste do envio ao DATASUS',
        items: [
          {
            productId,
            commercialUnit: 'dose',
            quantity: 10,
            costs: { product: '10.00' },
            lots: [{ lotNumber: lotNumber ?? `LT${String(number)}`, expiresOn: day(300), doses: 10 }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { items: { lots: { lot: { id: string } }[] }[] }).items[0]!.lots[0]!.lot.id;
  }

  async package(vaccineId: string, doses: number): Promise<string> {
    const { version } = (await this.admin.get(`/vaccines/${vaccineId}`)).body as { version: number };
    expectStatus(await this.admin.patch(`/vaccines/${vaccineId}`, { version, cardGroup: 'hpv' }), 200);
    const res = await this.admin.post(
      '/vaccine-packages',
      { name: 'Pacote do envio', items: [{ vaccineId, doses, intervalDays: 30 }] },
      chave(),
    );
    expectStatus(res, 201);
    const { id } = VaccinePackageDetailSchema.parse(res.body);
    const price = { itemKind: 'package', itemId: id, unitId: null, price: '300.00' };
    expectStatus(await this.admin.post('/sale-prices', price, chave()), 201);
    const term = await this.admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await this.admin.post(`/package-terms/${(term.body as { id: string }).id}/publish`), 200);
    return id;
  }

  /** Venda paga na unidade, para a criança, com a mãe como responsável financeira. */
  async sell(items: { itemKind: 'vaccine' | 'package'; itemId: string }[], unitId = this.mcz): Promise<Dose[]> {
    const headers = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
    const res = await this.admin.post(
      '/sales',
      {
        unitId,
        payerPersonId: this.familia.maeId,
        items: items.map((i) => ({
          ...i,
          beneficiaryPersonId: this.familia.filhoId,
          quantity: 1,
          ...(i.itemKind === 'vaccine' ? { intent: 'immediate' } : {}),
        })),
      },
      headers(),
    );
    expectStatus(res, 201);
    const draft = SaleSchema.parse(res.body);
    const confirmed = await this.admin.post(`/sales/${draft.id}/confirm`, { version: draft.version }, headers());
    expectStatus(confirmed, 200);
    const amount = SaleSchema.parse(confirmed.body).openBalance;
    const paid = await this.admin.post(
      `/sales/${draft.id}/payments`,
      { method: 'cash', amount, tendered: amount },
      headers(),
    );
    expectStatus(paid, 201);
    const list = await this.admin.get(`/dose-entitlements?unitId=${unitId}&saleId=${draft.id}`, headers());
    return DoseEntitlementPageSchema.parse(list.body).items.map((d) => ({ entitlementId: d.id, saleId: draft.id }));
  }

  async options(entitlementId: string, unitId = this.mcz) {
    return ApplicationOptionsSchema.parse(
      (await this.gerente.get(`/applications/options?unitId=${unitId}&entitlementId=${entitlementId}`)).body,
    );
  }

  async applyRequest(
    entitlementId: string,
    input: { unitId?: string; dose?: ApplicationDose; ria?: object | null } = {},
  ): Promise<object> {
    const unitId = input.unitId ?? this.mcz;
    const o = await this.options(entitlementId, unitId);
    return {
      unitId,
      entitlementId,
      lotId: o.lots[0]!.lotId,
      dose: input.dose ?? 'D1',
      route: 'intramuscular',
      site: 'left_vastus_lateralis',
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
      guardianId: this.familia.maeId,
      ...(input.ria === null ? {} : { ria: input.ria ?? { group: '000210', maternal: '1' } }),
    };
  }

  async apply(...args: Parameters<RndsWorld['applyRequest']>): Promise<VaccineApplication> {
    const res = await this.gerente.post('/applications', await this.applyRequest(...args), chave());
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  }

  /** Vende e aplica uma dose da vacina da semente. */
  async dose(input: Parameters<RndsWorld['applyRequest']>[1] = {}): Promise<VaccineApplication> {
    const [dose] = await this.sell([{ itemKind: 'vaccine', itemId: this.sup.vacinaId }]);
    return this.apply(dose!.entitlementId, input);
  }

  // ---------------------------------------------------------------- tela

  async overview(body: object = {}, nav = this.gerente): Promise<OfficialRecordOverview> {
    const res = await nav.post('/official-records/overview', body);
    expectStatus(res, 200);
    return OfficialRecordOverviewSchema.parse(res.body);
  }

  async list(body: object = {}, nav = this.gerente) {
    const res = await nav.post('/official-records/applications/search', body);
    expectStatus(res, 200);
    return OfficialRecordApplicationPageSchema.parse(res.body);
  }

  async detail(id: string, nav = this.gerente): Promise<OfficialRecordDetail> {
    const res = await nav.get(`/official-records/applications/${id}`);
    expectStatus(res, 200);
    return OfficialRecordDetailSchema.parse(res.body);
  }

  resume(id: string, mode: 'retry' | 'check', nav = this.gerente): Promise<Response> {
    return nav.post(`/official-records/applications/${id}/resume`, { mode }, chave());
  }

  decide(id: string, body: object, nav = this.admin): Promise<Response> {
    return nav.post(
      `/official-records/applications/${id}/decision`,
      { reason: 'Conferência do registro fictício', confirm: true, ...body },
      chave(),
    );
  }

  /** O que a tentativa de envio nunca pode mudar: estoque, direito, pacote, cobrança e nota. */
  effects() {
    return this.db(async (tx) => ({
      stock: await tx.stockMovement.count(),
      balance: await tx.stockBalance.aggregate({ _sum: { onHand: true } }),
      entitlements: await tx.doseEntitlement.groupBy({ by: ['status'], _count: true, orderBy: { status: 'asc' } }),
      payments: await tx.salePayment.count(),
      fiscal: await tx.fiscalDocument.count(),
      titles: await tx.financeTitle.count(),
    }));
  }
}
