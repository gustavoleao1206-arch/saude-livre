// ADR-0063: o editor da venda, o recebimento de outra unidade e a gestão de caixas no PDV, com os dados fictícios do
// comércio. O que não pode falhar: a dose já paga não gera cobrança nem venda, confirmar não cobra, e a conferência do
// Financeiro usa as mesmas sessões do balcão.
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as C from "@sl/contracts";
import { CashManagementPage } from "@/features/cash/management";
import { OtherUnitReceive } from "@/features/sales/pdv/other-unit";
import { PdvUnitsProvider } from "@/features/sales/pdv/rollout";
import { PdvSale } from "@/features/sales/pdv/sale";
import { QuickSale } from "@/features/sales/quick-sale";
import { createDraft, saleContext } from "@/features/sales/quick-sale-data";
import { DeskProvider } from "@/features/sales/rollout";
import { Till, type TillState } from "@/features/sales/till";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, confirmed, manager, payer, reset } from "./fixtures";

const { replace, push, fitIn, override } = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  fitIn: vi.fn(),
  /** Só alguns testes trocam a chamada de pagamento e a leitura da venda. */
  override: {
    pay: undefined as undefined | ((...args: unknown[]) => unknown),
    get: undefined as undefined | ((...args: unknown[]) => unknown),
  },
}));
vi.mock("@/features/sales/data", async () => {
  const { createSalesMock: create } = await import("@/mocks/commerce/sales");
  return {
    createSalesData: (s: C.SessionContext) => ({
      ...create(s),
      ...Object.fromEntries(Object.entries(override).filter(([, v]) => v)),
    }),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => "/vendas/nova",
  useRouter: () => ({ replace, push, refresh: vi.fn() }),
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("@/features/sales/quick-sale-data", () => ({ createDraft: vi.fn(), saleContext: vi.fn() }));
vi.mock("@/features/sales/desk-model", async (original) => ({
  ...(await original<typeof import("@/features/sales/desk-model")>()),
  searchDesk: async () => ({ rows: [] }),
}));
vi.mock("@/features/appointments/data", () => ({ createAppointmentsData: () => ({ fitIn }) }));

const open: TillState = {
  mine: {
    id: cid(600),
    status: "open",
    dayOver: false,
    register: { id: cid(901), name: "Caixa sintético" },
  } as C.CashSessionMine,
  registers: 0,
  free: false,
};
function Pdv({ session = admin(), children }: { session?: C.SessionContext; children: ReactNode }) {
  return (
    <SessionProvider session={session}>
      <PdvUnitsProvider units={[session.activeUnitId]}>
        <DeskProvider units={[session.activeUnitId]}>
          <Till.Provider value={open}>{children}</Till.Provider>
        </DeskProvider>
      </PdvUnitsProvider>
    </SessionProvider>
  );
}
const VACCINE = "Influenza sintética";
/** A dose da venda 3 da massa fictícia, como parte de um pacote já pago. */
function paidDose() {
  const db = getCommerceStore(admin());
  const right = db.entitlements.find((e) => e.status === "pending")!;
  const box = { packageId: cid(801), packageName: "Pacote sintético", dueAt: "2027-01-10T12:00:00Z", expired: false };
  right.package = { ...right.package, ...box } as NonNullable<typeof right.package>;
  return {
    id: right.id,
    saleItemId: right.saleItemId,
    vaccineId: right.vaccineId,
    vaccineName: right.vaccineName,
    status: right.status,
    saleId: right.saleId,
    saleNumber: right.saleNumber,
    paid: true,
    package: box,
  } satisfies C.SaleContext["entitlements"][number];
}
const context = (extra: Partial<C.SaleContext> = {}) =>
  vi.mocked(saleContext).mockResolvedValue({
    unitId: admin().activeUnitId,
    appointments: [],
    entitlements: [],
    drafts: [],
    truncated: false,
    vaccines: [],
    ...extra,
  });
async function choosePerson() {
  const name = await screen.findByRole("combobox", { name: "Paciente para novos itens" });
  fireEvent.change(name, { target: { value: "Ana Família" } });
  fireEvent.click(await screen.findByRole("option", { name: "Ana Família Exemplo" }));
}
async function addItem(name: string) {
  const lookup = screen.getByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(lookup, { target: { value: name } });
  await screen.findByRole("option", { name: new RegExp(name) });
  fireEvent.keyDown(lookup, { key: "Enter" });
  return screen.findByRole("article", { name: new RegExp(name) });
}
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  reset();
  override.pay = undefined;
  override.get = undefined;
  window.history.replaceState({}, "", "/vendas/nova");
  context();
  fitIn.mockResolvedValue({});
  vi.mocked(createDraft).mockImplementation((s, v) => createSalesMock(s).create(v));
});

describe("a venda no PDV", () => {
  it("T02 e T09 · só a dose do pacote: nada a cobrar, nenhuma venda criada, e a pessoa vai à sala", async () => {
    const right = paidDose();
    context({ entitlements: [right] });
    const db = getCommerceStore(admin());
    const before = db.sales.length;
    render(
      <Pdv>
        <QuickSale />
      </Pdv>,
    );
    await choosePerson();
    fireEvent.click(await screen.findByRole("button", { name: "Usar dose do pacote" }));
    expect(await screen.findByRole("heading", { name: "Nada a cobrar" })).toBeInTheDocument();
    // Só o identificador opaco do direito vai ao endereço.
    expect(window.location.search).toBe(`?usar=${right.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Encaminhar à sala" }));
    await screen.findByText("Encaminhada à sala. A sala já vê esta pessoa.");
    expect(fitIn).toHaveBeenCalledTimes(1);
    expect(fitIn).toHaveBeenCalledWith({
      unitId: admin().activeUnitId,
      patientId: payer().id,
      mode: "walk_in",
      items: [{ entitlementId: right.id }],
    });
    expect(createDraft).not.toHaveBeenCalled();
    expect(db.sales).toHaveLength(before);
    fireEvent.click(screen.getByRole("button", { name: "Próximo atendimento" }));
    expect(push).toHaveBeenCalledWith("/vendas");
  });
  it("T02 · a vacina já contratada sai da cobrança e o resto da venda continua", async () => {
    const right = paidDose();
    context({ entitlements: [right] });
    render(
      <Pdv>
        <QuickSale />
      </Pdv>,
    );
    await choosePerson();
    fireEvent.click(screen.getByRole("button", { name: "O pagador é o paciente" }));
    await addItem("Taxa domiciliar");
    const row = await addItem(VACCINE);
    fireEvent.click(await within(row.parentElement!).findByText("Usar dose do pacote", { selector: "summary" }));
    fireEvent.click(within(row.parentElement!).getByRole("button", { name: "Usar sem cobrar" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: new RegExp(VACCINE) })).toBeNull());
    expect(screen.getByRole("article", { name: /Taxa domiciliar/ })).toBeInTheDocument();
    const paid = await screen.findByRole("region", { name: "Doses já pagas neste atendimento" });
    expect(within(paid).getByText(/Pacote sintético · Sem nova cobrança/)).toBeInTheDocument();
    // Confirmar leva a escolha junto, na mesma área.
    const submit = screen.getAllByRole("button", { name: "Confirmar e receber" })[0]!;
    await waitFor(() => expect(submit).toBeEnabled(), { timeout: 4000 });
    fireEvent.click(submit);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Confirmar não cobra/)).toBeInTheDocument();
    fireEvent.click(dialog.getByLabelText("Conferi os dados e confirmo esta operação"));
    const extra = dialog.queryByLabelText(/Conferi o que já foi contratado/);
    if (extra) fireEvent.click(extra);
    fireEvent.click(dialog.getByRole("button", { name: "Confirmar e receber" }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    const sale = getCommerceStore(admin()).sales.at(-1)!;
    expect(sale).toMatchObject({ status: "confirmed", paidTotal: "0.00", payments: [] });
    expect(sale.items.map((i) => i.itemKind)).toEqual(["service"]);
    expect(replace).toHaveBeenCalledWith(`/vendas/${sale.id}?acao=receber&usar=${right.id}`);
  });
  it("T02 · com quantidade 2, usar uma dose tira só uma da cobrança, e a mesma dose não é oferecida de novo", async () => {
    const right = paidDose();
    context({ entitlements: [right] });
    render(
      <Pdv>
        <QuickSale />
      </Pdv>,
    );
    await choosePerson();
    const row = await addItem(VACCINE);
    const quantity = within(row).getByLabelText(/Quantidade/);
    fireEvent.change(quantity, { target: { value: "2" } });
    fireEvent.click(await within(row.parentElement!).findByText("Usar dose do pacote", { selector: "summary" }));
    fireEvent.click(within(row.parentElement!).getByRole("button", { name: "Usar sem cobrar" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("article", { name: new RegExp(VACCINE) })).getByLabelText(/Quantidade/),
      ).toHaveValue(1),
    );
    expect(window.location.search).toBe(`?usar=${right.id}`);
    expect(screen.queryByRole("button", { name: "Usar sem cobrar" })).toBeNull();
  });
  it("T02 · com o rascunho já salvo, trocar o único item pela dose paga exclui o rascunho e segue à sala", async () => {
    const right = paidDose();
    context({ entitlements: [right] });
    render(
      <Pdv>
        <QuickSale />
      </Pdv>,
    );
    await choosePerson();
    fireEvent.click(screen.getByRole("button", { name: "O pagador é o paciente" }));
    const row = await addItem(VACCINE);
    // O salvamento automático cria o rascunho com a cobrança.
    await waitFor(() => expect(window.location.search).toMatch(/rascunho=/), { timeout: 4000 });
    const draft = getCommerceStore(admin()).sales.at(-1)!;
    expect(draft.status).toBe("draft");
    fireEvent.click(await within(row.parentElement!).findByText("Usar dose do pacote", { selector: "summary" }));
    fireEvent.click(within(row.parentElement!).getByRole("button", { name: "Usar sem cobrar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Excluir o rascunho e continuar" }));
    expect(await screen.findByRole("heading", { name: "Nada a cobrar" })).toBeInTheDocument();
    expect(getCommerceStore(admin()).sales.find((s) => s.id === draft.id)!.status).toBe("discarded");
    expect(window.location.search).toBe(`?usar=${right.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Encaminhar à sala" }));
    await screen.findByText("Encaminhada à sala. A sala já vê esta pessoa.");
    expect(createDraft).toHaveBeenCalledTimes(1);
  });
  it("a dose ainda não paga não é oferecida como paga", async () => {
    context({ entitlements: [{ ...paidDose(), package: undefined, paid: false }] });
    render(
      <Pdv>
        <QuickSale />
      </Pdv>,
    );
    await choosePerson();
    expect(await screen.findByRole("link", { name: "Receber ou encaminhar pela venda" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Usar dose/ })).toBeNull();
  });
  it("com o PDV desligado, a dose do pacote só é indicada e a confirmação continua como era", async () => {
    context({ entitlements: [paidDose()] });
    render(
      <SessionProvider session={admin()}>
        <DeskProvider units={[admin().activeUnitId]}>
          <QuickSale />
        </DeskProvider>
      </SessionProvider>,
    );
    await choosePerson();
    await screen.findByText(new RegExp(`${VACCINE} · Pacote sintético`));
    expect(screen.queryByRole("button", { name: "Usar dose do pacote" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "O pagador é o paciente" }));
    await addItem("Taxa domiciliar");
    const submit = screen.getAllByRole("button", { name: "Confirmar venda" })[0]!;
    await waitFor(() => expect(submit).toBeEnabled(), { timeout: 4000 });
    fireEvent.click(submit);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("O recebimento será registrado separadamente no caixa.")).toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Confirmar e receber" })).toBeNull();
  });
});

describe("o saldo no atendimento", () => {
  const back = () => fireEvent(document, new Event("visibilitychange"));
  it("é relido ao voltar à aba, menos com um pagamento em conferência", async () => {
    const sale = await confirmed(admin());
    const get = vi.fn(async () => sale as C.Sale);
    override.get = get;
    override.pay = vi.fn().mockRejectedValue(new TypeError("rede"));
    render(
      <Pdv>
        <PdvSale id={sale.id} used={[]} fallback={null} />
      </Pdv>,
    );
    await screen.findByLabelText("Valor a receber");
    expect(get).toHaveBeenCalledTimes(1);
    back();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
    await screen.findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 });
    const reads = get.mock.calls.length;
    back();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(get).toHaveBeenCalledTimes(reads);
    expect(screen.getByRole("button", { name: "Próximo atendimento" })).toBeDisabled();
  });
});

describe("T06 · venda de outra unidade do mesmo CNPJ", () => {
  const summary: C.SaleOtherUnitSummary = {
    id: cid(70),
    number: 4321,
    unit: { id: cid(71), name: "Ponta Verde sintética" },
    items: [{ itemName: "Vacina sintética", quantity: 2, total: "120.00" }],
    total: "120.00",
    paid: "20.00",
    openBalance: "100.00",
    version: 3,
  };
  const result = { id: summary.id, unitId: summary.unit.id, payments: [] } as unknown as C.Sale;
  function mount(read: () => Promise<C.SaleOtherUnitSummary[]>, pay: (...args: unknown[]) => unknown) {
    const onPaid = vi.fn();
    override.pay = pay;
    render(
      <Pdv>
        <OtherUnitReceive sale={summary} read={read} onStale={vi.fn()} onPaid={onPaid} onClose={vi.fn()} />
      </Pdv>,
    );
    return onPaid;
  }
  async function confirm() {
    const amount = await screen.findByLabelText("Valor a receber");
    expect(amount).toHaveValue("100,00");
    // Origem da venda e unidade que recebe aparecem antes de cobrar.
    expect(screen.getByText("Ponta Verde sintética")).toBeInTheDocument();
    expect(screen.getByText("O valor entra em")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  }
  it("a resposta perdida é conferida pelo valor pago e recuperada com a mesma chave", async () => {
    const pay = vi.fn().mockRejectedValueOnce(new TypeError("rede")).mockResolvedValueOnce(result);
    const onPaid = mount(async () => [{ ...summary, paid: "120.00", openBalance: "0.00" }], pay);
    await confirm();
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(pay).toHaveBeenCalledTimes(2);
    expect(pay.mock.calls[1]).toEqual(pay.mock.calls[0]);
    expect(pay.mock.calls[0]![1]).toMatchObject({ saleVersion: 3, amount: "100.00" });
  });
  it("um saldo relido no meio da conferência não esconde o pagamento que já entrou", async () => {
    const pay = vi.fn().mockRejectedValueOnce(new TypeError("rede")).mockResolvedValue(result);
    const onPaid = vi.fn();
    const onPending = vi.fn();
    override.pay = pay;
    let now = summary;
    const view = (sale: C.SaleOtherUnitSummary) => (
      <Pdv>
        <OtherUnitReceive
          sale={sale}
          read={async () => [now]}
          onStale={vi.fn()}
          onPaid={onPaid}
          onClose={vi.fn()}
          onPending={onPending}
        />
      </Pdv>
    );
    const { rerender } = render(view(summary));
    await confirm();
    await screen.findByText(/ainda não aparece na venda/, {}, { timeout: 4000 });
    // A tela em volta trava a busca e o "Atualizar saldo" enquanto a conferência está aberta.
    expect(onPending).toHaveBeenLastCalledWith(true);
    now = { ...summary, paid: "120.00", openBalance: "0.00", version: 4 };
    rerender(view(now));
    fireEvent.click(screen.getByRole("button", { name: "Consultar de novo" }));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(pay.mock.calls[1]).toEqual(pay.mock.calls[0]);
  });
  it("se o valor é de outra pessoa, a versão recusa e a tela não conta como recebido aqui", async () => {
    const pay = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("rede"))
      .mockRejectedValue(new ProblemError(problemFromCode("resource.version_conflict")));
    const onPaid = mount(async () => [{ ...summary, paid: "120.00", openBalance: "0.00" }], pay);
    await confirm();
    expect(await screen.findByText(/ainda não aparece na venda/, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(onPaid).not.toHaveBeenCalled();
  });
});

describe("gestão de caixas do Financeiro", () => {
  const links = () =>
    screen
      .getAllByRole("link")
      .map((l) => [l.textContent, l.getAttribute("href")])
      .filter(([, href]) => !/^\/financeiro\/(?!contas\?)/.test(href!));
  it("o Financeiro confere as mesmas sessões, sem vender nem operar caixa", async () => {
    render(
      <Pdv session={getMockSession("financeiro")}>
        <CashManagementPage />
      </Pdv>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Gestão de caixas" })).toBeInTheDocument();
    expect(links()).toContainEqual(["Cadastro de caixas", "/financeiro/contas?voltar=gestao"]);
    expect(links().map(([label]) => label)).not.toContain("Meu caixa");
    expect(links().map(([label]) => label)).not.toContain("Pedidos e aprovações");
  });
  it("o Gerente confere sem ver o cadastro financeiro que não pode abrir", async () => {
    render(
      <Pdv session={manager()}>
        <CashManagementPage />
      </Pdv>,
    );
    await screen.findByRole("heading", { level: 1, name: "Gestão de caixas" });
    expect(links().map(([label]) => label)).toEqual(
      expect.arrayContaining(["Meu caixa", "Pedidos e aprovações", "Relatórios e diferenças"]),
    );
  });
});
