import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { createPurchasesMock } from "@/mocks/supplies/purchases";
import * as suppliersData from "@/features/suppliers/data";
import * as catalogData from "@/features/catalog/data";
import * as purchasesData from "@/features/purchases/data";
import { CatalogPage } from "@/features/catalog/catalog";
import { SuppliersPage, SupplierDetailPage } from "@/features/suppliers/suppliers";
import { PurchasesPage } from "@/features/purchases/list";
import { PurchaseDetailPage } from "@/features/purchases/detail";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
function mount(node: ReactNode, session = getMockSession()) {
  render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function confirm() {
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
}
it.each([false, true])("fornecedor: inativação com versão, detalhe=%s", async (detail) => {
  const api = createSuppliersMock(getMockSession());
  const supplier = await api.get(supplyId(201));
  const spy = vi.spyOn(api, "deactivate").mockResolvedValue(supplier);
  vi.spyOn(suppliersData, "createSuppliersData").mockReturnValue(api);
  mount(detail ? <SupplierDetailPage id={supplier.id} /> : <SuppliersPage />);
  if (detail) await userEvent.click(await screen.findByRole("button", { name: "Excluir" }));
  else await selectRecordAction("Excluir", `Ações: ${supplier.corporateName}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("continua no histórico");
  expect(spy).not.toHaveBeenCalled();
  await confirm();
  await waitFor(() => expect(spy).toHaveBeenCalledExactlyOnceWith(supplier.id, { version: supplier.version }));
});
it.each(["vaccines", "products"] as const)("catálogo %s: menus e chamada versionada", async (kind) => {
  const api = createCatalogMock(getMockSession());
  const record = kind === "vaccines" ? (await api.listVaccines({})).items[0]! : (await api.listProducts({})).items[0]!;
  const spy = vi
    .spyOn(api, kind === "vaccines" ? "deactivateVaccine" : "deactivateProduct")
    .mockResolvedValue(record as never);
  vi.spyOn(catalogData, "createCatalogData").mockReturnValue(api);
  mount(<CatalogPage />);
  if (kind === "products") await userEvent.click(screen.getByRole("tab", { name: "Apresentações" }));
  await selectRecordAction("Excluir", `Ações: ${"tradeName" in record ? record.tradeName : record.name}`);
  await confirm();
  await waitFor(() => expect(spy).toHaveBeenCalledExactlyOnceWith(record.id, { version: record.version }));
});
it("catálogo deixa ambas as ações visíveis sem gestão de rede", async () => {
  const s = getMockSession();
  s.networkPermissions = [];
  mount(<CatalogPage />, s);
  await userEvent.click((await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!);
  for (const name of ["Alterar", "Excluir"]) {
    expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name })).toHaveAccessibleDescription("Sem permissão para gerir o catálogo.");
  }
});
it.each([false, true])("pedido: cancela com motivo preservando número, detalhe=%s", async (detail) => {
  const api = createPurchasesMock(getMockSession());
  const order = await api.get(supplyId(301));
  const spy = vi.spyOn(api, "cancel").mockResolvedValue(order);
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  mount(detail ? <PurchaseDetailPage id={order.id} /> : <PurchasesPage />);
  if (detail) await userEvent.click(await screen.findByRole("button", { name: "Excluir" }));
  else await selectRecordAction("Excluir", `Ações: Pedido ${order.number}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("O número e o histórico serão preservados");
  expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Pedido duplicado de teste" } });
  await confirm();
  await waitFor(() =>
    expect(spy).toHaveBeenCalledExactlyOnceWith(order.id, {
      version: order.version,
      reason: "Pedido duplicado de teste",
    }),
  );
});
it("pedido aprovado bloqueia Alterar com a regra do rascunho", async () => {
  mount(<PurchaseDetailPage id={supplyId(303)} />);
  const edit = await screen.findByRole("button", { name: "Alterar" });
  expect(edit).toHaveAttribute("aria-disabled", "true");
  expect(edit).toHaveAccessibleDescription("Somente o rascunho pode ser alterado.");
});
