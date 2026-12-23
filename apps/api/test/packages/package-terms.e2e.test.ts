import {
  PACKAGE_TERM_MODEL_BODY,
  type PackageContractList,
  PackageContractListSchema,
  type PackagePartiesInput,
  type PackageTermPendencyCode,
  type PackageTermPrint,
  PackageTermPrintSchema,
  PackageTermSettingsSchema,
  type PackageTermView,
  PackageTermViewSchema,
  PatientSchema,
  type Sale,
  SaleSchema,
  VaccinePackageDetailSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/core/prisma/prisma.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PackageTermsService } from '../../src/modules/package-terms/package-terms.service.js';
import {
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { adulto, chave, cpfValido, nascidoHa } from '../support/patients.js';

/**
 * ADR-0065: quem contrata, quem representa, quem paga e quem assume a dívida de cada pacote, e o termo montado com o
 * cadastro. A parte do servidor dos oito testes pedidos pelo proprietário (dados fictícios, convites simulados).
 */
describe('Contratação e termo do pacote (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  /** Duas unidades de CNPJ diferente. */
  let mcz: string;
  let ssa: string;
  let pacote: string;

  const em = (unidade: string) => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const NINGUEM: PackagePartiesInput = {
    contractorPersonId: null,
    legalRepresentativePersonId: null,
    debtAssumedByPersonId: null,
  };
  const formatado = (cpf: string) => cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  const telefone = (n: number) => [{ number: `82 98877-${String(n).padStart(4, '0')}`, whatsapp: true }];

  const pessoa = async (over: Record<string, unknown> = {}) => {
    const corpo = adulto(t.clock.now(), over);
    const res = await admin.post('/patients', corpo, em(mcz));
    expectStatus(res, 201);
    return { id: PatientSchema.parse(res.body).id, cpf: corpo.cpf, nome: corpo.fullName };
  };
  const crianca = async (guardians: object[], over: Record<string, unknown> = {}) => {
    const res = await admin.post(
      '/patients',
      {
        fullName: 'Lia Criança Fictícia',
        birthDate: nascidoHa(3, t.clock.now()),
        sex: 'female',
        cpfPending: true,
        guardians,
        ...over,
      },
      em(mcz),
    );
    expectStatus(res, 201);
    return PatientSchema.parse(res.body);
  };
  const vinculo = (guardianId: string, relationship: string, isLegal: boolean, isFinancial: boolean) => ({
    guardianId,
    relationship,
    isLegal,
    isFinancial,
  });

  const orcar = async (
    unidade: string,
    payerPersonId: string,
    beneficiaryPersonId: string,
    parties?: PackagePartiesInput | null,
  ): Promise<Sale> => {
    const res = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId,
        items: [
          {
            itemKind: 'package',
            itemId: pacote,
            beneficiaryPersonId,
            quantity: 1,
            ...(parties === undefined ? {} : { parties }),
          },
        ],
      },
      em(unidade),
    );
    expectStatus(res, 201);
    return SaleSchema.parse(res.body);
  };
  const confirmar = async (venda: Sale) => {
    const res = await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, em(venda.unitId));
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  const abrirCaixa = async (unidade: string) => {
    const caixa = await admin.post(
      '/finance/accounts',
      { kind: 'cash_register', name: 'Caixa', unitId: unidade },
      chave(),
    );
    expectStatus(caixa, 201);
    const registerId = (caixa.body as { id: string }).id;
    expectStatus(
      await admin.post('/cash/sessions', { unitId: unidade, registerId, countedAmount: '0.00' }, em(unidade)),
      201,
    );
  };
  const pagar = async (venda: Sale) =>
    expectStatus(
      await admin.post(
        `/sales/${venda.id}/payments`,
        { method: 'cash', amount: venda.total, tendered: venda.total },
        em(venda.unitId),
      ),
      201,
    );
  const caminho = (v: Sale) => `/sales/${v.id}/items/${v.items[0]!.id}`;
  const termo = async (v: Sale): Promise<PackageTermView> => {
    const res = await admin.get(`${caminho(v)}/term`, em(v.unitId));
    expectStatus(res, 200);
    return PackageTermViewSchema.parse(res.body);
  };
  const escolher = (v: Sale, parties: PackagePartiesInput, version: number) =>
    admin.put(`${caminho(v)}/parties`, { parties, version }, em(v.unitId));
  const imprimir = async (v: Sale, documentId: string | null = null): Promise<PackageTermPrint> => {
    const res = await admin.post(`${caminho(v)}/term/print`, { documentId }, em(v.unitId));
    expectStatus(res, 200);
    return PackageTermPrintSchema.parse(res.body);
  };
  const enviar = (v: Sale, fingerprint: string) => admin.post(`${caminho(v)}/term/send`, { fingerprint }, em(v.unitId));
  const codigos = (v: PackageTermView): PackageTermPendencyCode[] => v.pendencies.map((p) => p.code);
  const dadosDaUnidade = async (unidade: string) => {
    const atual = PackageTermSettingsSchema.parse((await admin.get('/package-term-settings')).body).units.find(
      (u) => u.unitId === unidade,
    )!;
    expectStatus(
      await admin.put(`/package-term-settings/${unidade}`, {
        representativeUserId: net.admin.id,
        representativeRole: 'Administração',
        contactPhone: '82 3333-4455',
        contactEmail: 'unidade@exemplo.test',
        version: atual.version,
      }),
      200,
    );
  };
  /** O provedor confirma a assinatura (simulado): não existe rota para isto. */
  const assinar = (documentId: string, role: 'contractor' | 'clinic' | 'financial_guardian') =>
    runInTenantTransaction(t.app.get(PrismaService), { tenantId: net.tenantId }, (tx) =>
      t.app.get(PackageTermsService).recordSignature(tx, {
        tenantId: net.tenantId,
        documentId,
        role,
        receipt: `comprovante simulado ${role}`,
        signedAt: t.clock.now(),
      }),
    );

  beforeAll(() => {
    owner = createOwnerClient();
  });
  const preparar = async (env?: Parameters<typeof createTestApp>[0]) => {
    t = await createTestApp(env);
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = unitId(net, 'MCZ-01');
    ssa = unitId(net, 'SSA-01');
    await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.updateMany({
        data: { street: 'Rua Fictícia', number: '10', district: 'Centro', postalCode: '57000000' },
      }),
    );
    const vacina = await admin.post(
      '/vaccines',
      { name: 'Influenza de teste', route: 'intramuscular', cardGroup: 'influenza' },
      chave(),
    );
    expectStatus(vacina, 201);
    const vacinaId = (vacina.body as { id: string }).id;
    const criado = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote Fictício', items: [{ vaccineId: vacinaId, doses: 2, intervalDays: 30 }], usageMonths: 12 },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    for (const [itemKind, itemId, price] of [
      ['vaccine', vacinaId, '150.00'],
      ['package', pacote, '250.00'],
    ]) {
      expectStatus(await admin.post('/sale-prices', { itemKind, itemId, unitId: null, price }, chave()), 201);
    }
    const rascunho = await admin.post('/package-terms', { body: PACKAGE_TERM_MODEL_BODY });
    expectStatus(rascunho, 201);
    expectStatus(await admin.post(`/package-terms/${(rascunho.body as { id: string }).id}/publish`), 200);
  };
  beforeEach(() => preparar());
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('teste 1: o adulto é beneficiário, contratante e pagador, sem repetir a identificação', async () => {
    const ana = await pessoa({ phones: telefone(1001) });
    const venda = await orcar(mcz, ana.id, ana.id, { ...NINGUEM, contractorPersonId: ana.id });
    expect(venda.items[0]!.package!.parties).toMatchObject({ contractor: { personId: ana.id }, version: 1 });

    // Orçamento: prévia identificada, sem número, com o CPF mascarado na tela e no papel.
    let v = await termo(venda);
    expect(v.content).toMatchObject({ saleNumber: null, saleDate: null, startsOn: null, endsOn: null });
    expect(v.content.lines).toEqual([
      { vaccineName: 'Influenza de teste', doses: 2, unitPrice: '125.00', subtotal: '250.00' },
    ]);
    expect(codigos(v)).toContain('sale_not_confirmed');
    const rascunho = await imprimir(venda);
    expect(rascunho.kind).toBe('draft');
    expect(JSON.stringify([rascunho, v])).not.toContain(formatado(ana.cpf));

    await dadosDaUnidade(mcz);
    await abrirCaixa(mcz);
    const vendida = await confirmar(venda);
    expect(codigos(await termo(vendida))).toEqual(['payment_missing']);
    await pagar(vendida);
    v = await termo(vendida);
    expect(v.pendencies).toEqual([]);
    expect(v.content).toMatchObject({
      saleNumber: vendida.number,
      contractor: { personId: ana.id },
      payerIfDifferent: null,
      debtor: 'contractor',
      financialGuardian: null,
      legalRepresentative: null,
      officialModel: true,
      payments: [
        {
          method: 'cash',
          amount: '250.00',
          installments: 1,
          installmentAmount: '250.00',
          firstInstallmentAmount: null,
        },
      ],
      paymentSharedWithSale: null,
    });
    expect(v.content.startsOn).toBe(v.content.saleDate);
    expect(v.content.endsOn! > v.content.startsOn!).toBe(true);
    // Um convite para a pessoa e outro para a clínica, com o destino mascarado.
    expect(v.signers.map((s) => [s.role, s.destination])).toEqual([
      ['contractor', '(82) •••••-1001'],
      ['clinic', 'a•••@rede-demo.test'],
    ]);
    const papel = await imprimir(vendida);
    expect(papel).toMatchObject({ kind: 'original', status: null });
    expect(papel.content.contractor!.document).toBe(formatado(ana.cpf));
    expect(papel.content.body).not.toContain('{{');
    // A tela nunca traz o CPF aberto; a impressão fica na auditoria, sem dado pessoal.
    expect(JSON.stringify(v)).not.toContain(formatado(ana.cpf));
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { startsWith: 'package_' } },
        select: { action: true, changes: true },
      }),
    );
    // As escolhas feitas no orçamento e de quem foi o documento impresso ficam na trilha, só com ids.
    expect(eventos.filter((e) => e.action !== 'package_term.drafted' && e.action !== 'package_term.published')).toEqual(
      expect.arrayContaining([
        {
          action: 'package_contract.parties_set',
          changes: {
            saleId: venda.id,
            before: NINGUEM,
            after: { ...NINGUEM, contractorPersonId: ana.id },
          },
        },
        {
          action: 'package_term.printed',
          changes: { saleId: venda.id, kind: 'original', status: null, personIds: [ana.id] },
        },
        {
          action: 'package_term.printed',
          changes: { saleId: venda.id, kind: 'draft', status: null, personIds: [] },
        },
      ]),
    );
    expect(JSON.stringify(eventos)).not.toMatch(new RegExp(`${ana.nome}|${ana.cpf}|98877`));
  });

  it('teste 2: a criança com a mesma pessoa nos dois papéis não repete cadastro nem assinatura', async () => {
    const mae = await pessoa({ phones: telefone(2001) });
    const filha = await crianca([vinculo(mae.id, 'mother', true, true)]);
    const venda = await orcar(mcz, mae.id, filha.id, {
      contractorPersonId: mae.id,
      legalRepresentativePersonId: mae.id,
      // A tela pode mandar a mesma pessoa nos três: vira uma identificação só.
      debtAssumedByPersonId: mae.id,
    });
    expect(venda.items[0]!.package!.parties).toMatchObject({
      contractor: { personId: mae.id },
      legalRepresentative: { personId: mae.id },
      debtAssumedBy: null,
    });
    await dadosDaUnidade(mcz);
    const v = await termo(venda);
    expect(v.content).toMatchObject({
      debtor: 'contractor',
      financialGuardian: null,
      legalRepresentative: { personId: mae.id, relationship: 'mother' },
      beneficiary: { personId: filha.id, birthDate: filha.birthDate },
    });
    expect(v.signers.map((s) => s.role)).toEqual(['contractor', 'clinic']);
  });

  it('teste 3: o avô que só paga não vira devedor; quando assume a dívida, é identificado e convidado', async () => {
    const mae = await pessoa({ phones: telefone(3001) });
    const avo = await pessoa({ phones: telefone(3002), sex: 'male' });
    const filho = await crianca([vinculo(mae.id, 'mother', true, false), vinculo(avo.id, 'grandparent', false, true)]);
    await dadosDaUnidade(mcz);
    const so = { contractorPersonId: mae.id, legalRepresentativePersonId: mae.id, debtAssumedByPersonId: null };
    const venda = await orcar(mcz, avo.id, filho.id, so);

    let v = await termo(venda);
    expect(v.content).toMatchObject({ payerIfDifferent: avo.nome, debtor: 'contractor', financialGuardian: null });
    // A cláusula 1 sai com a razão social da empresa que vendeu, sem campo por preencher.
    expect(v.content.body).toContain(`A ${v.content.unit.corporateName} (Clínica)`);
    expect(v.content.body).not.toContain('{{');
    expect(v.signers.map((s) => s.role)).toEqual(['contractor', 'clinic']);

    // A escolha expressa, com a versão conferida.
    expectProblem(await escolher(venda, { ...so, debtAssumedByPersonId: avo.id }, 0), 409, 'resource.version_conflict');
    const res = await escolher(venda, { ...so, debtAssumedByPersonId: avo.id }, 1);
    expectStatus(res, 200);
    v = PackageTermViewSchema.parse(res.body);
    // O mesmo orçamento aberto em outra tela, com as escolhas antigas: avisa em vez de apagar o devedor escolhido.
    expect(v.saleVersion).toBe(venda.version + 1);
    const outraTela = await admin.patch(
      `/sales/${venda.id}`,
      {
        version: venda.version,
        payerPersonId: avo.id,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: filho.id, quantity: 1, parties: so }],
      },
      em(mcz),
    );
    expectProblem(outraTela, 409, 'resource.version_conflict');
    expect(v).toMatchObject({ partiesVersion: 2, content: { debtor: 'financial_guardian' } });
    expect(v.content.financialGuardian!.personId).toBe(avo.id);
    expect(v.signers.map((s) => [s.role, s.destination])).toEqual([
      ['contractor', '(82) •••••-3001'],
      ['clinic', 'a•••@rede-demo.test'],
      ['financial_guardian', '(82) •••••-3002'],
    ]);
    const vendida = await confirmar({ ...venda, version: v.saleVersion });
    const papel = await imprimir(vendida);
    expect(papel.content.financialGuardian!.document).toBe(formatado(avo.cpf));
    // Mudar a escolha neste pacote não muda o cadastro da família.
    const ficha = PatientSchema.parse((await admin.get(`/patients/${filho.id}`, em(mcz))).body);
    expect(ficha.guardians.map((g) => [g.guardian.id, g.isLegal, g.isFinancial])).toEqual([
      [mae.id, true, false],
      [avo.id, false, true],
    ]);
  });

  it('teste 4: dois representantes ativos, um vínculo encerrado e homônimos não se confundem', async () => {
    const mae = await pessoa({ phones: telefone(4001) });
    const pai = await pessoa({ phones: telefone(4002), sex: 'male', fullName: 'José Homônimo Fictício' });
    const outro = await pessoa({
      phones: telefone(4003),
      sex: 'male',
      fullName: 'José Homônimo Fictício',
      acknowledgedDuplicateIds: [pai.id],
    });
    const tutor = await pessoa({ phones: telefone(4004) });
    const filho = await crianca([
      vinculo(mae.id, 'mother', true, true),
      vinculo(pai.id, 'father', true, true),
      vinculo(tutor.id, 'tutor', true, false),
    ]);
    const encerrado = filho.guardians.find((g) => g.guardian.id === tutor.id)!;
    expectStatus(
      await admin.post(`/patients/${filho.id}/guardians/${encerrado.id}/end`, { reason: 'Tutela encerrada' }, em(mcz)),
      200,
    );
    // Sem escolha, o termo pede a escolha: não usa o primeiro da lista.
    const venda = await orcar(mcz, mae.id, filho.id);
    const v = await termo(venda);
    expect(v.parties).toEqual(NINGUEM);
    expect(codigos(v)).toEqual(expect.arrayContaining(['contractor_missing', 'legal_representative_missing']));
    // O vínculo encerrado e o homônimo sem vínculo são recusados; o pai certo entra.
    for (const errado of [tutor.id, outro.id]) {
      const recusa = expectProblem(
        await escolher(venda, { ...NINGUEM, contractorPersonId: mae.id, legalRepresentativePersonId: errado }, 0),
        400,
        'validation_failed',
      );
      expect(recusa.errors?.[0]?.path).toBe('parties.legalRepresentativePersonId');
    }
    const certo = await escolher(
      venda,
      { ...NINGUEM, contractorPersonId: mae.id, legalRepresentativePersonId: pai.id },
      0,
    );
    expectStatus(certo, 200);
    expect(PackageTermViewSchema.parse(certo.body).content.legalRepresentative).toMatchObject({
      personId: pai.id,
      relationship: 'father',
    });
    // Vínculo encerrado depois da escolha: a venda segue, e o termo aponta o que rever.
    const doPai = filho.guardians.find((g) => g.guardian.id === pai.id)!;
    expectStatus(
      await admin.post(`/patients/${filho.id}/guardians/${doPai.id}/end`, { reason: 'Encerrado no teste' }, em(mcz)),
      200,
    );
    expect(codigos(await termo(venda))).toContain('legal_representative_invalid');
    const salva = await admin.patch(
      `/sales/${venda.id}`,
      {
        version: SaleSchema.parse((await admin.get(`/sales/${venda.id}`, em(mcz))).body).version,
        payerPersonId: mae.id,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: filho.id, quantity: 1 }],
      },
      em(mcz),
    );
    // A tela antiga não envia as partes: as gravadas ficam.
    expectStatus(salva, 200);
    expect(SaleSchema.parse(salva.body).items[0]!.package!.parties).toMatchObject({
      contractor: { personId: mae.id },
      legalRepresentative: { personId: pai.id },
    });
  });

  it('teste 5: irmãos com responsáveis diferentes, em duas unidades, não misturam dados, totais, CNPJ nem convites', async () => {
    const mae = await pessoa({ phones: telefone(5001) });
    const pai = await pessoa({ phones: telefone(5002), sex: 'male' });
    const avo = await pessoa({ phones: telefone(5003) });
    const lia = await crianca([vinculo(mae.id, 'mother', true, false), vinculo(pai.id, 'father', false, true)]);
    const leo = await crianca([vinculo(mae.id, 'mother', true, false), vinculo(avo.id, 'grandparent', false, true)], {
      fullName: 'Leo Criança Fictícia',
    });
    await dadosDaUnidade(mcz);
    await dadosDaUnidade(ssa);
    const base = { contractorPersonId: mae.id, legalRepresentativePersonId: mae.id };
    // Preços diferentes em cada unidade: o total de uma venda não aparece na outra.
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'package', itemId: pacote, unitId: ssa, price: '280.00' }, chave()),
      201,
    );
    const daLia = await confirmar(await orcar(mcz, pai.id, lia.id, { ...base, debtAssumedByPersonId: pai.id }));
    const doLeo = await confirmar(await orcar(ssa, avo.id, leo.id, { ...base, debtAssumedByPersonId: avo.id }));
    const [a, b] = [await termo(daLia), await termo(doLeo)];
    expect(a.content.unit.cnpj).not.toBe(b.content.unit.cnpj);
    expect(a.content.unit.corporateName).not.toBe(b.content.unit.corporateName);
    expect([a.content.total, a.content.lines.map((l) => l.subtotal)]).toEqual(['250.00', ['250.00']]);
    expect([b.content.total, b.content.lines.map((l) => l.subtotal)]).toEqual(['280.00', ['280.00']]);
    expect([a.content.beneficiary.personId, a.content.financialGuardian!.personId]).toEqual([lia.id, pai.id]);
    expect([b.content.beneficiary.personId, b.content.financialGuardian!.personId]).toEqual([leo.id, avo.id]);
    expect(a.signers.find((s) => s.role === 'financial_guardian')!.destination).toBe('(82) •••••-5002');
    expect(b.signers.find((s) => s.role === 'financial_guardian')!.destination).toBe('(82) •••••-5003');
    // O item de uma venda não abre pela outra.
    expectProblem(
      await admin.get(`/sales/${daLia.id}/items/${doLeo.items[0]!.id}/term`, em(mcz)),
      404,
      'resource.not_found',
    );

    // "Ver pacotes e termos": cada ficha só com o que é dela; a recepção de uma unidade não vê a outra.
    const lista = async (nav: TestBrowser, id: string): Promise<PackageContractList> => {
      const res = await nav.get(`/patients/${id}/package-contracts`, em(mcz));
      expectStatus(res, 200);
      return PackageContractListSchema.parse(res.body);
    };
    expect((await lista(admin, lia.id)).items.map((i) => [i.saleId, i.roles])).toEqual([[daLia.id, ['beneficiary']]]);
    expect((await lista(admin, avo.id)).items.map((i) => [i.saleId, i.roles])).toEqual([
      [doLeo.id, ['payer', 'financial_guardian']],
    ]);
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expect((await lista(recepcao, mae.id)).items.map((i) => [i.saleId, i.roles])).toEqual([[daLia.id, ['contractor']]]);
    expectProblem(await recepcao.get(`${caminho(doLeo)}/term`, em(mcz)), 404, 'resource.not_found');
    expectProblem(
      await recepcao.put(`${caminho(doLeo)}/parties`, { parties: NINGUEM, version: 1 }, em(mcz)),
      404,
      'resource.not_found',
    );
    expectProblem(await recepcao.get('/package-term-settings', em(mcz)), 403, 'access.forbidden');
    // Quem vacina lê a ficha, mas não os dados comerciais do termo.
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser: vacinador } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.vaccinator, unitId: mcz }] },
      { login: true },
    );
    expectProblem(await vacinador!.get(`${caminho(daLia)}/term`, em(mcz)), 403, 'access.forbidden');
  });

  it('teste 6: cadastro incompleto vira pendência exata do termo, sem impedir a venda', async () => {
    // Ficha antiga, importada sem CPF nem telefone (o cadastro de hoje não deixa criar assim).
    const semCpf = await pessoa({ phones: telefone(6000) });
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.update({
        where: { id: semCpf.id },
        data: {
          cpfIndex: null,
          cpfCiphertext: null,
          phone1: null,
          phone1Whatsapp: false,
          version: { increment: 1 },
        },
      }),
    );
    const menor = await crianca([vinculo((await pessoa({ phones: telefone(6001) })).id, 'mother', true, true)], {
      birthDate: nascidoHa(16, t.clock.now()),
    });
    const venda = await orcar(mcz, (await pessoa({ phones: telefone(6002) })).id, semCpf.id, {
      ...NINGUEM,
      contractorPersonId: semCpf.id,
    });
    const v = await termo(venda);
    expect(v.pendencies.find((p) => p.code === 'contractor_document_missing')).toMatchObject({
      label: 'Falta o CPF do contratante',
      target: 'person',
      personId: semCpf.id,
      blocks: 'print',
    });
    expect(v.pendencies.find((p) => p.code === 'contractor_contact_missing')).toMatchObject({ blocks: 'send' });
    // O menor não contrata nem assume a dívida.
    const recusa = expectProblem(
      await escolher(
        venda,
        { contractorPersonId: menor.id, legalRepresentativePersonId: null, debtAssumedByPersonId: menor.id },
        1,
      ),
      400,
      'validation_failed',
    );
    expect(recusa.errors?.map((e) => e.path)).toContain('parties.contractorPersonId');
    // Item comum não aceita partes, e o termo sem conferência não é enviado.
    const vendida = await confirmar(venda);
    const erro = expectProblem(await enviar(vendida, 'qualquer'), 422, 'package_term.incomplete');
    expect(erro.errors?.map((e) => e.path)).toContain('contractor_document_missing');
    expect((await imprimir(vendida)).kind).toBe('incomplete');
  });

  it('teste 7: corrige pela venda, envia, aponta a mudança posterior, reemite e reimprime o assinado igual', async () => {
    const mae = await pessoa({ phones: telefone(7001) });
    const avo = await pessoa({ phones: telefone(7001), sex: 'male' });
    const filho = await crianca([vinculo(mae.id, 'mother', true, true), vinculo(avo.id, 'grandparent', false, true)]);
    await dadosDaUnidade(mcz);
    await abrirCaixa(mcz);
    const partes = {
      contractorPersonId: mae.id,
      legalRepresentativePersonId: mae.id,
      debtAssumedByPersonId: avo.id,
    };
    const venda = await confirmar(await orcar(mcz, avo.id, filho.id, partes));
    await pagar(venda);
    // Os dois com o mesmo WhatsApp: o convite de um não vai para o contato do outro.
    let v = await termo(venda);
    expect(codigos(v)).toEqual(['signers_same_contact']);
    const trocarTelefone = async (id: string, numero: number) => {
      const ficha = PatientSchema.parse((await admin.get(`/patients/${id}`, em(mcz))).body);
      expectStatus(
        await admin.patch(`/patients/${id}`, { version: ficha.version, phones: telefone(numero) }, em(mcz)),
        200,
      );
    };
    await trocarTelefone(avo.id, 7002);
    // A prévia antiga não serve mais, e a tela mostra o que mudou depois da conferência.
    expectProblem(await enviar(venda, v.fingerprint), 409, 'package_term.changed');
    v = await termo(venda);
    expect([v.pendencies, v.changedSinceReview]).toEqual([[], ['Contato do responsável financeiro']]);

    const mesmaChave = em(mcz);
    const envio = () => admin.post(`${caminho(venda)}/term/send`, { fingerprint: v.fingerprint }, mesmaChave);
    const primeiro = await envio();
    expectStatus(primeiro, 200);
    const enviado = PackageTermViewSchema.parse(primeiro.body);
    // O duplo clique com a mesma chave não cria outro documento.
    expect(PackageTermViewSchema.parse((await envio()).body).document!.id).toBe(enviado.document!.id);
    // Nem duas pessoas ao mesmo tempo, com chaves diferentes: um documento valendo por pacote.
    const juntos = await Promise.all([enviar(venda, v.fingerprint), enviar(venda, v.fingerprint)]);
    for (const outro of juntos) expectProblem(outro, 409, 'package_term.locked');
    expect(enviado.document).toMatchObject({ status: 'sent', changedSince: [] });
    expectProblem(await escolher(venda, partes, enviado.partiesVersion), 409, 'package_term.locked');
    expect(SaleSchema.parse((await admin.get(`/sales/${venda.id}`, em(mcz))).body).items[0]!.package!.term).toBe(
      'sent',
    );

    // Contato trocado depois do envio: aparece, e nada é trocado em silêncio.
    await trocarTelefone(avo.id, 7003);
    v = await termo(venda);
    expect(v.document!.changedSince).toEqual(['Contato do responsável financeiro']);
    expect(v.signers.find((s) => s.role === 'financial_guardian')!.destination).toBe('(82) •••••-7002');
    const antigo = enviado.document!.id;
    const cancelado = await admin.post(
      `${caminho(venda)}/term/cancel`,
      { documentId: antigo, reason: 'Telefone trocado' },
      em(mcz),
    );
    expectStatus(cancelado, 200);
    v = PackageTermViewSchema.parse(cancelado.body);
    expect([v.document, v.history.map((d) => [d.id, d.status, d.cancelled!.reason])]).toEqual([
      null,
      [[antigo, 'cancelled', 'Telefone trocado']],
    ]);
    expect(await assinar(antigo, 'contractor')).toEqual({ signed: false });

    const reenvio = await enviar(venda, v.fingerprint);
    expectStatus(reenvio, 200);
    const novo = PackageTermViewSchema.parse(reenvio.body).document!.id;
    const original = await imprimir(venda, novo);
    expect(original.content.financialGuardian!.document).toBe(formatado(avo.cpf));
    expect(await assinar(novo, 'contractor')).toEqual({ signed: false });
    expect(await assinar(novo, 'financial_guardian')).toEqual({ signed: false });
    expect(await assinar(novo, 'clinic')).toEqual({ signed: true });
    expectProblem(
      await admin.post(`${caminho(venda)}/term/cancel`, { documentId: novo, reason: 'Não pode mais' }, em(mcz)),
      409,
      'package_term.not_cancellable',
    );

    // Depois de assinado, muda o nome e o telefone: a reimpressão sai igual, com os dados da época.
    await trocarTelefone(mae.id, 7009);
    const ficha = PatientSchema.parse((await admin.get(`/patients/${mae.id}`, em(mcz))).body);
    expectStatus(
      await admin.patch(`/patients/${mae.id}`, { version: ficha.version, fullName: 'Nome Trocado Fictício' }, em(mcz)),
      200,
    );
    const assinado = await imprimir(venda, novo);
    expect(assinado).toMatchObject({ kind: 'original', status: 'signed' });
    expect(JSON.stringify(assinado.content)).toBe(JSON.stringify(original.content));
    expect(assinado.sha256).toBe(original.sha256);
    expect(assinado.signers.every((s) => s.signedAt !== null)).toBe(true);
    // Sem número pedido, sai o mesmo assinado (é o que a tela antiga também abre).
    expect((await imprimir(venda)).sha256).toBe(original.sha256);
    // O banco não deixa trocar o documento, quem assina nem as escolhas.
    const naBase = (sql: string) =>
      dbError(
        runInTenantTransaction(t.app.get(PrismaService), { tenantId: net.tenantId }, (tx) => tx.$executeRawUnsafe(sql)),
      );
    expect(await naBase(`UPDATE package_term_documents SET status = 'cancelled' WHERE id = '${novo}'`)).toContain(
      'package_term_document_frozen',
    );
    expect(await naBase(`UPDATE package_term_signers SET signed_at = now() WHERE document_id = '${novo}'`)).toContain(
      'package_term_signer_frozen',
    );
    expect(
      await naBase(
        `INSERT INTO package_term_signers (tenant_id, document_id, role, person_id, channel, destination_hint)
         VALUES ('${net.tenantId}', '${antigo}', 'contractor', '${avo.id}', 'email', 'x')`,
      ),
    ).toContain('package_term_signer_late');
    expect(await naBase(`UPDATE package_contracts SET version = version + 1`)).toContain('package_contract_locked');
    expect(await naBase(`DELETE FROM package_term_documents`)).toMatch(/permission denied/);
  });

  it('sem provedor contratado o envio fica indisponível e a impressão segue', async () => {
    await t.close();
    await preparar({ env: { SIGNATURE_PROVIDER: 'disabled' } });
    const ana = await pessoa({ phones: telefone(8001) });
    const venda = await confirmar(await orcar(mcz, ana.id, ana.id, { ...NINGUEM, contractorPersonId: ana.id }));
    const v = await termo(venda);
    expect(v.signature).toBe('unavailable');
    expectProblem(await enviar(venda, v.fingerprint), 409, 'package_term.signature_unavailable');
    expect((await imprimir(venda)).content.contractor!.name).toBe(ana.nome);
  });

  it('o papel com o CPF usa o mesmo limite de "Mostrar completo", também para quem é do Caixa', async () => {
    const ana = await pessoa({ phones: telefone(8101) });
    const beto = await pessoa({ phones: telefone(8102), sex: 'male' });
    const venda = await confirmar(
      await orcar(mcz, ana.id, ana.id, {
        ...NINGUEM,
        contractorPersonId: ana.id,
        debtAssumedByPersonId: beto.id,
      }),
    );
    await inTenant(owner, net.tenantId, (tx) =>
      tx.tenant.updateMany({ data: { identifierRevealsPerHour: 5, identifierRevealsPerDay: 10 } }),
    );
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: papeis.cashier, unitId: mcz }] },
      { login: true },
    );
    const caixa = browser!;
    const papel = () => caixa.post(`${caminho(venda)}/term/print`, { documentId: null }, em(mcz));
    // Cada folha mostra dois documentos: cabem duas (quatro) e a terceira passa de cinco.
    for (let i = 0; i < 2; i++) expectStatus(await papel(), 200);
    const recusa = await papel();
    expectProblem(recusa, 429, 'patient.usage_limit_reached');
    expect(JSON.stringify(recusa.body)).not.toContain(formatado(ana.cpf));
    // A tela continua abrindo: ela não traz o documento completo.
    expectStatus(await caixa.get(`${caminho(venda)}/term`, em(mcz)), 200);
    const recusas = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.usage_limit_reached' }, select: { outcome: true } }),
    );
    expect(recusas).toEqual([{ outcome: 'denied' }]);
  });

  it('cancelar doses não muda o que foi contratado, e cancelar o pacote derruba os convites', async () => {
    const ana = await pessoa({ phones: telefone(8201) });
    const escolha = { ...NINGUEM, contractorPersonId: ana.id };
    await dadosDaUnidade(mcz);
    await abrirCaixa(mcz);
    const venda = await confirmar(await orcar(mcz, ana.id, ana.id, escolha));
    await pagar(venda);
    const item = venda.items[0]!;
    const doses = await inTenant(owner, net.tenantId, (tx) =>
      tx.doseEntitlement.findMany({ where: { saleItemId: item.id }, orderBy: { doseIndex: 'desc' } }),
    );
    // Uma dose cancelada e devolvida depois da venda (como a aprovação grava).
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.doseEntitlement.update({
        where: { id: doses[0]!.id },
        data: { status: 'cancelled', cancelledAt: t.clock.now(), cancelledBy: net.admin.id },
      });
      await tx.saleItem.update({ where: { id: item.id }, data: { total: '150.00' } });
    });
    const v = await termo(venda);
    expect(v.content.lines).toEqual([
      { vaccineName: 'Influenza de teste', doses: 2, unitPrice: '125.00', subtotal: '250.00' },
    ]);
    expect(v.content.total).toBe('250.00');
    expect(codigos(v)).toContain('package_doses_cancelled');
    expect((await imprimir(venda)).content.total).toBe('250.00');

    // Outra venda, ainda sem pagamento, com o termo enviado antes de o caixa receber: cancelar a venda cancela o envio.
    const outra = await confirmar(await orcar(mcz, ana.id, ana.id, escolha));
    await inTenant(owner, net.tenantId, async (tx) => {
      const documento = await tx.packageTermDocument.create({
        data: {
          tenantId: net.tenantId,
          saleItemId: outra.items[0]!.id,
          unitId: mcz,
          provider: 'simulated',
          contentSealed: new Uint8Array([1]),
          contentSha256: 'a'.repeat(64),
          review: {},
          sentBy: net.admin.id,
        },
      });
      await tx.packageTermSigner.create({
        data: {
          tenantId: net.tenantId,
          documentId: documento.id,
          role: 'contractor',
          personId: ana.id,
          channel: 'email',
          destinationHint: 'a•••@exemplo.test',
        },
      });
    });
    expectStatus(
      await admin.post(`/sales/${outra.id}/cancel`, { version: outra.version, reason: 'Desistiu' }, em(mcz)),
      200,
    );
    const [documento] = await inTenant(owner, net.tenantId, (tx) =>
      tx.packageTermDocument.findMany({ where: { saleItemId: outra.items[0]!.id } }),
    );
    expect(documento).toMatchObject({ status: 'cancelled', cancelReason: 'O pacote foi cancelado na venda' });
    expect(await assinar(documento!.id, 'contractor')).toEqual({ signed: false });
  });

  it('dois cadastros da mesma pessoa, unificados depois da escolha, viram uma identificação só', async () => {
    const mae = await pessoa({ phones: telefone(8301) });
    const repetida = await pessoa({ phones: telefone(8302) });
    const filha = await crianca([vinculo(mae.id, 'mother', true, true)]);
    await dadosDaUnidade(mcz);
    const venda = await orcar(mcz, mae.id, filha.id, {
      contractorPersonId: mae.id,
      legalRepresentativePersonId: mae.id,
      debtAssumedByPersonId: repetida.id,
    });
    expect((await termo(venda)).content.debtor).toBe('financial_guardian');
    const ficha = PatientSchema.parse((await admin.get(`/patients/${repetida.id}`, em(mcz))).body);
    expectStatus(
      await admin.post(
        `/patients/${repetida.id}/inactivate`,
        { reason: 'duplicate', duplicateOfId: mae.id, version: ficha.version },
        em(mcz),
      ),
      200,
    );
    const v = await termo(venda);
    expect(v.content).toMatchObject({
      contractor: { personId: mae.id },
      debtor: 'contractor',
      financialGuardian: null,
    });
    expect(v.parties.debtAssumedByPersonId).toBeNull();
    expect(v.signers.map((s) => s.role)).toEqual(['contractor', 'clinic']);
    expect(codigos(v)).toEqual(['sale_not_confirmed']);
  });

  it('adulto com curador não contrata por si, e quem saiu da unidade não assina por ela', async () => {
    const curador = await pessoa({ phones: telefone(8401) });
    const beto = await pessoa({ phones: telefone(8402), sex: 'male' });
    const ficha = PatientSchema.parse((await admin.get(`/patients/${beto.id}`, em(mcz))).body);
    expectStatus(
      await admin.post(
        `/patients/${beto.id}/guardians`,
        { ...vinculo(curador.id, 'curator', true, false), version: ficha.version },
        em(mcz),
      ),
      201,
    );
    await dadosDaUnidade(mcz);
    const venda = await orcar(mcz, beto.id, beto.id, { ...NINGUEM, contractorPersonId: beto.id });
    let v = await termo(venda);
    expect(codigos(v)).toEqual(['sale_not_confirmed', 'contractor_represented', 'legal_representative_missing']);
    // A pessoa da equipe perde o acesso à unidade: o termo pede outro representante.
    const papeis = await systemRoleIds(owner, net.tenantId);
    const { created } = await createUser(t, admin, { memberships: [{ roleId: papeis.reception, unitId: mcz }] });
    const { user } = created;
    const atual = PackageTermSettingsSchema.parse((await admin.get('/package-term-settings')).body).units.find(
      (u) => u.unitId === mcz,
    )!;
    expectStatus(
      await admin.put(`/package-term-settings/${mcz}`, {
        representativeUserId: user.id,
        representativeRole: 'Recepção',
        contactPhone: '82 3333-4455',
        contactEmail: null,
        version: atual.version,
      }),
      200,
    );
    expect(codigos(await termo(venda))).not.toContain('clinic_representative_missing');
    await inTenant(owner, net.tenantId, (tx) =>
      tx.membership.updateMany({ where: { userId: user.id }, data: { unitId: ssa } }),
    );
    v = await termo(venda);
    expect(codigos(v)).toContain('clinic_representative_missing');
    expect(v.content.clinicRepresentative).toBeNull();
  });

  it('o item comum recusa as partes, e `null` limpa a escolha', async () => {
    const ana = await pessoa({ phones: telefone(9001), cpf: cpfValido() });
    const res = await admin.post(
      '/sales',
      {
        unitId: mcz,
        payerPersonId: ana.id,
        items: [
          {
            itemKind: 'vaccine',
            itemId: pacote,
            beneficiaryPersonId: ana.id,
            quantity: 1,
            intent: 'immediate',
            parties: { ...NINGUEM, contractorPersonId: ana.id },
          },
        ],
      },
      em(mcz),
    );
    expectProblem(res, 400, 'validation_failed');
    // `null` limpa a escolha; a ausência a mantém (teste 4).
    const venda = await orcar(mcz, ana.id, ana.id, { ...NINGUEM, contractorPersonId: ana.id });
    const limpa = await admin.patch(
      `/sales/${venda.id}`,
      {
        version: venda.version,
        payerPersonId: ana.id,
        items: [{ itemKind: 'package', itemId: pacote, beneficiaryPersonId: ana.id, quantity: 1, parties: null }],
      },
      em(mcz),
    );
    expectStatus(limpa, 200);
    expect(SaleSchema.parse(limpa.body).items[0]!.package!.parties).toBeUndefined();
  });
});
