import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { getStockState, post } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import * as data from "@/features/stock/data";
import { ReservationsPage } from "@/features/stock/automation/reservations";
import { OutflowsPage } from "@/features/stock/automation/outflows";
import { SupplierCodesPage } from "@/features/stock/automation/supplier-codes";
import { CodeLookup } from "@/features/stock/scan/lookup";
import { admin, receipt, unitId } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/estoque");
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, session = admin(), api = createStockMock(session)) {
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(<SessionProvider session={session}>{node}</SessionProvider>);
  return api;
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it("reservas mostra resumo, filtro de aviso, link para agenda e divergência sem dono", async () => {
  const db = getStockState(admin()),
    lot = db.lots.find((l) => l.lotNumber === "DEMO-1")!;
  post(db, admin(), { unitId, lot, kind: "reserve", onHandDelta: 0, reservedDelta: 1 });
  const api = mount(<ReservationsPage />),
    read = vi.spyOn(api, "reservations");
  expect(await screen.findByRole("heading", { name: "Reservado sem dono" })).toBeVisible();
  expect(screen.getByText(/o saldo tem 1 dose reservada e a agenda tem 0 reservas ativas/)).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Abrir na agenda" })).toHaveLength(3);
  expect(within(screen.getByRole("region", { name: "Resumo das reservas" })).getByText("3")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Horário já passou 1/ }));
  await waitFor(() => expect(screen.getAllByRole("link", { name: "Abrir na agenda" })).toHaveLength(1));
  expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ alert: "past_appointment" }));
  expect(window.location.search).toContain("aviso=past_appointment");
  expect(screen.getByText("Ana Exemplo Lima")).toBeVisible();
  expect(window.location.search).not.toContain("Ana");
});
it("reservas usa Paciente quando API oculta nome, sem inferir da sessão", async () => {
  const session = { ...admin(), permissions: admin().permissions.filter((p) => p !== "patients.read") };
  mount(<ReservationsPage />, session);
  await waitFor(() => expect(screen.getAllByText("Paciente")).toHaveLength(3));
  expect(screen.queryByText(/Ana Exemplo|Maria Sintética|João Fictício/)).not.toBeInTheDocument();
});
it("saídas usa totais da API, carrega cursor, filtra tipo e valida período", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin());
  const received = await api.createReceipt(receipt());
  await api.recordLoss({ unitId, lotId: received.items[0]!.lots[0]!.lot.id, doses: 2, reason: "broken" });
  for (let i = 0; i < 52; i++) post(db, admin(), { unitId, lot: db.lots[0]!, kind: "consume", onHandDelta: -1 });
  const read = vi.spyOn(api, "outflows");
  mount(<OutflowsPage />, admin(), api);
  await waitFor(() => expect(screen.getByText(/Estornos de aplicação:/)).toBeVisible());
  await waitFor(() => expect(screen.getByLabelText("De")).toHaveValue("2026-10-14"));
  expect(screen.getByLabelText("Até")).toHaveValue("2026-11-13");
  // Gravar o período padrão na URL repete a consulta, mas os totais não somem da tela nesse intervalo.
  expect(screen.queryByRole("status", { name: "Carregando dados do estoque" })).not.toBeInTheDocument();
  expect(screen.getAllByText(/R\$/).length).toBeGreaterThan(0);
  fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
  await waitFor(() => expect(read.mock.calls.some(([q]) => !!q.cursor)).toBe(true));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument());
  change("Tipo", "loss");
  await waitFor(() => expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ class: "loss" })));
  expect(window.location.search).toContain("tipo=loss");
  expect(await screen.findByText(/Custo por dose: R\$/)).toBeVisible();
  change("De", "2024-01-01");
  expect(await screen.findByText("Selecione um período de até 366 dias")).toBeVisible();
  expect(screen.queryByText(/Custo por dose:/)).not.toBeInTheDocument();
  change("De", "2027-01-01");
  expect(screen.getByText("A data final deve ser igual ou posterior à inicial")).toBeVisible();
});
it("saídas não renderiza dinheiro quando financial é falso", async () => {
  const session = { ...admin(), permissions: admin().permissions.filter((p) => p !== "stock.costs.read") };
  mount(<OutflowsPage />, session);
  await screen.findByText(/Estornos de aplicação:/);
  expect(screen.queryByText(/R\$|Custo por dose|doses? sem custo de entrada/)).not.toBeInTheDocument();
});
it("lista códigos e desfaz somente após confirmação", async () => {
  const api = createStockMock(admin()),
    input = receipt();
  input.items[0]!.supplierCode = "VAC-101";
  const r = await api.createReceipt(input),
    remove = vi.spyOn(api, "removeSupplierCode");
  mount(<SupplierCodesPage />, admin(), api);
  expect(await screen.findByText("VAC-101")).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver última nota" })).toHaveAttribute(
    "href",
    `/estoque/recebimentos/${r.id}`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Desfazer vínculo" }));
  expect(
    await screen.findByText("O próximo recebimento com o código VAC-101 vai pedir a apresentação de novo."),
  ).toBeVisible();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmar desfazer vínculo" }));
  expect(await screen.findByText("Vínculo desfeito.")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("VAC-101")).not.toBeInTheDocument());
});
it("códigos sem vínculo mostram só o aviso, sem a tabela vazia", async () => {
  mount(<SupplierCodesPage />);
  expect(await screen.findByText("Nenhum código do fornecedor nesta seleção.")).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
it("nega códigos sem permissão de rede e oculta o link", async () => {
  const session = {
    ...admin(),
    networkPermissions: admin().networkPermissions.filter((p) => p !== "stock.catalog.manage"),
  };
  const api = createStockMock(session),
    read = vi.spyOn(api, "supplierCodes");
  mount(<SupplierCodesPage />, session, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(document.querySelector('a[href="/estoque/codigos-do-fornecedor"]')).not.toBeInTheDocument();
  expect(read).not.toHaveBeenCalled();
});
it("consulta pelo código mostra saldos e avisos só da API, sem gravar código na URL", async () => {
  const api = mount(<CodeLookup />),
    scan = vi.spyOn(api, "scan");
  change("Código do frasco ou da caixa", "DEMO-4");
  fireEvent.keyDown(screen.getByLabelText("Código do frasco ou da caixa"), { key: "Enter" });
  expect(
    await screen.findByText("O lote está vencido: não pode ser aplicado, reservado nem transferido."),
  ).toBeVisible();
  expect(screen.getByText(/Físico:/)).toHaveTextContent("Disponível: 0");
  expect(scan).toHaveBeenCalledWith({ unitId, code: "DEMO-4" });
  expect(window.location.search).toBe("");
  change("Código do frasco ou da caixa", "INEXISTENTE");
  fireEvent.keyDown(screen.getByLabelText("Código do frasco ou da caixa"), { key: "Enter" });
  expect(await screen.findByText("Nenhum lote com esse número nesta unidade")).toBeVisible();
});
it("reservas oferece nova tentativa após erro da API", async () => {
  const api = createStockMock(admin());
  vi.spyOn(api, "reservations").mockRejectedValueOnce(new Error("indisponível"));
  mount(<ReservationsPage />, admin(), api);
  expect(await screen.findByRole("heading", { name: "Não foi possível carregar os dados" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  await waitFor(() => expect(screen.getAllByRole("link", { name: "Abrir na agenda" })).toHaveLength(3));
});
