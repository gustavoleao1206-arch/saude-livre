import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { FiscalCreditsPage } from "@/features/fiscal/credits";
import { commerceMockControls } from "@/mocks/commerce/store";
import { getCreditStore } from "@/mocks/fiscal/credits";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { runFiscalDistributionMock } from "@/mocks/fiscal/distribution";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { creditTaxes, nfeFile, type FakeNfe } from "../support/nfe";
import { admin, certificateInput, paidSale, setup } from "./fixtures";

/** ADR-0054 §14: a nota traz a sugestão do crédito de CBS e IBS, e o Financeiro decide. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/creditos",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  setup();
});
afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
  commerceMockControls.now = iso;
};
const matriz = () => admin().units[0]!;
const outra = () => admin().units.find((u) => u.legalEntityId !== matriz().legalEntityId)!;
const money = (text: string) => new RegExp(text.replaceAll(/[.$]/g, "\\$&").replaceAll(" ", "\\s"));
const syringe = (number: number, input: Partial<FakeNfe> = {}): FakeNfe => ({
  number,
  recipient: matriz().legalEntityCnpj,
  issuedOn: "2027-01-10",
  description: `Seringa ${number}`,
  ncm: "90183111",
  taxes: creditTaxes("0.90", "0.10"),
  ...input,
});
const store = (input: FakeNfe, unitId = matriz().id) => createFiscalMock(admin()).storeNfe(unitId, nfeFile(input));
const api = (session = admin()) => createFiscalMock(session);
async function credit(number: number) {
  const { items } = await api().credits({ limit: 100 });
  return items.find((c) => c.note.number === String(number))!;
}
const mount = (session = admin()) =>
  render(
    <SessionProvider session={session}>
      <FiscalCreditsPage />
    </SessionProvider>,
  );
const list = async () => within(await screen.findByRole("region", { name: "Lista de créditos" }));
const show = async (status: string) => {
  const region = await list();
  fireEvent.change(region.getByLabelText("Situação"), { target: { value: status } });
  return region;
};
const open = async (number: number) => {
  await userEvent.click(
    await screen.findByRole("button", { name: `Abrir crédito de Seringa ${number}, nota ${number}` }),
  );
  return within(await screen.findByRole("dialog"));
};

describe("a sugestão", () => {
  it("sem nota, explica; sem fiscal.read, recusa a página", async () => {
    const view = mount();
    expect(await screen.findByText("Nada esperando decisão")).toBeVisible();
    expect(await violations(view.container)).toEqual([]);
    view.unmount();
    mount(getMockSession("aplicador"));
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });

  it("separa o que sugere, o que pede conferência e o que não dá crédito", async () => {
    await store(syringe(1));
    await store(syringe(2, { taxRegime: "1" }));
    await store(syringe(3, { issuedOn: "2026-12-10" }));
    await store(syringe(4, { ncm: "30024120", taxes: creditTaxes("0.00", "0.00") }));
    const view = mount();
    const region = await list();
    expect(await region.findByRole("button", { name: /Seringa 1/ })).toBeVisible();
    expect(region.getByRole("button", { name: /Seringa 2/ })).toBeVisible();
    expect(region.queryByRole("button", { name: /Seringa [34]/ })).not.toBeInTheDocument();
    expect(await violations(view.container)).toEqual([]);

    await show("ineligible");
    expect(await region.findByRole("button", { name: /Seringa 3/ })).toBeVisible();
    expect(region.getByRole("button", { name: /Seringa 4/ })).toBeVisible();
    const dialog = await open(3);
    const suggestion = within(await dialog.findByRole("region", { name: "Sugestão" }));
    expect(suggestion.getByText(C.FISCAL_CREDIT_RULE_INFO.test_year.label)).toBeVisible();
    expect(suggestion.getByText(/vale de 01\/01\/2026 a 31\/12\/2026/)).toBeVisible();
    expect(dialog.queryByRole("group", { name: "Decisão" })).not.toBeInTheDocument();
    expect(await violations(view.baseElement)).toEqual([]);
  });

  it("a nota de serviço recebida entra pela busca, e a cancelada pede o estorno", async () => {
    const { legalEntityId } = paidSale();
    await api().uploadCertificate(legalEntityId, certificateInput);
    await api().updateDistribution(legalEntityId, { enabled: true, version: 0 });
    const db = getFiscalStore(admin());
    runFiscalDistributionMock(admin(), db);
    const index = db.distribution.notes.findIndex((n) => n.number === "880");
    db.distribution.notes[index] = {
      ...db.distribution.notes[index]!,
      competence: "2027-01-05",
      taxes: { cbs: "13.23", ibs: "1.47", simples: false },
    };
    const service = await credit(880);
    expect(service).toMatchObject({ status: "suggested", description: "Serviço tomado" });
    await api().confirmCredit(service.id, { cbs: "13.23", ibs: "1.47", note: null, version: service.version });
    db.distribution.notes[index] = { ...db.distribution.notes[index]!, status: "cancelled" };
    mount();
    expect(await screen.findByText("1 crédito confirmado é de nota cancelada e precisa de estorno.")).toBeVisible();
    const region = await list();
    expect(await region.findByText("Nota cancelada: estornar")).toBeVisible();
    await userEvent.click(region.getByRole("button", { name: "Abrir crédito de Serviço tomado, nota 880" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(/Estorne o crédito confirmado/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Estornar crédito" }));
    expect(dialog.getByRole("combobox", { name: /^Motivo/ })).toHaveValue("cancelled");
  });
});

describe("a decisão", () => {
  it("confirma os selecionados de uma vez e atualiza os totais", async () => {
    await store(syringe(1));
    await store(syringe(2));
    await store(syringe(3, { taxRegime: "1" }));
    const view = mount();
    const region = await list();
    expect(await region.findByRole("button", { name: "Confirmar selecionados" })).toBeDisabled();
    // O fornecedor do Simples pede conferência: fica fora da seleção.
    expect(region.queryByLabelText(/^Selecionar Seringa 3/)).not.toBeInTheDocument();
    await userEvent.click(region.getByLabelText("Selecionar os 2 sugeridos"));
    await userEvent.click(region.getByRole("button", { name: "Confirmar selecionados (2)" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Confirmar 2 créditos" }));
    expect(dialog.getByText(money("R$ 1,80"))).toBeVisible();
    expect(dialog.getByText(money("R$ 0,20"))).toBeVisible();
    expect(dialog.getByText(/depende do recolhimento/)).toBeVisible();
    expect(await violations(view.baseElement)).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Confirmar créditos" }));
    expect(await screen.findByText("2 créditos confirmados.")).toBeVisible();
    await waitFor(() => expect(screen.getByText(money("R$ 2,00"))).toBeVisible());
    const updated = await list();
    expect(updated.queryByRole("button", { name: /Seringa [12]/ })).not.toBeInTheDocument();
    expect(updated.getByRole("button", { name: /Seringa 3/ })).toBeVisible();
  });

  it("confirma por menos só com a observação, e o histórico guarda quem decidiu", async () => {
    await store(syringe(1));
    const view = mount();
    let dialog = await open(1);
    await userEvent.click(await dialog.findByRole("button", { name: "Confirmar crédito", pressed: false }));
    const cbs = dialog.getByLabelText(/^CBS/);
    await userEvent.clear(cbs);
    await userEvent.type(cbs, "0,50");
    const submit = () => dialog.getAllByRole("button", { name: "Confirmar crédito" }).at(-1)!;
    await userEvent.click(submit());
    await waitFor(() => expect(dialog.getByLabelText(/^Observação/)).toBeInvalid());
    await userEvent.type(dialog.getByLabelText(/^Observação/), "Metade foi devolvida antes da entrada");
    await userEvent.click(submit());
    expect(await screen.findByText("Crédito confirmado.")).toBeVisible();
    await show("confirmed");
    dialog = await open(1);
    const history = within(await dialog.findByRole("region", { name: "Histórico" }));
    expect(history.getByText("Metade foi devolvida antes da entrada")).toBeVisible();
    expect(history.getByText(new RegExp(admin().user.name))).toBeVisible();
    expect(await violations(view.baseElement)).toEqual([]);
  });

  it("entra na apuração do mês escolhido; em branco, na do mês da nota", async () => {
    at("2027-02-10T15:00:00Z");
    await store(syringe(1));
    await store(syringe(2));
    const view = mount();
    let dialog = await open(1);
    await userEvent.click(await dialog.findByRole("button", { name: "Confirmar crédito", pressed: false }));
    const month = dialog.getByLabelText(/^Mês do crédito/);
    expect(month).toHaveValue("");
    const submit = () => dialog.getAllByRole("button", { name: "Confirmar crédito" }).at(-1)!;
    // Antes da nota não há crédito.
    fireEvent.change(month, { target: { value: "2026-12" } });
    await userEvent.click(submit());
    await waitFor(() => expect(month).toBeInvalid());
    fireEvent.change(month, { target: { value: "2027-02" } });
    await userEvent.click(submit());
    expect(await screen.findByText("Crédito confirmado.")).toBeVisible();
    expect((await api().credit((await credit(1)).id)).entries).toMatchObject([{ month: "2027-02" }]);

    await userEvent.click(screen.getByLabelText(/^Selecionar os? .*sugerido/));
    await userEvent.click(screen.getByRole("button", { name: /^Confirmar selecionados/ }));
    expect(within(screen.getByRole("dialog")).getByLabelText("Mês do crédito (opcional)")).toHaveValue("");
    expect(await violations(view.baseElement)).toEqual([]);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Confirmar crédito/ }));
    expect(await screen.findByText("1 crédito confirmado.")).toBeVisible();
    await show("confirmed");
    dialog = await open(2);
    expect(await dialog.findByText(/apuração de janeiro de 2027/)).toBeVisible();
  });

  it("recusa com o motivo e deixa confirmar depois, também com o motivo", async () => {
    await store(syringe(1));
    mount();
    let dialog = await open(1);
    await userEvent.click(await dialog.findByRole("button", { name: "Recusar crédito", pressed: false }));
    await userEvent.type(dialog.getByLabelText(/^Motivo/), "Uso pessoal");
    await userEvent.click(dialog.getAllByRole("button", { name: "Recusar crédito" }).at(-1)!);
    expect(await screen.findByText("Crédito recusado.")).toBeVisible();
    await show("refused");
    dialog = await open(1);
    await userEvent.click(await dialog.findByRole("button", { name: "Confirmar crédito", pressed: false }));
    await userEvent.type(dialog.getByLabelText(/^Motivo/), "Recusado por engano");
    await userEvent.click(dialog.getAllByRole("button", { name: "Confirmar crédito" }).at(-1)!);
    expect(await screen.findByText("Crédito confirmado.")).toBeVisible();
    expect(await credit(1)).toMatchObject({ status: "confirmed", balance: { cbs: "0.90", ibs: "0.10" } });
  });

  it("quem só tem a leitura vê o crédito e não decide", async () => {
    await store(syringe(1));
    mount(getMockSession("gerente"));
    const region = await list();
    expect(await region.findByRole("button", { name: /Seringa 1/ })).toBeVisible();
    expect(region.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Unidade")).not.toBeInTheDocument();
    const dialog = await open(1);
    expect(await dialog.findByText("CBS destacada")).toBeVisible();
    expect(dialog.queryByRole("group", { name: "Decisão" })).not.toBeInTheDocument();
  });

  it("filtra pela unidade e pelo mês da nota", async () => {
    await store(syringe(1));
    await store(syringe(2, { issuedOn: "2027-02-01" }));
    await store(syringe(3, { recipient: outra().legalEntityCnpj }), outra().id);
    mount();
    expect(await screen.findByRole("button", { name: /Seringa 3/ })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Unidade"), { target: { value: matriz().id } });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Seringa 3/ })).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("Mês da nota"), { target: { value: "2027-02" } });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Seringa 1/ })).not.toBeInTheDocument());
    expect(await screen.findByRole("button", { name: /Seringa 2/ })).toBeVisible();
  });
});

describe("as perdas de insumo", () => {
  async function lost() {
    await store(syringe(1));
    const { id, version, note, issuer } = await credit(1);
    await api().confirmCredit(id, { cbs: "0.90", ibs: "0.10", note: null, version });
    getCreditStore(admin()).losses.push({
      source: "stock",
      id: "00000000-0000-4000-8000-000000000901",
      consumable: { id: "00000000-0000-4000-8000-000000000902", name: "Seringa 3 ml", unit: "unit" },
      unitName: matriz().name,
      quantity: 10,
      occurredAt: "2027-01-20T12:00:00.000Z",
      reason: "Embalagem violada",
      proposal: {
        cbs: "0.09",
        ibs: "0.01",
        credits: [
          { creditId: id, noteNumber: note.number, issuerName: issuer.name, quantity: 10, cbs: "0.09", ibs: "0.01" },
        ],
      },
    });
    return id;
  }

  it("estorna a parte perdida", async () => {
    const id = await lost();
    const view = mount();
    await userEvent.click(await screen.findByRole("tab", { name: "Perdas (1)" }));
    const region = within(await screen.findByRole("region", { name: "Perdas de insumo com crédito" }));
    expect(region.getByText("Embalagem violada")).toBeVisible();
    expect(await violations(view.container)).toEqual([]);
    await userEvent.click(region.getByRole("button", { name: "Decidir a perda de Seringa 3 ml" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Perda de Seringa 3 ml" }));
    expect(await violations(view.baseElement)).toEqual([]);
    await userEvent.click(dialog.getByRole("button", { name: "Estornar o crédito" }));
    expect(await screen.findByText("Crédito da perda estornado.")).toBeVisible();
    expect(await screen.findByText("Nenhuma perda para decidir")).toBeVisible();
    expect(await api().credit(id)).toMatchObject({ status: "confirmed", balance: { cbs: "0.81", ibs: "0.09" } });
  });

  it("mantém o crédito só com o motivo", async () => {
    const id = await lost();
    mount();
    await userEvent.click(await screen.findByRole("tab", { name: "Perdas (1)" }));
    await userEvent.click(await screen.findByRole("button", { name: "Decidir a perda de Seringa 3 ml" }));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.click(dialog.getByRole("button", { name: "Não estornar esta perda" }));
    await userEvent.type(dialog.getByLabelText(/^Por que o crédito fica/), "Lançada por engano");
    await userEvent.click(dialog.getByRole("button", { name: "Manter o crédito" }));
    expect(await screen.findByText("Crédito mantido, com o motivo registrado.")).toBeVisible();
    expect((await api().credit(id)).balance).toEqual({ cbs: "0.90", ibs: "0.10" });
  });

  it("quem só lê vê a perda e não decide", async () => {
    await lost();
    mount(getMockSession("gerente"));
    await userEvent.click(await screen.findByRole("tab", { name: "Perdas (1)" }));
    expect(await screen.findByText("Embalagem violada")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Decidir/ })).not.toBeInTheDocument();
  });
});

describe("a API fictícia", () => {
  it("recusa a versão antiga, o valor acima do destacado e a decisão sem finance.write", async () => {
    await store(syringe(1));
    const { id, version } = await credit(1);
    const attempt = (input: Partial<C.FiscalCreditConfirmRequest>, session = admin()) =>
      api(session).confirmCredit(id, { cbs: "0.90", ibs: "0.10", note: "Conferido", version, ...input });
    await expect(attempt({ version: version + 1 })).rejects.toMatchObject({ code: "resource.version_conflict" });
    await expect(attempt({ cbs: "0.91" })).rejects.toMatchObject({ code: "validation_failed" });
    await expect(attempt({}, getMockSession("gerente"))).rejects.toMatchObject({ code: "access.forbidden" });
    await attempt({});
    await expect(attempt({ version: version + 1 })).rejects.toMatchObject({ code: "fiscal.credit_state" });
  });

  it("o estorno por correção volta para a sugestão, e só inteiro", async () => {
    await store(syringe(1));
    const { id, version } = await credit(1);
    await api().confirmCredit(id, { cbs: "0.90", ibs: "0.10", note: null, version });
    const reverse = (cbs: string) =>
      api().reverseCredit(id, { cbs, ibs: "0.10", reason: "correction", note: "Engano", version: version + 1 });
    await expect(reverse("0.50")).rejects.toMatchObject({ code: "validation_failed" });
    expect(await reverse("0.90")).toMatchObject({ status: "suggested", balance: { cbs: "0.00", ibs: "0.00" } });
  });
});
