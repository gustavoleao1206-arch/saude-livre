import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { balance, getStockState } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { ApprovalsPage } from "@/features/stock/operations";
import { ReadingsPage } from "@/features/stock/cold-chain";
import { LotActions } from "@/features/stock/lot-actions";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { dateLabel } from "@/features/stock/shared";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, unitId, key, xml } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  const scope = screen.queryByRole("dialog") ? within(screen.getByRole("dialog")) : screen;
  const user = userEvent.setup();
  await user.click(scope.getByLabelText("Conferi os dados e confirmo esta operação"));
  await user.click(scope.getByRole("button", { name: label }));
}

it("fila mostra os dados específicos dos cinco tipos; validade não mostra doses", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin());
  const received = db.receipts[0]!;
  await api.requestReversal(received.id, { reason: "Entrada duplicada" });
  await api.requestReturn({
    unitId,
    receiptId: db.receipts[1]!.id,
    supplierId: db.receipts[1]!.supplier.id,
    returnInvoiceKey: key(777),
    reason: "Devolver item",
    lines: [{ lotId: db.receipts[1]!.items[0]!.lots[0]!.lot.id, doses: 2 }],
  });
  const product = getSuppliesStore(admin()).products[0]!;
  // Pedido feito durante a implantação, ainda pendente quando os movimentos começaram.
  const movements = db.movements;
  db.movements = [];
  await api.requestOpening({
    unitId,
    reason: "Implantação",
    lines: [
      { productId: product.id, lotNumber: "ABERTURA-UM", expiresOn: "2028-05-31", doses: 23 },
      { productId: product.id, lotNumber: "ABERTURA-DOIS", expiresOn: "2028-06-30", doses: 47 },
    ],
  });
  db.movements = movements;
  const lot = db.lots[0]!;
  await api.requestExpiryCorrection(lot.id, { expiresOn: "2028-04-30", reason: "Validade digitada incorretamente" });
  mount(<ApprovalsPage />, manager());
  const article = async (kind: C.StockRequestKind) =>
    within((await screen.findByRole("heading", { name: C.STOCK_REQUEST_KIND_LABELS[kind] })).closest("article")!);
  const fix = await article("lot_expiry_correction");
  expect(
    fix.getByText(`Lote ${lot.lotNumber} · Validade atual ${dateLabel(lot.expiresOn)} → nova 30/04/2028`),
  ).toBeVisible();
  expect(fix.getByText("Vale para o lote em toda a rede")).toBeVisible();
  expect(fix.queryByText(/doses/i)).not.toBeInTheDocument();
  const ret = await article("supplier_return");
  expect(
    ret.getByText(
      `Chave da NF de devolução: ${key(777)
        .match(/.{1,4}/g)!
        .join(" ")}`,
    ),
  ).toBeVisible();
  expect(await ret.findByText(`Fornecedor: ${received.supplier.name}`)).toBeVisible();
  expect((await article("loss")).getByText("Motivo da perda: Quebra")).toBeVisible();
  const reversal = await article("receipt_reversal");
  expect(await reversal.findByRole("link", { name: "NF 9001 — ver recebimento" })).toHaveAttribute(
    "href",
    `/estoque/recebimentos/${received.id}`,
  );
  const opening = await article("opening");
  await waitFor(() => expect(opening.queryByText(/Carregando apresentação/)).not.toBeInTheDocument());
  const lines = opening.getAllByRole("listitem");
  expect(lines).toHaveLength(2);
  for (const line of lines)
    expect(line).toHaveTextContent(`Apresentação: ${product.tradeName} · ${product.manufacturer}`);
  expect(lines[0]).toHaveTextContent("Lote ABERTURA-UM · Validade 31/05/2028 · 23 doses");
  expect(lines[1]).toHaveTextContent("Lote ABERTURA-DOIS · Validade 30/06/2028 · 47 doses");
});
it("devolução sem recebimento mostra o fornecedor do pedido (contratos 0.4.4)", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin());
  const supplier = db.receipts[0]!.supplier;
  await api.requestReturn({
    unitId,
    supplierId: supplier.id,
    returnInvoiceKey: key(778),
    reason: "Devolução sem vínculo",
    lines: [{ lotId: db.lots[0]!.id, doses: 2 }],
  });
  mount(<ApprovalsPage />, manager());
  expect(await screen.findByText(`Fornecedor: ${supplier.name}`)).toBeVisible();
});
it("Gerente recupera excursão pelo histórico após remontar a página e bloqueia lotes", async () => {
  const cold = createColdChainMock(getMockSession("aplicador"));
  const eq = (await cold.equipments({ unitId })).items[1]!;
  await cold.recordReading(eq.id, { currentC: 9, minC: 3, maxC: 10, measuredAt: "2026-11-13T14:00:00Z" });
  await createStockMock(admin()).setLotLocation({
    unitId,
    lotId: getStockState(admin()).lots[0]!.id,
    equipmentId: eq.id,
  });
  const reader = getMockSession("aplicador");
  reader.permissions = reader.permissions.filter((p) => p !== "stock.block" && p !== "stock.quality.release");
  const first = mount(<ReadingsPage id={eq.id} />, reader);
  await screen.findByText("Fora da faixa");
  expect(
    screen.queryByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" }),
  ).not.toBeInTheDocument();
  first.unmount();
  mount(<ReadingsPage id={eq.id} />, manager());
  await userEvent
    .setup()
    .click(await screen.findByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" }));
  expect(await screen.findByLabelText(/^DEMO-1 ·/)).toBeChecked();
  await confirm("Confirmar quarentena");
  expect(await screen.findByText("1 lote posto em quarentena. Aguardando avaliação técnica.")).toBeVisible();
  const db = getStockState(admin()),
    lot = db.lots.find((l) => l.lotNumber === "DEMO-1")!;
  expect(balance(db, admin(), unitId, lot)).toMatchObject({ blocked: 100, available: 0 });
  expect(db.blocks.find((b) => b.lot.id === lot.id && b.origin === "temperature_excursion")!.dosesRemaining).toBe(100);
});
it("correção tardia fixa horário exato e remove oferta da leitura corrigida", async () => {
  const cold = createColdChainMock(admin());
  const eq = (await cold.equipments({ unitId })).items[1]!;
  const old = await cold.recordReading(eq.id, {
    currentC: 9,
    minC: 3,
    maxC: 10,
    measuredAt: "2026-11-13T14:00:37.123Z",
  });
  suppliesMockControls.now = "2026-11-16T15:00:00Z";
  mount(<ReadingsPage id={eq.id} />);
  await selectRecordAction("Alterar", /^Ações: Leitura/);
  expect(screen.getByLabelText("Horário da medição")).toHaveAttribute("readonly");
  expect(screen.getByLabelText("Horário da medição")).toHaveValue("2026-11-13T11:00");
  change("Temperatura atual (°C)", "5");
  change("Temperatura máxima (°C)", "7");
  change("Motivo da correção", "Erro de digitação identificado depois");
  await confirm();
  await screen.findByRole("link", { name: "Leitura corrigida — ver correção" });
  expect(getStockState(admin()).readings.find((r) => r.correctsId === old.id)!.measuredAt).toBe(old.measuredAt);
  expect(
    screen.queryByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" }),
  ).not.toBeInTheDocument();
});
it("recolhimento esconde liberação, mantém descarte e exibe erro se iniciado após abrir diálogo", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin()),
    lot = db.lots[1]!;
  const block = await api.createBlock({ unitId, lotId: lot.id, doses: 3, origin: "manual", reason: "Conferência" });
  const first = mount(<LotActions balance={balance(db, admin(), unitId, lot)} block={block} onDone={() => {}} />);
  await selectRecordAction("Excluir", /^Ações: Lote/);
  await api.createRecall({
    vaccineId: lot.product.vaccineId,
    lotNumber: lot.lotNumber,
    reason: "Recolhimento posterior",
  });
  change("Motivo da liberação", "Conferência concluída");
  await confirm();
  expect(await screen.findByText(C.problemCodeInfo("stock.lot_recalled").message)).toBeVisible();
  expect(balance(db, admin(), unitId, lot).blocked).toBe(100);
  first.unmount();
  mount(<LotActions balance={balance(db, admin(), unitId, lot)} block={block} onDone={() => {}} />);
  expect(screen.queryByRole("button", { name: "Liberar" })).not.toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Descartar doses bloqueadas/ }));
  await confirm();
  await screen.findByText("Perda registrada");
  expect(balance(db, admin(), unitId, lot)).toMatchObject({ onHand: 99, blocked: 99 });
});
it("erro de conversão do mock aparece e recebe foco nas doses do primeiro lote", async () => {
  mount(<ReceiptFormPage />);
  const file = new File([xml()], "nota-sintetica.xml", { type: "text/xml" });
  Object.defineProperty(file, "text", { value: async () => xml() });
  await userEvent.setup().upload(await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)"), file);
  await screen.findByText(/Dados importados/);
  await screen.findByRole("option", { name: /Pedido 3 .*100 doses pendentes/ });
  change(
    "Item do pedido (opcional)",
    getSuppliesStore(admin()).orders.find((o) => o.status === "approved")!.items[0]!.id,
  );
  change("Temperatura de chegada (°C)", "5");
  change("Doses do lote 1", "9");
  await confirm("Confirmar recebimento");
  const field = screen.getByLabelText("Doses do lote 1");
  await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
  expect(field).toHaveFocus();
  expect(screen.getByLabelText("Doses do lote 2")).not.toHaveAttribute("aria-invalid", "true");
  expect(document.getElementById(field.getAttribute("aria-describedby")!)).toHaveTextContent(
    C.problemCodeInfo("stock.conversion_invalid").message,
  );
  // Nenhuma entrada deve sobreviver à falha de conversão.
  expect(getStockState(admin()).receipts).toHaveLength(2);
});
