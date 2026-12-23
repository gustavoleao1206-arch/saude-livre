// ADR-0064 (T-0101): o Financeiro novo por unidade. O que o navegador não prova sozinho: a unidade fora da lista fica na
// tela anterior, com o menu dela; a troca de unidade troca a tela; e as regras de situação, vencimento e soma.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as C from "@sl/contracts";
import { visibleNavigation } from "@/config/navigation";
import { TransfersPage } from "@/features/finance/transfers";
import { TitlesPage } from "@/features/finance/titles";
import { FinanceUnitsProvider } from "@/features/finance/workspace/rollout";
import { dueText, identity, selectable, situation, sumOpen } from "@/features/finance/workspace/title-view";
import { financeRedesignUnits } from "@/features/finance/workspace/units";
import { SessionProvider } from "@/lib/session/session-provider";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, reset } from "../commerce/fixtures";

const nav = vi.hoisted(() => ({ path: "/financeiro/pagar" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}));

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.unstubAllEnvs();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/financeiro/pagar");
  reset();
});
const other = () => admin().units.find((u) => u.id !== admin().activeUnitId)!.id;
const tree = (session: C.SessionContext, units: readonly string[], page = <TitlesPage direction="payable" />) => (
  <FinanceUnitsProvider units={units}>
    <SessionProvider session={session}>{page}</SessionProvider>
  </FinanceUnitsProvider>
);
const isNew = () => screen.findByRole("button", { name: "Usar a tela anterior do Financeiro" });

describe("ativação por unidade", () => {
  it("a variável vazia não liga nada; a lista liga só as unidades da pessoa; o asterisco liga todas", () => {
    const session = admin();
    const ids = session.units.map((u) => u.id);
    vi.stubEnv("FINANCE_REDESIGN_UNITS", "");
    expect(financeRedesignUnits(session)).toEqual([]);
    vi.stubEnv("FINANCE_REDESIGN_UNITS", ` ${ids[1]!} , 90000000-0000-4000-8000-00000000ffff`);
    expect(financeRedesignUnits(session)).toEqual([ids[1]]);
    vi.stubEnv("FINANCE_REDESIGN_UNITS", "*");
    expect(financeRedesignUnits(session)).toEqual(ids);
  });

  it("a unidade fora da lista fica na tela anterior, sem convite para a nova", async () => {
    render(tree(admin(), [other()]));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("A pagar");
    expect(screen.queryByRole("button", { name: "Usar a tela anterior do Financeiro" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar à tela nova" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Despesa já paga" })).toBeVisible();
  });

  it("ao trocar a unidade ativa, a tela acompanha a unidade", async () => {
    const session = admin();
    const view = render(tree(session, [other()]));
    expect(screen.queryByRole("button", { name: "Usar a tela anterior do Financeiro" })).not.toBeInTheDocument();
    view.rerender(tree({ ...session, activeUnitId: other() }, [other()]));
    expect(await isNew()).toBeVisible();
  });

  it("a volta à tela anterior vale só para a pessoa e a unidade, na aba", async () => {
    const session = admin();
    const view = render(
      tree(
        session,
        session.units.map((u) => u.id),
      ),
    );
    await userEvent.setup().click(await isNew());
    expect(await screen.findByRole("button", { name: "Voltar à tela nova" })).toBeVisible();
    view.rerender(
      tree(
        { ...session, activeUnitId: other() },
        session.units.map((u) => u.id),
      ),
    );
    expect(await isNew()).toBeVisible();
    // Só a preferência fica no navegador, sem nome nem valor.
    expect(Object.values(sessionStorage)).toEqual(["classic"]);
  });

  it("o menu ganha os quatro grupos só com a tela nova, com os mesmos endereços", () => {
    const paths = (finance: boolean) =>
      visibleNavigation(admin().permissions, admin().networkPermissions, { finance })
        .flatMap((g) => g.items)
        .filter((i) => i.href.startsWith("/financeiro"))
        .map((i) => i.href);
    expect(paths(true)).toEqual([
      "/financeiro",
      "/financeiro/receber",
      "/financeiro/pagar",
      "/financeiro/adiantamentos",
      "/financeiro/despesas-fixas",
      "/financeiro/contas",
      "/financeiro/transferencias",
      "/financeiro/conciliacao",
      "/financeiro/configuracoes",
      "/financeiro/acerto-entre-cnpjs",
    ]);
    for (const path of paths(false)) expect(paths(true)).toContain(path);
  });
});

describe("quem pode aprovar", () => {
  it("quem lançou a conta vê que a aprovação é de outra pessoa; só a outra recebe o botão", async () => {
    const author = admin();
    const unitId = author.activeUnitId!;
    const units = author.units.map((u) => u.id);
    const api = createFinanceMock(author);
    const category = (await api.categories({ direction: "expense" })).items[0]!;
    await api.createTitle({
      direction: "payable",
      unitId,
      counterparty: { kind: "other", name: "Fornecedor Sintético" },
      categoryId: category.id,
      description: "Conta lançada por mim",
      amount: "120.00",
      dueOn: "2099-01-10",
    } as C.FinanceTitleCreateRequest);
    const row = async () =>
      (await screen.findByRole("button", { name: /abrir Conta lançada por mim/ })).closest("tr") as HTMLElement;

    const view = render(tree(author, units));
    expect(await row()).toHaveTextContent("A aprovarpor outra pessoa");
    expect(within(await row()).queryByRole("button", { name: /^Aprovar: / })).not.toBeInTheDocument();
    expect(within(await row()).getByRole("button", { name: /^Abrir: / })).toBeVisible();
    view.unmount();

    render(tree({ ...author, user: { ...author.user, id: "90000000-0000-4000-8000-0000000000aa" } }, units));
    expect(within(await row()).getByRole("button", { name: /^Aprovar: / })).toBeVisible();
    expect(await row()).not.toHaveTextContent("por outra pessoa");
  });
});

describe("permissões na tela nova", () => {
  it("a Gerência vê a própria unidade e não recebe ação de lançar, escolher ou consultar a rede", async () => {
    const session = manager();
    render(
      tree(
        session,
        session.units.map((u) => u.id),
      ),
    );
    expect(await isNew()).toBeVisible();
    await screen.findByRole("table", { name: "Contas a pagar" });
    expect(screen.queryByRole("group", { name: "Unidades da consulta" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nova despesa" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
  it("quem não lê o Financeiro encontra o aviso, sem nenhuma consulta", () => {
    const session = getMockSession("aplicador");
    render(
      tree(
        session,
        session.units.map((u) => u.id),
      ),
    );
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });
});

describe("situação, vencimento e soma", () => {
  const today = "2026-12-22";
  const title = (extra: Partial<C.FinanceTitleListItem>) =>
    ({
      direction: "payable",
      status: "open",
      origin: "manual",
      description: "Conta sintética",
      openAmount: "100.00",
      installment: 1,
      installments: 1,
      dueOn: today,
      flags: [],
      overdue: false,
      approvalRequired: false,
      ...extra,
    }) as unknown as C.FinanceTitleListItem;

  it("mostra uma situação só: a que diz o que falta fazer", () => {
    expect(situation(title({ status: "to_review", overdue: true })).text).toBe("A conferir");
    expect(situation(title({ approvalRequired: true, overdue: true })).text).toBe("A aprovar");
    expect(situation(title({ status: "partially_settled", overdue: true })).text).toBe("Vencida");
    expect(situation(title({ status: "partially_settled" })).text).toBe("Paga em parte");
    expect(situation(title({ status: "partially_settled", direction: "receivable" })).text).toBe("Recebida em parte");
    expect(situation(title({ status: "settled", flags: ["paid_upfront"] })).text).toBe("Paga, a conferir");
  });
  it("diz a distância do vencimento em palavras, e nada em conta encerrada", () => {
    const text = (dueOn: string | null, extra = {}) => dueText(title({ dueOn, ...extra }), today)?.text;
    expect(text("2026-12-21")).toBe("venceu ontem");
    expect(text("2026-12-12")).toBe("há 10 dias");
    expect(text(today)).toBe("hoje");
    expect(text("2026-12-23")).toBe("amanhã");
    expect(text("2027-01-01")).toBe("em 10 dias");
    expect(text(null)).toBe("falta a data");
    expect(text(null, { origin: "acquirer_debit" })).toBe("descontado no repasse");
    expect(text("2026-12-01", { status: "settled" })).toBeUndefined();
  });
  it("soma em centavos, com o débito da maquininha descontado", () => {
    expect(sumOpen([title({ openAmount: "0.10" }), title({ openAmount: "0.20" })])).toBe("0.30");
    expect(sumOpen([title({}), title({ openAmount: "30.00", origin: "acquirer_debit" })])).toBe("70.00");
  });
  it("só entra na baixa junta o que já pode ser pago", () => {
    expect(selectable(title({}), true)).toBe(true);
    expect(selectable(title({}), false)).toBe(false);
    expect(selectable(title({ approvalRequired: true }), true)).toBe(false);
    expect(selectable(title({ status: "to_review" }), true)).toBe(false);
  });
  it("não repete no documento o que a descrição já diz", () => {
    expect(identity(title({ description: "Devolução · venda nº 22", saleNumber: 22 }), false)).toBe("");
    expect(identity(title({ description: "Fatura · venda nº 220", saleNumber: 22 }), false)).toBe("venda nº 22");
    expect(identity(title({ description: "Venda 3 · PIX a confirmar (recibo 3)", saleNumber: 3 }), false)).toBe("");
    expect(
      identity(title({ description: "Venda 2 · Visa 1/3", saleNumber: 2, installment: 1, installments: 3 }), false),
    ).toBe("");
    expect(identity(title({ documentNumber: "101", installment: 2, installments: 3 }), false)).toBe(
      "Doc. 101 · parcela 2 de 3",
    );
  });
});

describe("transferência", () => {
  it("mostra o saldo antes e depois e só envia depois da confirmação", async () => {
    nav.path = "/financeiro/transferencias";
    window.history.replaceState(null, "", nav.path);
    const session = getMockSession("financeiro");
    const accounts = (await createFinanceMock(session).accounts({})).items;
    const unit = session.units.find((u) => u.id === session.activeUnitId)!;
    const bank = accounts.find((a) => a.kind === "bank" && a.legalEntityId === unit.legalEntityId)!;
    const safe = accounts.find((a) => a.kind === "safe" && a.unitId === unit.id)!;
    render(
      tree(
        session,
        session.units.map((u) => u.id),
        <TransfersPage />,
      ),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Nova transferência" }));
    const dialog = await screen.findByRole("dialog", { name: "Nova transferência" });
    await user.selectOptions(await within(dialog).findByLabelText("O que aconteceu"), "deposit");
    await user.selectOptions(within(dialog).getByLabelText("Conta de origem"), safe.id);
    await user.selectOptions(within(dialog).getByLabelText("Conta de destino"), bank.id);
    await user.clear(within(dialog).getByLabelText("Valor"));
    await user.type(within(dialog).getByLabelText("Valor"), "100,00");
    // A massa fictícia vive em 14/11/2026, o dia do saldo inicial das contas.
    fireEvent.change(within(dialog).getByLabelText("Data"), { target: { value: "2026-11-14" } });
    const effect = await within(dialog).findByRole("region", { name: "Antes e depois" });
    expect(effect).toHaveTextContent(safe.name);
    expect(effect).toHaveTextContent(bank.name);
    // O depósito só entra no banco depois da confirmação: até lá, fica em trânsito e continua no total.
    expect(effect).toHaveTextContent("Entra depois da confirmação");
    expect(effect).toHaveTextContent("fica em trânsito e continua somando no total");
    const count = async () => (await createFinanceMock(session).transfers({})).items.length;
    const before = await count();
    const send = within(dialog).getByRole("button", { name: "Registrar transferência" });
    await user.click(send);
    expect(await count()).toBe(before);
    await user.click(within(dialog).getByLabelText("Conferi os dados e confirmo esta operação"));
    await user.click(send);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await count()).toBe(before + 1);
  });
});
