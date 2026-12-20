import { createRequire } from "node:module";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ContractDetailPage } from "@/features/companies/contracts";
import { TitleDetailPage } from "@/features/finance/titles";
import { FiscalWithholdingsPage } from "@/features/fiscal/withholdings";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createFiscalMock } from "@/mocks/fiscal/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { cid, manager, reception } from "../commerce/fixtures";
import { admin, setup } from "./fixtures";

/** ADR-0057 §4 a §6: a retenção na fonte no contrato, na conta, na baixa e no relatório do mês. */

const { saveFile } = vi.hoisted(() => ({ saveFile: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/retencoes",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: saveFile,
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  // O dia da massa fictícia: a data da baixa nasce com o dia de hoje.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-14T15:00:00Z") });
  saveFile.mockReset();
  setup();
});
afterEach(() => vi.useRealTimers());
const finance = () => getMockSession("financeiro");
const db = () => getCommerceStore(admin());
const mount = (node: ReactNode, session = admin()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const dialog = () => screen.getByRole("dialog");
const type = (label: string, value: string) =>
  fireEvent.change(within(dialog()).getByLabelText(label), { target: { value } });
// O botão só liga quando as opções do título chegam.
const edit = async () => {
  const button = screen.getByRole("button", { name: "Alterar" });
  await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled", "true"));
  fireEvent.click(button);
};
const submit = (name: string) => {
  const confirm = within(dialog()).queryByLabelText<HTMLInputElement>("Conferi os dados e confirmo esta operação");
  if (confirm && !confirm.checked) fireEvent.click(confirm);
  fireEvent.click(within(dialog()).getByRole("button", { name }));
};
const bill = (withholdings: C.Withholding[] = []) =>
  createFinanceMock(admin())
    .createTitle({
      direction: "payable",
      unitId: admin().activeUnitId!,
      counterparty: { kind: "other", name: "Prestador sintético" },
      categoryId: db().categories.find((c) => c.direction === "expense")!.id,
      description: "Manutenção das câmaras",
      dueOn: "2026-11-30",
      amount: "1000.00",
      withholdings,
    })
    .then((created) => created.items[0]!);
const approve = async (id: string) => {
  const { version } = await createFinanceMock(finance()).title(id);
  await createFinanceMock(finance()).approveTitle(id, { version });
};

it("contrato: começa sem retenção, e ligar pede o motivo", async () => {
  mount(<ContractDetailPage id={cid(1011)} />);
  const section = (await screen.findByRole("heading", { name: "Retenção na fonte" })).closest("section")!;
  expect(section).toHaveTextContent("Sem retenção: o cliente paga o valor cheio.");
  expect(await violations(section)).toEqual([]);
  fireEvent.click(within(section).getByRole("button", { name: "Alterar retenção" }));
  expect(await violations(dialog())).toEqual([]);
  type("Quem contrata", "federal");
  type("Onde as doses são aplicadas", "client");
  type("IRRF (%)", "1,20");
  type("CSLL (%)", "1,00");
  submit("Salvar retenção");
  expect(await within(dialog()).findAllByText(/motivo/i)).not.toHaveLength(0);
  expect((await createCompaniesMock(admin()).contract(cid(1011))).withholding).toBeNull();
  type("Motivo", "Órgão federal, cláusula 7");
  submit("Salvar retenção");
  expect(await screen.findByText("Retenção do contrato atualizada.")).toBeVisible();
  await waitFor(() => expect(section).toHaveTextContent("O cliente retém IRRF 1,20% · CSLL 1,00%."));
  expect((await createCompaniesMock(admin()).contract(cid(1011))).withholding).toMatchObject({
    sphere: "federal",
    onSite: true,
    rates: { irrf: "1.20", csll: "1.00", pis: "0.00", cofins: "0.00", iss: "0.00" },
    reason: "Órgão federal, cláusula 7",
  });
});

it("contrato: o gerente lê a retenção e não a muda", async () => {
  mount(<ContractDetailPage id={cid(1011)} />, manager());
  expect(await screen.findByText("Sem retenção: o cliente paga o valor cheio.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Alterar retenção" })).toBeNull();
});

it("a receber: a baixa sugere a retenção do contrato e guarda o que o cliente reteve", async () => {
  await createCompaniesMock(admin()).updateWithholding(cid(1011), {
    sphere: "private",
    onSite: false,
    rates: { irrf: "1.00", csll: "0", pis: "0", cofins: "0", iss: "2.00" },
    reason: "Cláusula 4",
  });
  const invoice = db().titles.find((t) => t.origin === "sale_invoice" && t.contractId === cid(1011))!;
  const { openAmount, withholdings } = await createFinanceMock(finance()).title(invoice.id);
  expect(withholdings?.source).toBe("contract");
  mount(<TitleDetailPage id={invoice.id} />, finance());
  expect(await screen.findByText(/O contrato sugere reter na próxima baixa: IRRF/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Baixar título" }));
  const irrf = await within(await screen.findByRole("dialog")).findByLabelText("IRRF retido · linha 1");
  const of = (tax: C.WithholdingTax) => withholdings!.items.find((w) => w.tax === tax)!.amount.replace(".", ",");
  expect(irrf).toHaveValue(of("irrf"));
  expect(within(dialog()).getByLabelText("ISS retido · linha 1")).toHaveValue(of("iss"));
  expect(await violations(dialog())).toEqual([]);
  fireEvent.change(irrf, { target: { value: "" } });
  type("Conta da baixa", cid(200));
  submit("Confirmar baixa");
  expect(await screen.findByRole("table", { name: "Linhas do lote" })).toHaveTextContent(`ISS R$ ${of("iss")}`);
  const line = db()
    .batches.flatMap((b) => b.lines)
    .find((l) => l.titleId === invoice.id)!;
  const iss = withholdings!.items.find((w) => w.tax === "iss")!;
  expect(line).toMatchObject({ principal: openAmount, withheld: iss.amount, withholdings: [iss] });
});

it("a pagar: a conta prevê a retenção, a aprovação mostra o líquido e a baixa não passa do previsto", async () => {
  const { id } = await bill();
  const view = mount(<TitleDetailPage id={id} />);
  await screen.findAllByText("Manutenção das câmaras");
  await edit();
  type("ISS retido", "50,00");
  type("INSS retido", "1.000,00");
  submit("Salvar título");
  expect(
    await within(dialog()).findAllByText(/As retenções precisam ser menores que o valor da conta/),
  ).not.toHaveLength(0);
  type("INSS retido", "110,00");
  submit("Salvar título");
  expect(await screen.findByText("Retenções previstas")).toBeVisible();
  expect(screen.getByText("Líquido do fornecedor").nextSibling).toHaveTextContent("R$ 840,00");
  expect(screen.getByText(/Falta reter: ISS R\$ 50,00 · INSS R\$ 110,00/)).toBeVisible();
  view.unmount();

  await approve(id);
  mount(<TitleDetailPage id={id} />, finance());
  fireEvent.click(await screen.findByRole("button", { name: "Baixar título" }));
  const inss = await within(await screen.findByRole("dialog")).findByLabelText("INSS retido · linha 1");
  expect(inss).toHaveValue("110,00");
  // Só os tributos que a conta prevê.
  expect(within(dialog()).queryByLabelText("IRRF retido · linha 1")).toBeNull();
  type("Conta da baixa", cid(200));
  fireEvent.change(inss, { target: { value: "120,00" } });
  submit("Confirmar baixa");
  expect(await within(dialog()).findAllByText(/previst/)).not.toHaveLength(0);
  expect(db().batches.flatMap((b) => b.lines)).not.toContainEqual(expect.objectContaining({ titleId: id }));
  fireEvent.change(inss, { target: { value: "110,00" } });
  submit("Confirmar baixa");
  expect(await screen.findByRole("table", { name: "Linhas do lote" })).toHaveTextContent(
    "ISS R$ 50,00 · INSS R$ 110,00",
  );
  expect(db().batches.find((b) => b.lines.some((l) => l.titleId === id))?.amount).toBe("840.00");
});

it("conta da apuração: o Financeiro só muda o que é do pagamento", async () => {
  const { id } = await bill();
  const raw = db().titles.find((t) => t.id === id)!;
  raw.origin = "tax_assessment";
  raw.meta!.origin = "tax_assessment";
  mount(<TitleDetailPage id={id} />);
  expect(await screen.findByRole("link", { name: "Abrir a apuração de CBS e IBS" })).toHaveAttribute(
    "href",
    "/fiscal/apuracao",
  );
  await edit();
  expect(within(dialog()).queryByLabelText("Descrição")).toBeNull();
  expect(within(dialog()).queryByLabelText("ISS retido")).toBeNull();
  expect(await violations(dialog())).toEqual([]);
  type("Número da guia", "DARF 123");
  submit("Salvar título");
  await waitFor(() => expect(raw.meta?.documentNumber).toBe("DARF 123"));
});

async function month() {
  const { id } = await bill([
    { tax: "irrf", amount: "15.00" },
    { tax: "inss", amount: "110.00" },
  ]);
  await approve(id);
  await createFinanceMock(finance()).createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [
      {
        titleId: id,
        principal: "1000",
        withheld: "125.00",
        withholdings: [
          { tax: "irrf", amount: "15.00" },
          { tax: "inss", amount: "110.00" },
        ],
      },
    ],
  });
  return id;
}

it("relatório do mês: o que recolher com vencimento, o evento da EFD-Reinf e o arquivo", async () => {
  const id = await month();
  const { container } = mount(<FiscalWithholdingsPage />);
  const due = await screen.findByRole("table", { name: "Vencimento do que foi retido" });
  expect(within(due).getByRole("row", { name: /^IRRF/ })).toHaveTextContent("R$ 15,00");
  expect(within(due).getByRole("row", { name: /^IRRF/ })).toHaveTextContent("R-4020");
  expect(within(due).getByRole("row", { name: /^INSS/ })).toHaveTextContent("R-2010");
  const made = screen.getByRole("table", { name: "Retido de fornecedores" });
  expect(made).toHaveTextContent("R$ 125,00");
  expect(within(made).getByRole("link", { name: "Prestador sintético" })).toHaveAttribute(
    "href",
    `/financeiro/titulos/${id}`,
  );
  expect(screen.getByText("Nenhum cliente reteve imposto em novembro de 2026.")).toBeVisible();
  expect(await violations(container)).toEqual([]);
  fireEvent.change(screen.getByLabelText("Formato"), { target: { value: "csv" } });
  fireEvent.click(screen.getByRole("button", { name: "Baixar retenções" }));
  expect(await screen.findByText("Arquivo baixado.")).toBeVisible();
  expect(saveFile.mock.calls[0]![0]).toMatchObject({
    fileName: C.withholdingExportFileName("made", "2026-11", "csv"),
  });
  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2026-10" } });
  expect(await screen.findByText("Nenhuma retenção de fornecedor em outubro de 2026.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Baixar retenções" })).toBeNull();
});

it("relatório: o gerente vê só a unidade dele, sem o arquivo; a recepção não entra", async () => {
  await month();
  await expect(
    createFiscalMock(manager()).withholdings({ month: "2026-11", unitId: admin().units[1]!.id }),
  ).rejects.toMatchObject({ code: "validation_failed" });
  const { unmount } = mount(<FiscalWithholdingsPage />, manager());
  expect(await screen.findByRole("table", { name: "Retido de fornecedores" })).toBeVisible();
  expect(screen.queryByLabelText("Unidade")).toBeNull();
  expect(screen.queryByRole("button", { name: "Baixar retenções" })).toBeNull();
  unmount();
  mount(<FiscalWithholdingsPage />, reception());
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
});
