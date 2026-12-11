import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import * as facade from "@/features/stock/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { StockDisposalsPage } from "@/features/stock/sanitary/disposals";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-11T15:00:00Z";
});
function mount(session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <SessionProvider session={session}>
      <StockDisposalsPage />
    </SessionProvider>,
  );
}
async function openCreate() {
  await userEvent.click(await screen.findByRole("checkbox", { name: "Selecionar perda do lote DEMO-6" }));
  await userEvent.click(screen.getByRole("button", { name: "Registrar descarte" }));
  const dialog = within(screen.getByRole("dialog", { name: "Registrar descarte" }));
  fireEvent.change(dialog.getByLabelText("Data do descarte"), { target: { value: "2026-12-11" } });
  await userEvent.click(dialog.getByRole("checkbox", { name: "Conferi os dados e confirmo esta operação" }));
  return dialog;
}
it("exige seleção, empresa na coleta, descrição em outro destino e impede data futura", async () => {
  const api = createStockMock(admin());
  const save = vi.spyOn(api, "createDisposal");
  mount(admin(), api);
  expect(await screen.findByRole("button", { name: "Registrar descarte" })).toBeDisabled();
  const dialog = await openCreate();
  await userEvent.selectOptions(dialog.getByLabelText("Destino"), "healthcare_waste_collection");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar descarte" }));
  expect(await dialog.findByText("Informe a empresa da coleta")).toBeVisible();
  await userEvent.selectOptions(dialog.getByLabelText("Destino"), "other");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar descarte" }));
  expect(await dialog.findByText("Descreva o destino")).toBeVisible();
  await userEvent.type(dialog.getByLabelText("Descrição do destino"), "Destino sintético autorizado");
  fireEvent.change(dialog.getByLabelText("Data do descarte"), { target: { value: "2099-01-01" } });
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar descarte" }));
  expect(await dialog.findByText("A data do descarte não pode estar no futuro")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Registrar descarte" })).toHaveFocus();
});
it("registra apenas perdas escolhidas, oferece comprovante, cancela com motivo e devolve à fila", async () => {
  const api = createStockMock(admin());
  const save = vi.spyOn(api, "createDisposal"),
    cancel = vi.spyOn(api, "cancelDisposal");
  const pending = await api.pendingDisposals({ unitId });
  mount(admin(), api);
  const dialog = await openCreate();
  await userEvent.selectOptions(dialog.getByLabelText("Destino"), "health_authority");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar descarte" }));
  const detail = within(await screen.findByRole("dialog", { name: "Detalhe do descarte" }));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ movementIds: [pending.items[0]!.movementId], unitId, destination: "health_authority" }),
  );
  expect(detail.getByText("Anexe o comprovante de destinação.")).toBeVisible();
  await userEvent.click(detail.getByRole("button", { name: "Cancelar descarte" }));
  expect(detail.getByText("Ao cancelar, as perdas voltam a aguardar destinação.")).toBeVisible();
  await userEvent.type(detail.getByLabelText("Motivo do cancelamento"), "Destino informado incorretamente");
  await userEvent.click(detail.getByRole("button", { name: "Confirmar cancelamento" }));
  expect(cancel).not.toHaveBeenCalled();
  await userEvent.click(detail.getByRole("checkbox", { name: "Conferi os dados e confirmo esta operação" }));
  await userEvent.click(detail.getByRole("button", { name: "Confirmar cancelamento" }));
  expect(await detail.findByText("Cancelado")).toBeVisible();
  expect(detail.queryByLabelText("Escolher comprovante ou documento")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(await screen.findByRole("checkbox", { name: "Selecionar perda do lote DEMO-6" })).toBeVisible();
  expect(screen.getByText("Destino informado incorretamente")).toBeVisible();
});
it("mostra stock.disposal_invalid sem registrar e sem descarte automático", async () => {
  const api = createStockMock(admin());
  const save = vi
    .spyOn(api, "createDisposal")
    .mockRejectedValue(new ProblemError(problemFromCode("stock.disposal_invalid")));
  mount(admin(), api);
  const dialog = await openCreate();
  expect(save).not.toHaveBeenCalled();
  await userEvent.selectOptions(dialog.getByLabelText("Destino"), "health_authority");
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar descarte" }));
  expect((await dialog.findAllByText(C.problemCodeInfo("stock.disposal_invalid").message))[0]).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Detalhe do descarte" })).not.toBeInTheDocument();
});
it("leitor não seleciona perdas, e sem stock.adjust não pode cancelar", async () => {
  const api = createStockMock(admin());
  const p = (await api.pendingDisposals({ unitId })).items[0]!;
  await api.createDisposal({
    unitId,
    movementIds: [p.movementId],
    destination: "health_authority",
    disposedOn: "2026-12-11",
  });
  const session = admin();
  session.permissions = ["stock.read"];
  mount(session, createStockMock(session));
  await userEvent.click(await screen.findByRole("button", { name: /Ver detalhe/ }));
  expect(screen.queryByRole("button", { name: "Cancelar descarte" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Escolher comprovante ou documento")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Registrar descarte" })).not.toBeInTheDocument();
});
it("carrega a página seguinte e mantém cancelados na lista", async () => {
  const api = createStockMock(admin());
  const p = (await api.pendingDisposals({ unitId })).items[0]!;
  const d = await api.createDisposal({
    unitId,
    movementIds: [p.movementId],
    destination: "health_authority",
    disposedOn: "2026-12-11",
  });
  const next = {
    ...d,
    id: "90000000-0000-4000-8000-000000000002",
    cancelled: { ...d.created, reason: "Duplicado sintético" },
  };
  const spy = vi
    .spyOn(api, "disposals")
    .mockImplementation(async (q) =>
      q.cursor ? { items: [next], nextCursor: null } : { items: [d], nextCursor: "seguinte" },
    );
  mount(admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
  expect(await screen.findByText("Duplicado sintético")).toBeVisible();
  expect(spy).toHaveBeenLastCalledWith({ unitId, cursor: "seguinte", limit: 20 });
});
