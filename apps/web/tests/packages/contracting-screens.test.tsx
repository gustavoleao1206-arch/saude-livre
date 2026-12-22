// ADR-0065: a contratação e o termo nas telas, com a ficha nova ligada e desligada.
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { ContractSearch, PatientContractsPage } from "@/features/packages/contract/contracts";
import { UnitTermSettings } from "@/features/packages/contract/settings";
import { PackagePrintPage } from "@/features/packages/print-term";
import { PatientRedesignProvider } from "@/features/patients/redesign/rollout";
import { SaleFormPage } from "@/features/sales/form";
import { QuickSale } from "@/features/sales/quick-sale";
import { saleContext } from "@/features/sales/quick-sale-data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createPackageTermMock, packageTermControls, signTermMock } from "@/mocks/packages/terms";
import { patientId } from "@/mocks/patients/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin } from "../commerce/fixtures";
import { contractSale, db, family, person, setupContracting } from "./contracting-fixtures";

const { push, replace, params } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => params,
  usePathname: () => "/vendas/nova",
  useRouter: () => ({ push, replace, refresh: vi.fn() }),
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("@/features/packages/data", async () => ({
  createPackagesData: (await import("@/mocks/packages/data")).createPackagesMock,
}));
vi.mock("@/features/packages/term-data", async () => ({
  createPackageTermData: (await import("@/mocks/packages/terms")).createPackageTermMock,
}));
vi.mock("@/features/sales/quick-sale-data", () => ({ createDraft: vi.fn(), saleContext: vi.fn() }));

let fixture: Awaited<ReturnType<typeof setupContracting>>;
beforeAll(installBrowserMocks);
beforeEach(async () => {
  vi.clearAllMocks();
  params.delete("rascunho");
  params.delete("paciente");
  window.history.replaceState({}, "", "/vendas/nova");
  fixture = await setupContracting();
  vi.mocked(saleContext).mockResolvedValue({
    unitId: admin().activeUnitId,
    appointments: [],
    entitlements: [],
    drafts: [],
    truncated: false,
    vaccines: [],
  });
});
const mount = (node: ReactNode, { on = true, session = admin() } = {}) =>
  render(
    <SessionProvider session={session}>
      <PatientRedesignProvider units={on ? session.units.map((u) => u.id) : []}>{node}</PatientRedesignProvider>
    </SessionProvider>,
  );
const both = (id: string) => ({ contractorPersonId: id, legalRepresentativePersonId: id });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const preview = () => within(screen.getByRole("region", { name: "Prévia do termo" }));
const signers = () => within(screen.getByRole("region", { name: /Quem vai assinar|Assinaturas/ }));
async function openTerm(options: Parameters<typeof contractSale>[1], on = true) {
  const { sale, itemId } = await contractSale(fixture, options);
  mount(<PackagePrintPage id={sale.id} itemId={itemId} />, { on });
  return { sale, itemId };
}

describe("contratação e termo", () => {
  it("criança com um só representante: um clique preenche os dois papéis e a prévia, sem repetir pessoa", async () => {
    const { sale, itemId } = await openTerm({ beneficiary: family.davi, payer: family.ana });
    const missing = within(await screen.findByRole("region", { name: "O que falta" }));
    expect(missing.getByText("Falta escolher quem contrata")).toBeVisible();
    const send = button("Enviar para assinatura");
    expect(send).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: /Ana Família Exemplo contrata e representa/ }));
    await screen.findByText("Escolhas salvas. A prévia foi atualizada.");
    expect(await createSalesMock(admin()).get(sale.id)).toMatchObject({
      items: [{ package: { parties: { contractor: { personId: family.ana } } } }],
    });
    expect(screen.getByText("Contrata e representa:")).toBeVisible();
    expect(preview().getAllByText("Ana Família Exemplo")).toHaveLength(2);
    expect(
      preview().getByText("( X ) Contratante ( ) Responsável financeiro", {
        normalizer: (t) => t.replace(/\s+/g, " ").trim(),
      }),
    ).toBeVisible();
    expect(signers().getAllByRole("listitem")).toHaveLength(2);
    await waitFor(() => expect(send).toBeEnabled());
    expect(db().packageTermDocuments).toEqual([]);
    expect((await createPackageTermMock(admin()).view(sale.id, itemId)).pendencies).toEqual([]);
  });

  it("adulto que recebe, contrata e paga: um clique, uma identificação e nenhuma pessoa repetida", async () => {
    const { sale, itemId } = await openTerm({ beneficiary: family.ana, payer: family.ana });
    expect(await screen.findByRole("button", { name: "O próprio paciente contrata" })).toBeVisible();
    expect(screen.queryByRole("group", { name: /Quem representa/ })).toBeNull();
    fireEvent.click(button("O próprio paciente contrata"));
    // O botão some: o foco fica no quadro, e não no começo da página.
    expect(screen.getByRole("heading", { name: "Quem contrata e quem assina" })).toHaveFocus();
    await screen.findByText("Escolhas salvas. A prévia foi atualizada.");
    expect(signers().getAllByRole("listitem")).toHaveLength(2);
    expect(preview().queryByText("CPF do responsável financeiro")).toBeNull();
    const view = await createPackageTermMock(admin()).view(sale.id, itemId);
    expect(view.parties).toEqual({
      contractorPersonId: family.ana,
      legalRepresentativePersonId: null,
      debtAssumedByPersonId: null,
    });
    expect(view.content).toMatchObject({ payerIfDifferent: null, financialGuardian: null });
    expect(view.pendencies).toEqual([]);
  });

  it("dois representantes: a tela pergunta e nada fica marcado sozinho", async () => {
    await openTerm({ beneficiary: family.clara, payer: family.eva });
    const who = await screen.findByRole("group", { name: "Quem contrata?" });
    expect(
      within(who)
        .getAllByRole("radio")
        .every((r) => !(r as HTMLInputElement).checked),
    ).toBe(true);
    expect(screen.queryByRole("group", { name: "Quem assumirá a dívida?" })).toBeNull();
    fireEvent.click(within(who).getByRole("radio", { name: /Bruno Família Exemplo/ }));
    const debt = await screen.findByRole("group", { name: "Quem assumirá a dívida?" });
    // Pagar não é assumir: a avó aparece como opção, e quem responde é quem contrata.
    expect(within(debt).getByRole("radio", { name: /Quem contrata: Bruno/ })).toBeChecked();
    expect(within(debt).getByText(/Eva Avó Exemplo apenas fará o pagamento/)).toBeVisible();
    await screen.findByText("Escolhas salvas. A prévia foi atualizada.");
    expect(signers().queryByText(/Eva Avó/)).toBeNull();
    fireEvent.click(within(debt).getByRole("radio", { name: /Eva Avó Exemplo.*Assumirá a dívida/ }));
    await waitFor(() => expect(signers().getByText(/Eva Avó Exemplo/)).toBeVisible());
    expect(preview().getByText("CPF do responsável financeiro")).toBeVisible();
  });

  it("um só representante e outra pessoa contratando: quem representa aparece marcado e fica gravado", async () => {
    // A avó contrata; a escolha gravada ainda não tem representante, e a tela não finge que tem.
    const { sale, itemId } = await openTerm({
      beneficiary: family.davi,
      payer: family.eva,
      parties: { contractorPersonId: family.eva },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Alterar quem contrata" }));
    const who = await screen.findByRole("group", { name: /Quem representa Davi/ });
    const ana = within(who).getByRole("radio", { name: /Ana Família Exemplo/ });
    expect(ana).not.toBeChecked();
    expect(screen.getByText(/^Falta escolher quem representa\./)).toBeVisible();
    fireEvent.click(ana);
    await screen.findByText("Escolhas salvas. A prévia foi atualizada.");
    expect(ana).toBeChecked();
    expect((await createPackageTermMock(admin()).view(sale.id, itemId)).parties).toMatchObject({
      contractorPersonId: family.eva,
      legalRepresentativePersonId: family.ana,
    });
  });

  it("sem nascimento no cadastro, ninguém é oferecido como adulto: a tela leva a completar a data", async () => {
    const adult = patientId(7);
    person(adult).birthDate = null;
    const { sale } = await openTerm({ beneficiary: adult, payer: family.ana });
    fireEvent.click(await screen.findByRole("button", { name: "Completar o nascimento" }));
    const url = new URL(push.mock.calls[0]![0] as string, "http://localhost");
    expect(url.pathname).toBe(`/pacientes/${adult}/editar`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      abrir: "nascimento",
      voltar: "termo",
      venda: sale.id,
    });
    expect(screen.queryByText(/O próprio paciente/)).toBeNull();
  });

  it("quem não tem cadastro é cadastrado a partir da contratação, com a volta", async () => {
    const { sale } = await openTerm({ beneficiary: family.davi, payer: family.ana, parties: both(family.ana) });
    fireEvent.click(await screen.findByRole("button", { name: "Alterar quem contrata" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Escolher outra pessoa" }));
    fireEvent.click(screen.getByRole("button", { name: "Não achou? Cadastrar a pessoa" }));
    const url = new URL(push.mock.calls[0]![0] as string, "http://localhost");
    expect(url.pathname).toBe("/pacientes/novo");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ voltar: "termo", venda: sale.id });
  });

  it("recusa por mudança em outra tela: as escolhas e a prévia voltam iguais às do servidor", async () => {
    const { sale, itemId } = await openTerm({ beneficiary: family.davi, payer: family.ana, parties: both(family.ana) });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar para assinatura" }));
    // Outra pessoa troca o devedor enquanto a conferência está aberta.
    await createPackageTermMock(admin()).parties(sale.id, itemId, {
      version: 1,
      parties: { ...both(family.ana), debtAssumedByPersonId: family.eva },
    });
    fireEvent.click(button("Confirmar envio"));
    expect(await screen.findByRole("alert")).toBeVisible();
    await waitFor(() => expect(preview().getAllByText(/Eva Avó Exemplo/).length).toBeGreaterThan(0));
    const choice = within(screen.getByRole("region", { name: "Quem contrata e quem assina" }));
    expect(choice.getByText("Assume a dívida:").parentElement).toHaveTextContent("Eva Avó Exemplo");
    expect(db().packageTermDocuments).toEqual([]);
  });

  it("pendência leva só ao cadastro necessário, com a volta para o mesmo termo", async () => {
    person(family.ana).cpf = null;
    const { sale, itemId } = await openTerm({
      beneficiary: family.davi,
      payer: family.eva,
      parties: both(family.ana),
    });
    const missing = within(await screen.findByRole("region", { name: "O que falta" }));
    expect(missing.getByText("Falta o CPF do contratante")).toBeVisible();
    const link = missing.getByRole("link").getAttribute("href")!;
    const url = new URL(link, "http://localhost");
    expect(url.pathname).toBe(`/pacientes/${family.ana}/editar`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ abrir: "cpf", voltar: "termo", venda: sale.id });
    expect(url.search).toContain(itemId);
    expect(button("Imprimir prévia")).toBeEnabled();
  });

  it("envia só depois da conferência; depois trava, avisa a mudança e cancela com motivo", async () => {
    const { sale, itemId } = await openTerm({
      beneficiary: family.davi,
      payer: family.ana,
      parties: both(family.ana),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Enviar para assinatura" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Enviar para assinatura" }));
    expect(dialog.getAllByRole("listitem")).toHaveLength(2);
    // O destino aparece mascarado.
    expect(document.body.textContent).not.toContain(person(family.ana).phones[0]!.number.slice(-8));
    const confirm = dialog.getByRole("button", { name: "Confirmar envio" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText("Envio simulado registrado. Nenhum convite saiu.");
    expect(db().packageTermDocuments).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Quem contrata?" })).toBeNull();
    fireEvent.click(button("Cancelar envio"));
    const cancel = within(await screen.findByRole("dialog", { name: /Cancelar/ }));
    fireEvent.change(cancel.getByRole("textbox"), { target: { value: "Telefone trocado" } });
    fireEvent.click(cancel.getByRole("button", { name: /Cancelar (envio|convites)/ }));
    await screen.findByText("Convites cancelados. O documento anterior continua guardado no histórico.");
    expect(screen.getByText("Envios cancelados (1)")).toBeInTheDocument();
    expect((await createPackageTermMock(admin()).view(sale.id, itemId)).history).toHaveLength(1);
  });

  it("dado mudado depois do envio aparece, e o termo assinado reimprime o original", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { sale, itemId } = await contractSale(fixture, {
      beneficiary: family.davi,
      payer: family.ana,
      parties: both(family.ana),
    });
    const api = createPackageTermMock(admin());
    const sent = await api.send(sale.id, itemId, { fingerprint: (await api.view(sale.id, itemId)).fingerprint });
    signTermMock(admin(), sent.document!.id, "contractor");
    signTermMock(admin(), sent.document!.id, "clinic");
    person(family.ana).fullName = "Ana Nome Trocado Exemplo";
    mount(<PackagePrintPage id={sale.id} itemId={itemId} />);
    expect(await screen.findByText("Mudou no cadastro depois do envio")).toBeVisible();
    expect(screen.getByText(/O termo assinado continua como estava/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Cancelar envio" })).toBeNull();
    fireEvent.click(button("Imprimir de novo"));
    await waitFor(() => expect(print).toHaveBeenCalled());
    const paper = document.querySelector<HTMLElement>(".commerce-receipt")!;
    expect(paper.textContent).toContain("Ana Família Exemplo");
    expect(paper.textContent).not.toContain("Ana Nome Trocado");
    expect(paper.textContent).toContain(C.formatCpf(person(family.ana).cpf!));
    expect(paper.textContent).toContain("Código de integridade");
  });

  it("orçamento é prévia sem valor de contrato e sem número", async () => {
    const { sale } = await openTerm({
      beneficiary: family.davi,
      payer: family.ana,
      parties: both(family.ana),
      confirm: false,
    });
    expect(await screen.findByText("Prévia do orçamento · sem valor de contrato")).toBeVisible();
    expect(screen.getByText("Orçamento ainda sem número de venda")).toBeVisible();
    for (const link of screen.getAllByRole("link", { name: "Abrir o orçamento" }))
      expect(link).toHaveAttribute("href", `/vendas/${sale.id}/editar`);
    expect(button("Enviar para assinatura")).toBeDisabled();
  });

  it("sem provedor ligado, só a impressão; quem só consulta não envia nem imprime", async () => {
    packageTermControls.signature = "unavailable";
    const { sale, itemId } = await contractSale(fixture, {
      beneficiary: family.davi,
      payer: family.ana,
      parties: both(family.ana),
    });
    const view = mount(<PackagePrintPage id={sale.id} itemId={itemId} />);
    expect(await screen.findByText(/envio para assinatura eletrônica ainda não está ligado/)).toBeVisible();
    expect(button("Imprimir")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Enviar para assinatura" })).toBeNull();
    view.unmount();
    const reader = admin();
    reader.permissions = reader.permissions.filter((p) => p !== "sales.write");
    mount(<PackagePrintPage id={sale.id} itemId={itemId} />, { session: reader });
    expect(await screen.findByText(/Seu papel permite consultar/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Imprimir/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "Quem contrata?" })).toBeNull();
  });
});

describe("tela nova desligada", () => {
  it("o termo anterior segue igual; o enviado e o texto com campos abrem a contratação", async () => {
    const parties = both(family.ana);
    const { sale, itemId } = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana, parties });
    const api = createPackageTermMock(admin());
    // O modelo oficial tem campos a preencher: a tela anterior não os mostra crus.
    const first = mount(<PackagePrintPage id={sale.id} itemId={itemId} />, { on: false });
    expect(await screen.findByText(/9\. Título executivo extrajudicial/)).toBeVisible();
    expect(document.body.textContent).not.toContain("{{");
    first.unmount();
    // Um texto sem campos, como o de hoje, continua na tela anterior.
    const plain = await fixture.api.draftTerm({ body: "Texto anterior, sem campos, exclusivo para este teste." });
    await fixture.api.publishTerm(plain.id);
    const old = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana, parties, pay: false });
    const second = mount(<PackagePrintPage id={old.sale.id} itemId={old.itemId} />, { on: false });
    expect(await screen.findByRole("button", { name: "Imprimir termo do pacote" })).toBeVisible();
    expect(screen.queryByText("Quem vai assinar")).toBeNull();
    second.unmount();
    // Enviado com a tela nova: depois de desligar, o documento guardado continua sendo o original.
    await api.send(sale.id, itemId, { fingerprint: (await api.view(sale.id, itemId)).fingerprint });
    mount(<PackagePrintPage id={sale.id} itemId={itemId} />, { on: false });
    expect(await screen.findByRole("button", { name: "Imprimir de novo" })).toBeEnabled();
  });

  it("a Venda rápida não pergunta quem contrata", async () => {
    const { sale } = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana, confirm: false });
    params.set("rascunho", sale.id);
    mount(<QuickSale id={sale.id} />, { on: false });
    expect(await screen.findByRole("article", { name: /Pacote sintético/ })).toBeVisible();
    expect(screen.queryByText("Contratação e termo")).toBeNull();
  });
});

describe("orçamento e venda", () => {
  it("Venda rápida: um clique, grava com o rascunho e reabre com a escolha", async () => {
    const { sale } = await contractSale(fixture, { beneficiary: family.davi, payer: family.eva, confirm: false });
    const view = mount(<QuickSale id={sale.id} />);
    const row = within(await screen.findByRole("article", { name: /Pacote sintético/ }));
    fireEvent.click(await row.findByRole("button", { name: /Ana Família Exemplo contrata e representa/ }));
    fireEvent.click(button("Salvar rascunho"));
    await screen.findByText("Rascunho salvo");
    const saved = await createSalesMock(admin()).get(sale.id);
    expect(saved.items[0]!.package!.parties).toMatchObject({
      contractor: { personId: family.ana },
      legalRepresentative: { personId: family.ana },
      debtAssumedBy: null,
    });
    expect(saved.payer!.personId).toBe(family.eva);
    view.unmount();
    mount(<QuickSale id={sale.id} />);
    expect(await screen.findByText("Contrata e representa:")).toBeVisible();
  });

  it("Venda rápida: vincular o responsável salva o rascunho e leva à ficha, com a volta ao orçamento", async () => {
    const child = person(family.davi);
    const { getPatientStore } = await import("@/mocks/patients/store");
    const links = getPatientStore(admin().tenant.id).links;
    links.splice(
      links.findIndex((l) => l.patientId === child.id),
      1,
    );
    const { sale } = await contractSale(fixture, { beneficiary: child.id, payer: family.ana, confirm: false });
    mount(<QuickSale id={sale.id} />);
    fireEvent.click(await screen.findByRole("button", { name: "Vincular responsável legal" }));
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    const url = new URL(push.mock.calls[0]![0] as string, "http://localhost");
    expect(url.pathname).toBe(`/pacientes/${child.id}/editar`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      abrir: "responsavel",
      voltar: "orcamento",
      venda: sale.id,
    });
  });

  it("Venda rápida: o cadastro novo abre com a volta, e a pessoa chega escolhida", async () => {
    window.history.replaceState({}, "", "/vendas/nova");
    const view = mount(<QuickSale />);
    fireEvent.click(await screen.findByRole("button", { name: "Novo cadastro" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/pacientes/novo?voltar=orcamento"));
    view.unmount();
    params.set("paciente", family.davi);
    const back = mount(<QuickSale />);
    expect(await screen.findByText("Davi Família Exemplo")).toBeVisible();
    back.unmount();
    params.delete("paciente");
    // Desligada, o cadastro continua abrindo em outra aba, como hoje.
    mount(<QuickSale />, { on: false });
    expect(await screen.findByRole("link", { name: "Novo cadastro" })).toHaveAttribute("target", "_blank");
  });

  it("conferência final: diz que falta quem representa, sem impedir a venda", async () => {
    const { sale } = await contractSale(fixture, {
      beneficiary: family.davi,
      payer: family.eva,
      parties: { contractorPersonId: family.eva },
      confirm: false,
    });
    mount(<QuickSale id={sale.id} />);
    const [next] = await screen.findAllByRole("button", { name: /^Confirmar venda|^Confirmar e receber/ });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next!);
    const review = within(await screen.findByRole("dialog", { name: "Confirmar venda" }));
    expect(await review.findByText(/^Falta escolher quem representa\. A venda pode ser confirmada/)).toBeVisible();
  });

  it("formulário anterior: a mesma pergunta, com a escolha gravada no item", async () => {
    const { sale } = await contractSale(fixture, { beneficiary: family.davi, payer: family.ana, confirm: false });
    mount(<SaleFormPage id={sale.id} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ana Família Exemplo contrata e representa/ }));
    expect(screen.getByText("Contrata e representa:")).toBeVisible();
    const check = screen.queryByLabelText("Conferi os dados e confirmo esta operação");
    if (check) fireEvent.click(check);
    fireEvent.click(button(/Salvar (rascunho|venda)/));
    await waitFor(async () =>
      expect((await createSalesMock(admin()).get(sale.id)).items[0]!.package!.parties!.contractor!.personId).toBe(
        family.ana,
      ),
    );
  });
});

describe("pacotes de uma pessoa e dados da unidade", () => {
  it("a ficha leva só aos pacotes da pessoa, identificados por número, unidade, pacote e data", async () => {
    const { sale, itemId } = await contractSale(fixture, {
      beneficiary: family.davi,
      payer: family.ana,
      parties: both(family.ana),
    });
    await contractSale(fixture, { beneficiary: family.hugo, payer: family.hugo, pay: false });
    mount(<PatientContractsPage id={family.ana} />);
    const link = await screen.findByRole("link", { name: /Abrir contratação e termo de Pacote sintético, venda/ });
    expect(link).toHaveAttribute("href", `/vendas/${sale.id}/pacote/${itemId}`);
    expect(screen.getByText(new RegExp(`Venda nº ${sale.number}`))).toBeVisible();
    expect(screen.getByText(/Papel desta pessoa: .*Contratante/)).toBeVisible();
  });

  it("sem pacote, a tela diz; em /pacotes/termo a busca não escolhe sozinha", async () => {
    mount(<ContractSearch />);
    const box = screen.getByRole("combobox", { name: "Paciente, contratante ou pagador" });
    fireEvent.change(box, { target: { value: "Família" } });
    await screen.findByRole("option", { name: /Ana Família Exemplo/ });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.queryByText(/Nenhum pacote desta pessoa/)).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Bruno Família Exemplo/ }));
    expect(await screen.findByText("Nenhum pacote desta pessoa nas unidades que você acessa.")).toBeVisible();
  });

  it("o administrador preenche o representante e o contato da unidade", async () => {
    fixture = await setupContracting({ configured: false });
    mount(<UnitTermSettings />);
    const unit = admin().units.find((u) => u.id === admin().activeUnitId)!;
    fireEvent.click(await screen.findByRole("button", { name: `Preencher dados do termo de ${unit.name}` }));
    const dialog = within(await screen.findByRole("dialog"));
    const people = dialog.getByLabelText<HTMLSelectElement>(/^Representante da clínica/);
    fireEvent.change(people, { target: { value: [...people.options].find((o) => o.value)!.value } });
    fireEvent.change(dialog.getByLabelText(/^Função no termo/), { target: { value: "Administrador" } });
    fireEvent.change(dialog.getByLabelText(/^Telefone da unidade/), { target: { value: "(82) 3000-0000" } });
    const check = dialog.queryByLabelText("Conferi os dados e confirmo esta operação");
    if (check) fireEvent.click(check);
    fireEvent.click(dialog.getByRole("button", { name: "Salvar dados do termo" }));
    expect(await screen.findByText(`Dados do termo salvos para ${unit.name}.`)).toBeVisible();
    expect((await createPackageTermMock(admin()).settings()).units.find((u) => u.unitId === unit.id)).toMatchObject({
      representative: { role: "Administrador" },
      contactPhone: "+558230000000",
    });
  });
});
