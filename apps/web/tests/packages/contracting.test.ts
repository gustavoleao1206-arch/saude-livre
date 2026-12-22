// ADR-0065: a contratação na API fictícia, com as mesmas funções de montagem da API real. Os oito testes da
// especificação rodam contra o banco em apps/api/test/packages/package-terms.e2e.test.ts.
import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { asCart, quote } from "@/features/sales/quick-sale-model";
import {
  choiceMissing,
  choiceRequest,
  oneClickChoice,
  savedChoice,
  withContractor,
} from "@/features/packages/contract/choice";
import { createPatientsMock } from "@/mocks/patients/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createPackageTermMock, packageTermControls, signTermMock } from "@/mocks/packages/terms";
import { admin, reception } from "../commerce/fixtures";
import { contractSale, db, family, person, setupContracting } from "./contracting-fixtures";

let fixture: Awaited<ReturnType<typeof setupContracting>>;
beforeEach(async () => {
  fixture = await setupContracting();
});
const terms = () => createPackageTermMock(admin());
const both = (id: string) => ({ contractorPersonId: id, legalRepresentativePersonId: id });
const suggestions = async (id: string) => C.packagePartySuggestions(await createPatientsMock(admin()).get(id));

it("o cadastro só sugere: com dois representantes não há preenchimento de um clique", async () => {
  expect(oneClickChoice(family.clara, await suggestions(family.clara))).toBeNull();
  const only = oneClickChoice(family.davi, await suggestions(family.davi))!;
  expect(only).toMatchObject({
    contractor: { personId: family.ana },
    legalRepresentative: { personId: family.ana },
    debtAssumedBy: null,
  });
  expect(choiceRequest(only, family.davi)).toEqual({ ...both(family.ana), debtAssumedByPersonId: null });
  // A escolha é de quem recebe as doses: não acompanha outro beneficiário.
  expect(choiceRequest(only, family.clara)).toBeNull();
  const self = oneClickChoice(family.ana, await suggestions(family.ana))!;
  expect(choiceRequest(self, family.ana)).toEqual({
    contractorPersonId: family.ana,
    legalRepresentativePersonId: null,
    debtAssumedByPersonId: null,
  });
});
it("trocar quem contrata leva o representante junto só quando não há dúvida", async () => {
  const clara = await suggestions(family.clara);
  const empty = { beneficiaryId: family.clara, contractor: null, legalRepresentative: null, debtAssumedBy: null };
  const bruno = withContractor(empty, { personId: family.bruno, name: "Bruno" }, clara);
  expect(bruno.legalRepresentative?.personId).toBe(family.bruno);
  // Outra pessoa contrata: o representante já escolhido fica; sem escolha, a tela pergunta.
  const eva = { personId: family.eva, name: "Eva" };
  expect(withContractor(bruno, eva, clara).legalRepresentative?.personId).toBe(family.bruno);
  const asked = withContractor(empty, eva, clara);
  expect(asked.legalRepresentative).toBeNull();
  expect(choiceMissing(asked, clara)).toBe("Falta escolher quem representa");
  // Escolhido à parte, o representante não muda sozinho quando o outro responsável legal passa a contratar.
  const ana = { personId: family.ana, name: "Ana" };
  const apart = { ...withContractor(bruno, eva, clara), contractor: eva };
  expect(withContractor(apart, ana, clara).legalRepresentative?.personId).toBe(family.bruno);
  expect(withContractor(bruno, ana, clara).legalRepresentative?.personId).toBe(family.ana);
  // O vínculo terminou depois da escolha: volta a faltar, com o nome de quem era.
  const ended = { ...clara, legalRepresentatives: clara.legalRepresentatives.filter((l) => l.personId === family.ana) };
  expect(choiceMissing(bruno, ended)).toMatch(/^O vínculo legal de Bruno.* não vale mais/);
  // Quem assumia a dívida e passa a contratar não aparece duas vezes.
  expect(withContractor({ ...bruno, debtAssumedBy: eva }, eva, clara).debtAssumedBy).toBeNull();
});
it("o rascunho regravado mantém as escolhas; a tela anterior não as envia e nada se perde", async () => {
  const { sales } = fixture;
  const { sale } = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.eva,
    parties: both(family.ana),
    confirm: false,
  });
  const prices = (await sales.currentPrices({ unitId: sale.unitId })).items;
  const old = quote(asCart(sale), prices, "10.00", sale.unitId).input!;
  expect(old.items[0]).not.toHaveProperty("parties");
  const saved = await sales.update(sale.id, { ...old, version: sale.version });
  expect(saved.items[0]!.id).not.toBe(sale.items[0]!.id);
  expect(savedChoice(saved.items[0]!)).toEqual(savedChoice(sale.items[0]!));
  // Com a tela nova, a escolha vai no pedido; sem escolha, limpa.
  const cart = asCart(saved);
  expect(quote(cart, prices, "10.00", sale.unitId, true).input!.items[0]!.parties).toEqual({
    ...both(family.ana),
    debtAssumedByPersonId: null,
  });
  cart.rows[0]!.parties = null;
  const cleared = await sales.update(sale.id, {
    ...quote(cart, prices, "10.00", sale.unitId, true).input!,
    version: saved.version,
  });
  expect(savedChoice(cleared.items[0]!)).toBeNull();
});
it("recusa representante sem vínculo, vínculo encerrado, contratante menor e escolha em item comum", async () => {
  const create = (parties: C.PackagePartiesRequest) =>
    contractSale(fixture, { beneficiary: family.clara, payer: family.ana, parties, confirm: false });
  await expect(create({ contractorPersonId: family.ana, legalRepresentativePersonId: family.eva })).rejects.toThrow();
  await expect(create({ contractorPersonId: family.davi })).rejects.toThrow();
  const clara = await createPatientsMock(admin()).get(family.clara);
  const father = clara.guardians.find((g) => g.guardian.id === family.bruno)!;
  await createPatientsMock(admin()).endGuardian(family.clara, father.id, { reason: "Encerrado no teste" });
  await expect(create(both(family.bruno))).rejects.toThrow();
  expect((await suggestions(family.clara)).legalRepresentatives.map((l) => l.personId)).toEqual([family.ana]);
});
it("orçamento é prévia sem número; o pagador que só paga não vira devedor nem recebe convite", async () => {
  const { sale, itemId } = await contractSale(fixture, {
    beneficiary: family.clara,
    payer: family.eva,
    parties: both(family.ana),
    confirm: false,
  });
  const draft = await terms().view(sale.id, itemId);
  expect(draft.content).toMatchObject({
    saleNumber: null,
    startsOn: null,
    debtor: "contractor",
    financialGuardian: null,
  });
  expect(draft.content.payerIfDifferent).toBe(person(family.eva).fullName);
  expect(draft.signers.map((s) => s.role)).toEqual(["contractor", "clinic"]);
  expect(draft.pendencies.map((p) => p.code)).toEqual(["sale_not_confirmed"]);
  expect((await terms().print(sale.id, itemId)).kind).toBe("draft");
  const assumed = await terms().parties(sale.id, itemId, {
    version: draft.partiesVersion,
    parties: { ...draft.parties, debtAssumedByPersonId: family.eva },
  });
  expect(assumed.content).toMatchObject({ debtor: "financial_guardian", financialGuardian: { personId: family.eva } });
  expect(assumed.signers.map((s) => s.role)).toEqual(["contractor", "clinic", "financial_guardian"]);
});
it("a tela mascara o CPF; só o papel da venda confirmada traz o número completo", async () => {
  const { sale, itemId } = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.ana,
    parties: both(family.ana),
  });
  const cpf = C.formatCpf(person(family.ana).cpf!);
  const view = await terms().view(sale.id, itemId);
  expect(view.pendencies).toEqual([]);
  expect(JSON.stringify(view)).not.toContain(cpf);
  expect(JSON.stringify(view)).not.toContain(person(family.ana).phones[0]!.number);
  const paper = await terms().print(sale.id, itemId);
  expect(paper.kind).toBe("original");
  expect(paper.content.contractor!.document).toBe(cpf);
  expect(view.content.endsOn).toBe("2027-11-14");
  expect(view.content.body).toContain("9. Título executivo extrajudicial");
  expect(view.content.body).not.toContain("{{");
});
it("enviado trava as escolhas; a mudança posterior aparece; o assinado reimprime igual", async () => {
  const { sale, itemId } = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.ana,
    parties: both(family.ana),
  });
  const api = terms();
  const view = await api.view(sale.id, itemId);
  await expect(api.send(sale.id, itemId, { fingerprint: "velha" })).rejects.toMatchObject({
    code: "package_term.changed",
  });
  const sent = await api.send(sale.id, itemId, { fingerprint: view.fingerprint });
  const original = await api.print(sale.id, itemId);
  await expect(
    api.parties(sale.id, itemId, { version: sent.partiesVersion, parties: both(family.ana) }),
  ).rejects.toMatchObject({ code: "package_term.locked" });
  person(family.ana).phones = [{ number: "+5582991112222", whatsapp: true }];
  person(family.ana).fullName = "Ana Nome Corrigido Exemplo";
  const after = await api.view(sale.id, itemId);
  expect(after.document!.changedSince).toEqual([
    "Nome do contratante",
    "Contato do contratante",
    "Nome do representante legal",
  ]);
  expect(await api.print(sale.id, itemId)).toEqual(original);
  // Reemitir exige cancelar: a evidência do primeiro fica guardada.
  const cancelled = await api.cancel(sale.id, itemId, { documentId: sent.document!.id, reason: "Nome corrigido" });
  expect(cancelled.history).toHaveLength(1);
  expect((await api.print(sale.id, itemId, { documentId: sent.document!.id })).content).toEqual(original.content);
  const again = await api.send(sale.id, itemId, { fingerprint: cancelled.fingerprint });
  expect(again.content.contractor!.name).toBe("Ana Nome Corrigido Exemplo");
  const s = admin();
  expect(signTermMock(s, again.document!.id, "contractor")).toBe(false);
  expect(signTermMock(s, again.document!.id, "clinic")).toBe(true);
  const signed = await api.print(sale.id, itemId);
  person(family.ana).cpf = null;
  person(family.ana).fullName = "Outro Nome Exemplo";
  expect(await api.print(sale.id, itemId)).toEqual(signed);
  await expect(
    api.cancel(sale.id, itemId, { documentId: again.document!.id, reason: "Tentativa" }),
  ).rejects.toMatchObject({ code: "package_term.not_cancellable" });
});
it("pendência exata, com o lugar que resolve; sem provedor, a impressão segue", async () => {
  const { sale, itemId } = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana, pay: false });
  person(family.ana).cpf = null;
  const api = terms();
  expect((await api.view(sale.id, itemId)).pendencies.map((p) => [p.code, p.target])).toEqual([
    ["contractor_missing", "parties"],
    ["legal_representative_missing", "parties"],
    ["payment_missing", "payment"],
  ]);
  const chosen = await api.parties(sale.id, itemId, { version: 0, parties: both(family.ana) });
  expect(chosen.pendencies.map((p) => [p.code, p.personId])).toEqual([
    ["contractor_document_missing", family.ana],
    ["payment_missing", null],
  ]);
  expect((await api.print(sale.id, itemId)).kind).toBe("incomplete");
  await expect(api.send(sale.id, itemId, { fingerprint: chosen.fingerprint })).rejects.toMatchObject({
    code: "package_term.incomplete",
  });
  packageTermControls.signature = "unavailable";
  await expect(api.send(sale.id, itemId, { fingerprint: chosen.fingerprint })).rejects.toMatchObject({
    code: "package_term.signature_unavailable",
  });
});
it("a lista de uma pessoa traz só os pacotes dela, com o papel em cada um", async () => {
  const mother = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.eva,
    parties: both(family.ana),
  });
  await contractSale(fixture, { beneficiary: family.hugo, payer: family.hugo, pay: false });
  const list = await terms().contracts(family.ana);
  expect(list.items.map((i) => [i.saleId, i.roles])).toEqual([[mother.sale.id, ["contractor"]]]);
  expect((await terms().contracts(family.eva)).items[0]!.roles).toEqual(["payer"]);
  expect(JSON.stringify(list)).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
});
it("quem não vende não grava escolhas nem imprime, e os dados da unidade são do administrador da rede", async () => {
  const { sale, itemId } = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana });
  const reader = admin();
  reader.permissions = reader.permissions.filter((p) => p !== "sales.write");
  const api = createPackageTermMock(reader);
  expect((await api.view(sale.id, itemId)).canWrite).toBe(false);
  await expect(api.parties(sale.id, itemId, { version: 0, parties: both(family.ana) })).rejects.toThrow();
  await expect(api.print(sale.id, itemId)).rejects.toThrow();
  await expect(createPackageTermMock(reception()).settings()).rejects.toThrow();
  expect(db().packageTermDocuments).toEqual([]);
  await createSalesMock(admin()).get(sale.id);
});

it("o rascunho aberto em outra tela, com as escolhas antigas, avisa em vez de apagar", async () => {
  const { sale, itemId } = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.eva,
    parties: both(family.ana),
    confirm: false,
  });
  const prices = (await fixture.sales.currentPrices({ unitId: sale.unitId })).items;
  const stale = quote(asCart(sale), prices, "10.00", sale.unitId, true).input!;
  const view = await terms().parties(sale.id, itemId, {
    version: 1,
    parties: { ...both(family.ana), debtAssumedByPersonId: family.eva },
  });
  expect(view.saleVersion).toBe(sale.version + 1);
  await expect(fixture.sales.update(sale.id, { ...stale, version: sale.version })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  expect((await terms().view(sale.id, itemId)).parties.debtAssumedByPersonId).toBe(family.eva);
});
it("cancelar a venda cancela o termo que esperava assinatura", async () => {
  const { sale, itemId } = await contractSale(fixture, {
    beneficiary: family.davi,
    payer: family.ana,
    parties: both(family.ana),
    pay: false,
  });
  // O envio pede a venda paga; aqui o documento já existia quando a venda ainda não tinha recebimento.
  const view = await terms().view(sale.id, itemId);
  db().packageTermDocuments.push({
    id: "01a00000-0000-7000-8000-00000000d001",
    saleItemId: itemId,
    status: "sent",
    sent: { at: new Date().toISOString(), userId: admin().user.id, name: admin().user.name },
    signedAt: null,
    cancelled: null,
    signers: view.signers,
    sha256: "a".repeat(64),
    screen: view.content,
    document: view.content,
    review: {},
  });
  await fixture.sales.cancel(sale.id, { version: sale.version, reason: "Desistiu da compra" });
  const after = await terms().view(sale.id, itemId);
  expect(after.document).toBeNull();
  expect(after.history[0]!.cancelled!.reason).toBe("O pacote foi cancelado na venda");
});
