import {
  CrmContactListPageSchema,
  CrmContactPageSchema,
  CrmContactSchema,
  type CrmContactListItem,
  PatientConsentsSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const DIA = 24 * 60 * 60 * 1000;

/** M11 modo A (ADR-0017): a lista de contatos da recepção, pelo cartão de vacinas e pelo consentimento (sl_test). */
describe('CRM: lista de contatos da recepção (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let outra: string;
  let familia: Familia;
  let sup: Suprimentos;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    [unidade, outra] = [net.manager.unitIds[0]!, net.manager.unitIds[1]!];
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    // A vacina de teste passa a ser da linha da gripe (anual, a partir dos 6 meses).
    const vacina = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(
      await admin.patch(`/vaccines/${sup.vacinaId}`, { version: vacina.version, cardGroup: 'influenza' }),
      200,
    );
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const na = (unitId: string) => ({ headers: { ...chave().headers, 'X-Unit-Id': unitId } });
  const lista = async (nav: TestBrowser, list: 'purchased' | 'offers', unitId = unidade, extra = '') => {
    const res = await nav.get(`/crm/contact-list?unitId=${unitId}&list=${list}${extra}`, {
      csrf: true,
      headers: { 'X-Unit-Id': unitId },
    });
    expectStatus(res, 200);
    return CrmContactListPageSchema.parse(res.body);
  };
  const de = (page: { items: CrmContactListItem[] }, personId: string) =>
    page.items.find((i) => i.person.id === personId);
  const contato = (nav: TestBrowser, corpo: object, unitId = unidade) =>
    nav.post(
      '/crm/contacts',
      { unitId, list: 'offers', channel: 'phone_call', groups: ['influenza'], ...corpo },
      na(unitId),
    );

  /** Termo publicado da finalidade nova (C4); sem ele, ninguém autoriza as ofertas. */
  const termoDeOfertas = async () => {
    const draft = await admin.post('/consent-terms', {
      purpose: 'vaccine_history_offers',
      body: 'Autorizo lembretes e ofertas pelo meu histórico de vacinas. Texto de teste, sem validade jurídica.',
    });
    expectStatus(draft, 201);
    const id = (draft.body as { id: string }).id;
    expectStatus(await admin.post(`/consent-terms/${id}/publish`), 200);
    return id;
  };
  /** Adulto com o consentimento das ofertas (o próprio titular), cadastrado na unidade indicada. */
  const adultoComOfertas = async (termId: string, unitId = unidade, channels = ['whatsapp', 'phone_call']) => {
    const corpo = adulto(t.clock.now(), {
      initialConsents: [
        { purpose: 'vaccine_history_offers', channels, termId, givenBy: 'self', method: 'verbal_in_person' },
      ],
    });
    const res = await admin.post('/patients', corpo, na(unitId));
    expectStatus(res, 201);
    return { id: (res.body as { id: string }).id, nome: corpo.fullName };
  };

  it('oportunidades: pelo cadastro (ADR-0043), na unidade da pessoa, com o preço, sem o que ela já tomou', async () => {
    expect((await lista(admin, 'offers')).items).toEqual([]);
    const termo = await termoDeOfertas();
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: sup.vacinaId, unitId: null, price: '150.00' },
        chave(),
      ),
      201,
    );
    const ana = await adultoComOfertas(termo);
    // Sem registro de consentimento: o cadastro autoriza todos os canais com contato (ADR-0043).
    const semRegistro = await admin.post('/patients', adulto(t.clock.now()), na(unidade));
    expectStatus(semRegistro, 201);
    const semRegistroId = (semRegistro.body as { id: string }).id;
    // Cadastrada só como responsável (não é paciente): não entra na lista.
    expectStatus(await admin.post('/patients', adulto(t.clock.now(), { isPatient: false }), na(unidade)), 201);
    const recife = await adultoComOfertas(termo, outra);

    let page = await lista(admin, 'offers');
    expect(page.scheduleVersion).toMatch(/SBIm/);
    expect(page.items.map((i) => i.person.id).sort()).toEqual([ana.id, semRegistroId].sort());
    expect(de(page, semRegistroId)).toMatchObject({
      contact: { personId: semRegistroId, relation: 'self', email: null },
      channels: ['whatsapp', 'sms', 'phone_call'],
    });
    const item = de(page, ana.id)!;
    expect(item).toMatchObject({
      person: { name: ana.nome, age: 35 },
      contact: { personId: ana.id, relation: 'self', email: null },
      channels: ['whatsapp', 'phone_call'],
      lastContact: null,
    });
    expect(item.contact.phones).toEqual([{ number: '+5582988771122', whatsapp: true }]);
    const gripe = item.lines.find((l) => l.group === 'influenza')!;
    expect(gripe).toMatchObject({ dose: 'DA', purchased: [] });
    expect(gripe.prices.map((p) => [p.vaccineId, p.price])).toEqual([[sup.vacinaId, '150.00']]);
    expect(JSON.stringify(page)).not.toMatch(/cpf/i);
    // C9: sem aplicação nem venda, vale a unidade do cadastro.
    expect((await lista(admin, 'offers', outra)).items.map((i) => i.person.id)).toEqual([recife.id]);
    // Filtro por linha do cartão.
    expect((await lista(admin, 'offers', unidade, '&group=influenza')).items[0]!.lines.map((l) => l.group)).toEqual([
      'influenza',
    ]);

    // A gripe tomada em outro local tira a linha; anulada, a linha volta.
    const dose = await admin.post(
      `/patients/${ana.id}/external-doses`,
      {
        vaccineName: 'Gripe',
        cardGroup: 'influenza',
        dose: 'DA',
        appliedOn: new Date(t.clock.now().getTime() - 7 * DIA).toISOString().slice(0, 10),
        place: 'public_network',
        source: 'declared',
      },
      chave(),
    );
    expectStatus(dose, 201);
    page = await lista(admin, 'offers');
    expect(de(page, ana.id)?.lines.some((l) => l.group === 'influenza') ?? false).toBe(false);
    expectStatus(
      await admin.post(
        `/external-doses/${(dose.body as { id: string }).id}/void`,
        { reason: 'Registrada na pessoa errada' },
        chave(),
      ),
      200,
    );
    expect(de(await lista(admin, 'offers'), ana.id)!.lines.some((l) => l.group === 'influenza')).toBe(true);
  });

  it('contato: canal e linhas conferidos; alcançada sai por 30 dias; "não quer mais receber" revoga a finalidade', async () => {
    const termo = await termoDeOfertas();
    const ana = await adultoComOfertas(termo);
    await lista(admin, 'offers');

    expectProblem(
      await contato(admin, { personId: ana.id, channel: 'email', outcome: 'no_answer' }),
      422,
      'crm.channel_not_allowed',
    );
    expectProblem(
      await contato(admin, { personId: ana.id, outcome: 'no_answer', groups: ['bcg'] }),
      400,
      'validation_failed',
    );
    // Não atendeu: continua na lista, com o último contato.
    const naoAtendeu = await contato(admin, { personId: ana.id, outcome: 'no_answer' });
    expectStatus(naoAtendeu, 201);
    expect(CrmContactSchema.parse(naoAtendeu.body)).toMatchObject({
      person: { personId: ana.id, name: ana.nome },
      contacted: { personId: ana.id, relation: 'self' },
      outcome: 'no_answer',
      consentRevoked: false,
      created: { userId: net.admin.id },
    });
    expect(de(await lista(admin, 'offers'), ana.id)!.lastContact).toMatchObject({ outcome: 'no_answer' });

    // A Recepção (MFA opcional) trabalha a lista: "vai à unidade" a tira das duas listas por 30 dias.
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expect(de(await lista(recepcao, 'offers'), ana.id)).toBeDefined();
    expectStatus(await contato(recepcao, { personId: ana.id, channel: 'whatsapp', outcome: 'will_come' }), 201);
    expect(de(await lista(admin, 'offers'), ana.id)).toBeUndefined();
    expectProblem(await contato(admin, { personId: ana.id, outcome: 'no_answer' }), 409, 'crm.not_in_list');
    // As sessões não duram 29 dias: a Recepção entra de novo (sem MFA) a cada salto do relógio.
    t.clock.advance(29 * DIA);
    let rita = await signInWith(t, net.reception.email, net.reception.password);
    expect(de(await lista(rita, 'offers'), ana.id)).toBeUndefined();
    t.clock.advance(2 * DIA);
    rita = await signInWith(t, net.reception.email, net.reception.password);
    expect(de(await lista(rita, 'offers'), ana.id)!.lastContact).toMatchObject({
      outcome: 'will_come',
      channel: 'whatsapp',
    });

    // Histórico da unidade, do mais novo ao mais antigo.
    const historico = await rita.get(`/crm/contacts?unitId=${unidade}&personId=${ana.id}`, {
      headers: { 'X-Unit-Id': unidade },
    });
    expectStatus(historico, 200);
    expect(CrmContactPageSchema.parse(historico.body).items.map((c) => c.outcome)).toEqual(['will_come', 'no_answer']);

    // "Não quer mais receber": a finalidade inteira é revogada, pelo fluxo do M02, e a pessoa sai de vez.
    const saiu = await contato(rita, { personId: ana.id, outcome: 'opted_out' });
    expectStatus(saiu, 201);
    expect(CrmContactSchema.parse(saiu.body).consentRevoked).toBe(true);
    const consentimentos = PatientConsentsSchema.parse((await rita.get(`/patients/${ana.id}/consents`)).body);
    expect(consentimentos.history[0]).toMatchObject({
      purpose: 'vaccine_history_offers',
      channels: [],
      origin: 'crm_contact',
    });
    expect(de(await lista(rita, 'offers'), ana.id)).toBeUndefined();
    expectProblem(await contato(rita, { personId: ana.id, outcome: 'no_answer' }), 409, 'crm.not_in_list');
    expectNoInternalFields(rita.responses);

    // Auditoria: a leitura e os contatos sem nomes e sem as linhas do cartão.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'crm.' } }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.filter((e) => e.action === 'crm.contact_registered').map((e) => e.changes)).toEqual([
      { list: 'offers', channel: 'phone_call', outcome: 'no_answer', consentRevoked: false },
      { list: 'offers', channel: 'whatsapp', outcome: 'will_come', consentRevoked: false },
      { list: 'offers', channel: 'phone_call', outcome: 'opted_out', consentRevoked: true },
    ]);
    expect(eventos.find((e) => e.action === 'crm.contact_list_viewed')).toMatchObject({
      entityType: 'unit',
      entityId: unidade,
      changes: { list: 'offers', results: 1 },
    });
    expect(JSON.stringify(eventos)).not.toContain(ana.nome);
    expect(JSON.stringify(eventos)).not.toContain('influenza');
    expectNoInternalFields(recepcao.responses);
  });

  it('C-23 (G12): anular o registro — o autor em 24 horas, depois o Gerente; volta à lista e fica no histórico', async () => {
    const termo = await termoDeOfertas();
    const bia = await adultoComOfertas(termo);
    await lista(admin, 'offers');
    const anular = (nav: TestBrowser, id: string, reason: string = 'wrong_person') =>
      nav.post(`/crm/contacts/${id}/void`, { reason }, na(unidade));

    let recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const veio = CrmContactSchema.parse(
      (await contato(recepcao, { personId: bia.id, channel: 'whatsapp', outcome: 'will_come' })).body,
    );
    expect(de(await lista(admin, 'offers'), bia.id)).toBeUndefined();
    expectProblem(await anular(recepcao, veio.id, 'outro'), 400, 'validation_failed');
    // O autor anula o próprio no prazo: a pessoa volta à lista, sem o contato anulado como último.
    const res = await anular(recepcao, veio.id);
    expectStatus(res, 200);
    const anulado = CrmContactSchema.parse(res.body);
    expect(anulado.voided).toMatchObject({ reason: 'wrong_person', userId: net.reception.id });
    expect(de(await lista(admin, 'offers'), bia.id)?.lastContact ?? null).toBeNull();
    expect(CrmContactSchema.parse((await anular(recepcao, veio.id, 'duplicate')).body).voided).toEqual(anulado.voided);

    // Passadas 24 horas, só o Gerente.
    const semResposta = CrmContactSchema.parse(
      (await contato(recepcao, { personId: bia.id, outcome: 'no_answer' })).body,
    );
    t.clock.advance(DIA + 60_000);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await anular(recepcao, semResposta.id, 'wrong_outcome'), 403, 'crm.void_not_allowed');
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await anular(gerente, semResposta.id, 'wrong_outcome'), 200);

    // "Não quer mais receber" anulado: a revogação não volta (só pela autorização do titular).
    expectStatus(await contato(recepcao, { personId: bia.id, outcome: 'opted_out' }), 201);
    const historico = CrmContactPageSchema.parse(
      (await recepcao.get(`/crm/contacts?unitId=${unidade}&personId=${bia.id}`, na(unidade))).body,
    ).items;
    expectStatus(await anular(recepcao, historico[0]!.id, 'wrong_person'), 200);
    expect(de(await lista(recepcao, 'offers'), bia.id)).toBeUndefined();
    const depois = CrmContactPageSchema.parse(
      (await recepcao.get(`/crm/contacts?unitId=${unidade}&personId=${bia.id}`, na(unidade))).body,
    ).items;
    expect(depois.map((c) => [c.outcome, c.voided?.reason ?? null])).toEqual([
      ['opted_out', 'wrong_person'],
      ['no_answer', 'wrong_outcome'],
      ['will_come', 'wrong_person'],
    ]);
    expect(depois[0]!.consentRevoked).toBe(true);

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'crm.contact_voided' }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => (e.changes as { byAuthor: boolean; reason: string }).byAuthor)).toEqual([
      true,
      false,
      true,
    ]);
    expect(JSON.stringify(eventos)).not.toContain(bia.nome);
    expectNoInternalFields(recepcao.responses);
  });

  it('doses compradas: o direito pendente da unidade, com a mãe que autorizou; some das oportunidades', async () => {
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } })))
      .legalEntityId;
    // Venda paga de 2 doses (agendar) para o filho de 4 anos, na unidade.
    await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);

    const page = await lista(admin, 'purchased');
    const filho = de(page, familia.filhoId)!;
    expect(filho).toMatchObject({
      contact: { personId: familia.maeId, name: familia.nomeMae, relation: 'guardian' },
      channels: ['whatsapp'],
    });
    expect(filho.contact.phones).toEqual([{ number: '+5582988776655', whatsapp: true }]);
    const gripe = filho.lines.find((l) => l.group === 'influenza')!;
    expect(gripe.prices).toEqual([]);
    expect(gripe.purchased.map((d) => d.doseIndex)).toEqual([1, 2]);
    // Outra unidade não vê as doses vendidas aqui.
    expect(de(await lista(admin, 'purchased', outra), familia.filhoId)).toBeUndefined();

    // Com o consentimento das ofertas, o filho entra nas oportunidades, mas sem a gripe, que já foi comprada.
    const termo = await termoDeOfertas();
    expectStatus(
      await admin.post(
        `/patients/${familia.filhoId}/consents`,
        {
          purpose: 'vaccine_history_offers',
          channels: ['whatsapp'],
          termId: termo,
          givenBy: 'guardian',
          givenByGuardianId: familia.maeId,
          method: 'verbal_in_person',
        },
        chave(),
      ),
      201,
    );
    const ofertas = de(await lista(admin, 'offers'), familia.filhoId);
    expect(ofertas?.lines.some((l) => l.group === 'influenza') ?? false).toBe(false);

    // Contato pela lista de doses compradas: quem atendeu é a mãe.
    const res = await contato(admin, {
      personId: familia.filhoId,
      list: 'purchased',
      channel: 'whatsapp',
      outcome: 'bought',
    });
    expectStatus(res, 201);
    expect(CrmContactSchema.parse(res.body).contacted).toMatchObject({ personId: familia.maeId, relation: 'guardian' });
  });
  it('pelo cadastro (ADR-0043): o menor sem registro é contatado pela mãe; "não quer mais receber" grava o pedido', async () => {
    const antes = PatientConsentsSchema.parse((await admin.get(`/patients/${familia.filhoId}/consents`)).body);
    expect(antes.history.some((h) => h.purpose === 'vaccine_history_offers')).toBe(false);
    // C9: sem aplicação nem venda, vale a unidade do cadastro (a da sessão que cadastrou a família).
    let onde = unidade;
    let filho: CrmContactListItem | undefined;
    for (const u of net.units) {
      filho = de(await lista(admin, 'offers', u.id), familia.filhoId);
      if (filho) {
        onde = u.id;
        break;
      }
    }
    expect(filho).toMatchObject({ contact: { personId: familia.maeId, relation: 'guardian' } });
    if (!filho) return;
    expect(filho.channels).toContain('whatsapp');

    const saiu = await contato(
      admin,
      { personId: familia.filhoId, channel: 'whatsapp', groups: [filho.lines[0]!.group], outcome: 'opted_out' },
      onde,
    );
    expectStatus(saiu, 201);
    expect(CrmContactSchema.parse(saiu.body)).toMatchObject({
      consentRevoked: true,
      contacted: { personId: familia.maeId, relation: 'guardian' },
    });
    const depois = PatientConsentsSchema.parse((await admin.get(`/patients/${familia.filhoId}/consents`)).body);
    expect(depois.history[0]).toMatchObject({
      purpose: 'vaccine_history_offers',
      channels: [],
      givenBy: 'self',
      origin: 'crm_contact',
    });
    expect(depois.current.filter((c) => c.purpose === 'vaccine_history_offers').every((c) => !c.authorized)).toBe(true);
    expect(de(await lista(admin, 'offers', onde), familia.filhoId)).toBeUndefined();
    expectProblem(
      await contato(admin, { personId: familia.filhoId, channel: 'whatsapp', outcome: 'no_answer' }, onde),
      409,
      'crm.not_in_list',
    );
  });
});
