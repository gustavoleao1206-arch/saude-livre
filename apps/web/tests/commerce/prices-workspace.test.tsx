// ADR-0062 (T-0099): a tela nova de preços. As regras puras (busca, ordem, diferença, próxima troca) e a tela sobre a
// API fictícia em memória: o vigente vem pronto da API, nada ausente vira R$ 0,00, quem não gere não vê as ações de
// gestão, o histórico abre ao lado e o preço novo mostra a diferença antes de gravar. Só dados sintéticos.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createSalesMock } from "@/mocks/commerce/sales";
import * as salesData from "@/features/sales/data";
import * as packagesData from "@/features/packages/data";
import { createPackagesMock } from "@/mocks/packages/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { PricesPage } from "@/features/sales/prices";
import {
  DEFAULT_SORT,
  EMPTY_FILTERS,
  detailOf,
  filterRows,
  nextChangeDelay,
  priceDelta,
  priceText,
  sharedSource,
  sortRows,
  toRows,
} from "@/features/sales/price-table/model";
import { layoutFor } from "@/features/sales/price-table/use-width";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, reset } from "./fixtures";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/vendas/precos",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});

const NOW = "2026-11-14T15:00:00.000Z";
const vaccine = (id: string, name: string, current: string | null, extra: Partial<C.SalePriceTableRow> = {}) =>
  ({
    itemKind: "vaccine",
    itemId: id,
    itemName: name,
    current: current
      ? { price: current, source: "network", validFrom: "2026-01-01T03:00:00.000Z", unitPriceOlderThanNetwork: false }
      : null,
    scheduled: null,
    catalog: { abbreviation: null, aliases: [], cardGroup: null, sipniCode: null, products: [] },
    ...extra,
  }) satisfies C.SalePriceTableRow;
const id = (n: number) => `81000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TABLE: C.SalePriceTable = {
  unitId: id(900),
  evaluatedAt: NOW,
  items: [
    vaccine(id(1), "Meningocócica B", "731.40", {
      catalog: {
        abbreviation: "MenB",
        aliases: ["meningo B"],
        cardGroup: "meningo_b",
        sipniCode: null,
        products: [
          {
            tradeName: "Menibê Sintética",
            manufacturer: "Laboratório Exemplo",
            gtin: "7890000000017",
            anvisaRegistration: "1000000000017",
            sipniCode: null,
          },
        ],
      },
    }),
    vaccine(id(2), "Meningocócica ACWY", "390.00"),
    vaccine(id(3), "Tríplice viral (sarampo, caxumba e rubéola)", "1234.56"),
    vaccine(id(4), "Hepatite A pediátrica", "99.90"),
    vaccine(id(5), "Dengue sintética", null, {
      scheduled: { price: "480.00", source: "network", validFrom: "2026-11-14T15:00:30.000Z" },
    }),
  ],
};

describe("regras da lista", () => {
  const rows = toRows(TABLE);
  it("acha sem acento, por marca, fabricante, sigla e nome alternativo", () => {
    const names = (query: string) => filterRows(rows, { ...EMPTY_FILTERS, query }).map((r) => r.itemName);
    expect(names("meningo")).toEqual(["Meningocócica B", "Meningocócica ACWY"]);
    expect(names("triplice")).toEqual(["Tríplice viral (sarampo, caxumba e rubéola)"]);
    expect(names("menibe")).toEqual(["Meningocócica B"]);
    expect(names("laboratorio exemplo")).toEqual(["Meningocócica B"]);
    expect(names("MENB")).toEqual(["Meningocócica B"]);
    expect(names("hepatite a ped")).toEqual(["Hepatite A pediátrica"]);
    expect(names("   ")).toHaveLength(rows.length);
  });
  it("filtra pela origem do vigente, ou do agendado quando ainda não há vigente", () => {
    expect(filterRows(rows, { ...EMPTY_FILTERS, source: "unit" })).toEqual([]);
    expect(filterRows(rows, { ...EMPTY_FILTERS, source: "network" })).toHaveLength(rows.length);
  });
  it("ordena o preço pelo número, com quem não tem preço vigente no fim", () => {
    const prices = (dir: "asc" | "desc") => sortRows(rows, { key: "price", dir }).map((r) => r.current?.price ?? null);
    expect(prices("asc")).toEqual(["99.90", "390.00", "731.40", "1234.56", null]);
    expect(prices("desc")).toEqual(["1234.56", "731.40", "390.00", "99.90", null]);
    expect(sortRows(rows, DEFAULT_SORT).map((r) => r.itemName)).toEqual([
      "Dengue sintética",
      "Hepatite A pediátrica",
      "Meningocócica ACWY",
      "Meningocócica B",
      "Tríplice viral (sarampo, caxumba e rubéola)",
    ]);
  });
  it("mostra a segunda linha só quando acrescenta algo", () => {
    expect(rows.find((r) => r.itemId === id(1))!.detail).toBe("Menibê Sintética · Laboratório Exemplo");
    expect(rows.find((r) => r.itemId === id(2))!.detail).toBeNull();
    expect(detailOf({ ...rows[0]!, itemKind: "service", catalog: null })).toBe("Serviço");
  });
  it("a origem igual em todas as linhas aparece uma vez só", () => {
    expect(sharedSource(rows)).toBe("network");
    expect(
      sharedSource(
        toRows({
          ...TABLE,
          items: [...TABLE.items, vaccine(id(6), "Raiva", "170.00")].map((r, i) =>
            i === 0 && r.current ? { ...r, current: { ...r.current, source: "unit" as const } } : r,
          ),
        }),
      ),
    ).toBeNull();
  });
  it("o valor nunca se separa do símbolo e não perde os centavos", () => {
    expect(priceText("1234.56")).toBe("R$\u00a01.234,56");
    expect(priceText("4321.09")).toBe("R$\u00a04.321,09");
  });
  it("calcula a diferença em reais e em percentual, sem percentual quando a base falta ou é zero", () => {
    expect(priceDelta("171.90", "189.09")).toEqual({
      kind: "change",
      amount: "+R$\u00a017,19",
      percent: "+10,00%",
      reason: null,
    });
    expect(priceDelta("731.40", "694.83")).toMatchObject({ amount: "−R$\u00a036,57", percent: "−5,00%" });
    expect(priceDelta("731.40", "731.40")).toEqual({ kind: "same" });
    expect(priceDelta(null, "480.00")).toMatchObject({ percent: null, reason: "Sem preço vigente para comparar." });
    expect(priceDelta("0.00", "10.00")).toMatchObject({
      percent: null,
      reason: "O preço atual é zero: não há percentual.",
    });
    expect(priceDelta("10.00", null)).toEqual({ kind: "none" });
  });
  it("relê a tabela um segundo depois da próxima troca, pela hora do servidor", () => {
    const received = Date.parse(NOW);
    vi.spyOn(Date, "now").mockReturnValue(received);
    expect(nextChangeDelay(TABLE, received)).toBe(31_000);
    expect(nextChangeDelay({ ...TABLE, items: TABLE.items.slice(0, 2) }, received)).toBeNull();
  });
  it("escolhe o desenho pela largura que a lista tem", () => {
    expect(layoutFor(null)).toBe("wide");
    expect(layoutFor(980)).toBe("wide");
    expect(layoutFor(720)).toBe("compact");
    expect(layoutFor(358)).toBe("list");
  });
});

function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const on = (session: C.SessionContext) => <PricesPage redesignUnits={[session.activeUnitId!]} />;
async function loaded() {
  return screen.findByRole("table", { name: "Preços vigentes da unidade" });
}

describe("tela nova de preços", () => {
  it("sem a unidade ligada, continua a tela anterior", async () => {
    mount(<PricesPage redesignUnits={[]} />);
    expect(await screen.findByRole("table", { name: "Tabela vigente da unidade" })).toBeVisible();
    expect(screen.queryByRole("searchbox", { name: "Buscar nos preços" })).not.toBeInTheDocument();
  });

  it("lista o vigente da API, com a contagem, e filtra enquanto se digita", async () => {
    const session = admin();
    const expected = await createSalesMock(session).priceTable({ unitId: session.activeUnitId! });
    mount(on(session));
    const table = await loaded();
    const total = expected.items.length;
    await screen.findByText(`${String(total)} ${total === 1 ? "item" : "itens"}`);
    expect(within(table).getAllByRole("row")).toHaveLength(total + 1);
    const first = expected.items.find((r) => r.current)!;
    await userEvent.type(screen.getByRole("searchbox", { name: "Buscar nos preços" }), first.itemName.slice(0, 4));
    await waitFor(() => expect(screen.getByText(new RegExp(`^\\d+ de ${String(total)} ite`))).toBeVisible());
    expect(within(table).getByText(first.itemName, { exact: true })).toBeVisible();
    await userEvent.clear(screen.getByRole("searchbox", { name: "Buscar nos preços" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Buscar nos preços" }), "zzzz");
    await userEvent.click(await screen.findByRole("button", { name: "Limpar filtros" }));
    expect(screen.getByRole("searchbox", { name: "Buscar nos preços" })).toHaveValue("");
  });

  it("item só com preço agendado aparece sem preço vigente, nunca como R$ 0,00", async () => {
    const session = admin();
    const api = createSalesMock(session);
    const before = await api.priceTable({ unitId: session.activeUnitId! });
    const services = await api.services({ status: "active" });
    const free = services.items.find((s) => !before.items.some((r) => r.itemId === s.id));
    const target = free ?? (await api.createService({ name: "Curativo sintético", description: null }));
    await api.createPrice({
      itemKind: "service",
      itemId: target.id,
      unitId: null,
      price: "45.50",
      validFrom: new Date(Date.parse(NOW) + 86_400_000).toISOString(),
    });
    mount(on(session));
    const table = await loaded();
    const line = within(table).getByText(target.name, { exact: true }).closest("tr")!;
    expect(within(line).getByText("Sem preço vigente")).toBeVisible();
    expect(line.textContent).not.toMatch(/R\$\s0,00/);
    expect(line.textContent).toMatch(/R\$\s45,50 em/);
  });

  it("recepção consulta e vê o histórico, sem as ações de gestão nem as alçadas", async () => {
    mount(on(reception()), reception());
    const table = await loaded();
    expect(screen.queryByRole("button", { name: "Novo preço" })).not.toBeInTheDocument();
    expect(within(table).queryAllByRole("button", { name: /^Novo preço de / })).toHaveLength(0);
    expect(screen.queryByRole("tab", { name: "Alçadas" })).not.toBeInTheDocument();
    const history = within(table).getAllByRole("button", { name: /^Histórico de / })[0]!;
    await userEvent.click(history);
    const panel = await screen.findByRole("dialog", { name: /^Histórico de / });
    expect(await within(panel).findByRole("list", { name: "Alterações de preço" })).toBeVisible();
    expect(within(panel).queryByRole("button", { name: /^Ações:/ })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(history).toHaveFocus();
  });

  it("preço novo mostra a diferença antes de gravar e cancelar não grava", async () => {
    const session = admin();
    const api = createSalesMock(session);
    const expected = await api.priceTable({ unitId: session.activeUnitId! });
    const item = expected.items.find((r) => r.current && r.itemKind === "vaccine")!;
    mount(on(session));
    const table = await loaded();
    await userEvent.click(within(table).getByRole("button", { name: `Novo preço de ${item.itemName}` }));
    const dialog = await screen.findByRole("dialog", { name: "Novo preço" });
    expect(await within(dialog).findByLabelText("Item")).toHaveValue(item.itemId);
    const doubled = (Number(item.current!.price) * 2).toFixed(2);
    await userEvent.type(within(dialog).getByLabelText("Novo preço"), doubled.replace(".", ","));
    const summary = dialog.querySelector("[data-price-summary]")!;
    await waitFor(() => expect(summary.textContent).toContain("(+100,00%)"));
    expect(summary.textContent).toMatch(/Hoje em .+: R\$\s/);
    expect(summary.textContent).toContain("a partir de agora");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const after = await api.priceTable({ unitId: session.activeUnitId! });
    expect(after.items.find((r) => r.itemId === item.itemId)!.current).toEqual(item.current);
  });

  it("depois de confirmar, a linha mostra o preço novo e o anúncio diz que vale agora", async () => {
    const session = admin();
    const api = createSalesMock(session);
    const expected = await api.priceTable({ unitId: session.activeUnitId! });
    const item = expected.items.find((r) => r.current && r.itemKind === "vaccine")!;
    mount(on(session));
    const table = await loaded();
    await userEvent.click(within(table).getByRole("button", { name: `Novo preço de ${item.itemName}` }));
    const dialog = await screen.findByRole("dialog", { name: "Novo preço" });
    await userEvent.type(await within(dialog).findByLabelText("Novo preço"), "1.111,11");
    await userEvent.click(within(dialog).getByLabelText("Conferi os dados e confirmo esta operação"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Cadastrar preço" }));
    await screen.findByText(
      new RegExp(`^Preço de ${item.itemName} atualizado: R\\$\\s1\\.111,11 vale a partir de agora\\.$`),
    );
    const line = within(table).getByText(item.itemName, { exact: true }).closest("tr")!;
    await waitFor(() => expect(line.textContent).toMatch(/R\$\s1\.111,11/));
    expect(line.textContent).toContain("Unidade");
  });

  it("sem a tabela, o preço novo fica desligado e a falha oferece tentar de novo", async () => {
    const session = admin();
    const api = createSalesMock(session);
    let failing = true;
    vi.spyOn(salesData, "createSalesData").mockImplementation(() => ({
      ...api,
      priceTable: async (q) => {
        if (failing) throw new ProblemError(problemFromCode("internal_error"));
        return api.priceTable(q);
      },
    }));
    mount(on(session));
    const retry = await screen.findByRole("button", { name: "Tentar novamente" });
    const add = screen.getByRole("button", { name: "Novo preço" });
    expect(add).toBeDisabled();
    await userEvent.click(add);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    failing = false;
    await userEvent.click(retry);
    await loaded();
    expect(screen.getByRole("button", { name: "Novo preço" })).toBeEnabled();
    // O clique feito durante a falha não abre o formulário depois.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("pacote escolhido no formulário aparece pelo nome no resumo", async () => {
    const session = admin();
    const base = createPackagesMock(session);
    const synthetic = { id: "90000000-0000-4000-8000-000000000777", name: "Pacote sintético de exemplo" };
    vi.spyOn(packagesData, "createPackagesData").mockImplementation(() => ({
      ...base,
      list: async (q) => ({ ...(await base.list(q)), items: [synthetic as unknown as C.VaccinePackage] }),
    }));
    mount(on(session));
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Novo preço" }));
    const dialog = await screen.findByRole("dialog", { name: "Novo preço" });
    await userEvent.selectOptions(await within(dialog).findByLabelText("Tipo do item"), "package");
    const item = await within(dialog).findByLabelText("Item");
    await within(item).findByRole("option", { name: synthetic.name });
    await userEvent.selectOptions(item, synthetic.id);
    await waitFor(() => expect(dialog.querySelector("[data-price-summary] p")?.textContent).toBe(synthetic.name));
  });

  it("excluir o único preço agendado deixa o painel sem preço, sem a troca antiga", async () => {
    // O painel compara com o relógio do navegador; a API fictícia está parada em NOW.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(NOW));
    const session = admin();
    const api = createSalesMock(session);
    const service = await api.createService({ name: "Aplicação domiciliar sintética", description: null });
    await api.createPrice({
      itemKind: "service",
      itemId: service.id,
      unitId: null,
      price: "61.00",
      validFrom: new Date(Date.parse(NOW) + 5 * 86_400_000).toISOString(),
    });
    mount(on(session));
    const table = await loaded();
    await userEvent.click(within(table).getByRole("button", { name: `Histórico de ${service.name}` }));
    const panel = await screen.findByRole("dialog", { name: `Histórico de ${service.name}` });
    expect(await within(panel).findByText(/Muda para/)).toBeVisible();
    await userEvent.click(await within(panel).findByRole("button", { name: /^Ações:/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Excluir" }));
    const confirm = await screen.findByRole("dialog", { name: "Excluir este preço agendado?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Confirmar exclusão" }));
    await waitFor(() => expect(within(table).queryByText(service.name, { exact: true })).not.toBeInTheDocument());
    expect(within(panel).getByText("Sem preço vigente")).toBeVisible();
    expect(within(panel).queryByText(/Muda para/)).not.toBeInTheDocument();
    expect(await within(panel).findByText("Cancelado")).toBeVisible();
  });
});
