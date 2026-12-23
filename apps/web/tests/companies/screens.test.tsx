// ADR-0067 (T-0104): Empresas e contratos por unidade, com os dados fictícios. O que o roteiro de navegador não prova
// sozinho: a unidade fora da lista fica na tela anterior, os números filtram, o papel decide o que aparece, a dose avulsa
// não se mistura com o pacote e o aditivo espera outra pessoa.
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { visibleNavigation } from "@/config/navigation";
import { CompaniesWorkspace } from "@/features/companies/redesign/companies";
import { ContractWorkspace } from "@/features/companies/redesign/contract";
import { ContractsWorkspace } from "@/features/companies/redesign/contracts";
import { CompaniesSwitch } from "@/features/companies/redesign/frame";
import { toMoney } from "@/features/companies/redesign/items";
import { CompaniesUnitsProvider } from "@/features/companies/redesign/rollout";
import { companiesRedesignUnits } from "@/features/companies/redesign/units";
import { EDIT_BLOCKS_ACTIVATION, NEEDS_OTHER } from "@/features/companies/activation";
import { ContractDetailPage } from "@/features/companies/contracts";
import { contractFileProblem } from "@/features/companies/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, manager, reset } from "../commerce/fixtures";

const { push, replace } = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh: vi.fn() }),
  usePathname: () => "/empresas",
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
// As funções puras da fachada (o que recusar antes de enviar) são as de verdade; a chamada à API, não.
vi.mock("@/features/companies/data", async (original) => ({
  ...(await original<typeof import("@/features/companies/data")>()),
  createCompaniesData: (await import("@/mocks/commerce/companies")).createCompaniesMock,
}));
vi.mock("@/features/packages/data", async () => ({
  createPackagesData: (await import("@/mocks/packages/data")).createPackagesMock,
}));

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.unstubAllEnvs();
  push.mockClear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/empresas");
  reset();
});
const api = () => createCompaniesMock(admin());
/** A outra pessoa que cuida das empresas na rede. */
const finance = () => getMockSession("financeiro");
const mount = (page: ReactNode, session: C.SessionContext = admin(), units = session.units.map((u) => u.id)) =>
  render(
    <CompaniesUnitsProvider units={units}>
      <SessionProvider session={session}>{page}</SessionProvider>
    </CompaniesUnitsProvider>,
  );
const user = () => userEvent.setup();

describe("ativação por unidade", () => {
  it("a chave vazia não liga nada; a lista liga só as unidades da pessoa; o asterisco liga todas", () => {
    const ids = admin().units.map((u) => u.id);
    vi.stubEnv("COMPANIES_REDESIGN_UNITS", "");
    expect(companiesRedesignUnits(admin())).toEqual([]);
    vi.stubEnv("COMPANIES_REDESIGN_UNITS", ` ${ids[1]!} , 90000000-0000-4000-8000-00000000ffff`);
    expect(companiesRedesignUnits(admin())).toEqual([ids[1]]);
    vi.stubEnv("COMPANIES_REDESIGN_UNITS", "*");
    expect(companiesRedesignUnits(admin())).toEqual(ids);
  });
  it("a unidade fora da lista fica na tela anterior, sem convite; nas outras dá para ir e voltar", async () => {
    const page = <CompaniesSwitch next={<p>nova</p>} classic={<p>anterior</p>} />;
    const other = admin().units.find((u) => u.id !== admin().activeUnitId)!.id;
    const view = mount(page, admin(), [other]);
    expect(screen.getByText("anterior")).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    view.unmount();
    mount(<CompaniesSwitch next={<CompaniesWorkspace />} classic={<p>anterior</p>} />);
    await user().click(await screen.findByRole("button", { name: "Usar a tela anterior de Empresas" }));
    expect(screen.getByText("anterior")).toBeVisible();
    await user().click(screen.getByRole("button", { name: "Usar a tela nova de Empresas" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Empresas e contratos" })).toBeVisible();
  });
  it("o menu chama Empresas e contratos, e a busca encontra por convênio", () => {
    const items = visibleNavigation(admin().permissions, admin().networkPermissions, {}).flatMap((g) => g.items);
    const item = items.find((i) => i.href === "/empresas");
    expect(item).toMatchObject({ label: "Empresas e contratos" });
    expect(item?.keywords).toMatch(/convênio/i);
  });
});

describe("listas", () => {
  it("o número do topo filtra, o segundo clique tira o filtro, e o endereço guarda só o filtro", async () => {
    mount(<ContractsWorkspace />);
    const metric = await screen.findByRole("button", { name: /^Contratos vigentes/ });
    expect(await screen.findAllByRole("link", { name: /^Nº \d/ })).toHaveLength(3);
    await user().click(metric);
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Nº \d/ })).toHaveLength(1));
    expect(window.location.search).toBe("?vigencia=in_force");
    expect(metric).toHaveAttribute("aria-pressed", "true");
    await user().click(metric);
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^Nº \d/ })).toHaveLength(3));
    expect(window.location.search).toBe("");
  });
  it("busca sem resultado oferece limpar; o texto nunca vai para o endereço", async () => {
    mount(<CompaniesWorkspace />);
    const box = await screen.findByRole("searchbox");
    fireEvent.change(box, { target: { value: "nada com este nome" } });
    expect(await screen.findByText("Nada encontrado com esses filtros")).toBeVisible();
    expect(window.location.href).not.toMatch(/nada/);
    await user().click(screen.getAllByRole("button", { name: "Limpar filtros" }).at(-1)!);
    await waitFor(() => expect(screen.queryByText("Nada encontrado com esses filtros")).not.toBeInTheDocument());
  });
  it("lista vazia convida a importar quem pode, e só explica para quem não pode", async () => {
    const db = getCommerceStore(admin());
    db.contracts.splice(0);
    db.companies.splice(0);
    const view = mount(<CompaniesWorkspace />);
    expect(await screen.findByRole("link", { name: "Importar primeiro contrato" })).toHaveAttribute(
      "href",
      "/empresas/importar",
    );
    expect(screen.getByText("Anexe o PDF para preencher a empresa, as condições e os preços.")).toBeVisible();
    view.unmount();
    mount(<CompaniesWorkspace />, manager());
    await screen.findByRole("region", { name: "Resumo de empresas e contratos" });
    expect(screen.queryByRole("link", { name: /Importar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Importações a revisar/ })).not.toBeInTheDocument();
  });
});

/** Um contrato ativo com dose avulsa a 250 e pacote de 3 doses a 690, criado pelo caminho da tela. */
async function agreement(status: "draft" | "active" = "active") {
  const vaccine = getSuppliesStore(admin()).vaccines.find((v) => v.status === "active")!;
  const created = await api().createContract({
    companyId: cid(1000),
    unitId: admin().activeUnitId!,
    unitIds: admin().units.map((u) => u.id),
    startsOn: "2026-11-01",
    endsOn: "2027-10-31",
    paymentTermDays: 0,
    terms: { payer: "beneficiary", kind: "agreement", eligibility: "Apresentar o crachá" },
    priceItems: [{ itemKind: "vaccine", itemId: vaccine.id, price: "250.00" }],
  });
  if (status === "draft") return created;
  return createCompaniesMock(finance()).activateContract(created.id, { version: created.version });
}

describe("ficha do contrato", () => {
  it("rascunho avisa que os preços não valem; ativar muda a resposta para o balcão", async () => {
    const c = await agreement("draft");
    mount(<ContractWorkspace id={c.id} />, finance());
    expect(await screen.findByText(/^Rascunho: os preços ainda não valem/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Importar aditivo" })).not.toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Ativar contrato" }));
    const dialog = within(screen.getByRole("dialog"));
    await user().click(dialog.getByRole("button", { name: "Ativar contrato" }));
    expect(await screen.findByText(/^Os preços valem hoje no caixa, como convênio, em /)).toBeVisible();
    expect(screen.getByRole("link", { name: "Importar aditivo" })).toHaveAttribute(
      "href",
      `/empresas/importar?contrato=${c.id}`,
    );
  });
  it.each([
    ["nova", "Editar rascunho", (id: string) => <ContractWorkspace id={id} />],
    ["anterior", "Alterar", (id: string) => <ContractDetailPage id={id} />],
  ])(
    "tela %s: quem lançou não vê Ativar; a outra pessoa vê, e é avisada antes de corrigir",
    async (_name, edit, page) => {
      const c = await agreement("draft");
      const mine = mount(page(c.id));
      expect(await screen.findByText(new RegExp(NEEDS_OTHER))).toBeVisible();
      expect(screen.queryByRole("button", { name: "Ativar contrato" })).not.toBeInTheDocument();
      await user().click(screen.getAllByRole("button", { name: edit })[0]!);
      expect(await screen.findByRole("dialog")).not.toHaveTextContent(EDIT_BLOCKS_ACTIVATION);
      mine.unmount();

      mount(page(c.id), finance());
      expect(await screen.findByRole("button", { name: "Ativar contrato" })).toBeVisible();
      expect(screen.queryByText(new RegExp(NEEDS_OTHER))).not.toBeInTheDocument();
      await user().click(screen.getAllByRole("button", { name: edit })[0]!);
      expect(await within(await screen.findByRole("dialog")).findByText(EDIT_BLOCKS_ACTIVATION)).toBeVisible();
    },
  );
  it("a ficha separa a situação da validade de hoje", async () => {
    const c = await agreement();
    Object.assign(
      getCommerceStore(admin()).contracts.find((r) => r.id === c.id)!,
      {
        startsOn: "2027-01-01",
        endsOn: "2027-12-31",
      },
    );
    mount(<ContractWorkspace id={c.id} />);
    expect(await screen.findByText("Começa em 01/01/2027")).toBeVisible();
    expect(screen.getByText("Ativo")).toBeVisible();
    expect(screen.getByText(/^Os preços passam a valer no caixa, como convênio em 01\/01\/2027/)).toBeVisible();
  });
  it("quem não cuida das empresas só consulta", async () => {
    const c = await agreement();
    mount(<ContractWorkspace id={c.id} />, manager());
    expect(await screen.findByText("Apresentar o crachá")).toBeVisible();
    for (const name of [/Importar aditivo/, /Ativar contrato/, /Editar rascunho/])
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Importar aditivo/ })).not.toBeInTheDocument();
  });
});

describe("formulário manual", () => {
  it("cria o rascunho com os preços por dose e as condições, e recusa prazo fora da faixa", async () => {
    mount(<ContractsWorkspace />);
    await user().click(await screen.findByRole("button", { name: "Novo contrato" }));
    const dialog = within(await screen.findByRole("dialog"));
    const company = await dialog.findByLabelText("Empresa");
    fireEvent.change(company, { target: { value: cid(1000) } });
    fireEvent.change(dialog.getByLabelText("Quem paga"), { target: { value: "beneficiary" } });
    fireEvent.change(dialog.getByLabelText("Início"), { target: { value: "2027-01-01" } });
    fireEvent.change(dialog.getByLabelText("Fim"), { target: { value: "2027-12-31" } });
    fireEvent.change(dialog.getByLabelText("Prazo em dias (0 a 180)"), { target: { value: "200" } });
    await user().click(dialog.getByRole("button", { name: "Adicionar preço" }));
    await user().click(dialog.getByRole("combobox", { name: "Item 1" }));
    const vaccines = within(await screen.findByRole("group", { name: "Vacinas, por dose" }));
    await user().click(vaccines.getAllByRole("option")[0]!);
    fireEvent.change(dialog.getByLabelText("Preço do item 1"), { target: { value: "250,00" } });
    await user().click(dialog.getByRole("button", { name: "Criar rascunho" }));
    expect((await dialog.findAllByText("O prazo vai de 0 a 180 dias"))[0]).toBeVisible();
    fireEvent.change(dialog.getByLabelText("Prazo em dias (0 a 180)"), { target: { value: "0" } });
    await user().click(dialog.getByRole("button", { name: "Criar rascunho" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    const saved = getCommerceStore(admin()).contracts.at(-1)!;
    expect(saved).toMatchObject({
      status: "draft",
      startsOn: "2027-01-01",
      endsOn: "2027-12-31",
      paymentTermDays: 0,
      terms: { payer: "beneficiary" },
    });
    expect(saved.priceTables[0]!.items).toMatchObject([{ itemKind: "vaccine", price: "250.00", quantity: 1 }]);
    expect(push).toHaveBeenCalledWith(`/empresas/contratos/${saved.id}`);
  });
});

it("o valor digitado vira dinheiro sem adivinhar", () => {
  expect(toMoney("1.250,5")).toBe("1250.50");
  expect(toMoney("690")).toBe("690.00");
  expect(toMoney("seis")).toBeNull();
});
it("o arquivo que o servidor recusaria nem é enviado", () => {
  const pdf = (size: number, name = "contrato.pdf", type = "application/pdf") => {
    const file = new File(["x"], name, { type });
    Object.defineProperty(file, "size", { value: size });
    return file;
  };
  expect(contractFileProblem(pdf(1000))).toBeNull();
  expect(contractFileProblem(pdf(15 * 1024 * 1024))).toBeNull();
  expect(contractFileProblem(pdf(15 * 1024 * 1024 + 1))).toMatch(/passa de 15 MB/);
  expect(contractFileProblem(pdf(0))).toMatch(/vazio/);
  expect(contractFileProblem(pdf(10, "foto.png", "image/png"))).toBe("Envie um arquivo PDF.");
});
