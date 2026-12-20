import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { createCashMock } from "@/mocks/commerce/cash";
import { getCommerceStore } from "@/mocks/commerce/store";
import * as salesData from "@/features/sales/data";
import * as companiesData from "@/features/companies/data";
import * as cashData from "@/features/cash/data";
import { SaleRecordControls } from "@/features/sales/detail";
import { PricesPage } from "@/features/sales/prices";
import { CompaniesPage, CompanyDetailPage } from "@/features/companies/companies";
import { ContractsPage, ContractDetailPage } from "@/features/companies/contracts";
import { SessionMovements } from "@/features/cash/movements";
import { admin, reception, reset, cid, input, confirmed } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push }),
  usePathname: () => "/vendas",
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function remove(reason?: string) {
  if (reason) {
    expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: reason } });
  }
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
}
it.each(["draft", "confirmed"] as const)("venda %s chama a operação correta com versão", async (status) => {
  const api = createSalesMock(reception());
  const sale = status === "draft" ? await api.create(input()) : await confirmed();
  const spy = vi.spyOn(api, status === "draft" ? "discard" : "cancel").mockResolvedValue(sale);
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<SaleRecordControls sale={sale} onChange={vi.fn()} />, reception());
  await selectRecordAction("Excluir");
  expect(screen.getByRole("dialog")).toHaveTextContent(
    status === "draft" ? "não pode ser desfeita" : "lançamento original fica no histórico",
  );
  await remove(status === "draft" ? undefined : "Cancelamento sintético");
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith(sale.id, {
      version: sale.version,
      ...(status === "draft" ? {} : { reason: "Cancelamento sintético" }),
    }),
  );
});
it("venda paga abre o formulário de devolução existente", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const create = vi.spyOn(api, "createRequest");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  const changed = vi.fn();
  mount(<SaleRecordControls sale={paid} detail={paid} onChange={changed} />, reception());
  await selectRecordAction("Excluir");
  expect(screen.getByRole("dialog", { name: "Pedir cancelamento com devolução" })).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Doses a cancelar/), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText(/^Devolver do recibo/), { target: { value: "100,00" } });
  fireEvent.change(screen.getByLabelText("Motivo do cancelamento"), { target: { value: "Desistência sintética" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Enviar pedido de cancelamento" }));
  await waitFor(() => expect(changed).toHaveBeenCalledWith(paid, "Pedido de cancelamento enviado para aprovação."));
  expect(create).toHaveBeenCalledWith(
    sale.id,
    expect.objectContaining({
      version: paid.version,
      reason: "Desistência sintética",
      refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "100.00" }],
    }),
  );
});
it("venda sem permissão mantém as duas ações bloqueadas", async () => {
  const sale = await confirmed();
  const s = reception();
  s.permissions = s.permissions.filter((p) => p !== "sales.write");
  mount(<SaleRecordControls sale={sale} detail={sale} onChange={vi.fn()} />, s);
  await userEvent.click(screen.getByRole("button", { name: /^Ações:/ }));
  for (const name of ["Alterar", "Excluir"])
    expect(screen.getByRole("menuitem", { name })).toHaveAccessibleDescription("Sem permissão para alterar vendas.");
});
it.each([false, true])("empresa: inativa com versão, detalhe=%s", async (detail) => {
  const api = createCompaniesMock(admin());
  const c = await api.company(cid(1000));
  const spy = vi.spyOn(api, "deactivateCompany").mockResolvedValue(c);
  vi.spyOn(companiesData, "createCompaniesData").mockReturnValue(api);
  mount(detail ? <CompanyDetailPage id={c.id} /> : <CompaniesPage />);
  if (detail) await userEvent.click(await screen.findByRole("button", { name: "Excluir" }));
  else await selectRecordAction("Excluir", `Ações: ${c.corporateName}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("contratos existentes não são encerrados automaticamente");
  await remove();
  await waitFor(() => expect(spy).toHaveBeenCalledWith(c.id, { version: c.version }));
});
it.each([0, 1])("contrato com %s vendas cancela ou encerra com motivo", async (count) => {
  const api = createCompaniesMock(admin());
  const c = { ...(await api.contract(cid(1011))), salesCount: count };
  vi.spyOn(api, "contract").mockResolvedValue(c);
  const spy = vi.spyOn(api, count === 0 ? "cancelContract" : "endContract").mockResolvedValue(c);
  vi.spyOn(companiesData, "createCompaniesData").mockReturnValue(api);
  mount(<ContractDetailPage id={c.id} />);
  expect(await screen.findByRole("button", { name: "Alterar" })).toHaveAccessibleDescription(
    "Somente o rascunho pode ser alterado.",
  );
  await userEvent.click(screen.getByRole("button", { name: "Excluir" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    count === 0 ? "será cancelado" : "doses já vendidas continuam valendo",
  );
  await remove("Fim do acordo sintético");
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith(c.id, { version: c.version, reason: "Fim do acordo sintético" }),
  );
});
it("contratos mostram menu com edição bloqueada para o ativo", async () => {
  mount(<ContractsPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Ações: Contrato nº 2" }));
  await waitFor(() =>
    expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAccessibleDescription(
      "Somente o rascunho pode ser alterado.",
    ),
  );
});
it("serviço inativa pela fachada, sem alterar preço", async () => {
  const api = createSalesMock(admin());
  const service = getCommerceStore(admin()).services[0]!;
  const spy = vi.spyOn(api, "deactivateService").mockResolvedValue(service);
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<PricesPage />);
  await userEvent.click(screen.getByRole("tab", { name: "Serviços" }));
  await selectRecordAction("Excluir", `Ações: ${service.name}`);
  await remove();
  await waitFor(() => expect(spy).toHaveBeenCalledWith(service.id, { version: service.version }));
});
it("caixa: receita pede estorno com motivo; pedido pendente fica bloqueado", async () => {
  const api = createCashMock(reception());
  const db = getCommerceStore(admin());
  const category = db.categories.find((c) => c.systemKey === "other_income")!;
  const r = await api.income(cid(600), {
    amount: "10",
    categoryId: category.id,
    description: "Receita sintética",
    documentNumber: "DOC-TESTE",
  });
  const spy = vi.spyOn(api, "requestReversal").mockResolvedValue(r);
  vi.spyOn(cashData, "createCashData").mockReturnValue(api);
  mount(<SessionMovements session={r} onDone={vi.fn()} />, reception());
  const row = screen.getByText("Receita sintética").closest("article")!;
  await selectRecordAction("Excluir", row);
  expect(screen.getByRole("dialog")).toHaveTextContent("outra pessoa precisa aprovar");
  await remove("Valor duplicado sintético");
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith(r.id, {
      target: "income",
      targetId: r.incomes.at(-1)!.id,
      reason: "Valor duplicado sintético",
    }),
  );
  expect(within(row).queryByRole("button", { name: "Alterar" })).not.toBeInTheDocument();
});
