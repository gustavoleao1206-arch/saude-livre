// ADR-0063: Vendas e Caixa (PDV). As regras que não podem falhar: uma chave por pagamento, a consulta antes de repetir,
// um aviso por impedimento do caixa, a dose já paga sem nova cobrança e o encaminhamento pelas rotas da agenda.
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { visibleNavigation } from "@/config/navigation";
import { pdvAction } from "@/features/sales/desk-model";
import { readUsed, usable, withUsed } from "@/features/sales/pdv/doses";
import { groupDoses, forToday, NextSteps, useForwarding, type Dose } from "@/features/sales/pdv/forwarding";
import { matchPayment, Receive } from "@/features/sales/pdv/receive";
import { registerSetupHref, returnTarget } from "@/features/sales/pdv/return";
import { PdvUnitsProvider } from "@/features/sales/pdv/rollout";
import { TillActions, tillAdvice, TillNotice } from "@/features/sales/pdv/till-actions";
import { pdvUnits } from "@/features/sales/pdv/units";
import { DeskProvider, useDeskView, usePdvMenu } from "@/features/sales/rollout";
import { Till, type TillState } from "@/features/sales/till";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, confirmed, reset } from "./fixtures";

const calls = vi.hoisted(() => ({
  pay: vi.fn(),
  get: vi.fn(),
  options: vi.fn(),
  context: vi.fn(),
  visit: vi.fn(),
  checkIn: vi.fn(),
  fitIn: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/vendas",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/sales/data", () => ({ createSalesData: () => ({ pay: calls.pay, get: calls.get }) }));
vi.mock("@/features/cash/data", () => ({ createCashData: () => ({ options: calls.options }) }));
vi.mock("@/features/sales/quick-sale-data", () => ({ saleContext: calls.context, createDraft: vi.fn() }));
vi.mock("@/features/appointments/data", () => ({
  createAppointmentsData: () => ({ get: calls.visit, checkIn: calls.checkIn, fitIn: calls.fitIn }),
}));
const unitId = admin().activeUnitId;
const open: TillState = {
  mine: {
    id: cid(900),
    status: "open",
    dayOver: false,
    register: { id: cid(901), name: "Caixa sintético" },
  } as C.CashSessionMine,
  registers: 0,
  free: false,
};
function Wrap({
  till = open,
  session = admin(),
  children,
}: {
  till?: TillState;
  session?: C.SessionContext;
  children: ReactNode;
}) {
  return (
    <SessionProvider session={session}>
      <PdvUnitsProvider units={[unitId]}>
        <DeskProvider units={[unitId]}>
          <Till.Provider value={till}>{children}</Till.Provider>
        </DeskProvider>
      </PdvUnitsProvider>
    </SessionProvider>
  );
}
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  reset();
  calls.options.mockResolvedValue({ registers: [], acquirers: [], pixReceivingConfigured: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("ativação e endereços", () => {
  it("só liga onde o balcão também está ligado, e só nas unidades da pessoa", () => {
    const [first, second] = admin().units;
    const on = (pdv: string, desk: string) => {
      vi.stubEnv("SALES_PDV_UNITS", pdv);
      vi.stubEnv("SALES_DESK_UNITS", desk);
      return pdvUnits(admin());
    };
    expect(on("", "*")).toEqual([]);
    expect(on("*", "")).toEqual([]);
    expect(on(first!.id, "*")).toEqual([first!.id]);
    expect(on("*", second!.id)).toEqual([second!.id]);
    expect(on(cid(999), "*")).toEqual([]);
  });
  it("o menu muda só com o PDV ligado, e respeita o papel", () => {
    const find = (permissions: C.PermissionCode[], pdv: boolean, id: string) =>
      visibleNavigation(permissions, [], { pdv })
        .flatMap((g) => g.items)
        .find((i) => i.id === id);
    expect(find(["sales.read"], false, "sales")?.label).toBe("Vendas");
    expect(find(["sales.read"], true, "sales")).toMatchObject({ label: "Vendas e Caixa (PDV)", href: "/vendas" });
    expect(find(["finance.read"], true, "cash")).toMatchObject({
      label: "Gestão de caixas",
      href: "/financeiro/caixas",
    });
    // Quem vende e recebe tem "Meu caixa" dentro do PDV, sem um segundo item no menu.
    expect(find(["sales.read", "sales.cash.operate"], true, "cash")).toBeUndefined();
    expect(find(["sales.cash.operate"], true, "cash")).toMatchObject({ label: "Meu caixa", href: "/caixa" });
    expect(find(["patients.read"], true, "sales")).toBeUndefined();
  });
  it("o menu acompanha a Visão clássica desta pessoa", () => {
    function Probe() {
      return <output>{usePdvMenu() ? "menu do PDV" : "menu anterior"}</output>;
    }
    function Toggle() {
      return <button onClick={useDeskView().toggle}>Trocar</button>;
    }
    render(
      <Wrap>
        <Toggle />
        <Probe />
      </Wrap>,
    );
    expect(screen.getByText("menu do PDV")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    expect(screen.getByText("menu anterior")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    expect(screen.getByText("menu do PDV")).toBeVisible();
  });
  it("a volta do cadastro de caixa mantém as doses escolhidas, só na venda e no atendimento", () => {
    const setup = registerSetupHref("/vendas/nova", `rascunho=${cid(2)}&usar=${cid(3)},<script>`);
    expect(setup).toBe(`/financeiro/contas?voltar=nova&venda=${cid(2)}&usar=${cid(3)}`);
    expect(returnTarget("nova", undefined, cid(3))?.href).toBe(`/vendas/nova?usar=${cid(3)}`);
    expect(returnTarget("atendimento", cid(2), cid(3))?.href).toBe(`/vendas/${cid(2)}?acao=receber&usar=${cid(3)}`);
    expect(returnTarget("balcao", undefined, cid(3))?.href).toBe("/vendas");
    expect(returnTarget("nova", undefined, "https://exemplo.test")?.href).toBe("/vendas/nova");
  });
  it("a volta do cadastro de caixa sai de uma lista fechada", () => {
    expect(registerSetupHref("/vendas")).toBe("/financeiro/contas?voltar=balcao");
    expect(registerSetupHref(`/vendas/${cid(1)}`)).toBe(`/financeiro/contas?voltar=atendimento&venda=${cid(1)}`);
    expect(registerSetupHref("/vendas/nova", `rascunho=${cid(2)}`)).toBe(
      `/financeiro/contas?voltar=nova&venda=${cid(2)}`,
    );
    expect(returnTarget("nova", cid(2))?.href).toBe(`/vendas/${cid(2)}/editar`);
    expect(returnTarget("atendimento", "https://exemplo.test")?.href).toBe("/vendas");
    for (const place of ["https://exemplo.test", "//exemplo.test", "constructor", undefined, ["balcao"]])
      expect(returnTarget(place, undefined)).toBeUndefined();
  });
  it("as doses escolhidas vão no endereço só por identificador", () => {
    expect(readUsed(`${cid(1)},${cid(1)},<script>,${cid(2)}`)).toEqual([cid(1), cid(2)]);
    expect(withUsed(`/vendas/nova?rascunho=${cid(3)}`, [cid(1), cid(2)])).toBe(
      `/vendas/nova?rascunho=${cid(3)}&usar=${cid(1)},${cid(2)}`,
    );
    expect(withUsed(`/vendas/nova?usar=${cid(1)}`, [])).toBe("/vendas/nova");
  });
});

describe("T05 · um impedimento do caixa, uma orientação", () => {
  const mine = (extra: Partial<C.CashSessionMine>) =>
    ({ ...open, mine: { ...(open as { mine: C.CashSessionMine }).mine, ...extra } }) as TillState;
  it.each([
    ["error", /Não foi possível consultar o caixa/, "consult"],
    [{ mine: null, registers: 0, free: false }, /ainda não tem caixa cadastrado/, "setup"],
    [{ mine: null, registers: 2, free: true }, /Caixa fechado/, "open"],
    [{ mine: null, registers: 2, free: false }, /em uso por outras pessoas/, "consult"],
    [mine({ status: "opening_review" }), /Abertura em revisão/, "consult"],
    [mine({ status: "submitted" }), /enviada para conferência/, "mine"],
    [mine({ status: "recount" }), /recontagem/, "mine"],
    [mine({ dayOver: true }), /de outro dia/, "mine"],
  ] as [TillState, RegExp, string][])("%#", (till, text, action) => {
    expect(tillAdvice(till)).toMatchObject({ text: expect.stringMatching(text), action });
  });
  it("sem aviso quando pode receber, durante a consulta e sem permissão", () => {
    for (const till of [open, "loading", "restricted"] as TillState[]) expect(tillAdvice(till)).toBeNull();
  });
  it("só quem pode cadastra o caixa; os outros consultam de novo", async () => {
    const consult = vi.fn();
    const none: TillState = { mine: null, registers: 0, free: false };
    const notice = (session: C.SessionContext) => (
      <Wrap till={none} session={session}>
        <TillActions.Provider value={{ consult, open: vi.fn() }}>
          <TillNotice />
        </TillActions.Provider>
      </Wrap>
    );
    const view = render(notice(admin()));
    expect(screen.getByRole("link", { name: "Cadastrar caixa" })).toHaveAttribute(
      "href",
      "/financeiro/contas?voltar=balcao",
    );
    view.unmount();
    render(notice(getMockSession("caixa")));
    expect(screen.queryByRole("link", { name: "Cadastrar caixa" })).toBeNull();
    expect(screen.getByText(/Peça o cadastro ao Financeiro/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Consultar de novo" }));
    expect(consult).toHaveBeenCalledTimes(1);
  });
});

describe("T03 e T07 · recebimento com resposta incerta", () => {
  const lost = () => new TypeError("Failed to fetch");
  const paidOf = (sale: C.Sale, input: C.SalePaymentCreateRequest): C.Sale => ({
    ...sale,
    version: sale.version + 1,
    paidTotal: input.amount,
    openBalance: "0.00",
    paymentStatus: "paid",
    payments: [
      ...sale.payments,
      {
        id: cid(950),
        method: input.method,
        amount: input.amount,
        pixE2eId: "pixE2eId" in input ? (input.pixE2eId ?? null) : null,
        nsu: null,
        corrected: null,
        received: { at: "2026-11-14T15:00:00Z", userId: admin().user.id, name: "Operador sintético" },
      } as unknown as C.SalePayment,
    ],
  });
  async function mount(onPaid = vi.fn(), onStale = vi.fn()) {
    const sale = await confirmed(admin());
    calls.get.mockResolvedValue(sale);
    render(
      <Wrap>
        <Receive sale={sale} onPaid={onPaid} onStale={onStale} />
      </Wrap>,
    );
    fireEvent.click(await screen.findByLabelText(/Conferi os dados/));
    return { sale, onPaid, onStale };
  }
  const send = () => fireEvent.click(screen.getByRole("button", { name: "Confirmar recebimento" }));

  it("resposta perdida com o pagamento gravado: reconhece pela venda e não envia outro", async () => {
    let sent!: C.SalePaymentCreateRequest;
    calls.pay.mockImplementation(async (_id, input) => {
      sent = input;
      throw lost();
    });
    const { sale, onPaid } = await mount();
    calls.get.mockImplementation(async () => paidOf(sale, sent));
    send();
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(calls.pay).toHaveBeenCalledTimes(1);
    expect(sent.saleVersion).toBe(sale.version);
    expect(onPaid.mock.calls[0]![0].openBalance).toBe("0.00");
  });
  it("sem o pagamento na venda, repete com a mesma chave e o mesmo corpo", async () => {
    calls.pay.mockRejectedValueOnce(lost());
    const { sale, onPaid } = await mount();
    send();
    const box = await screen.findByRole("region", { name: "Pagamento em conferência" });
    // Enquanto há dúvida, o formulário sai da frente: não há como registrar outro pagamento.
    expect(screen.queryByRole("button", { name: "Confirmar recebimento" })).toBeNull();
    const again = await within(box).findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 });
    calls.pay.mockImplementationOnce(async (_id, input) => paidOf(sale, input));
    fireEvent.click(again);
    fireEvent.click(again);
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(calls.pay).toHaveBeenCalledTimes(2);
    const [first, second] = calls.pay.mock.calls;
    expect(first![2]).toMatch(/.{16,}/);
    expect(second).toEqual(first);
  });
  it("a venda relida no meio da conferência não esconde o pagamento que já entrou", async () => {
    let sent!: C.SalePaymentCreateRequest;
    calls.pay.mockImplementation(async (_id, input) => {
      sent = input;
      throw lost();
    });
    const sale = await confirmed(admin());
    calls.get.mockResolvedValue(sale);
    const onPaid = vi.fn();
    const screenOf = (value: C.Sale) => (
      <Wrap>
        <Receive sale={value} onPaid={onPaid} onStale={vi.fn()} />
      </Wrap>
    );
    const view = render(screenOf(sale));
    fireEvent.click(await screen.findByLabelText(/Conferi os dados/));
    send();
    await screen.findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 });
    // O servidor gravou depois, e a tela em volta já mostra a venda atualizada.
    const after = paidOf(sale, sent);
    calls.get.mockResolvedValue(after);
    view.rerender(screenOf(after));
    fireEvent.click(screen.getByRole("button", { name: "Consultar de novo" }));
    await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1));
    expect(calls.pay).toHaveBeenCalledTimes(1);
  });
  it("sem conexão para conferir, não oferece repetir nem corrigir", async () => {
    calls.pay.mockRejectedValue(lost());
    const { onPaid } = await mount();
    calls.get.mockRejectedValue(lost());
    send();
    await screen.findByText(/Não cobre de novo/);
    expect(screen.queryByRole("button", { name: "Repetir o mesmo registro" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Corrigir os dados" })).toBeNull();
    expect(screen.getByRole("button", { name: "Consultar de novo" })).toBeEnabled();
    expect(onPaid).not.toHaveBeenCalled();
  });
  it("a primeira tentativa ainda em processamento continua em conferência", async () => {
    calls.pay.mockRejectedValueOnce(lost());
    await mount();
    send();
    const again = await screen.findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 });
    calls.pay.mockRejectedValueOnce(new ProblemError(problemFromCode("conflict.idempotency")));
    fireEvent.click(again);
    await screen.findByText(/Consultando a venda/);
    expect(await screen.findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 })).toBeEnabled();
    expect(screen.queryByText(/não foi aceito/)).toBeNull();
  });
  it("uma recusa da API volta ao formulário, relê a venda e usa chave nova na próxima tentativa", async () => {
    calls.pay.mockRejectedValue(new ProblemError(problemFromCode("resource.version_conflict")));
    const { onStale } = await mount();
    send();
    await screen.findByText(/A venda mudou desde que você abriu/);
    expect(onStale).toHaveBeenCalledTimes(1);
    send();
    await waitFor(() => expect(calls.pay).toHaveBeenCalledTimes(2));
    expect(calls.pay.mock.calls[0]![2]).not.toBe(calls.pay.mock.calls[1]![2]);
  });
  it("não confunde com pagamento já conhecido, corrigido ou de outra pessoa", async () => {
    const sale = await confirmed(admin());
    const input = { method: "cash", amount: sale.total, tendered: sale.total } as C.SalePaymentCreateRequest;
    const next = paidOf(sale, input);
    const me = admin().user.id;
    expect(matchPayment(next, input, new Set(), me)?.id).toBe(cid(950));
    expect(matchPayment(next, input, new Set([cid(950)]), me)).toBeUndefined();
    expect(matchPayment(next, input, new Set(), cid(951))).toBeUndefined();
    expect(matchPayment(next, { ...input, amount: "1.00" }, new Set(), me)).toBeUndefined();
  });
  it("a conferência recebe o foco, e a recusa é anunciada como alerta", async () => {
    calls.pay.mockRejectedValueOnce(lost());
    await mount();
    send();
    const box = await screen.findByRole("region", { name: "Pagamento em conferência" });
    await waitFor(() => expect(box).toHaveFocus());
    calls.pay.mockRejectedValueOnce(new ProblemError(problemFromCode("sale.payment_exceeds_balance")));
    fireEvent.click(await within(box).findByRole("button", { name: "Repetir o mesmo registro" }, { timeout: 4000 }));
    expect(await within(box).findByRole("alert")).toHaveTextContent(/O registro não foi aceito/);
  });
  it("uma falha ao consultar o caixa não apaga o que foi digitado; o caixa fechado, sim, fecha o formulário", async () => {
    const session = admin();
    const sale = await confirmed(session);
    const view = (till: TillState) => (
      <Wrap till={till} session={session}>
        <Receive sale={sale} onPaid={vi.fn()} onStale={vi.fn()} />
      </Wrap>
    );
    const { rerender } = render(view(open));
    const amount = await screen.findByLabelText("Valor a receber");
    fireEvent.change(amount, { target: { value: "12,34" } });
    for (const till of ["error", "loading"] as const) {
      rerender(view(till));
      expect(screen.getByLabelText("Valor a receber")).toHaveValue("12,34");
    }
    rerender(view("error"));
    expect(screen.getByText(/Não foi possível consultar o caixa/)).toBeVisible();
    rerender(view(open));
    expect(screen.getByLabelText("Valor a receber")).toHaveValue("12,34");
    rerender(view({ mine: null, registers: 1, free: true }));
    expect(screen.queryByLabelText("Valor a receber")).toBeNull();
    expect(screen.getByRole("button", { name: "Abrir caixa" })).toBeVisible();
  });
  it.each(["cash.session_required", "cash.session_not_open", "cash.session_day_over"] as const)(
    "%s relê o caixa na hora",
    async (code) => {
      calls.pay.mockRejectedValue(new ProblemError(problemFromCode(code)));
      const changed = vi.fn();
      window.addEventListener("cash-session-changed", changed);
      await mount();
      send();
      await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      window.removeEventListener("cash-session-changed", changed);
    },
  );
  it("com o caixa fechado, orienta a abrir e não mostra o formulário", async () => {
    const sale = await confirmed(admin());
    render(
      <Wrap till={{ mine: null, registers: 1, free: true }}>
        <Receive sale={sale} onPaid={vi.fn()} onStale={vi.fn()} />
      </Wrap>,
    );
    expect(screen.getByRole("button", { name: "Abrir caixa" })).toBeVisible();
    expect(screen.queryByLabelText("Valor a receber")).toBeNull();
  });
});

describe("T02 e T09 · próximos passos por beneficiário", () => {
  const right = (n: number, person: number, extra: Partial<C.DoseEntitlement> = {}) =>
    ({
      id: cid(n),
      status: "pending",
      intent: "immediate",
      vaccineName: `Vacina ${n}`,
      saleId: cid(700),
      beneficiary: { personId: cid(person), name: `Pessoa ${person}` },
      ...extra,
    }) as C.DoseEntitlement;
  const dose = (r: C.DoseEntitlement, extra: Partial<Dose> = {}): Dose => ({
    right: r,
    used: false,
    unpaid: false,
    ...extra,
  });
  const visit = (status: string, startsAt = new Date().toISOString()) => ({ id: cid(800), startsAt, status });
  const context = (appointments: unknown[] = [], entitlements: unknown[] = []) =>
    calls.context.mockImplementation(async (_s, id: string) => ({
      appointments: id === cid(1) ? appointments : [],
      entitlements,
    }));
  function Steps({ doses }: { doses: Dose[] }) {
    const forwarding = useForwarding(doses);
    return (
      <>
        <button onClick={() => forwarding.forward(forwarding.ready)}>Todas ({forwarding.ready.length})</button>
        <NextSteps forwarding={forwarding} />
      </>
    );
  }
  it("com horário hoje registra a chegada; sem horário entra como demanda espontânea, uma pessoa por vez", async () => {
    context([visit("scheduled")]);
    calls.visit.mockResolvedValue({ id: cid(800), status: "scheduled", version: 4 });
    calls.checkIn.mockResolvedValue({});
    calls.fitIn.mockResolvedValue({});
    render(
      <Wrap>
        <Steps doses={[dose(right(11, 1)), dose(right(12, 2)), dose(right(13, 2, { intent: "scheduled" }))]} />
      </Wrap>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Todas (2)" }));
    await waitFor(() => expect(calls.fitIn).toHaveBeenCalledTimes(1));
    expect(calls.checkIn).toHaveBeenCalledWith(cid(800), { version: 4 });
    // Só a dose para agora; a futura fica para agendar.
    expect(calls.fitIn).toHaveBeenCalledWith({
      unitId,
      patientId: cid(2),
      mode: "walk_in",
      items: [{ entitlementId: cid(12) }],
    });
    expect(await screen.findAllByText("Na sala")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Todas (0)" })).toBeVisible();
  });
  it("a recusa de uma pessoa não impede a outra", async () => {
    context();
    calls.fitIn.mockRejectedValueOnce(new ProblemError(problemFromCode("appointment.patient_conflict")));
    calls.fitIn.mockResolvedValueOnce({});
    render(
      <Wrap>
        <Steps doses={[dose(right(11, 1)), dose(right(12, 2))]} />
      </Wrap>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Todas (2)" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(await screen.findAllByText("Na sala")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Todas (1)" })).toBeVisible();
  });
  it("pacote com saldo em aberto e quem já está na sala não são encaminhados", async () => {
    context([visit("arrived")]);
    render(
      <Wrap>
        <Steps doses={[dose(right(11, 1)), dose(right(12, 2), { unpaid: true })]} />
      </Wrap>,
    );
    expect(await screen.findByText("Na sala")).toBeVisible();
    expect(screen.getByText(/Receba o pacote antes de aplicar/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Todas (0)" })).toBeVisible();
  });
  it("o horário que mudou em outra tela não vira chegada registrada", async () => {
    context([visit("scheduled")]);
    calls.visit.mockResolvedValue({ id: cid(800), status: "cancelled", version: 5 });
    render(
      <Wrap>
        <Steps doses={[dose(right(11, 1))]} />
      </Wrap>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Todas (1)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/A chegada não foi registrada/);
    expect(calls.checkIn).not.toHaveBeenCalled();
    expect(screen.queryByText("Na sala")).toBeNull();
  });
  it("a dose anterior só aparece como paga, e só segue à sala, com a confirmação da API", async () => {
    context(
      [],
      [
        { id: cid(11), paid: true },
        { id: cid(12), paid: false },
        { id: cid(13), paid: null },
      ],
    );
    render(
      <Wrap>
        <Steps
          doses={[
            dose(right(11, 1), { used: true }),
            dose(right(12, 2, { saleId: cid(701), saleNumber: 77 }), { used: true }),
            dose(right(13, 3), { used: true }),
          ]}
        />
      </Wrap>,
    );
    await screen.findByRole("button", { name: "Todas (1)" });
    expect(screen.getAllByText(/Já paga · sem nova cobrança/)).toHaveLength(1);
    expect(screen.getByText(/Venda com saldo em aberto/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Abrir a venda 77" })).toHaveAttribute(
      "href",
      `/vendas/${cid(701)}?acao=receber`,
    );
    expect(screen.getByText(/Pagamento a conferir na unidade da venda/)).toBeVisible();
  });
  it("explica a dose que já tem horário em outro dia e a que está fora do horário de hoje", async () => {
    context([visit("scheduled")], [{ id: cid(12), paid: true }]);
    render(
      <Wrap>
        <Steps doses={[dose(right(11, 1)), dose(right(12, 2, { status: "scheduled" }), { used: true })]} />
      </Wrap>,
    );
    expect(await screen.findByText(/Esta dose não está no horário de hoje/)).toBeVisible();
    expect(screen.getByText(/Já tem horário em outro dia/)).toBeVisible();
  });
  it("sem a permissão da agenda, explica quem registra a chegada", async () => {
    context();
    render(
      <Wrap session={getMockSession("caixa")}>
        <Steps doses={[dose(right(11, 1))]} />
      </Wrap>,
    );
    expect(await screen.findByText(/A chegada é registrada pela recepção/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Encaminhar/ })).toBeNull();
  });
  it("agrupa por pessoa e separa hoje do próximo horário", () => {
    const later = new Date(Date.now() + 3 * 86400000).toISOString();
    const visits = new Map([[cid(1), [visit("scheduled", later) as never]]]);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());
    const [person, ...rest] = groupDoses([dose(right(11, 1)), dose(right(14, 1))], visits, today, "America/Maceio");
    expect(rest).toEqual([]);
    expect(person).toMatchObject({ visit: undefined, later: { startsAt: later } });
    expect(person!.doses).toHaveLength(2);
  });
  it("a dose já paga entra hoje; a futura, só quando a pessoa marca", () => {
    const future = right(11, 1, { intent: "scheduled" });
    expect(forToday(dose(future), new Map())).toBe(false);
    expect(forToday(dose(future), new Map([[future.id, true]]))).toBe(true);
    expect(forToday(dose(future, { used: true }), new Map())).toBe(true);
    expect(forToday(dose(future, { unpaid: true }), new Map([[future.id, true]]))).toBe(false);
    expect(forToday(dose(right(12, 1, { status: "applied" })), new Map([[cid(12), true]]))).toBe(false);
  });
  it("só usa a dose com pagamento confirmado e dentro do prazo", () => {
    const e = (extra: object) => ({ status: "pending", ...extra }) as Parameters<typeof usable>[0];
    expect(usable(e({ paid: true }))).toBe(true);
    // Avulsa em aberto e venda de outra unidade (sem a informação do pagamento) não contam como pagas.
    expect(usable(e({ paid: false }))).toBe(false);
    expect(usable(e({ paid: null }))).toBe(false);
    expect(usable(e({ package: { expired: false }, paid: null }))).toBe(false);
    expect(usable(e({ package: { expired: false }, paid: true }))).toBe(true);
    expect(usable(e({ package: { expired: false }, paid: false }))).toBe(false);
    expect(usable(e({ package: { expired: true }, paid: true }))).toBe(false);
    expect(usable(e({ status: "applied", paid: true }))).toBe(false);
  });
});

it("a próxima ação da fila é curta e fica no atendimento", () => {
  const row = (extra: object) =>
    ({ id: cid(1), status: "confirmed", billing: "counter", balance: "0.00", waiting: 0, ...extra }) as C.SalesDeskRow;
  expect(pdvAction(row({ status: "draft" }), admin()).text).toBe("Retomar");
  expect(pdvAction(row({ status: "awaiting_approval" }), admin()).text).toBe("Revisar");
  expect(pdvAction(row({ balance: "120.00" }), admin())).toMatchObject({
    text: expect.stringMatching(/^Receber R\$\s120,00$/),
    href: `/vendas/${cid(1)}?acao=receber`,
  });
  expect(pdvAction(row({ waiting: 1 }), admin()).text).toBe("Encaminhar");
  expect(pdvAction(row({}), admin()).text).toBe("Abrir");
});
