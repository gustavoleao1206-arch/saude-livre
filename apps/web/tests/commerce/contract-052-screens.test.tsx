import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { SaleFormPage } from "@/features/sales/form";
import { CashReview } from "@/features/cash/review";
import * as salesData from "@/features/sales/data";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { commerceMockControls, roleIds } from "@/mocks/commerce/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, reception, manager, reset, input, invariants, cid } from "./fixtures";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/vendas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/sales/data", async () => ({
  createSalesData: (await import("@/mocks/commerce/sales")).createSalesMock,
}));
vi.mock("@/features/cash/data", async () => ({
  createCashData: (await import("@/mocks/commerce/cash")).createCashMock,
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
afterEach(invariants);
function mount(node: ReactNode, session = reception()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}

it.each([
  [
    { kind: "percent", value: "10.00" },
    { kind: "amount", value: "12.34" },
  ],
  [
    { kind: "amount", value: "10.23" },
    { kind: "percent", value: "12.34" },
  ],
  [null, null],
] satisfies [C.DiscountValue | null, C.DiscountValue | null][])(
  "reabre descontos %j / %j e salva os mesmos tipos, valores e totais",
  async (itemDiscount, saleDiscount) => {
    const api = createSalesMock(reception());
    const sale = await api.create(
      input({
        items: [{ ...input().items[0]!, discount: itemDiscount }],
        saleDiscount,
      }),
    );
    const update = vi.spyOn(api, "update");
    vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
    function checkFields() {
      expect(screen.getByLabelText("Desconto do item: tipo")).toHaveValue(itemDiscount?.kind ?? "percent");
      expect(screen.getByLabelText("Desconto do item", { exact: true })).toHaveValue(
        itemDiscount?.value.replace(".", ",") ?? "0,00",
      );
      expect(screen.getByLabelText("Desconto na venda: tipo")).toHaveValue(saleDiscount?.kind ?? "percent");
      expect(screen.getByLabelText("Desconto na venda", { exact: true })).toHaveValue(
        saleDiscount?.value.replace(".", ",") ?? "0,00",
      );
      expect(screen.queryByText(/Os descontos salvos estão consolidados/)).not.toBeInTheDocument();
    }
    mount(<SaleFormPage id={sale.id} />);
    await screen.findByLabelText("Desconto do item: tipo");
    checkFields();
    await userEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await screen.findByText("Rascunho salvo. Confira os valores antes de confirmar a venda.");
    expect(update).toHaveBeenCalledExactlyOnceWith(
      sale.id,
      expect.objectContaining({
        version: sale.version,
        items: [expect.objectContaining({ discount: itemDiscount })],
        saleDiscount,
      }),
    );
    expect(await api.get(sale.id)).toMatchObject({
      discountTotal: sale.discountTotal,
      total: sale.total,
      items: [expect.objectContaining({ discount: itemDiscount })],
      saleDiscount,
    });
    cleanup();
    mount(<SaleFormPage id={sale.id} />);
    await screen.findByLabelText("Desconto do item: tipo");
    checkFields();
  },
);

it.each([
  [
    "recepção acima",
    reception,
    "reception",
    "10.00",
    "Desconto de 10,00 % acima da sua alçada (5,00 %): ao confirmar, a venda vai para aprovação de outra pessoa.",
  ],
  ["gerente dentro", manager, "unit_manager", "10.00", "Dentro da sua alçada (15,00 %)."],
  ["recepção no limite", reception, "reception", "5.00", "Dentro da sua alçada (5,00 %)."],
  [
    "recepção um ponto-base acima",
    reception,
    "reception",
    "5.01",
    "Desconto de 5,01 % acima da sua alçada (5,00 %): ao confirmar, a venda vai para aprovação de outra pessoa.",
  ],
  ["cortesia", reception, "reception", "100.00", "Cortesia: sempre exige aprovação de outra pessoa."],
  ["vínculo sobrescreve perfil", reception, "unit_manager", "10.00", "Dentro da sua alçada (15,00 %)."],
  ["sem desconto", reception, "reception", "0.00", null],
] as const)("aviso de alçada: %s", async (_, getSession, role, percent, message) => {
  const session = getSession();
  commerceMockControls.memberships[session.user.id] = [{ roleId: roleIds[role], unitId: session.activeUnitId }];
  const sale = await createSalesMock(session).create(input({ saleDiscount: { kind: "percent", value: percent } }));
  mount(<SaleFormPage id={sale.id} />, session);
  await screen.findByLabelText("Desconto na venda: tipo");
  const summary = within(screen.getByRole("heading", { name: "Resumo da venda" }).closest("section")!);
  if (message) expect(summary.getByText(message)).toBeVisible();
  if (!message || percent === "100.00") expect(summary.queryByText(/sua alçada/)).not.toBeInTheDocument();
  if (percent !== "100.00") expect(summary.queryByText(/Cortesia:/)).not.toBeInTheDocument();
  if (message?.startsWith("Dentro")) expect(summary.queryByText(/acima da sua alçada/)).not.toBeInTheDocument();
  expect(summary.queryByText(/Padrões:/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirmar venda" })).toBeEnabled();
});

it("aviso considera desconto do item somado ao desconto da venda e atualiza ao editar", async () => {
  const session = reception();
  commerceMockControls.memberships[session.user.id] = [{ roleId: roleIds.reception, unitId: session.activeUnitId }];
  const sale = await createSalesMock(session).create(
    input({
      items: [{ ...input().items[0]!, discount: { kind: "percent", value: "3.00" } }],
      saleDiscount: { kind: "amount", value: "9.00" },
    }),
  );
  mount(<SaleFormPage id={sale.id} />, session);
  expect(
    await screen.findByText(
      "Desconto de 12,00 % acima da sua alçada (5,00 %): ao confirmar, a venda vai para aprovação de outra pessoa.",
    ),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText("Desconto na venda", { exact: true }), { target: { value: "2,00" } });
  expect(await screen.findByText("Dentro da sua alçada (5,00 %).")).toBeVisible();
  expect(screen.queryByText(/acima da sua alçada/)).not.toBeInTheDocument();
});

it("conferência reconta abertura e mostra contagens, diferença original, responsável, horário da unidade e observação", async () => {
  const operator = admin();
  await createCashMock(operator).open({ unitId: operator.activeUnitId!, registerId: cid(102), countedAmount: "10.00" });
  const reviewer = manager();
  reviewer.units = reviewer.units.map((unit) => ({ ...unit, timezone: "America/Manaus" }));
  mount(<CashReview />, reviewer);
  const reportButton = `Conferir sessão de ${operator.user.name} em 14/11/2026`;
  await userEvent.click(await screen.findByRole("button", { name: reportButton }));
  let table = await screen.findByRole("table", { name: "Valores da conferência" });
  expect(
    within(within(table).getByRole("row", { name: /^Abertura/ }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["Abertura", "R$ 0,00", "R$ 10,00", "R$ 10,00"]);
  expect(screen.queryByText(/Recontagem:/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Recontar abertura" }));
  fireEvent.change(screen.getByLabelText("Dinheiro recontado"), { target: { value: "12,00" } });
  fireEvent.change(screen.getByLabelText("Justificativa da conferência"), {
    target: { value: "Moedas conferidas novamente" },
  });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar decisão do caixa" }));
  await screen.findByText("Decisão registrada e caixa atualizado.");
  const current = (await createCashMock(operator).current({ unitId: operator.activeUnitId! })).session!;
  await createCashMock(operator).submit(current.id, { version: current.version, countedAmount: "10.00" });
  await userEvent.click(await screen.findByRole("button", { name: reportButton }));
  table = await screen.findByRole("table", { name: "Valores da conferência" });
  const row = within(table).getByRole("row", { name: /^Abertura/ });
  expect(within(row).getByText("Contagem do operador: R$ 10,00")).toBeVisible();
  expect(within(row).getByText("Recontagem: R$ 12,00")).toBeVisible();
  expect(within(row).getByText(`${reviewer.user.name} · 14/11/2026, 11:00`)).toBeVisible();
  expect(within(row).getByText("Observação: Moedas conferidas novamente")).toBeVisible();
  expect(within(row).getAllByRole("cell")[3]).toHaveTextContent(/^R\$ 10,00$/);
});
