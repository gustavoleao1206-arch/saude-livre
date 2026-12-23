// ADR-0071 (T-0108): os boletos vinculados à nota que já está em Contas a pagar. A prévia é a de `@sl/contracts`, a mesma da
// API; aqui se confere o que a pessoa vê e faz nas duas telas do Financeiro, com a chave da unidade ligada e desligada.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { BoletoUnitsProvider } from "@/features/finance/boletos/rollout";
import { boletoLinkingUnits } from "@/features/finance/boletos/units";
import * as boletosData from "@/features/finance/boletos-data";
import * as financeData from "@/features/finance/data";
import * as readingData from "@/features/finance/document-reading-data";
import { ReviewPanes } from "@/features/finance/documents/review-panes";
import { TitleDetailPage, TitlesPage } from "@/features/finance/titles";
import { FinanceUnitsProvider } from "@/features/finance/workspace/rollout";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createBoletosMock } from "@/mocks/commerce/boletos";
import { createDocumentReadingMock } from "@/mocks/commerce/documents";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { newTitle, titleView } from "@/mocks/commerce/titles";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { boletoLine } from "../../e2e/support/documents";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reset } from "../commerce/fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/financeiro/pagar",
  useSearchParams: () => new URLSearchParams(),
}));

beforeAll(() => {
  installBrowserMocks();
  URL.createObjectURL = vi.fn(() => "blob:sintetico");
  URL.revokeObjectURL = vi.fn();
});
beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/financeiro/pagar");
  reset();
});

const user = userEvent.setup({ delay: null });
const THREE = [105_493, 105_493, 105_494] as const;
const DUES = ["2026-12-10", "2027-01-10", "2027-02-10"] as const;
const three = (base = 1) => THREE.map((cents, i) => boletoLine(DUES[i]!, cents, base + i));
const db = () => getCommerceStore(admin());
/** A nota que entrou pelo Estoque, sem vencimento, como as que esperam os boletos. */
function note(number: string, amount: string, extra: Partial<C.FinanceTitle> = {}) {
  const supplier = getSuppliesStore(admin()).suppliers.find((s) => s.status === "active")!;
  return newTitle(db(), admin(), {
    unitId: admin().activeUnitId!,
    direction: "payable",
    origin: "stock_receipt",
    status: "open",
    amount,
    dueOn: null,
    documentNumber: number,
    description: `Nota fiscal nº ${number} (série 1)`,
    counterparty: { kind: "supplier", id: supplier.id, name: supplier.corporateName },
    ...extra,
  });
}
const openTotal = () =>
  db()
    .titles.filter((t) => t.direction === "payable")
    .reduce((sum, t) => sum + C.moneyToCents(titleView(db(), admin(), t).openAmount), 0n);

const tree = (page: React.ReactNode, on = true) => {
  const session = admin();
  const units = session.units.map((u) => u.id);
  return (
    <BoletoUnitsProvider units={on ? units : []}>
      <SessionProvider session={session}>{page}</SessionProvider>
    </BoletoUnitsProvider>
  );
};
const detail = async (id: string) => {
  render(tree(<TitleDetailPage id={id} />));
  const section = within(await screen.findByRole("region", { name: "Parcelas e boletos" }));
  await section.findByText(/^Uma compra,/);
  await waitFor(() => expect(section.getByRole("button", { name: "Vincular boletos" })).toBeEnabled());
  return section;
};
const dialog = () => within(screen.getByRole("dialog"));
async function typeCodes(codes: readonly string[]) {
  fireEvent.change(dialog().getByLabelText("Digitar ou colar a linha digitável"), {
    target: { value: codes.join("\n") },
  });
  await user.click(dialog().getByRole("button", { name: "Adicionar" }));
  await waitFor(() => expect(dialog().getAllByRole("heading", { name: /^Boleto \d+ de/ })).toHaveLength(codes.length));
  await settled();
}
const settled = () => screen.findByText("Tudo guardado. Nenhuma conta mudou ainda.");
const money = (text: string) => new RegExp(text.replace(".", "\\.").replace("R$ ", "R\\$\\s"));

const list = async () => {
  render(
    <FinanceUnitsProvider units={[admin().activeUnitId!]}>
      {tree(<TitlesPage direction="payable" />)}
    </FinanceUnitsProvider>,
  );
  const menu = await screen.findByRole("button", { name: "Nova despesa" });
  await waitFor(() => expect(menu).toBeEnabled());
  return menu;
};
/** "Vincular boletos" pela lista, sem dizer a nota. */
const fromList = async () => {
  await user.click(await list());
  await user.click(await screen.findByRole("menuitem", { name: /Vincular boletos/ }));
  await screen.findByRole("dialog");
};
/** Os dados da tela com uma parte trocada: uma falha, uma resposta lenta, a chamada anotada. */
const withData = (change: (api: boletosData.BoletosData) => Partial<boletosData.BoletosData>) => {
  const api = createBoletosMock(admin());
  const data = { ...api, ...change(api) };
  vi.spyOn(boletosData, "createBoletosData").mockReturnValue(data);
  return data;
};
const down = () => Promise.reject(new ProblemError(problemFromCode("internal_error")));
const pdf = (name: string) => new File([`sintético ${name}`], name, { type: "application/pdf" });

describe("chave por unidade", () => {
  it("vazia não liga nada, a lista liga só as unidades da pessoa e o asterisco liga todas", () => {
    const session = admin();
    const ids = session.units.map((u) => u.id);
    vi.stubEnv("BOLETO_LINKING_UNITS", "");
    expect(boletoLinkingUnits(session)).toEqual([]);
    vi.stubEnv("BOLETO_LINKING_UNITS", ` ${ids[1]!} , 90000000-0000-4000-8000-00000000ffff`);
    expect(boletoLinkingUnits(session)).toEqual([ids[1]]);
    vi.stubEnv("BOLETO_LINKING_UNITS", "*");
    expect(boletoLinkingUnits(session)).toEqual(ids);
  });

  it("desligada, a conta e a lista ficam como antes", async () => {
    const t = note("4521", "3164.80");
    const view = render(tree(<TitleDetailPage id={t.id} />, false));
    expect(await screen.findByRole("heading", { level: 1 })).toBeVisible();
    expect(await screen.findByText("Nota fiscal nº 4521 (série 1)", { exact: false })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Parcelas e boletos" })).not.toBeInTheDocument();
    view.unmount();
    render(
      <FinanceUnitsProvider units={[admin().activeUnitId!]}>
        {tree(<TitlesPage direction="payable" />, false)}
      </FinanceUnitsProvider>,
    );
    const menu = await screen.findByRole("button", { name: "Nova despesa" });
    await waitFor(() => expect(menu).toBeEnabled());
    await user.click(menu);
    expect(await screen.findByRole("menuitem", { name: /Preencher manualmente/ })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: /Vincular boletos/ })).not.toBeInTheDocument();
  });
});

describe("vincular a partir da conta", () => {
  it("três linhas digitáveis: uma compra, três parcelas, o mesmo saldo e a aprovação de outra pessoa", async () => {
    const t = note("4521", "3164.80");
    note("4522", "14169.46");
    const before = openTotal();
    const section = await detail(t.id);
    expect(section.getByText("Uma compra, 1 parcela · nenhuma com boleto")).toBeVisible();
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes(three());

    const d = dialog();
    expect(d.getByText("Nota desta vinculação")).toBeVisible();
    const summary = within(d.getByLabelText("Resumo da vinculação"));
    for (const [label, value] of [
      ["Saldo atual da compra", "3.164,80"],
      ["Total dos 3 boletos novos", "3.164,80"],
      ["Diferença", "0,00"],
      ["Saldo depois da vinculação", "3.164,80"],
    ] as const)
      expect(summary.getByText(label).nextElementSibling).toHaveTextContent(value);
    expect(summary.getByText("A aprovar por outra pessoa")).toBeVisible();
    // A soma e as linhas saem do mesmo cálculo: nunca há soma com os campos vazios.
    expect(d.getByText(/Subtotal identificado/)).toHaveTextContent("R$ 3.164,80");
    expect(d.getAllByText("Conferido")).toHaveLength(3);
    expect(d.getByText("vence em 10/12/2026")).toBeVisible();
    // Só o fim do código aparece.
    for (const code of three()) expect(document.body.textContent).not.toContain(code);
    // Nada mudou na conta antes de confirmar.
    expect(titleView(db(), admin(), t).dueOn).toBeNull();

    await user.click(d.getByRole("button", { name: "Vincular 3 boletos à NF 4521" }));
    expect(await dialog().findByText(/3 boletos vinculados à NF 4521\. Saldo mantido em/)).toHaveTextContent(
      money("R$ 3.164,80"),
    );
    expect(dialog().getByText(/A conta espera a aprovação de outra pessoa/)).toBeVisible();
    expect(dialog().getByRole("link", { name: "Ver a conta e as 3 parcelas" })).toHaveAttribute(
      "href",
      `/financeiro/titulos/${t.id}`,
    );
    await user.click(dialog().getAllByRole("button", { name: "Fechar" }).at(-1)!);

    expect(await section.findByText("Uma compra, 3 parcelas · 3 com boleto")).toBeVisible();
    const o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.parcels.map((p) => p.title.amount)).toEqual(["1054.93", "1054.93", "1054.94"]);
    expect(o.parcels.map((p) => p.title.dueOn)).toEqual([...DUES]);
    expect(o.summary).toMatchObject({ id: t.id, amount: "3164.80", openAmount: "3164.80", status: "open" });
    expect(openTotal()).toBe(before);
  });

  it("código sem valor e sem data: mostra o que falta, não soma o que não sabe e aceita o preenchimento", async () => {
    const t = note("4530", "500.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    const open = C.parsePaymentCode(boletoLine("2027-01-15", 0, 9), "2026-11-14");
    await typeCodes([open.ok ? open.digitableLine : ""]);
    const d = dialog();
    expect(d.getByText("Falta conferir o valor")).toBeVisible();
    expect(d.getByText(/Subtotal identificado/)).toHaveTextContent("1 boleto ainda sem valor");
    const link = d.getByRole("button", { name: "Vincular boletos" });
    expect(link).toBeDisabled();
    expect(link).toHaveAccessibleDescription(/Para vincular, falta/);
    fireEvent.change(d.getByLabelText("Valor do boleto"), { target: { value: "500,00" } });
    fireEvent.blur(d.getByLabelText("Valor do boleto"));
    expect(await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4530" })).toBeEnabled();
  });

  it("um boleto só da compra: o resto fica sem boleto só depois do aceite", async () => {
    const t = note("4531", "1000.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes([boletoLine("2027-01-15", 40_000, 11)]);
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
    await user.click(dialog().getByLabelText("Confirmo que este saldo fica sem boleto por enquanto"));
    const link = await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4531" });
    await user.click(link);
    expect(await dialog().findByText(/Ainda sem boleto/)).toHaveTextContent(money("R$ 600,00"));
    const o = await createBoletosMock(admin()).obligation(t.id);
    expect(o).toMatchObject({ withBoleto: "400.00", withoutBoleto: "600.00", summary: { openAmount: "1000.00" } });
  });

  it("um centavo a mais: impede e diz a diferença, sem ajustar o boleto", async () => {
    const t = note("4532", "100.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes([boletoLine("2027-01-15", 10_001, 12)]);
    expect(dialog().getByText("Diferença").nextElementSibling).toHaveTextContent("0,01");
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
    expect(titleView(db(), admin(), t).amount).toBe("100.00");
  });
});

describe("conferência guardada", () => {
  it("salvar para conferir guarda tudo; continuar abre do ponto em que parou", async () => {
    const t = note("4540", "3164.80");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes(three(20));
    await user.click(dialog().getByRole("button", { name: "Salvar para conferir" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await section.findByText(/Conferência de boletos guardada/)).toBeVisible();
    expect(titleView(db(), admin(), t).dueOn).toBeNull();
    await user.click(section.getByRole("button", { name: "Continuar" }));
    expect(await dialog().findAllByRole("heading", { name: /^Boleto \d de 3/ })).toHaveLength(3);
    expect(dialog().getByRole("button", { name: "Vincular 3 boletos à NF 4540" })).toBeEnabled();
  });

  it("descartar pede confirmação e não mexe nas contas", async () => {
    const t = note("4541", "3164.80");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes(three(30));
    await user.click(dialog().getByRole("button", { name: "Descartar" }));
    const ask = within(screen.getByRole("alertdialog", { name: "Descartar a conferência" }));
    await user.click(ask.getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(titleView(db(), admin(), t)).toMatchObject({ amount: "3164.80", dueOn: null, installments: 1 });
  });
});

describe("vincular a partir da lista", () => {
  it("valor igual só sugere: a pessoa escolhe a nota, e a lista mostra uma conta em três parcelas", async () => {
    const t = note("4550", "3164.80");
    const menu = await list();
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: /Vincular boletos/ }));
    await screen.findByRole("dialog");
    await typeCodes(three(40));
    const card = within(await dialog().findByRole("region", { name: /Confirme a nota/ }));
    expect(card.getByText(/mas falta uma prova no documento/)).toBeVisible();
    expect(card.getByText(C.BOLETO_CANDIDATE_REASON_LABELS.sum_is_balance)).toBeVisible();
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
    await user.click(card.getByRole("button", { name: /Usar esta nota para os 3 boletos/ }));
    expect(await dialog().findByText("Nota escolhida por você")).toBeVisible();
    await user.click(await dialog().findByRole("button", { name: "Vincular 3 boletos à NF 4550" }));
    await dialog().findByText(/3 boletos vinculados à NF 4550/);
    await user.click(dialog().getAllByRole("button", { name: "Fechar" }).at(-1)!);

    expect(await screen.findByText(/contas em aberto, em \d+ parcelas/)).toBeVisible();
    const toggles = await screen.findAllByRole("button", { name: /^Ver as 3 parcelas/ });
    expect(toggles).toHaveLength(3);
    await user.click(toggles[0]!);
    expect(await screen.findByText(/Uma compra de/)).toHaveTextContent("em 3 parcelas");
    expect(screen.getByRole("button", { name: /^Fechar as 3 parcelas/ })).toHaveAttribute("aria-expanded", "true");
    expect(titleView(db(), admin(), t).installments).toBe(3);
  });

  it("sem conta: busca e nova despesa são caminhos separados; a despesa nova já nasce com os boletos", async () => {
    const menu = await list();
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: /Vincular boletos/ }));
    await screen.findByRole("dialog");
    await typeCodes([boletoLine("2027-01-20", 77_731, 50)]);
    const card = within(await dialog().findByRole("region", { name: /Nenhuma conta encontrada/ }));
    expect(card.getByLabelText("Buscar a nota em Contas a pagar")).toBeVisible();
    expect(card.getByRole("button", { name: "Cadastrar nova despesa" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Lançar títulos/ })).not.toBeInTheDocument();
    note("4551", "777.31");
    fireEvent.change(card.getByLabelText("Buscar a nota em Contas a pagar"), { target: { value: "4551" } });
    expect(await card.findByText("1 conta encontrada.")).toBeVisible();
    await user.click(card.getByRole("button", { name: /Usar esta nota para o boleto/ }));
    expect(await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4551" })).toBeEnabled();
  });

  it("cadastrar a despesa: a conta nova nasce com o boleto vinculado, sem outro passo", async () => {
    const menu = await list();
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: /Vincular boletos/ }));
    await screen.findByRole("dialog");
    await typeCodes([boletoLine("2027-01-20", 88_842, 51)]);
    const before = db().titles.length;
    await user.click(await dialog().findByRole("button", { name: "Cadastrar nova despesa" }));
    const d = dialog();
    expect(await d.findByLabelText(/^Valor/)).toHaveValue("888,42");
    expect(d.getByLabelText(/^Vencimento/)).toHaveValue("2027-01-20");
    await user.selectOptions(d.getByLabelText("Tipo de contraparte"), "other");
    fireEvent.change(d.getByLabelText("Nome da contraparte"), { target: { value: "Contraparte sintética" } });
    fireEvent.change(d.getByLabelText(/^Descrição/), { target: { value: "Compra nova" } });
    const category = d.getByLabelText<HTMLSelectElement>(/^Categoria/);
    await user.selectOptions(category, [...category.options].find((o) => o.value)!.value);
    const check = d.queryByLabelText("Conferi os dados e confirmo esta operação");
    if (check) await user.click(check);
    await user.click(d.getByRole("button", { name: /^(Lançar|Salvar|Registrar)/ }));
    expect(await dialog().findByText(/1 boleto vinculado/)).toHaveTextContent(money("R$ 888,42"));
    expect(db().titles).toHaveLength(before + 1);
    const created = db().titles.at(-1)!;
    const o = await createBoletosMock(admin()).obligation(created.id);
    expect(o).toMatchObject({ withBoleto: "888.42", withoutBoleto: "0.00", summary: { parcels: 1 } });
  });

  it("boleto que já está numa conta: avisa e não oferece vincular de novo", async () => {
    const t = note("4552", "3164.80");
    const api = createBoletosMock(admin());
    const draft = await api.create({ unitId: admin().activeUnitId!, targetId: t.id });
    const rows = three(60).map((code) => ({ ...emptyRow(), code }));
    const saved = await api.update(draft.id, { version: draft.version, targetId: t.id, rows, targets: [] });
    await api.confirm(draft.id, { version: saved.version, planKey: saved.planKey, targetIds: [t.id] });

    const menu = await list();
    await user.click(menu);
    await user.click(await screen.findByRole("menuitem", { name: /Vincular boletos/ }));
    await screen.findByRole("dialog");
    await typeCodes([three(60)[0]!]);
    const card = within(await dialog().findByRole("region", { name: "Já vinculados" }));
    expect(card.getByRole("link", { name: /Ver a conta/ })).toHaveAttribute("href", `/financeiro/titulos/${t.id}`);
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
  });
});

describe("ler documento", () => {
  const openReading = async (
    draft: Partial<C.FinanceTitleDocumentDraft>,
    warnings: C.DocumentReadingWarning[] = [],
  ) => {
    const api = createDocumentReadingMock(admin());
    vi.spyOn(readingData, "createDocumentReadingData").mockReturnValue({
      ...api,
      read: () =>
        Promise.resolve({
          ...readingData.emptyFinanceDraft({ source: "local", kind: "boleto", warnings }),
          ...draft,
        }),
    });
    render(tree(<TitlesPage direction="payable" />));
    const button = await screen.findByRole("button", { name: "Ler documento" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    fireEvent.change(screen.getByLabelText("Arquivo do documento"), { target: { files: [pdf("boletos.pdf")] } });
  };

  it("o boleto abre a conferência de vinculação com o arquivo, e nunca oferece lançar títulos", async () => {
    note("4580", "3164.80");
    const code = three(200)[0]!;
    await openReading({ paymentCode: code, amount: "1054.93", dueOn: DUES[0], filled: ["paymentCode"] });
    expect(await screen.findByRole("dialog", { name: /boletos/i })).toBeVisible();
    await settled();
    expect(dialog().getAllByText(/boletos\.pdf/)[0]).toBeVisible();
    expect(screen.queryByRole("button", { name: /Lançar/ })).not.toBeInTheDocument();
  });

  it('descartar dentro de "Ler documento" não diz que vinculou', async () => {
    note("4581", "3164.80");
    await openReading({ paymentCode: three(210)[0]!, amount: "1054.93", dueOn: DUES[0], filled: ["paymentCode"] });
    await settled();
    await user.click(dialog().getByRole("button", { name: "Descartar" }));
    const ask = within(screen.getByRole("alertdialog", { name: "Descartar a conferência" }));
    await user.click(ask.getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.body.textContent).not.toContain("Boletos vinculados");
  });

  it("sem conseguir ler, a pessoa diz que é um boleto e preenche ao lado do papel", async () => {
    await openReading({ filled: [] }, ["nothing_found"]);
    await user.click(await screen.findByRole("button", { name: "É um boleto: conferir e vincular" }));
    expect(await screen.findByRole("dialog", { name: /boletos/i })).toBeVisible();
    expect(await dialog().findByRole("button", { name: "Preencher à mão" })).toBeEnabled();
  });
});

const emptyRow = (): C.BoletoDraftRowInput => ({ id: crypto.randomUUID(), source: "typed" });

describe("parcelar, trocar, tirar e desfazer", () => {
  it("parcelar o saldo antes dos boletos e depois só ligar os boletos às parcelas", async () => {
    const t = note("4560", "100.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Parcelar saldo" }));
    const d = dialog();
    fireEvent.change(d.getByLabelText("Parcelas", { selector: "input" }), { target: { value: "3" } });
    fireEvent.change(d.getByLabelText("Primeiro vencimento"), { target: { value: "2027-01-31" } });
    await user.click(d.getByRole("button", { name: "Dividir por igual" }));
    expect(within(d.getByRole("list", { name: "Parcelas" })).getAllByRole("listitem")).toHaveLength(3);
    await user.click(d.getByRole("button", { name: /^Parcelar/ }));
    expect(await section.findByText(/Saldo dividido em 3 parcelas/)).toBeVisible();
    let o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.parcels.map((p) => [p.title.dueOn, p.title.amount])).toEqual([
      ["2027-01-31", "33.34"],
      ["2027-02-28", "33.33"],
      ["2027-03-31", "33.33"],
    ]);

    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes([
      boletoLine("2027-01-31", 3_334, 70),
      boletoLine("2027-02-28", 3_333, 71),
      boletoLine("2027-03-31", 3_333, 72),
    ]);
    expect(dialog().getByText(/Só liga os boletos às parcelas que já existem/)).toBeVisible();
    await user.click(dialog().getByRole("button", { name: "Vincular 3 boletos à NF 4560" }));
    await dialog().findByText(/3 boletos vinculados/);
    const ids = o.parcels.map((p) => p.title.id);
    o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.parcels.map((p) => p.title.id)).toEqual(ids);
    expect(o.summary.openAmount).toBe("100.00");
  });

  it("trocar explica a diferença, tirar e desfazer pedem o motivo, e o total nunca muda", async () => {
    const t = note("4561", "3164.80");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    await typeCodes(three(80));
    await user.click(dialog().getByRole("button", { name: "Vincular 3 boletos à NF 4561" }));
    await dialog().findByText(/3 boletos vinculados/);
    await user.click(dialog().getAllByRole("button", { name: "Fechar" }).at(-1)!);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Boleto vencido, trocado por outro com juros: a parcela continua com o mesmo valor.
    await user.click(await section.findByRole("button", { name: /^Trocar o boleto\s*da parcela 1$/ }));
    fireEvent.change(dialog().getByLabelText("Linha digitável do boleto novo"), {
      target: { value: boletoLine("2027-01-05", 106_493, 90) },
    });
    expect(await dialog().findByText(/Diferença para a parcela/)).toHaveTextContent(money("R$ 10,00"));
    fireEvent.change(dialog().getByLabelText("Juros"), { target: { value: "10,00" } });
    fireEvent.blur(dialog().getByLabelText("Juros"));
    expect(await dialog().findByText("O boleto novo fecha com a parcela.")).toBeVisible();
    await user.type(dialog().getByLabelText("Motivo"), "Boleto venceu");
    await user.click(dialog().getByRole("button", { name: "Trocar o boleto" }));
    expect(await section.findByText("Boleto trocado. O anterior ficou no histórico.")).toBeVisible();
    let o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.parcels.map((p) => p.title.amount)).toContain("1054.93");
    expect(o.endedBoletos).toMatchObject([{ status: "replaced", amount: "1054.93" }]);

    await user.click(section.getByRole("button", { name: /^Tirar o boleto\s*da parcela 3$/ }));
    await user.click(dialog().getByRole("button", { name: "Tirar o boleto" }));
    expect(await dialog().findByText("Escreva o motivo, com ao menos 3 letras.")).toBeVisible();
    await user.type(dialog().getByLabelText("Motivo"), "Era de outra compra");
    await user.click(dialog().getByRole("button", { name: "Tirar o boleto" }));
    expect(await section.findByText(/Boleto tirado da conta/)).toBeVisible();
    o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.summary).toMatchObject({ amount: "3164.80", openAmount: "3164.80", parcels: 3, parcelsWithBoleto: 2 });

    await user.click(section.getByText("Mudanças nas parcelas e nos boletos"));
    await user.click(section.getByRole("button", { name: "Desfazer esta mudança" }));
    await user.type(dialog().getByLabelText("Motivo"), "Tirado por engano");
    await user.click(dialog().getByRole("button", { name: "Desfazer" }));
    expect(await section.findByText("Mudança desfeita.")).toBeVisible();
    o = await createBoletosMock(admin()).obligation(t.id);
    expect(o.summary.openAmount).toBe("3164.80");
  });
});

describe("nada se perde na conferência", () => {
  it("o servidor falha ao guardar: o que foi digitado continua à vista, e tentar de novo guarda", async () => {
    const t = note("4610", "500.00");
    let failing = true;
    const data = withData((api) => ({ create: vi.fn((v) => (failing ? down() : api.create(v))) }));
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    fireEvent.change(dialog().getByLabelText("Digitar ou colar a linha digitável"), {
      target: { value: boletoLine("2027-01-15", 50_000, 301) },
    });
    await user.click(dialog().getByRole("button", { name: "Adicionar" }));
    expect(await dialog().findByText(/ainda não foi guardado/)).toBeVisible();
    expect(dialog().getByRole("heading", { name: "Boleto 1 de 1" })).toBeVisible();
    // Fechar agora perderia o boleto: a janela pergunta.
    await user.click(dialog().getByRole("button", { name: "Salvar para conferir" }));
    const ask = within(await screen.findByRole("alertdialog", { name: "Fechar a conferência" }));
    expect(ask.getByRole("button", { name: "Fechar assim mesmo" })).toBeVisible();
    failing = false;
    await user.click(ask.getByRole("button", { name: "Tentar guardar de novo" }));
    expect(await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4610" })).toBeEnabled();
    expect(screen.queryByText(/ainda não foi guardado/)).not.toBeInTheDocument();
    expect(await data.drafts(admin().activeUnitId!)).toMatchObject([{ boletos: 1 }]);
  });

  it("a conferência guardada não abre: tenta de novo, sem começar outra no lugar dela", async () => {
    const t = note("4611", "500.00");
    const api = createBoletosMock(admin());
    await api.create({ unitId: admin().activeUnitId!, targetId: t.id });
    let failing = true;
    const create = vi.fn(api.create);
    withData((own) => ({ create, draft: (id) => (failing ? down() : own.draft(id)) }));
    const section = await detail(t.id);
    await user.click(await section.findByRole("button", { name: "Continuar" }));
    const again = await dialog().findByRole("button", { name: "Recarregar" });
    expect(dialog().queryByRole("button", { name: "Escolher arquivos" })).not.toBeInTheDocument();
    failing = false;
    await user.click(again);
    expect(await dialog().findByRole("button", { name: "Escolher arquivos" })).toBeVisible();
    expect(create).not.toHaveBeenCalled();
  });

  it("um arquivo com problema não leva os outros, e o arquivo sem boleto é avisado", async () => {
    const t = note("4612", "500.00");
    withData((api) => ({
      addFile: (id, file) => (file.name === "ruim.pdf" ? down() : api.addFile(id, file)),
    }));
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    fireEvent.change(dialog().getByLabelText("Arquivos dos boletos"), {
      target: { files: [pdf("um.pdf"), pdf("ruim.pdf"), pdf("dois.pdf")] },
    });
    expect(await dialog().findByText(/^ruim\.pdf: este arquivo não entrou na conferência/)).toBeVisible();
    for (const name of ["um", "dois"])
      expect(dialog().getByText(new RegExp(`^${name}\\.pdf: não achamos boleto neste arquivo`))).toBeVisible();
    await user.click(dialog().getByText("Adicionar outro boleto"));
    const stored = within(dialog().getByRole("list", { name: "Arquivos desta conferência" }));
    expect(stored.getAllByRole("listitem")).toHaveLength(2);
    // A leitura que ficou pela metade se refaz no próprio arquivo.
    await user.click(stored.getByRole("button", { name: /^Procurar boletos\s*em um\.pdf$/ }));
    expect(await dialog().findByText(/^um\.pdf: não achamos boleto/)).toBeVisible();
  });

  it("fechar no meio da leitura pergunta antes", async () => {
    const t = note("4613", "500.00");
    let finish = () => {};
    withData((api) => ({
      addFile: async (id, file) => {
        await new Promise<void>((resolve) => (finish = resolve));
        return api.addFile(id, file);
      },
    }));
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    fireEvent.change(dialog().getByLabelText("Arquivos dos boletos"), { target: { files: [pdf("lento.pdf")] } });
    expect(await dialog().findByText(/Lendo lento\.pdf/)).toBeVisible();
    await user.keyboard("{Escape}");
    const ask = within(await screen.findByRole("alertdialog", { name: "Fechar a conferência" }));
    expect(ask.getByText(/Ainda estamos lendo os arquivos/)).toBeVisible();
    await user.click(ask.getByRole("button", { name: "Continuar aqui" }));
    finish();
    expect(await dialog().findByText(/^lento\.pdf: não achamos boleto/)).toBeVisible();
  });

  it("a linha que não confere continua no campo, com o aviso, e a certa entra", async () => {
    const t = note("4614", "500.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    const good = boletoLine("2027-01-15", 50_000, 305);
    const bad = `${good.slice(0, 4)}${good[4] === "9" ? "8" : "9"}${good.slice(5)}`;
    fireEvent.change(dialog().getByLabelText("Digitar ou colar a linha digitável"), {
      target: { value: `${good}\n${bad}` },
    });
    await user.click(dialog().getByRole("button", { name: "Adicionar" }));
    expect(await dialog().findByRole("heading", { name: "Boleto 1 de 1" })).toBeVisible();
    const field = dialog().getByLabelText("Digitar ou colar a linha digitável");
    expect(field).toHaveValue(bad);
    expect(field).toBeVisible();
    expect(field).toHaveAccessibleDescription(/1 boleto na conferência\. Esta linha não confere/);
    await waitFor(() => expect(field).toHaveFocus());
  });

  it("o valor digitado aos poucos não some no meio, mesmo depois de guardado", async () => {
    const t = note("4615", "500.00");
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Vincular boletos" }));
    const open = C.parsePaymentCode(boletoLine("2027-01-15", 0, 306), "2026-11-14");
    await typeCodes([open.ok ? open.digitableLine : ""]);
    const field = dialog().getByLabelText("Valor do boleto");
    await user.click(field);
    await user.keyboard("5,00");
    // Guardou "5,00": o boleto já tem valor, e o campo continua com o cursor.
    await waitFor(() => expect(dialog().queryByText("Falta conferir o valor")).not.toBeInTheDocument());
    await settled();
    expect(dialog().getByLabelText("Valor do boleto")).toBe(field);
    expect(field).toHaveFocus();
    await user.keyboard("{Backspace}{Backspace}{Backspace}00,00");
    expect(await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4615" })).toBeEnabled();
    expect(field).toHaveValue("500,00");
  });
});

describe("a nota certa", () => {
  const supplier = () => getSuppliesStore(admin()).suppliers.find((s) => s.status === "active")!;

  it('a linha não sai do lugar enquanto a pessoa digita; "Não é esta nota" tira a nota e ela não volta', async () => {
    const t = note("4620", "500.00");
    await fromList();
    await typeCodes([boletoLine("2027-01-15", 50_000, 311)]);
    await user.click(dialog().getByRole("button", { name: /^Corrigir\s*o boleto 1$/ }));
    await user.click(dialog().getByText("Outros dados do boleto"));
    fireEvent.change(dialog().getByLabelText("CNPJ de quem recebe"), { target: { value: supplier().cnpj } });
    const number = dialog().getByLabelText("Nº do documento no boleto");
    await user.click(number);
    await user.keyboard("4620");
    // A nota já foi achada, mas a linha espera a pessoa sair dos campos, e nada se vincula antes de a nota aparecer.
    await settled();
    expect(number).toHaveFocus();
    expect(dialog().queryByText(/^Nota localizada/)).not.toBeInTheDocument();
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
    await user.click(dialog().getByText(/Subtotal identificado/));
    expect(await dialog().findByText(/^Nota localizada/)).toHaveTextContent("CNPJ do fornecedor e número da nota");
    expect(dialog().getByRole("button", { name: "Vincular 1 boleto à NF 4620" })).toBeEnabled();
    await user.click(dialog().getByRole("button", { name: "Não é esta nota" }));
    const card = await dialog().findByRole("region", { name: /Nenhuma conta encontrada|Confirme a nota/ });
    expect(card).not.toHaveTextContent("NF 4620");
    await settled();
    expect(dialog().getByRole("button", { name: "Vincular boletos" })).toBeDisabled();
    expect(dialog().queryByText(/^Nota localizada/)).not.toBeInTheDocument();
    expect(titleView(db(), admin(), t).dueOn).toBeNull();
  });

  it("boletos de duas notas no mesmo grupo: a pessoa escolhe a nota de cada um", async () => {
    note("4621", "300.00");
    note("4622", "200.00");
    await fromList();
    await typeCodes([boletoLine("2027-01-15", 30_000, 321), boletoLine("2027-01-20", 20_000, 322)]);
    const search = async (number: string) => {
      fireEvent.change(dialog().getByLabelText("Buscar a nota em Contas a pagar"), { target: { value: number } });
      expect(await dialog().findByText("1 conta encontrada.")).toBeVisible();
    };
    const buscar = dialog().queryByRole("button", { name: "Buscar outra nota" });
    if (buscar) await user.click(buscar);
    await search("4621");
    await user.click(dialog().getByRole("checkbox", { name: /^Boleto 2 · / }));
    await user.click(
      dialog()
        .getAllByRole("button", { name: /Usar esta nota para o boleto: NF 4621/ })
        .at(-1)!,
    );
    expect(await dialog().findByRole("button", { name: "Vincular 1 boleto à NF 4621" })).toBeEnabled();
    const again = dialog().queryByRole("button", { name: "Buscar outra nota" });
    if (again) await user.click(again);
    await search("4622");
    await user.click(
      dialog()
        .getAllByRole("button", { name: /Usar esta nota para o boleto: NF 4622/ })
        .at(-1)!,
    );
    await user.click(await dialog().findByRole("button", { name: "Vincular 2 boletos às 2 notas" }));
    expect(await dialog().findByText(/1 boleto vinculado à NF 4621/)).toBeVisible();
    expect(dialog().getByText(/1 boleto vinculado à NF 4622/)).toBeVisible();
  });
});

describe("a conta mudou em outra tela", () => {
  it("parcelar: a versão nova chega na janela aberta, e tentar de novo funciona", async () => {
    const t = note("4630", "100.00");
    let first = true;
    const schedule = vi.fn<boletosData.BoletosData["schedule"]>();
    const obligation = vi.fn<boletosData.BoletosData["obligation"]>();
    withData((api) => ({
      schedule: schedule.mockImplementation((id, v) => {
        if (!first) return api.schedule(id, v);
        first = false;
        t.meta!.version += 1;
        return api.schedule(id, v);
      }),
      obligation,
    }));
    obligation.mockImplementation(createBoletosMock(admin()).obligation);
    const section = await detail(t.id);
    await user.click(section.getByRole("button", { name: "Parcelar saldo" }));
    await user.click(dialog().getByRole("button", { name: "Parcelar o saldo" }));
    expect(await dialog().findByText(/Trouxemos os dados novos desta conta/)).toBeVisible();
    await waitFor(() => expect(obligation).toHaveBeenCalledTimes(2));
    await user.click(dialog().getByRole("button", { name: "Parcelar o saldo" }));
    expect(await section.findByText(/Saldo dividido em 2 parcelas/)).toBeVisible();
    const versions = schedule.mock.calls.map(([, v]) => v.versions[0]!.version);
    expect(versions.at(-1)).toBe(versions[0]! + 1);
  });

  it("trocar com data diferente da do código pede a conferência no papel", async () => {
    const t = note("4631", "500.00");
    const api = createBoletosMock(admin());
    const draft = await api.create({ unitId: admin().activeUnitId!, targetId: t.id });
    const code = boletoLine("2027-01-15", 50_000, 331);
    const rows = [{ ...emptyRow(), code }];
    const saved = await api.update(draft.id, { version: draft.version, targetId: t.id, rows, targets: [] });
    await api.confirm(draft.id, { version: saved.version, planKey: saved.planKey, targetIds: [t.id] });
    render(tree(<TitleDetailPage id={t.id} />));
    const section = within(await screen.findByRole("region", { name: "Parcelas e boletos" }));
    await user.click(await section.findByRole("button", { name: /^Trocar o boleto/ }));
    fireEvent.change(dialog().getByLabelText("Linha digitável do boleto novo"), {
      target: { value: boletoLine("2027-02-15", 50_000, 332) },
    });
    fireEvent.change(dialog().getByLabelText("Vencimento novo"), { target: { value: "2027-02-20" } });
    await user.type(dialog().getByLabelText("Motivo"), "Segunda via");
    await user.click(dialog().getByRole("button", { name: "Trocar o boleto" }));
    expect(await dialog().findByText(/O vencimento é diferente do que está no código/)).toBeVisible();
    await user.click(dialog().getByRole("checkbox", { name: /O código diz 15\/02\/2027.*vence em 20\/02\/2027/ }));
    await user.click(dialog().getByRole("button", { name: "Trocar o boleto" }));
    expect(await section.findByText(/Boleto trocado/)).toBeVisible();
    expect((await api.obligation(t.id)).parcels[0]!.title.dueOn).toBe("2027-02-20");
  });
});

describe("documento e dados no celular", () => {
  it("cada aba volta ao ponto em que estava, por qualquer caminho; lado a lado, nada rola", () => {
    const view = (tab: "data" | "document") => (
      <div role="dialog">
        <ReviewPanes tab={tab} onTab={() => {}} document={<p>Papel</p>}>
          <p>Campos</p>
        </ReviewPanes>
      </div>
    );
    const { rerender } = render(view("data"));
    const box = screen.getByRole("dialog");
    const scroll = (top: number) => {
      box.scrollTop = top;
      fireEvent.scroll(box);
    };
    scroll(640);
    rerender(view("document"));
    expect(box.scrollTop).toBe(0);
    scroll(120);
    rerender(view("data"));
    expect(box.scrollTop).toBe(640);
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    rerender(view("document"));
    expect(box.scrollTop).toBe(640);
  });
});

describe("a mesma compra não entra duas vezes", () => {
  it("lançar de novo mostra a conta que já existe; é outra compra exige dizer", async () => {
    const t = note("4570", "250.00");
    const api = createFinanceMock(admin());
    const create = vi
      .spyOn(api, "createTitle")
      .mockImplementation((v) =>
        v.acknowledgeDuplicate
          ? Promise.resolve({ items: [titleView(db(), admin(), t)] })
          : Promise.reject(new ProblemError({ ...problemFromCode("finance.possible_duplicate"), existingId: t.id })),
      );
    vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
    render(tree(<TitlesPage direction="payable" />, false));
    await user.click(await screen.findByRole("button", { name: "Lançamento manual" }));
    const d = within(await screen.findByRole("dialog"));
    await user.selectOptions(await d.findByLabelText("Tipo de contraparte"), "other");
    for (const [label, value] of [
      ["Nome da contraparte", "Contraparte sintética"],
      ["Descrição", "Compra repetida"],
      ["Vencimento", "2027-01-10"],
      ["Valor", "250,00"],
    ] as const)
      fireEvent.change(d.getByLabelText(label), { target: { value } });
    const category = d.getByLabelText<HTMLSelectElement>("Categoria");
    await user.selectOptions(category, [...category.options].find((o) => o.value)!.value);
    const check = d.queryByLabelText("Conferi os dados e confirmo esta operação");
    if (check) await user.click(check);
    await user.click(d.getByRole("button", { name: /^(Lançar|Salvar|Registrar)/ }));

    const notice = within(await d.findByRole("region", { name: "Conta parecida" }));
    expect(notice.getByRole("link", { name: "Ver a conta que já existe" })).toHaveAttribute(
      "href",
      `/financeiro/titulos/${t.id}`,
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0].acknowledgeDuplicate).toBe(false);
    // Enter num campo é o envio comum: mostra o aviso outra vez, nunca lança por engano.
    await user.type(d.getByLabelText("Descrição"), "{Enter}");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]![0].acknowledgeDuplicate).toBe(false);
    // Faltou um campo na hora do aceite: ele não fica guardado para o próximo envio.
    const amount = d.getByLabelText("Valor");
    const other = { name: "É outra compra: lançar mesmo assim" };
    fireEvent.change(amount, { target: { value: "" } });
    await user.click(await d.findByRole("button", other));
    fireEvent.change(amount, { target: { value: "250,00" } });
    await user.type(d.getByLabelText("Descrição"), "{Enter}");
    await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
    expect(create.mock.calls[2]![0].acknowledgeDuplicate).toBe(false);
    // O que a pessoa corrigiu depois do aviso vai junto; o aceite vale para este envio só.
    fireEvent.change(d.getByLabelText("Descrição"), { target: { value: "Outra compra do mesmo dia" } });
    await user.click(await d.findByRole("button", other));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(4));
    expect(create.mock.calls[3]![0]).toMatchObject({
      acknowledgeDuplicate: true,
      description: "Outra compra do mesmo dia",
    });
  });
});
